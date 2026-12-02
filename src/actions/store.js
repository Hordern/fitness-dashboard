// The action centre's record (coach_actions): everything waiting on Daniel or
// being watched after a change. Detectors (src/actions/detect.js) propose
// actions; Daniel decides here. Real plan changes still go through
// src/plan/store.js and its plan_changes log, linked by plan_change_id.
//
// Rules from the v2 spec:
//   - One action per finding and plan version: `key` is "<subject>@<version>".
//     A new version of the same subject supersedes the older open action.
//   - Approval applies once (the row is claimed with a conditional update) and
//     revalidates the plan version first, so a stale proposal can't apply.
//   - Reject and defer never change the plan. An action can close without one.
//   - An outcome review links to the decision it evaluates (parent_id).

import { query } from "../db.js";
import { updateLiftingExercise } from "../plan/store.js";
import { confirmMemory, retireMemory } from "../memory/store.js";

export const OPEN = ["proposed", "awaiting", "deferred", "implemented", "monitoring"];
const DECIDABLE = ["proposed", "awaiting", "deferred"];
const TZ = process.env.TZ ?? "Australia/Melbourne";
export const localToday = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
export const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);

const COLUMNS = `id, key, type, priority, title, detail, evidence, plan_version, current_value, proposed_value, status, decision,
  decided_by, decided_at, review_criteria, review_on::text, outcome, outcome_note, parent_id, plan_change_id, memory_id, source, created_at, updated_at`;

const subjectOf = (key) => key.split("@")[0];

// Proposes an action unless the same key already exists (whatever its state, so
// a rejected or dismissed finding doesn't come back until its version changes).
// Open actions on the same subject with an older version are superseded.
export async function propose(a) {
  const [row] = await query(
    `insert into coach_actions (key, type, priority, title, detail, evidence, plan_version, current_value, proposed_value, status,
       review_criteria, review_on, parent_id, plan_change_id, memory_id, source)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     on conflict (key) do nothing returning ${COLUMNS}`,
    [a.key, a.type, a.priority ?? 2, a.title, a.detail ?? null, json(a.evidence), a.plan_version ?? null, json(a.current_value),
      json(a.proposed_value), a.status ?? "proposed", a.review_criteria ?? null, a.review_on ?? null, a.parent_id ?? null,
      a.plan_change_id ?? null, a.memory_id ?? null, a.source],
  );
  if (row) {
    await query(
      `update coach_actions set status = 'superseded', updated_at = now()
       where split_part(key, '@', 1) = $1 and key <> $2 and status = any($3)`,
      [subjectOf(a.key), a.key, DECIDABLE],
    );
  }
  return row ?? null;
}
const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));

// Closes open, undecided actions whose finding no longer holds (e.g. the plan
// was changed elsewhere, the source synced again, the memory entry was handled).
export async function closeStale(prefix, keepKeys, note) {
  const rows = await query(
    `update coach_actions set status = 'closed', outcome_note = $3, updated_at = now()
     where key like $1 || '%' and not (key = any($2)) and status = any($4) returning id`,
    [prefix, keepKeys, note, DECIDABLE],
  );
  return rows.length;
}

// What the dashboard shows: open actions (deferred ones only once their review
// date arrives), and the last decisions and outcomes.
export async function actionCentre(today = localToday()) {
  const open = await query(
    `select ${COLUMNS} from coach_actions
     where status = any($1) and not (status = 'deferred' and review_on > $2)
     order by priority, created_at desc`,
    [OPEN, today],
  );
  const recent = await query(
    `select ${COLUMNS} from coach_actions where status in ('approved', 'rejected', 'closed', 'failed') and (decided_at is not null or outcome is not null)
     order by coalesce(decided_at, updated_at) desc limit 10`,
  );
  return {
    decisions: open.filter((a) => a.status !== "monitoring" && a.status !== "implemented" && a.type !== "clarification"),
    clarifications: open.filter((a) => a.type === "clarification" && DECIDABLE.includes(a.status)),
    monitoring: open.filter((a) => a.status === "monitoring" || a.status === "implemented"),
    recent,
  };
}

// The buttons each type offers, and what each does.
export const CHOICES = {
  clarification: ["approve", "reject", "defer"],    // change the plan to what was done / keep the plan / ask again later
  observation: ["approve", "reject"],               // confirm / drop the memory entry
  planning: ["defer", "close"],                     // the step itself is the planner or Resume
  investigation: ["close", "defer"],
  outcome_review: ["close"],
  progression: ["close"],
};

export async function decide(id, decision, { by, note = null }) {
  const [a] = await query(`select ${COLUMNS} from coach_actions where id = $1`, [id]);
  if (!a) throw new Error("No such action");
  if (!(CHOICES[a.type] ?? []).includes(decision)) throw new Error(`"${decision}" isn't an option for this action`);
  const decidable = a.type === "outcome_review" || a.type === "progression" ? [...DECIDABLE, "monitoring"] : DECIDABLE;
  // Claim it: only one decision can win, so an approval applies once.
  const [claimed] = await query(
    `update coach_actions set status = 'approved', decision = $2, decided_by = $3, decided_at = now(), updated_at = now()
     where id = $1 and status = any($4) returning id`,
    [id, decision, by, decidable],
  );
  if (!claimed) throw new Error(`Already ${a.status}`);
  try {
    const result = await apply(a, decision, { by, note });
    await query(
      `update coach_actions set status = $2, outcome_note = coalesce($3, outcome_note), plan_change_id = coalesce($4, plan_change_id),
         review_on = coalesce($5, review_on), review_criteria = coalesce($6, review_criteria), updated_at = now() where id = $1`,
      [id, result.status, result.note ?? note, result.change_id ?? null, result.review_on ?? null, result.review_criteria ?? null],
    );
    return { id, status: result.status };
  } catch (err) {
    // A stale proposal is superseded; anything else is recorded as failed. Neither changed the plan.
    const stale = /changed since/.test(err.message);
    await query(`update coach_actions set status = $2, outcome_note = $3, updated_at = now() where id = $1`, [id, stale ? "superseded" : "failed", err.message]);
    throw err;
  }
}

async function apply(a, decision, { by, note }) {
  if (decision === "defer") return { status: "deferred", review_on: addDays(localToday(), 7), note: note ?? "Deferred for a week" };
  if (decision === "reject") {
    if (a.type === "observation") await retireMemory(a.memory_id).catch(() => {});
    return { status: "rejected", note: note ?? (a.type === "clarification" ? "Kept the plan as it is" : "Dropped") };
  }
  if (decision === "close") return { status: "closed" };
  // approve
  if (a.type === "observation") {
    await confirmMemory(a.memory_id);
    return { status: "closed", note: "Confirmed" };
  }
  if (a.type === "clarification") {
    const { session, exercise } = a.evidence;
    const r = await updateLiftingExercise(session, exercise, { load_kg: a.proposed_value.load_kg }, {
      author: by, reason: `Action centre: ${a.title}`, expect_version: a.plan_version,
    });
    return {
      status: "monitoring", change_id: r.change_id, review_on: addDays(localToday(), 21),
      review_criteria: `${exercise} at ${a.proposed_value.load_kg} kg: every prescribed set within the rep range in the next two ${session} workouts`,
      note: `Plan changed to ${a.proposed_value.load_kg} kg`,
    };
  }
  throw new Error("Nothing to apply");
}

// Confirm several memory suggestions at once. Constraints that hold an exercise
// change what the rules engine does, so they're left to confirm one by one.
export async function confirmMemoryActions(ids, by) {
  const rows = await query(
    `select a.id, m.exercise from coach_actions a join coach_memory m on m.id = a.memory_id
     where a.id = any($1) and a.type = 'observation' and a.status = any($2)`, [ids, DECIDABLE]);
  const done = [], held = [];
  for (const r of rows) {
    if (r.exercise) { held.push(r.id); continue; }
    await decide(r.id, "approve", { by });
    done.push(r.id);
  }
  return { confirmed: done, held };
}

// Daniel handled a memory suggestion in the Shared memory panel: its action is done.
export const closeForMemory = (memoryId, note) =>
  query(`update coach_actions set status = 'closed', outcome_note = $2, updated_at = now() where memory_id = $1 and status = any($3)`, [memoryId, note, DECIDABLE]);

// Monitoring actions due for evaluation, and recording their outcome as an
// outcome review linked to the original decision.
export const monitoringActions = () => query(`select ${COLUMNS} from coach_actions where status = 'monitoring'`);

export async function recordOutcome(a, { outcome, note, evidence }) {
  await query(`update coach_actions set status = 'closed', outcome = $2, outcome_note = $3, updated_at = now() where id = $1`, [a.id, outcome, note]);
  return propose({
    key: `outcome:${a.id}@${outcome}`, type: "outcome_review", priority: 3, status: "proposed", parent_id: a.id, source: "rules-engine",
    title: `${outcomeWord[outcome]}: ${a.title}`, detail: note, evidence,
  });
}
const outcomeWord = { successful: "Worked", unsuccessful: "Didn't work", not_attempted: "Not tried yet", deferred: "On hold", inconclusive: "Not enough data" };
