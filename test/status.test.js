// Running block state (src/plan/status.js blockState): pure, no database.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { blockState } = await import("../src/plan/status.js");

const block = { name: "Base block 1", start: "2026-10-24", end: "2026-11-13" };
const week = (start, end, planned, done) => ({ label: start, start, end, planned, done });
const weeks = [week("2026-10-24", "2026-10-30", 3, 1), week("2026-10-31", "2026-11-06", 3, 1), week("2026-11-07", "2026-11-13", 3, 1)];

test("a block past its end date has ended and asks for a new plan", () => {
  const s = blockState(block, weeks, "2026-12-02");
  assert.equal(s.state, "ended");
  assert.equal(s.new_plan_due, true);
});

test("two stalled weeks in a row means a new plan is due", () => {
  assert.equal(blockState(block, weeks.slice(0, 2), "2026-11-08").state, "stalled");
});

test("a paused block is not ended, stalled or overdue, and asks for nothing", () => {
  const s = blockState({ ...block, paused_at: "2026-11-25", pause_reason: "knee", pause_review: "2026-12-09" }, weeks, "2026-12-02");
  assert.equal(s.state, "paused");
  assert.equal(s.new_plan_due, false);
  assert.equal(s.review_due, false);
  assert.match(s.reason, /knee/);
});

test("a pause past its review date asks for a review, but doesn't resume itself", () => {
  const s = blockState({ ...block, paused_at: "2026-11-25", pause_reason: "knee", pause_review: "2026-12-01" }, weeks, "2026-12-02");
  assert.equal(s.state, "paused");
  assert.equal(s.review_due, true);
});

test("a pause dated in the future doesn't apply yet", () => {
  assert.equal(blockState({ ...block, paused_at: "2026-12-10", pause_reason: "trip" }, weeks, "2026-12-02").state, "ended");
});
