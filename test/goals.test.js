// Feedback v1.4 R14-06 / QA-06: measurable goal lifecycle and memory
// edit-before-confirm. The database is a small fake (pool.query replaced) that
// understands only the statements these functions issue.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
const { pool } = await import("../src/db.js");
const { updateGoal, closeGoal, editAndConfirm } = await import("../src/memory/store.js");
const { goalProgress, GOAL_AREAS } = await import("../src/insights/goals.js");

let rows, nextId;
beforeEach(() => {
  nextId = 10;
  rows = [
    { id: 1, kind: "goal", text: "Lean out to 80 kg", applies_to: "all", confirmed_at: "2026-12-01", retired_at: null },
    { id: 2, kind: "constraint", text: "Leg extension only once the knee is pain-free", applies_to: "lifting", exercise: "leg extension", confirmed_at: null, retired_at: null },
    { id: 3, kind: "observation", text: "Knee fine on leg press", applies_to: "lifting", confirmed_at: "2026-11-30", retired_at: null },
  ];
});
const active = () => rows.filter((r) => !r.retired_at);
pool.query = async (sql, p = []) => {
  const one = (r) => ({ rows: r ? [r] : [] });
  if (/^update coach_memory set target/.test(sql)) { const r = active().find((x) => x.id === p[0] && x.kind === "goal"); if (r) Object.assign(r, { target: p[1], baseline: p[2], success_criteria: p[3], measure: p[4], review_on: p[5] }); return one(r); }
  if (/^select .* from coach_memory where id = \$1 and kind = 'goal'/s.test(sql)) return one(active().find((x) => x.id === p[0] && x.kind === "goal"));
  if (/^select .* from coach_memory where id = \$1 and retired_at is null/s.test(sql)) return one(active().find((x) => x.id === p[0]));
  if (/^select id from coach_memory where retired_at is null and id <> \$1/.test(sql)) return one(active().find((x) => x.id !== p[0] && x.text.toLowerCase() === p[1].toLowerCase()));
  if (/where retired_at is null and lower\(text\) = lower\(\$1\)/.test(sql)) return one(active().find((x) => x.text.toLowerCase() === p[0].toLowerCase()));
  if (/^\s*insert into coach_memory/.test(sql)) { const r = { id: nextId++, kind: p[0], text: p[1], applies_to: p[2], review_on: p[3], source: p[4], confirmed_at: p[5] ? "now" : null, event_date: p[6], exercise: p[8], retired_at: null }; rows.push(r); return one(r); }
  if (/^update coach_memory set retired_at = now\(\), superseded_by = \$2/.test(sql)) { const r = rows.find((x) => x.id === p[0] && (!/retired_at is null/.test(sql.split("where")[1]) || !x.retired_at)); if (r) Object.assign(r, { retired_at: "now", superseded_by: p[1] }); return one(r); }
  if (/^update coach_memory set confirmed_at/.test(sql)) { const r = active().find((x) => x.id === p[0]); if (r) r.confirmed_at ??= "now"; return one(r); }
  throw new Error(`unexpected SQL: ${sql}`);
};

test("progress is calculated from numbers only: baseline → target, either direction", () => {
  assert.equal(goalProgress("82.4", "80", 81.2), 50);   // losing weight: halfway
  assert.equal(goalProgress("2", "4", 3), 50);          // runs a week: halfway
  assert.equal(goalProgress("82", "80", 83), -50);      // moved away from the target
  assert.equal(goalProgress("about 82", "80", 81), null); // prose is never parsed
  assert.equal(goalProgress("80", "80", 80), null);
  assert.equal(goalProgress(null, "80", 81), null);
});

test("goal areas keep body composition, strength, running and recovery apart", () => {
  assert.equal(GOAL_AREAS.weight_7d, "Body composition");
  assert.equal(GOAL_AREAS.strength, "Strength");
  assert.equal(GOAL_AREAS.runs_per_week, "Running");
  assert.equal(GOAL_AREAS.readiness_7d, "Recovery");
});

test("set a measurable target, revise it; a numeric measure refuses a prose target", async () => {
  const g = await updateGoal(1, { measure: "weight_7d", target: "80", baseline: "82.4", review_on: "2027-03-01" });
  assert.deepEqual([g.measure, g.target, g.baseline, g.review_on], ["weight_7d", "80", "82.4", "2027-03-01"]);
  await assert.rejects(updateGoal(1, { measure: "weight_7d", target: "about 80 kg" }), /Target must be a number/);
  await assert.rejects(updateGoal(1, { measure: "nonsense" }), /Unknown measure/);
  const revised = await updateGoal(1, { measure: "weight_7d", target: "79.5", baseline: "82.4" });
  assert.equal(revised.target, "79.5");
  assert.equal((await updateGoal(1, { measure: "strength", target: "most key lifts up" })).target, "most key lifts up"); // non-numeric measure: prose allowed
});

test("close a goal with its outcome: retired, and a confirmed decision records how it ended", async () => {
  await updateGoal(1, { measure: "weight_7d", target: "80", baseline: "82.4" });
  await assert.rejects(closeGoal(1, { outcome: "meh" }), /Outcome must be one of/);
  const r = await closeGoal(1, { outcome: "achieved", note: "Held for 3 weeks" });
  const decision = rows.find((x) => x.id === r.decision);
  assert.equal(decision.kind, "decision");
  assert.ok(decision.confirmed_at);
  assert.equal(decision.text, "Goal closed (achieved): Lean out to 80 kg (target 80). Held for 3 weeks");
  assert.equal(rows.find((x) => x.id === 1).superseded_by, r.decision);
  await assert.rejects(closeGoal(1, { outcome: "achieved" }), /No such active goal/);
});

test("edit before confirm: the edited entry is confirmed, the suggestion kept and retired; unchanged just confirms", async () => {
  const edited = await editAndConfirm(2, { text: "Leg extension light only (≤30 kg) until knee review", exercise: "" });
  assert.ok(edited.confirmed_at);
  assert.equal(edited.exercise, null); // emptied: holds nothing
  const old = rows.find((x) => x.id === 2);
  assert.ok(old.retired_at);
  assert.equal(old.superseded_by, edited.id);
  const same = await editAndConfirm(3, { text: "Knee fine on leg press" });
  assert.equal(same.id, 3);
  assert.ok(rows.filter((x) => x.text === "Knee fine on leg press").length === 1);
});

test("edit that matches an existing entry confirms that one instead of duplicating", async () => {
  rows.push({ id: 4, kind: "observation", text: "Sleeps worse after late runs", applies_to: "all", confirmed_at: null, retired_at: null });
  const r = await editAndConfirm(4, { text: "knee fine on leg press" });
  assert.equal(r.id, 3);
  assert.equal(rows.find((x) => x.id === 4).superseded_by, 3);
});
