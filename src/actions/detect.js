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
import { recentLifting } from "../lifting/analysis.js";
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
      const current = plan.sessions.find((ps) => ps.name === s.plan_session)?.parts.flatMap((p) => p.exercises).find((pe) => pe.name === e.exercise)?.load_kg;
      // Only if the plan said this load at the time: a load raised since hasn't been tried yet (it's being watched instead).
      if (current == null || current === e.next.used_kg || current !== e.prescribed.load_kg) continue;
      const key = `clarify:${s.plan_session}:${e.exercise}@${plan.updated_at}`;
      keys.push(key);
      n += !!(await propose({
        key, type: "clarification", priority: 1, source: "rules-engine", status: "awaiting", plan_version: plan.updated_at,
        title: `${e.exercise}: keep ${current} kg, or change the plan to ${e.next.used_kg} kg?`,
        detail: e.next.clarify + (holdFor(holds, e.exercise) ? ` Note the constraint: ${holdFor(holds, e.exercise).text}` : ""),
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

// Outcome of a load change, from the frozen checks of the workouts since. Two
// workouts decide it; by the review date with fewer it's inconclusive.
export function loadChangeOutcome(checks, { today, review_on }) {
  const good = ["on_plan", "progress_ready"];
  if (checks.length >= 2) {
    const ok = checks.slice(0, 2).filter((c) => good.includes(c.status)).length;
    if (ok === 2) return { outcome: "achieved", note: `Both workouts since were within the range (${checks.slice(0, 2).map((c) => c.done).join("; ")}).` };
    if (ok === 0) return { outcome: "not_achieved", note: `Neither workout since reached the range (${checks.slice(0, 2).map((c) => c.done).join("; ")}). Consider going back a step.` };
    return { outcome: "inconclusive", note: `One of the two workouts since was within the range (${checks.slice(0, 2).map((c) => c.done).join("; ")}).` };
  }
  if (today >= review_on) return { outcome: "inconclusive", note: `Only ${checks.length} comparable workout${checks.length === 1 ? "" : "s"} by the review date.` };
  return null;
}

async function evaluateOutcomes(today) {
  let n = 0;
  for (const a of await monitoringActions()) {
    const { session, exercise } = a.evidence ?? {};
    if (!session || !exercise) continue;
    const since = a.type === "progression" ? a.evidence.from : String(a.decided_at?.toISOString?.() ?? a.decided_at).slice(0, 10);
    const rows = await query(
      `select distinct on (plan_check->>'date') plan_check from gym_sessions
       where plan_check is not null and plan_check->>'plan_session' = $1 and date > $2 order by plan_check->>'date'`, [session, since]);
    const checks = rows.map((r) => r.plan_check.exercises?.find((e) => e.exercise === exercise)).filter((e) => e && e.status !== "missed");
    const result = loadChangeOutcome(checks, { today, review_on: a.review_on });
    if (!result) continue;
    await recordOutcome(a, { ...result, evidence: { session, exercise, workouts: checks.map((c) => c.done) } });
    n++;
  }
  return n;
}
