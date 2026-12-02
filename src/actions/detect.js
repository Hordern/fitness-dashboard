// Finds what needs Daniel or needs watching, and proposes it to the action
// centre (src/actions/store.js). Deterministic: no AI. Runs after every sync
// (src/daily.js), so it's cheap and idempotent: an unchanged finding has the
// same key and isn't proposed twice.
//
//   clarification   the plan's load hasn't been attempted two workouts running
//   progression     the rules engine raised a load → watched for three weeks
//   observation     a coach suggested a shared-memory entry → confirm or drop
//   planning        a running block ended/stalled, or a pause is due for review
//   investigation   a data source hasn't synced for over a day and a half
//
// Then monitoring actions are evaluated against the workouts since the change.

import { query } from "../db.js";
import { getLiftingPlan, planExercise, recentLifting } from "../lifting/analysis.js";
import { activeMemory, exerciseHolds, holdFor } from "../memory/store.js";
import { activeBlock } from "../plan/store.js";
import { blockStatus } from "../plan/status.js";
import { addDays, closeStale, localToday, monitoringActions, propose, recordOutcome } from "./store.js";

const SOURCES = ["garmin", "withings", "jefit"];
const STALE_HOURS = 36;

export async function detectActions(today = localToday()) {
  const notes = [];
  const count = (label, n) => n && notes.push(`${n} ${label}`);
  count("clarifications", await clarifications());
  count("progressions watched", await progressions());
  count("memory suggestions", await observations());
  count("planning", await planning(today));
  count("unconfirmed prescriptions", await unconfirmedPrescriptions());
  count("data issues", await dataQuality());
  count("outcomes", await evaluateOutcomes(today));
  return notes.length ? notes.join(", ") : "nothing new";
}

async function clarifications() {
  const { plan, sessions } = await recentLifting(14);
  if (!plan?.sessions) return 0;
  const keys = [];
  let n = 0;
  const holds = await exerciseHolds();
  for (const s of sessions.filter((x) => x.plan_session && !x.superseded_by)) {
    for (const e of s.exercises.filter((x) => x.next?.clarify && x.next.used_kg)) {
      // The question is about the plan as it is now, not the load frozen with the workout.
      const pe = planExercise(plan, s.plan_session, e.exercise), current = pe?.load_kg;
      // An unconfirmed (derived) prescription is asked about once, as a whole (unconfirmedPrescriptions).
      if (pe?.derived) continue;
      // Only if the plan said this load at the time: a load raised since hasn't been tried yet (it's being watched instead).
      if (current == null || current === e.next.used_kg || current !== e.prescribed.load_kg) continue;
      // A held exercise is intentionally suspended: no load question until the hold is released.
      if (holdFor(holds, e.exercise)) continue;
      const key = `clarify:${s.plan_session}:${e.exercise}@${plan.updated_at}`;
      keys.push(key);
      n += !!(await propose({
        key, type: "clarification", priority: 1, source: "rules-engine", status: "awaiting", plan_version: plan.updated_at,
        title: `${e.exercise}: keep ${current} kg, or change the plan to ${e.next.used_kg} kg?`,
        detail: e.next.clarify,
        evidence: { session: s.plan_session, exercise: e.exercise, workout: s.date, done: e.done, prescribed: e.prescribed },
        current_value: { load_kg: current }, proposed_value: { load_kg: e.next.used_kg },
      }));
    }
  }
  await closeStale("clarify:", keys, "No longer applies (a later workout or plan change answered it)");
  return n;
}

async function progressions() {
  const changes = await query(
    `select id, at::date::text as date, target, before, after, reason from plan_changes
     where author = 'rules-engine' and action = 'update_lift' and at >= now() - interval '21 days' order by at`,
  );
  let n = 0;
  for (const c of changes) {
    const [session, exercise] = c.target.split(": ");
    n += !!(await propose({
      key: `progression:${c.id}`, type: "progression", priority: 3, source: "rules-engine", status: "monitoring", plan_change_id: c.id,
      title: `${exercise} raised to ${c.after?.load_kg} kg`, detail: c.reason,
      evidence: { session, exercise, from: c.date }, current_value: c.before, proposed_value: c.after,
      review_on: addDays(c.date, 21),
      review_criteria: `${exercise} at ${c.after?.load_kg} kg: every prescribed set within the rep range in the next two ${session} workouts`,
    }));
  }
  return n;
}

async function observations() {
  const pending = (await activeMemory()).filter((m) => !m.confirmed_at);
  const keys = pending.map((m) => `memory:${m.id}`);
  let n = 0;
  for (const m of pending) {
    n += !!(await propose({
      key: `memory:${m.id}`, type: "observation", priority: 2, source: m.source, memory_id: m.id, status: "awaiting",
      title: `Confirm: ${m.text}`, detail: `A ${m.kind} for ${m.applies_to === "all" ? "every coach" : m.applies_to}, suggested by ${m.source}.`,
    }));
  }
  await closeStale("memory:", keys, "Handled in Shared memory");
  return n;
}

async function planning(today) {
  const block = await activeBlock();
  const status = block && (await blockStatus(block, today));
  const keys = [];
  if (status?.new_plan_due) {
    keys.push(`planning:${block.name}:new-plan`);
    await propose({
      key: keys.at(-1), type: "planning", priority: 1, source: "rules-engine",
      title: `Plan the next running block`, detail: status.reason ?? `${block.name} ended ${block.end}.`,
      evidence: { block: block.name, state: status.state },
    });
  }
  if (status?.review_due) {
    keys.push(`planning:${block.name}:pause-review@${block.pause_review}`);
    await propose({
      key: keys.at(-1), type: "planning", priority: 1, source: "rules-engine",
      title: "Review the running pause", detail: `Paused since ${block.paused_at}${block.pause_reason ? ` (${block.pause_reason})` : ""}; review date ${block.pause_review}. Resume, or set a new review date.`,
      evidence: { block: block.name, paused_at: block.paused_at },
    });
  }
  return closeStale("planning:", keys, "No longer due").then(() => keys.length);
}

// Prescriptions derived from past sessions, not stated by the athlete: one action
// per plan version to confirm or replace them with the approved plan. Until then
// they aren't progressed automatically and raise no load questions.
async function unconfirmedPrescriptions() {
  const plan = await getLiftingPlan();
  const derived = (plan?.sessions ?? []).flatMap((ps) => ps.parts.flatMap((p) => p.exercises.filter((e) => e.derived)
    .map((e) => ({ session: ps.name, exercise: e.name, load_kg: e.load_kg ?? null, sets: e.sets ?? e.sets_max, reps: `${e.reps_min}–${e.reps_max}` }))));
  const keys = derived.length ? [`confirm-plan@${plan.updated_at}`] : [];
  if (derived.length) {
    const sessions = [...new Set(derived.map((d) => d.session))];
    await propose({
      key: keys[0], type: "planning", priority: 1, source: "rules-engine", plan_version: plan.updated_at,
      title: `Confirm ${derived.length} lifting prescriptions (${sessions.join(", ")})`,
      detail: "These were derived from past sessions, not from your approved plan. Until they're confirmed or replaced, they aren't raised automatically and don't generate load questions. Set them to the approved plan with the planning coach.",
      evidence: { unconfirmed: derived },
    });
  }
  await closeStale("confirm-plan", keys, "No unconfirmed prescriptions left");
  return keys.length;
}

async function dataQuality() {
  const rows = await query(
    `select source, max(finished_at) filter (where ok) as last_ok, (array_agg(message order by started_at desc))[1] as last_message
     from sync_runs where source = any($1) group by source`, [SOURCES]);
  const keys = [];
  for (const r of rows) {
    const hours = r.last_ok ? (Date.now() - new Date(r.last_ok)) / 3_600_000 : Infinity;
    if (hours < STALE_HOURS) continue;
    const since = r.last_ok ? new Date(r.last_ok).toISOString().slice(0, 10) : "never";
    keys.push(`data:${r.source}@${since}`);
    await propose({
      key: keys.at(-1), type: "investigation", priority: 2, source: "rules-engine",
      title: `${r.source[0].toUpperCase()}${r.source.slice(1)} hasn't synced since ${since}`,
      detail: r.last_message ? `Last attempt: ${r.last_message}` : null, evidence: { source: r.source, last_ok: r.last_ok },
    });
  }
  await closeStale("data:", keys, "Syncing again");
  return keys.length;
}

// Outcome of a load change (feedback v1.2, QA-01). Effectiveness is judged only
// on workouts that attempted the new load; whether it was attempted (adherence)
// is recorded separately and never counts as failure.
//   successful     two attempts at the new load, every prescribed set in range
//   unsuccessful   two attempts, neither in range
//   inconclusive   one of two in range, or fewer than two attempts by the review date
//   not_attempted  two workouts since (or any by the review date), none at the new load
//   deferred       the exercise is held by a confirmed constraint
// No outcome suggests going back automatically: each leads to a review.
const GOOD = ["on_plan", "progress_ready"];
const topOf = (c) => c.top_kg ?? Math.max(0, ...String(c.done ?? "").split(",").map((s) => parseFloat(s)).filter((n) => !Number.isNaN(n)));
export const attemptedAt = (c, target) => !target || topOf(c) >= target * (1 - 0.025);

export function loadChangeOutcome(checks, { today, review_on, target_kg = null, held = null }) {
  const at = target_kg ? `${target_kg} kg` : "the new prescription";
  const attempts = checks.filter((c) => attemptedAt(c, target_kg));
  const adherence = { workouts: checks.length, attempted: attempts.length };
  const list = (cs) => cs.map((c) => c.done).join("; ");
  const result = (outcome, note) => ({ outcome, note, adherence });
  if (held) return result("deferred", `Not judged: held by a constraint (${held}).`);
  if (attempts.length >= 2) {
    const two = attempts.slice(0, 2), ok = two.filter((c) => GOOD.includes(c.status)).length;
    if (ok === 2) return result("successful", `Both attempts at ${at} were within the range (${list(two)}).`);
    if (ok === 0) return result("unsuccessful", `Neither attempt at ${at} reached the range (${list(two)}). Worth a review before changing anything.`);
    return result("inconclusive", `One of two attempts at ${at} was within the range (${list(two)}).`);
  }
  const notTried = checks.filter((c) => !attemptedAt(c, target_kg));
  if (!attempts.length && (notTried.length >= 2 || (today >= review_on && notTried.length))) {
    return result("not_attempted", `Not attempted: ${notTried.length} workout${notTried.length === 1 ? "" : "s"} since, none at ${at} (${list(notTried)}). Nothing to judge yet. Why: equipment, a deliberate choice, or should the plan change?`);
  }
  if (today >= review_on) return result("inconclusive", checks.length
    ? `Only ${attempts.length} attempt${attempts.length === 1 ? "" : "s"} at ${at} by the review date (${checks.length} workout${checks.length === 1 ? "" : "s"} since).`
    : "No comparable workouts by the review date.");
  return null;
}

async function evaluateOutcomes(today) {
  let n = 0;
  const holds = await exerciseHolds();
  for (const a of await monitoringActions()) {
    const { session, exercise } = a.evidence ?? {};
    if (!session || !exercise) continue;
    const since = a.type === "progression" ? a.evidence.from : String(a.decided_at?.toISOString?.() ?? a.decided_at).slice(0, 10);
    const rows = await query(
      `select distinct on (plan_check->>'date') plan_check from gym_sessions
       where plan_check is not null and plan_check->>'plan_session' = $1 and date > $2 order by plan_check->>'date'`, [session, since]);
    const checks = rows.map((r) => r.plan_check.exercises?.find((e) => e.exercise === exercise)).filter((e) => e && e.status !== "missed");
    const held = holdFor(holds, exercise)?.text ?? null;
    const result = loadChangeOutcome(checks, { today, review_on: a.review_on, target_kg: a.proposed_value?.load_kg ?? null, held });
    if (!result) continue;
    await recordOutcome(a, { ...result, evidence: { session, exercise, target_kg: a.proposed_value?.load_kg ?? null, workouts: checks.map((c) => c.done), adherence: result.adherence } });
    n++;
  }
  return n;
}
