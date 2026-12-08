// Lifting: compares JEFIT sessions with Daniel's lifting plan (settings
// 'lifting_plan', seeded by scripts/seed-lifting-plan.js). Deterministic, like
// the running rules engine: it classifies each session as a plan session
// (Legs A, Back & Chest B…), checks every exercise against its prescription,
// measures progress since the last time, and works out the next target with
// double progression. The nightly coach adds a comment on top.

import { dropSets as allDropSets, workingSets as allWorkingSets, workoutTotals } from "./totals.js";
import { getSetting, query } from "../db.js";
import { SECONDARY_WEIGHT, muscleOf, secondaryOf } from "./muscles.js";
import { exerciseHolds, holdFor, suggestedHolds } from "../memory/store.js";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekday = (iso) => WEEKDAYS[new Date(iso + "T00:00:00Z").getUTCDay()];
const norm = (s) => String(s ?? "").trim().toLowerCase();
const LOAD_TOLERANCE = 0.025; // within 2.5% of the prescribed load counts as "at load"

export const getLiftingPlan = () => getSetting("lifting_plan");

// One plan exercise by session and name (as it is now).
export const planExercise = (plan, sessionName, name) => plan?.sessions?.find((ps) => ps.name === sessionName)?.parts.flatMap((p) => p.exercises).find((pe) => pe.name === name) ?? null;

// Flattens the plan to exercises with the plan session (and part) they belong to.
function planExercises(session) {
  return session.parts.flatMap((p) => p.exercises.map((e) => ({ ...e, part: p.name })));
}

// The JEFIT exercise matching a plan exercise, by any of its JEFIT names.
const matches = (planEx, jefitName) => (planEx.jefit ?? [planEx.name]).some((n) => norm(n) === norm(jefitName));

// Working and drop sets come from the one definition in totals.js, reshaped to {weight, reps}.
const asWeight = (sets) => sets.map((s) => ({ weight: s.weight_kg ?? 0, reps: s.reps }));
const workingSets = (ex) => asWeight(allWorkingSets(ex));
const dropSets = (ex) => asWeight(allDropSets(ex));
const r1 = (n) => Math.round(n * 10) / 10;
const fmtDate = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });

// Which plan session a JEFIT session is. Each shared exercise scores up to 1,
// less the further its load is from that session's prescription (so a B-day
// with A-day exercise names still scores as B), plus a bonus for the planned weekday.
export function classify(session, plan) {
  let best = null;
  for (const ps of plan.sessions) {
    const exs = planExercises(ps);
    let score = 0, matched = 0;
    for (const je of session.exercises) {
      const pe = exs.find((x) => matches(x, je.name));
      if (!pe) continue;
      matched++;
      const top = Math.max(...workingSets(je).map((s) => s.weight), 0);
      const diff = pe.load_kg && top ? Math.abs(top - pe.load_kg) / pe.load_kg : 0;
      score += 1 - Math.min(1, diff * 2);
    }
    if (!matched) continue;
    score += ps.weekday === weekday(session.date) ? 0.75 : 0;
    if (!best || score > best.score) best = { session: ps, score, matched };
  }
  return best;
}

// The next target as numbers: at `load` (null = bodyweight), each prescribed set
// one rep more than the comparable set last time, capped at the top of the range;
// a set not done last time aims for the set before's target (or the bottom of the
// range). "62.5 kg × 4: 12, 12, 12, 12 (last 13, 12, 11)".
function repTarget(pe, sets, n, load) {
  const comparable = load == null ? sets : sets.filter((x) => Math.abs(x.weight - load) <= load * LOAD_TOLERANCE);
  const targets = [];
  for (let i = 0; i < n; i++) {
    const before = comparable.at(i)?.reps;
    targets.push(before == null ? targets.at(-1) ?? pe.reps_min : Math.min(pe.reps_max, before + 1));
  }
  const prefix = load == null ? `${n} sets` : `${load} kg × ${n}`;
  if (!comparable.length) return `${prefix} × ${pe.reps_min}+`;
  return `${prefix}: ${targets.join(", ")} (last ${comparable.map((x) => x.reps).join(", ")})`;
}

// One exercise against its prescription: load, sets, reps in range, progress
// since the last time this plan session was done (`last`: { date, exercise or null }),
// and the next target (double progression: when every prescribed set reaches the
// top of the range, add `step_kg`; otherwise beat the reps).
function compareExercise(pe, je, last) {
  const previous = last?.exercise;
  const sets = workingSets(je);
  const atLoad = pe.load_kg ? sets.filter((s) => s.weight >= pe.load_kg * (1 - LOAD_TOLERANCE)) : sets;
  const top = sets.length ? Math.max(...sets.map((s) => s.weight)) : null;
  const counted = atLoad.slice(0, pe.sets_max ?? pe.sets);
  const setsDone = counted.length;
  const inRange = counted.filter((s) => s.reps >= pe.reps_min).length;
  // Ready to progress only at (or above) the prescribed load: all prescribed sets at the top of the range.
  const atPrescribed = !pe.load_kg || (top != null && top >= pe.load_kg - 0.05);
  const allAtTop = atPrescribed && setsDone >= (pe.sets_min ?? pe.sets) && counted.every((s) => s.reps >= pe.reps_max);

  let status = "on_plan";
  if (!sets.length) status = "missed";
  else if (pe.load_kg && top < pe.load_kg * (1 - LOAD_TOLERANCE)) status = "under_load";
  else if (inRange < setsDone) status = "below_range";
  else if (setsDone < (pe.sets_min ?? pe.sets)) status = "fewer_sets";
  if (allAtTop) status = "progress_ready";

  // Progress vs the last time this plan session was done.
  let progress = null;
  if (last && !previous) progress = { kind: "back", text: `not done ${fmtDate(last.date)}` };
  if (previous) {
    const prevSets = workingSets(previous);
    const prevTop = prevSets.length ? Math.max(...prevSets.map((s) => s.weight)) : null;
    const repsAt = (ss, w) => ss.filter((s) => s.weight >= w).reduce((a, s) => a + s.reps, 0);
    if (top != null && prevTop != null) {
      progress = top > prevTop
        ? { kind: "load_up", text: `+${r1(top - prevTop)} kg vs ${fmtDate(last.date)}` }
        : top < prevTop
          ? { kind: "load_down", text: `${r1(top - prevTop)} kg vs ${fmtDate(last.date)}` }
          : repsAt(sets, top) > repsAt(prevSets, top)
            ? { kind: "reps_up", text: `+${repsAt(sets, top) - repsAt(prevSets, top)} reps at ${top} kg vs ${fmtDate(last.date)}` }
            : repsAt(sets, top) < repsAt(prevSets, top)
              ? { kind: "reps_down", text: `${repsAt(sets, top) - repsAt(prevSets, top)} reps at ${top} kg vs ${fmtDate(last.date)}` }
              : { kind: "same", text: `same as ${fmtDate(last.date)}` };
    }
  }

  // Working above the prescribed load means the plan is behind: beat the reps at the heavier weight.
  const heavier = pe.load_kg && top > pe.load_kg * (1 + LOAD_TOLERANCE);
  const nSets = pe.sets_max ?? pe.sets ?? setsDone;
  const next = !pe.load_kg
    ? { load_kg: null, text: allAtTop ? "add load or reps" : repTarget(pe, sets, nSets, null) }
    : allAtTop
      ? { load_kg: r1(pe.load_kg + (pe.step_kg ?? 2.5)), text: `${r1(pe.load_kg + (pe.step_kg ?? 2.5))} kg × ${nSets} × ${pe.reps_min}+ (earned: every set at the top of the range)` }
      : heavier
        ? { load_kg: pe.load_kg, text: `${repTarget(pe, sets, nSets, top)} (plan says ${pe.load_kg} kg)` }
        : { load_kg: pe.load_kg, text: repTarget(pe, sets, nSets, pe.load_kg) };
  // The prescribed load not attempted this time or last time: ask, don't repeat the same target.
  const prevTopKg = previous ? Math.max(0, ...workingSets(previous).map((x) => x.weight)) : null;
  if (status === "under_load" && prevTopKg != null && prevTopKg < pe.load_kg * (1 - LOAD_TOLERANCE)) {
    const used = top === prevTopKg ? `${top} kg both times` : `${top} and ${prevTopKg} kg`;
    next.clarify = `The plan says ${pe.load_kg} kg, but this time and on ${fmtDate(last.date)} you used ${used}. Keep ${pe.load_kg} kg as the target, or change the plan?`;
    next.used_kg = top;
  }
  const drops = dropSets(je);

  return {
    exercise: pe.name, part: pe.part,
    prescribed: { load_kg: pe.load_kg, load_note: pe.load_note, sets: pe.sets_min === pe.sets_max || !pe.sets_min ? `${pe.sets ?? pe.sets_max}` : `${pe.sets_min}–${pe.sets_max}`, reps: `${pe.reps_min}–${pe.reps_max}` },
    done: sets.map((s) => `${s.weight || "BW"}×${s.reps}`).join(", "),
    top_kg: top, // heaviest working set: whether a load was attempted (outcomes)
    drops: drops.length ? drops.map((s) => `${s.weight || "BW"}×${s.reps}`).join(", ") : undefined,
    status, progress, next,
  };
}

// A workout is sometimes done in two parts: two JEFIT sessions on the same day,
// or part 2 the next day. A short session on its own may just be a shortened
// workout, so it's never assumed to be a part 1. Parts are joined only when the
// next gym session is the same plan session, on the same or the next day, and
// is mostly different exercises (not a repeat of the same workout).
const startOf = (s) => Number(s.raw?.date ?? s.id); // JEFIT's local id is the start time in epoch seconds
const dayGap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

function joinTwo(workout, part) {
  const exercises = workout.exercises.map((e) => ({ ...e, sets: [...(e.sets ?? [])] }));
  for (const e of part.exercises) {
    const same = exercises.find((x) => norm(x.name) === norm(e.name));
    if (same) same.sets.push(...(e.sets ?? []));
    else exercises.push(e);
  }
  return { ...workout, exercises, parts: [...workout.parts, part] };
}

function isNextPart(workout, s, plan) {
  if (dayGap(workout.parts.at(-1).date, s.date) > 1) return false;
  const shared = s.exercises.filter((e) => workout.exercises.some((x) => norm(x.name) === norm(e.name))).length;
  if (shared * 2 >= s.exercises.length) return false;
  const name = classify(workout, plan)?.session.name;
  return name != null && classify(s, plan)?.session.name === name;
}

// Sessions (any order) → workouts, newest first. A workout keeps the first
// part's id and date, the joined exercises, and its parts.
export function joinParts(sessions, plan) {
  const workouts = [];
  for (const s of [...sessions].sort((a, b) => startOf(a) - startOf(b))) {
    const last = workouts.at(-1);
    if (last && isNextPart(last, s, plan)) workouts[workouts.length - 1] = joinTwo(last, s);
    else workouts.push({ ...s, parts: [s] });
  }
  return workouts.reverse();
}

const ids = (w) => w.parts.map((p) => p.id);
const sameIds = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// The plan check frozen at 7pm covers these parts (checks from before parts existed cover their own session).
const checkedParts = (part) => part.plan_check?.part_ids ?? (part.plan_check ? [part.id] : []);
export const isFrozen = (w) => w.parts.every((p) => sameIds(checkedParts(p), ids(w)));

// When a part 2 turns up after part 1 was checked on its own, part 1's
// exercises keep their frozen results (the plan may have progressed since) and
// only the new exercises are compared now. Returns the check and those new exercises.
export function checkWorkout(w, plan, history) {
  const live = analyseSession(w, plan, history);
  const frozen = new Map(w.parts.flatMap((p) => p.plan_check?.exercises ?? []).map((e) => [e.exercise, e]));
  const exercises = live.exercises.map((e) => frozen.get(e.exercise) ?? e);
  const fresh = live.exercises.filter((e) => !frozen.has(e.exercise));
  return { check: { ...live, exercises, summary: summarise(exercises), part_ids: ids(w) }, fresh };
}

const summarise = (exercises) => ({
  on_plan: exercises.filter((e) => e.status === "on_plan").length,
  progress_ready: exercises.filter((e) => e.status === "progress_ready").length,
  below: exercises.filter((e) => ["below_range", "under_load"].includes(e.status)).length,
  improved: exercises.filter((e) => ["load_up", "reps_up"].includes(e.progress?.kind)).length,
  same: exercises.filter((e) => e.progress?.kind === "same").length,
  down: exercises.filter((e) => ["load_down", "reps_down"].includes(e.progress?.kind)).length,
});

// Working volume (warm-ups and drops excluded), working and drop sets, and the
// change vs the last time this plan session was done: in total, and on only the
// exercises done both times (so added or skipped exercises don't flatter it).
function sessionTotals(session, lastSession) {
  const vol = (s, names) => workoutTotals(s.exercises.filter((e) => !names || names.has(norm(e.name)))).working_volume_kg;
  const totals = workoutTotals(session.exercises);
  if (!lastSession) return totals;
  const pct = (a, b) => (b ? Math.round((a / b - 1) * 1000) / 10 : null);
  const shared = new Set(session.exercises.map((e) => norm(e.name)).filter((n) => lastSession.exercises.some((e) => norm(e.name) === n)));
  return {
    ...totals,
    vs_last: {
      date: lastSession.date,
      volume_kg: Math.round(vol(lastSession)),
      volume_pct: pct(vol(session), vol(lastSession)),
      same_exercises_pct: pct(vol(session, shared), vol(lastSession, shared)),
    },
  };
}

const clock = (epoch) => new Date(epoch * 1000).toLocaleTimeString("en-GB", { timeZone: process.env.TZ ?? "Australia/Melbourne", hour: "2-digit", minute: "2-digit" });

// A JEFIT session (or a workout of joined parts) compared with its plan session. `history` is earlier sessions
// (newest first) used to find "last time" for each exercise.
export function analyseSession(session, plan, history) {
  const cls = classify(session, plan);
  if (!cls) return { date: session.date, jefit_name: session.name, plan_session: null, exercises: [], extra: session.exercises.map((e) => e.name) };
  const exs = planExercises(cls.session);
  // The last time this plan session was done (e.g. the last Arms A).
  const lastSession = history.find((h) => h.date < session.date && classify(h, plan)?.session.name === cls.session.name) ?? null;
  const lastOf = (pe) => lastSession && { date: lastSession.date, exercise: lastSession.exercises.find((e) => matches(pe, e.name)) ?? null };
  const exercises = exs
    .map((pe) => {
      const je = session.exercises.find((e) => matches(pe, e.name));
      return je ? compareExercise(pe, je, lastOf(pe)) : null;
    })
    .filter(Boolean);
  const extra = session.exercises.filter((je) => !exs.some((pe) => matches(pe, je.name))).map((e) => e.name);
  const missing = exs.filter((pe) => !session.exercises.some((je) => matches(pe, je.name))).map((pe) => ({ exercise: pe.name, part: pe.part }));
  return {
    date: session.date, jefit_name: session.name, plan_session: cls.session.name, planned_weekday: cls.session.weekday,
    // Which version of the plan this was compared with (frozen checks keep it).
    plan_version: plan.updated_at ?? null,
    exercises, missing, extra,
    summary: summarise(exercises),
    totals: sessionTotals(session, lastSession),
  };
}

// Recent sessions analysed against the plan (history goes further back so
// "last time" can be found).
export const suspendedText = (hold) => `Intentionally suspended: ${hold.text} Released only after a review.`;

// Reviews are stored in gym_sessions.coach_comment: a JSON object (src/lifting/
// review.js) or, for older workouts, plain markdown. The latest structured
// review wins; plain ones are kept as they were.
function reviewsOf(parts) {
  const texts = [...new Set(parts.map((p) => p.coach_comment).filter(Boolean))];
  const parse = (t) => { try { const r = JSON.parse(t); return r?.v === 2 ? r : null; } catch { return null; } };
  const structured = texts.map(parse).filter(Boolean).sort((a, b) => (a.reviewed_at < b.reviewed_at ? 1 : -1));
  return { coach_review: structured[0] ?? null, coach_comments: texts.filter((t) => !parse(t)) };
}

export async function recentLifting(days = 14) {
  const plan = await getLiftingPlan();
  if (!plan?.sessions) return { plan: plan ?? null, sessions: [] };
  const rows = await query(`select id, date::text, name, exercises, raw->'date' as raw_date, raw->'total_time' as total_time, coach_comment, plan_check from gym_sessions where date >= current_date - $1::int - 60`, [days]);
  const history = joinParts(rows.map(({ raw_date, total_time, ...s }) => ({ ...s, raw: { date: raw_date, total_time } })), plan);
  const minutes = (w) => (w.parts.some((p) => p.raw.total_time) ? Math.round(w.parts.reduce((a, p) => a + Number(p.raw.total_time ?? 0), 0) / 60) : null);
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  // A checked workout keeps the comparison frozen on the night it was checked;
  // others are compared with the current plan (marked live).
  const sessions = history.filter((w) => w.parts.at(-1).date >= cutoff).map((w) => ({
    id: w.id,
    // The coach's review: structured (score, verdicts, still to do) since Dec
    // 2026, plain markdown before. One per review; a part 1 reviewed alone keeps its own.
    ...reviewsOf(w.parts),
    parts: w.parts.length > 1 ? w.parts.map((p) => ({ date: p.date, time: clock(startOf(p)) })) : undefined,
    ...(isFrozen(w) ? { ...w.parts.at(-1).plan_check, frozen: true } : { ...checkWorkout(w, plan, history).check, frozen: false }),
    // Totals are facts about the sets, so they're always worked out fresh.
    totals: { ...analyseSession(w, plan, history).totals, minutes: minutes(w) },
  }));
  // A workout's state, and whether its "next time" targets still stand: a later
  // workout of the same plan session supersedes them (they're kept, marked).
  const today = localToday();
  for (const s of sessions) {
    const later = sessions.find((x) => x.plan_session && x.plan_session === s.plan_session && x.date > s.date);
    if (later) s.superseded_by = later.date;
    s.state = workoutState(s, today);
  }
  // The latest workout of each plan session sets the targets for the next one.
  // A frozen check keeps its results as they were, but "next time" looks ahead,
  // so it's worked out against the current plan (which may have moved on since).
  for (const s of sessions.filter((x) => x.frozen && !x.superseded_by)) {
    const w = history.find((x) => x.id === s.id);
    const live = w && analyseSession(w, plan, history);
    for (const e of s.exercises) {
      const now = live?.exercises.find((x) => x.exercise === e.exercise);
      if (now) {
        e.next = now.next;
        // A load raised since this workout hasn't been tried yet: no "not attempted" question.
        if (now.prescribed.load_kg !== e.prescribed?.load_kg) delete e.next.clarify;
      }
    }
  }
  // A confirmed constraint holding an exercise suspends it on purpose: no target,
  // no progression, no load question, until the hold is released by review
  // (retiring the memory entry). Never released by elapsed time.
  const holds = await exerciseHolds();
  for (const s of sessions) for (const e of s.exercises ?? []) {
    const hold = holdFor(holds, e.exercise);
    if (hold) e.next = { load_kg: null, suspended: true, text: suspendedText(hold) };
  }
  // A suspended exercise not done isn't missing work: mark it, and re-derive the state.
  for (const s of sessions) {
    for (const m of s.missing ?? []) if (holdFor(holds, m.exercise)) m.held = true;
    s.state = workoutState(s, today);
  }
  // Each plan exercise says whether a constraint holds it (confirmed) or a
  // suggested one names it (not confirmed: shown, changes nothing), by name or alias.
  const suggested = await suggestedHolds();
  for (const ps of plan?.sessions ?? []) for (const part of ps.parts) for (const e of part.exercises) {
    const names = [e.name, ...(e.jefit ?? [])];
    const hold = holdFor(holds, names), maybe = !hold && holdFor(suggested, names);
    if (hold) e.held = { id: hold.id, text: hold.text, text_shown: suspendedText(hold) };
    if (maybe) e.suggested_hold = { id: maybe.id, text: maybe.text };
  }
  // Each logged exercise carries its plan prescription's standing, so the Gym
  // page can tell approved targets from inferred ones (v1.5 A2): `provisional`
  // when the prescription was derived from past sessions and not yet confirmed.
  for (const s of sessions) {
    const ps = plan?.sessions.find((x) => x.name === s.plan_session);
    for (const e of s.exercises ?? []) {
      const pe = ps?.parts.flatMap((p) => p.exercises).find((x) => x.name === e.exercise);
      if (pe?.derived) e.provisional = pe.derived;
      if (pe?.suggested_hold) e.suggested_hold = pe.suggested_hold;
    }
  }
  const shown = (h) => ({ id: h.id, exercise: h.exercise, text: h.text, review_on: h.review_on, text_shown: suspendedText(h) });
  return { plan, sessions, week_volume: weekVolume(plan, history, today), holds: holds.map(shown), suggested_holds: suggested.map(shown) };
}

// complete: every planned exercise done · in_progress: some missing, still today
// (a part 2 may follow) · partial: some missing, the day is over.
export function workoutState(check, today) {
  if (!check.missing?.some((m) => !m.held)) return "complete";
  return check.date === today ? "in_progress" : "partial";
}

const localToday = () => new Date().toLocaleDateString("en-CA", { timeZone: process.env.TZ ?? "Australia/Melbourne" });
const WEEK_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Working sets per muscle this week (Mon–Sun): done so far, and still to come in
// the plan sessions not done yet (at their prescribed sets), so a coach can see
// what the rest of the week needs. `workouts` are joined workouts (joinParts).
export function weekVolume(plan, workouts, today) {
  const d = new Date(today + "T00:00:00Z");
  const monday = new Date(d - ((d.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
  const all = plan.sessions.flatMap(planExercises);
  const nameOf = (je) => all.find((pe) => matches(pe, je.name))?.name ?? je.name;
  const rows = new Map();
  const add = (muscle, field, n) => {
    const r = rows.get(muscle) ?? { muscle, done: 0, planned: 0, done_secondary: 0, planned_secondary: 0 };
    r[field] += n;
    rows.set(muscle, r);
  };
  const addSecondary = (name, field, sets) => { for (const m of secondaryOf(name)) add(m, field, sets * SECONDARY_WEIGHT); };
  const unmapped = new Set();
  const thisWeek = workouts.filter((w) => w.date >= monday && w.date <= today);
  for (const w of thisWeek) for (const je of w.exercises) {
    const sets = workingSets(je).length;
    if (!sets) continue;
    const muscle = muscleOf(nameOf(je)) ?? muscleOf(je.name);
    if (!muscle) unmapped.add(je.name);
    add(muscle ?? "Other", "done", sets);
    addSecondary(nameOf(je), "done_secondary", sets);
  }
  const doneNames = new Set(thisWeek.map((w) => classify(w, plan)?.session.name).filter(Boolean));
  const todayIdx = WEEK_ORDER.indexOf(WEEKDAYS[d.getUTCDay()]);
  const left = plan.sessions.filter((ps) => !doneNames.has(ps.name) && WEEK_ORDER.indexOf(ps.weekday) >= todayIdx);
  for (const ps of left) for (const pe of planExercises(ps)) {
    const sets = pe.sets_max ?? pe.sets ?? pe.sets_min ?? 0;
    add(muscleOf(pe.name) ?? "Other", "planned", sets);
    addSecondary(pe.name, "planned_secondary", sets);
  }
  return {
    from: monday,
    sessions_done: [...doneNames],
    sessions_left: left.map((ps) => `${ps.name} (${ps.weekday})`),
    secondary_weight: SECONDARY_WEIGHT,
    muscles: [...rows.values()].map((r) => ({ ...r, total: r.done + r.planned })).sort((a, b) => b.total - a.total || b.done_secondary - a.done_secondary),
    unmapped: [...unmapped],
  };
}

// Direct working sets per muscle, week by week, against what the plan sets each
// week (the sum of every plan session's prescribed sets). Weeks are Mon–Sun and
// only complete weeks are counted. For each muscle: planned per week, done each
// week, and the planned exercises that weren't done (the usual cause of a gap).
// isHeld(names): given an exercise's name and aliases, true if a confirmed constraint holds it; held exercises leave the planned
// figure (so they don't read as missed work); what was actually done still counts.
export function muscleVolumeVsPlan(plan, workouts, today, weeks = 4, isHeld = () => false) {
  const d = new Date(today + "T00:00:00Z");
  const thisMonday = new Date(d - ((d.getUTCDay() + 6) % 7) * 86_400_000);
  const mondays = Array.from({ length: weeks }, (_, i) => new Date(thisMonday - (i + 1) * 7 * 86_400_000).toISOString().slice(0, 10)).reverse();
  const all = plan.sessions.flatMap((ps) => planExercises(ps).map((pe) => ({ ...pe, session: ps.name })));
  const planned = new Map();
  for (const pe of all.filter((x) => !isHeld([x.name, ...(x.jefit ?? [])]))) {
    const m = muscleOf(pe.name);
    if (m) planned.set(m, (planned.get(m) ?? 0) + (pe.sets_max ?? pe.sets ?? pe.sets_min ?? 0));
  }
  const done = new Map(), exDone = new Map();
  for (const w of workouts) {
    const i = mondays.findIndex((mon) => w.date >= mon && w.date <= new Date(Date.parse(mon) + 6 * 86_400_000).toISOString().slice(0, 10));
    if (i < 0) continue;
    const ps = classify(w, plan)?.session.name;
    for (const je of w.exercises) {
      const sets = workingSets(je).length;
      if (!sets) continue;
      const pe = all.find((x) => x.session === ps && matches(x, je.name)) ?? all.find((x) => matches(x, je.name));
      const m = muscleOf(pe?.name ?? je.name);
      if (!m) continue;
      const row = done.get(m) ?? Array(weeks).fill(0);
      row[i] += sets;
      done.set(m, row);
      if (pe) exDone.set(`${pe.session}:${pe.name}`, new Set([...(exDone.get(`${pe.session}:${pe.name}`) ?? []), i]));
    }
  }
  return [...planned].map(([muscle, perWeek]) => {
    const byWeek = done.get(muscle) ?? Array(weeks).fill(0);
    const total = byWeek.reduce((a, x) => a + x, 0);
    return {
      muscle, planned_per_week: perWeek, weeks: mondays.map((from, i) => ({ from, done: byWeek[i] })),
      pct_of_plan: perWeek ? Math.round((total / (perWeek * weeks)) * 100) : null,
      weeks_short: byWeek.filter((x) => x < perWeek * 0.7).length,
      not_done: all.filter((pe) => muscleOf(pe.name) === muscle && !isHeld([pe.name, ...(pe.jefit ?? [])])).map((pe) => ({ exercise: pe.name, session: pe.session, done_in_weeks: exDone.get(`${pe.session}:${pe.name}`)?.size ?? 0 }))
        .filter((x) => x.done_in_weeks < weeks),
      held: all.filter((pe) => muscleOf(pe.name) === muscle && isHeld([pe.name, ...(pe.jefit ?? [])])).map((pe) => ({ exercise: pe.name, session: pe.session })),
    };
  });
}

// This week (Mon–Sun) against the weekly template: which plan sessions are done.
export function weekAdherence(plan, sessions, today, isHeld = () => false) {
  const d = new Date(today + "T00:00:00Z");
  const monday = new Date(d - ((d.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
  return plan.sessions.map((ps) => {
    const done = sessions.filter((s) => s.date >= monday && s.plan_session === ps.name);
    const exercisesDone = new Set(done.flatMap((s) => s.exercises.map((e) => e.exercise)));
    const total = planExercises(ps).filter((pe) => !isHeld([pe.name, ...(pe.jefit ?? [])])).length; // suspended exercises aren't expected
    // The plan session's date this week, to tell "missed" (day gone, nothing done) from "not yet".
    const planned = new Date(Date.parse(monday) + WEEK_ORDER.indexOf(ps.weekday) * 86_400_000).toISOString().slice(0, 10);
    const state = exercisesDone.size >= total ? "done"
      : exercisesDone.size ? (done.some((s) => s.date === today) ? "in_progress" : "partial")
      : planned < today ? "missed" : "not_yet";
    return { session: ps.name, weekday: ps.weekday, date: planned, dates: done.map((s) => s.date), exercises_done: exercisesDone.size, exercises_total: total, state };
  });
}

// Where the lifting block is: week number since its start, and key lifts'
// progress from the block's first session to the latest.
export async function liftingBlock(plan, today) {
  if (!plan?.block) return null;
  const week = Math.floor((Date.parse(today) - Date.parse(plan.block.start)) / 604_800_000) + 1;
  const key = [];
  for (const k of plan.block.key_lifts ?? []) {
    const rows = await query(
      `select s.date::text, e from gym_sessions s, jsonb_array_elements(s.exercises) e
       where s.date >= $1 and lower(trim(e->>'name')) = lower(trim($2)) order by s.date`, [plan.block.start, k.jefit]);
    const top = (r) => Math.max(...workingSets(r.e).filter((s) => !k.min_kg || s.weight >= k.min_kg).map((s) => s.weight), 0);
    const pts = rows.map((r) => ({ date: r.date, kg: top(r) })).filter((p) => p.kg > 0);
    if (pts.length) key.push({ name: k.name, first: pts[0], latest: pts.at(-1), change_pct: Math.round((pts.at(-1).kg / pts[0].kg - 1) * 1000) / 10, points: pts });
  }
  return { ...plan.block, week, key_lifts: key };
}
