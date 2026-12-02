// Discovery (v2 spec, stage 7): proactive analysis, weekly or on demand, never
// on every sync. Deterministic detectors find candidates and keep a
// hypothesis register (findings). An unchanged finding keeps its evidence hash,
// so it's never re-interpreted. A finding that stops qualifying is closed with
// a conclusion, not deleted. One small AI call (Sonnet tier, within the daily
// budget) interprets only new or changed findings.
//
// Candidates:
//   plateau             same plan session, three workouts over three weeks, no gain
//   skipped             a planned exercise missed in 3 of its last 4 workouts
//   aerobic-efficiency  HR at the same pace, last 8 weeks vs the 8 before
//   strength-retention  strength vs weight while weight is falling
//   outcomes            whether accepted changes achieved what they set out to

import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod";
import { query } from "../db.js";
import { getLiftingPlan, muscleVolumeVsPlan } from "../lifting/analysis.js";
import { muscleOf } from "../lifting/muscles.js";
import { exerciseHistoryIn, plateausIn, workoutsSince } from "../lifting/session-detail.js";
import { crossInsights } from "../insights/cross.js";
import { activeMemory, exerciseHolds, holdFor, memoryPrompt } from "../memory/store.js";
import { runAi } from "../ai/runs.js";

const INTERPRET_MODEL = "claude-sonnet-5-5";
const DAY = 86_400_000;
const hash = (v) => crypto.createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);
const r1 = (v) => Math.round(v * 10) / 10;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);

export async function runDiscovery(today, { interpret = true } = {}) {
  const plan = await getLiftingPlan();
  const candidates = [
    ...(plan?.sessions ? await liftingCandidates(plan, today) : []),
    ...(await aerobicCandidate(today)),
    ...(await strengthCandidate(today)),
    ...(await outcomesCandidate()),
  ];
  const { added, changed, closed } = await saveFindings(candidates, today);
  const note = `${candidates.length} findings (${added} new, ${changed} changed, ${closed} closed)`;
  if (!interpret) return note;
  return `${note}; ${await interpretFindings()}`;
}

async function liftingCandidates(plan, today) {
  const workouts = await workoutsSince(120, plan);
  const out = [];
  const holds = await exerciseHolds();
  const isHeld = (name) => !!holdFor(holds, name);
  const skipped = new Set();
  for (const f of skippedIn(workouts, today, isHeld)) {
    skipped.add(`${f.session}:${f.exercise}`);
    out.push({
      key: `skipped:${f.session}:${f.exercise}`, kind: "plan_divergence", title: `${f.exercise} skipped in ${f.missed_on.length} of the last 4 ${f.session} workouts`,
      evidence: f, sample_size: 4,
      uncertainty: "JEFIT may not have logged it, or it was swapped for something similar.",
      proposed_action: "Decide whether it stays in the plan, moves to another day, or is replaced.",
    });
  }
  // Muscles persistently short of the plan's weekly sets: under 70% of plan in at
  // least 3 of the last 4 complete weeks. Names the planned exercises behind it.
  // Held exercises leave the planned figure (actual volume still counts) and are
  // named as held, not suggested back.
  for (const v of muscleVolumeVsPlan(plan, workouts, today, 4, isHeld)) {
    if (v.weeks_short < 3) continue;
    const held = v.held, free = v.not_done;
    out.push({
      key: `volume:${v.muscle}`, kind: "volume_divergence",
      title: `${v.muscle}: ${v.pct_of_plan}% of the plan's weekly sets over the last 4 weeks`,
      evidence: { muscle: v.muscle, planned_per_week: v.planned_per_week, weeks: v.weeks, exercises_missing: v.not_done, held: v.held }, sample_size: 4,
      uncertainty: ["Direct working sets only (secondary work not counted); an exercise JEFIT names differently may be missed.",
        unconfirmedFor(plan, v.muscle) ? `The planned figure includes ${unconfirmedFor(plan, v.muscle)} prescription${unconfirmedFor(plan, v.muscle) === 1 ? "" : "s"} not yet confirmed.` : ""].filter(Boolean).join(" "),
      proposed_action: [
        free.length ? `Mostly from ${free.map((x) => `${x.exercise} (${x.session}, done ${x.done_in_weeks} of 4 weeks)`).join(", ")}: put it back, or move those sets to a session that happens.` : "",
        held.length ? `${held.map((x) => x.exercise).join(", ")} ${held.length === 1 ? "is" : "are"} held by a constraint (${holdFor(holds, held[0].exercise).text}); replace ${held.length === 1 ? "it" : "them"} with something that doesn't conflict, or accept the gap.` : "",
        !v.not_done.length ? "Add sets for this muscle, or lower the plan's target if the current amount is deliberate." : "",
      ].filter(Boolean).join(" "),
    });
  }
  // Plateaus, except for exercises mostly skipped (not done enough to judge) and
  // plan names that share one JEFIT history (reported once).
  const seen = new Set();
  const names = [...new Set(plan.sessions.flatMap((ps) => ps.parts.flatMap((p) => p.exercises.map((e) => e.name))))];
  for (const name of names) {
    const history = exerciseHistoryIn(workouts, plan, name);
    for (const p of plateausIn(history, { today })) {
      if (skipped.has(`${p.session}:${name}`) || isHeld(name)) continue;
      const recent = history.filter((h) => h.session === p.session).slice(0, 4).map((h) => ({ date: h.date, sets: h.sets }));
      const same = `${p.session}:${JSON.stringify(recent)}`;
      if (seen.has(same)) continue;
      seen.add(same);
      out.push({
        key: `plateau:${p.session}:${name}`, kind: "plateau", title: `${name} (${p.session}): no gain over the last three workouts`,
        evidence: { session: p.session, exercise: name, best_before: p.best_before, recent }, sample_size: recent.length,
        uncertainty: "Three workouts over three weeks is a candidate threshold, not a rule; rest, order and sleep vary between workouts.",
        proposed_action: "Look at rest times and exercise order first; a small load or rep-range change only if it continues. Holding steady can be deliberate.",
      });
    }
  }
  return out;
}

const unconfirmedFor = (plan, muscle) => plan.sessions.flatMap((ps) => ps.parts.flatMap((p) => p.exercises)).filter((e) => e.derived && muscleOf(e.name) === muscle).length;

// Planned exercises missed in 3 of the last 4 workouts of their session (pure).
// Counted per workout, not per dated part: a workout split over two days is one
// workout with one frozen check. A held exercise is intentionally suspended, not missed.
export function skippedIn(workouts, today, isHeld = () => false) {
  const recent = workouts.filter((w) => w.parts.at(-1).date >= addDays(today, -60) && w.parts.at(-1).plan_check?.plan_session)
    .map((w) => ({ check: w.parts.at(-1).plan_check, date: w.parts.map((p) => p.date).join("+"), last: w.parts.at(-1).date }))
    .sort((a, b) => b.last.localeCompare(a.last));
  const found = [];
  for (const [session, rows] of Map.groupBy(recent, (r) => r.check.plan_session)) {
    const last4 = rows.slice(0, 4);
    if (last4.length < 4) continue;
    const counts = new Map();
    for (const r of last4) for (const m of r.check.missing ?? []) {
      if (!isHeld(m.exercise)) counts.set(m.exercise, [...(counts.get(m.exercise) ?? []), r.date]);
    }
    for (const [exercise, dates] of counts) {
      if (dates.length >= 3) found.push({ session, exercise, missed_on: dates, workouts: last4.map((r) => r.date) });
    }
  }
  return found;
}

async function aerobicCandidate(today) {
  const runs = await query(`select date::text, avg_hr, distance_km, duration_s from activities where is_run and date >= $1::date - 112 and avg_hr is not null and distance_km > 0.5`, [today]);
  const result = aerobicEfficiency(runs, today);
  if (!result?.clear) return [];
  return [{
    key: "aerobic-efficiency", kind: "aerobic_efficiency",
    title: `HR at the same pace ${result.diff < 0 ? "lower" : "higher"} than 8 weeks before (${result.diff > 0 ? "+" : ""}${result.diff} bpm)`,
    evidence: result, sample_size: result.recent_n + result.before_n,
    uncertainty: `±${result.margin} bpm (2 standard errors). Weather, terrain and gym load the same day aren't controlled.`,
    proposed_action: result.diff < 0 ? "Keep the easy running as it is." : "Check heat, sleep and same-day lifting before reading it as lost fitness.",
  }];
}

// HR at the same pace (straight-line fit of HR on pace across all runs), last 8
// weeks vs the 8 before. `clear` only when the difference is beyond its margin.
export function aerobicEfficiency(runs, today) {
  const t = Date.parse(today);
  const rows = runs.map((r) => ({ recent: t - Date.parse(r.date) < 56 * DAY, hr: Number(r.avg_hr), pace: r.duration_s / 60 / r.distance_km }));
  const recent = rows.filter((r) => r.recent), before = rows.filter((r) => !r.recent);
  if (recent.length < 5 || before.length < 5) return null;
  const mean = (xs) => xs.reduce((a, x) => a + x, 0) / xs.length;
  const mp = mean(rows.map((r) => r.pace)), mh = mean(rows.map((r) => r.hr));
  const slope = rows.reduce((a, r) => a + (r.pace - mp) * (r.hr - mh), 0) / (rows.reduce((a, r) => a + (r.pace - mp) ** 2, 0) || 1);
  const res = (r) => r.hr - (mh + slope * (r.pace - mp));
  const st = (xs) => { const m = mean(xs); return { m, se: Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1) / xs.length) }; };
  const a = st(recent.map(res)), b = st(before.map(res));
  const diff = r1(a.m - b.m), margin = r1(2 * Math.sqrt(a.se ** 2 + b.se ** 2));
  return { diff, margin, recent_n: recent.length, before_n: before.length, clear: Math.abs(diff) > margin };
}

async function strengthCandidate(today) {
  const s = (await crossInsights(today)).strength;
  if (!s.enough || s.weight_change_kg > -1) return [];
  return [{
    key: "strength-retention", kind: "strength_retention", title: `Weight ${s.weight_change_kg} kg: ${s.up} lifts up, ${s.flat} level, ${s.down} down`,
    evidence: { weight: s.weight, up: s.up, flat: s.flat, down: s.down, exercises: s.exercises }, sample_size: s.exercises_compared,
    uncertainty: s.caveats.join("; "), proposed_action: s.down > s.up ? "Strength is slipping while weight falls: worth easing the deficit or protecting the main lifts." : "Strength is holding while weight falls.",
  }];
}

async function outcomesCandidate() {
  const rows = await query(`select outcome, count(*)::int as n from coach_actions where outcome is not null and updated_at >= now() - interval '90 days' group by outcome`);
  const total = rows.reduce((a, r) => a + r.n, 0);
  if (total < 3) return [];
  const by = Object.fromEntries(rows.map((r) => [r.outcome, r.n]));
  return [{
    // Outcome words since v1.2 (src/actions/detect.js loadChangeOutcome). Not
    // attempted and deferred are not failures, so they're counted apart.
    key: "outcomes", kind: "recommendation_outcome",
    title: `Changes in the last 90 days: ${by.successful ?? 0} worked, ${by.unsuccessful ?? 0} didn't, ${by.inconclusive ?? 0} unclear, ${by.not_attempted ?? 0} not tried${by.deferred ? `, ${by.deferred} deferred` : ""}`,
    evidence: by, sample_size: total, uncertainty: "Each outcome is judged on the next two attempts at the new load only.",
    proposed_action: (by.unsuccessful ?? 0) > (by.successful ?? 0) ? "Load steps may be too big; consider smaller steps." : null,
  }];
}

async function saveFindings(candidates, today) {
  let added = 0, changed = 0;
  for (const c of candidates) {
    const h = hash(c.evidence);
    const [old] = await query(`select id, evidence_hash, status from findings where key = $1`, [c.key]);
    if (old?.evidence_hash === h && old.status !== "closed") continue; // unchanged: nothing to do, nothing to re-interpret
    if (!old) added++; else changed++;
    await query(
      `insert into findings (key, kind, title, evidence, evidence_hash, sample_size, uncertainty, proposed_action, next_review)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (key) do update set title = excluded.title, evidence = excluded.evidence, evidence_hash = excluded.evidence_hash,
         sample_size = excluded.sample_size, uncertainty = excluded.uncertainty, proposed_action = excluded.proposed_action,
         next_review = excluded.next_review, updated_at = now(),
         status = case when findings.status in ('open', 'closed') then 'open' else findings.status end`,
      [c.key, c.kind, c.title, JSON.stringify(c.evidence), h, c.sample_size ?? null, c.uncertainty ?? null, c.proposed_action ?? null, addDays(today, 7)]);
  }
  const keys = candidates.map((c) => c.key);
  const closed = await query(
    `update findings set status = 'closed', conclusion = $2, updated_at = now() where status = 'open' and not (key = any($1)) returning id`,
    [keys, `No longer seen in the data on ${today}.`]);
  return { added, changed, closed: closed.length };
}

const Interpretation = z.object({
  items: z.array(z.object({ id: z.number().int(), interpretation: z.string().describe("2–3 plain sentences: what it may mean, one other explanation, what would settle it") })),
});

async function interpretFindings() {
  const pending = await query(`select id, kind, title, evidence, sample_size, uncertainty, proposed_action, evidence_hash from findings
    where status = 'open' and interpreted_hash is distinct from evidence_hash order by id limit 8`);
  if (!pending.length) return "no new findings to interpret";
  const memory = memoryPrompt(await activeMemory());
  const response = await runAi("discovery", { event_key: `discovery:${hash(pending.map((p) => p.evidence_hash))}`, discretionary: true }, () =>
    new Anthropic().messages.parse({
      model: INTERPRET_MODEL,
      max_tokens: 3000,
      output_config: { format: zodOutputFormat(Interpretation) },
      system: [
        { type: "text", text: "You interpret findings from Daniel's own training data for his fitness dashboard. Each finding was found by code, with its evidence and sample size. In plain Australian English, say what it may mean, give one other explanation, and say what would settle it. These are personal correlations: never claim a cause, never diagnose, and don't propose plan changes beyond the finding's proposed_action. Facts come only from the JSON." },
        { type: "text", text: memory },
      ],
      messages: [{ role: "user", content: "```json\n" + JSON.stringify(pending.map(({ evidence_hash, ...p }) => p)) + "\n```" }],
    }));
  const out = response.parsed_output;
  if (!out) throw new Error(`No interpretation returned (stop_reason ${response.stop_reason})`);
  let n = 0;
  for (const p of pending) {
    const item = out.items.find((i) => i.id === p.id);
    if (!item) continue;
    await query(`update findings set interpretation = $2, interpreted_hash = $3 where id = $1`, [p.id, item.interpretation.trim(), p.evidence_hash]);
    n++;
  }
  return `interpreted ${n}`;
}

export const openFindings = () => query(`select id, key, kind, title, evidence, sample_size, uncertainty, proposed_action, status, next_review::text,
  conclusion, interpretation, updated_at from findings where status in ('open', 'supported') order by updated_at desc limit 20`);

// Daniel's verdict on a finding: useful (supported) or not (disproven). History is kept.
export async function judgeFinding(id, status, note) {
  if (!["supported", "disproven", "inconclusive"].includes(status)) throw new Error("Status must be supported, disproven or inconclusive");
  const [row] = await query(`update findings set status = $2, conclusion = coalesce($3, conclusion), updated_at = now() where id = $1 returning id, status`, [id, status, note ?? null]);
  if (!row) throw new Error("No such finding");
  return row;
}
