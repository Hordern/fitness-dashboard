// Action centre outcome rule (src/actions/detect.js): pure, no database.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { loadChangeOutcome } = await import("../src/actions/detect.js");
const { CHOICES } = await import("../src/actions/store.js");

const c = (status, done = "65×10, 65×9, 65×9") => ({ status, done });
const when = { today: "2026-12-10", review_on: "2026-12-23", target_kg: 65 };

test("two attempts at the new load, both in range: successful", () => {
  assert.equal(loadChangeOutcome([c("on_plan"), c("progress_ready")], when).outcome, "successful");
});

test("two attempts, neither in range: unsuccessful, with a review rather than a rollback", () => {
  const r = loadChangeOutcome([c("below_range"), c("below_range")], when);
  assert.equal(r.outcome, "unsuccessful");
  assert.doesNotMatch(r.note, /going back|step back|roll/i);
});

test("one of two attempts in range: inconclusive rather than a verdict", () => {
  assert.equal(loadChangeOutcome([c("on_plan"), c("below_range")], when).outcome, "inconclusive");
});

// The observed v1.2 case: incline row raised 85 → 90 kg, both sessions since at 85 kg.
test("raised to 90 kg but both workouts at 85 kg: not attempted, asks why, no rollback", () => {
  const r = loadChangeOutcome([c("under_load", "85×10, 85×11, 85×11, 85×10"), c("under_load", "85×12, 85×11, 85×10, 85×10")], { ...when, target_kg: 90 });
  assert.equal(r.outcome, "not_attempted");
  assert.deepEqual(r.adherence, { workouts: 2, attempted: 0 });
  assert.match(r.note, /Why/);
  assert.doesNotMatch(r.note, /going back|step back/i);
});

test("frozen checks with the heaviest set recorded use it; older ones are read from the sets", () => {
  assert.equal(loadChangeOutcome([{ status: "on_plan", top_kg: 90, done: "x" }, { status: "on_plan", top_kg: 90, done: "x" }], { ...when, target_kg: 90 }).outcome, "successful");
  assert.equal(loadChangeOutcome([c("on_plan", "88×12, 90×10"), c("on_plan", "90×11")], { ...when, target_kg: 90 }).outcome, "successful");
});

test("non-attempts don't count as attempts: one attempt and one not is still waiting", () => {
  assert.equal(loadChangeOutcome([c("on_plan", "90×10"), c("under_load", "85×12")], { ...when, target_kg: 90 }), null);
});

test("too few attempts before the review date: wait; at the review date: inconclusive", () => {
  assert.equal(loadChangeOutcome([c("on_plan")], when), null);
  assert.equal(loadChangeOutcome([c("on_plan")], { ...when, today: "2026-12-23" }).outcome, "inconclusive");
  assert.equal(loadChangeOutcome([], { ...when, today: "2026-12-24" }).outcome, "inconclusive");
});

test("a held exercise is deferred, not judged", () => {
  assert.equal(loadChangeOutcome([c("below_range"), c("below_range")], { ...when, held: "knee" }).outcome, "deferred");
});

test("only clarifications and memory suggestions can be approved; nothing else can change anything", () => {
  const approvable = Object.entries(CHOICES).filter(([, cs]) => cs.includes("approve")).map(([t]) => t).sort();
  assert.deepEqual(approvable, ["clarification", "observation"]);
});
