// Action centre outcome rule (src/actions/detect.js): pure, no database.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { loadChangeOutcome } = await import("../src/actions/detect.js");
const { CHOICES } = await import("../src/actions/store.js");

const c = (status, done = "65×10, 65×9, 65×9") => ({ status, done });
const when = { today: "2026-12-10", review_on: "2026-12-23" };

test("two workouts in range since the change: achieved", () => {
  assert.equal(loadChangeOutcome([c("on_plan"), c("progress_ready")], when).outcome, "achieved");
});

test("neither workout in range: not achieved, and says so", () => {
  const r = loadChangeOutcome([c("below_range"), c("under_load")], when);
  assert.equal(r.outcome, "not_achieved");
  assert.match(r.note, /going back a step/);
});

test("one of two: inconclusive rather than a verdict", () => {
  assert.equal(loadChangeOutcome([c("on_plan"), c("below_range")], when).outcome, "inconclusive");
});

test("too few workouts before the review date: wait; at the review date: inconclusive", () => {
  assert.equal(loadChangeOutcome([c("on_plan")], when), null);
  assert.equal(loadChangeOutcome([c("on_plan")], { ...when, today: "2026-12-23" }).outcome, "inconclusive");
  assert.equal(loadChangeOutcome([], { ...when, today: "2026-12-24" }).outcome, "inconclusive");
});

test("only clarifications and memory suggestions can be approved; nothing else can change anything", () => {
  const approvable = Object.entries(CHOICES).filter(([, cs]) => cs.includes("approve")).map(([t]) => t).sort();
  assert.deepEqual(approvable, ["clarification", "observation"]);
});
