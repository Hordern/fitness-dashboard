// Shared memory (src/memory/store.js): the prompt section every coach reads.
process.env.DATABASE_URL ??= "postgres://test@localhost/none"; // db.js needs one set; nothing connects

import { test } from "node:test";
import assert from "node:assert/strict";
const { memoryPrompt, addMemory } = await import("../src/memory/store.js");

test("an empty memory says so rather than leaving the section out", () => {
  assert.match(memoryPrompt([]), /Nothing recorded yet/);
});

test("confirmed entries read plainly; a coach's suggestion is marked unconfirmed", () => {
  const p = memoryPrompt([
    { kind: "goal", applies_to: "all", text: "Get back to 5 runs a week", confirmed_at: "2026-12-02" },
    { kind: "observation", applies_to: "running", text: "Knee is sore the day after leg press", confirmed_at: null },
  ]);
  assert.match(p, /^- goal \(all\): Get back to 5 runs a week$/m);
  assert.match(p, /- observation \(running\): Knee is sore the day after leg press \[suggested by a coach, not confirmed by Daniel\]/);
});

test("a review date that has passed is flagged as due", () => {
  const p = memoryPrompt([{ kind: "constraint", applies_to: "running", text: "Running paused", confirmed_at: "x", review_on: "2026-01-01" }]);
  assert.match(p, /\[review was due 2026-01-01\]/);
});

test("bad entries are refused before touching the database", async () => {
  await assert.rejects(addMemory({ kind: "wish", text: "x" }, { source: "t" }), /Kind must be one of/);
  await assert.rejects(addMemory({ kind: "goal", text: "  " }, { source: "t" }), /Text is required/);
  await assert.rejects(addMemory({ kind: "goal", text: "x", applies_to: "swimming" }, { source: "t" }), /Area must be one of/);
});

const { holdFor } = await import("../src/memory/store.js");

test("a constraint holds the plan exercises its fragment names, and nothing else", () => {
  const holds = [{ id: 7, text: "Leg extension only once the knee is pain-free", exercise: "leg extension" }];
  assert.equal(holdFor(holds, "Leg extension, knee permitting").id, 7);
  assert.equal(holdFor(holds, "Leg extension").id, 7);
  assert.equal(holdFor(holds, "Leg press"), null);
});

test("only a constraint can hold an exercise; dates must be real dates", async () => {
  await assert.rejects(addMemory({ kind: "goal", text: "x", exercise: "leg press" }, { source: "t" }), /Only a constraint/);
  await assert.rejects(addMemory({ kind: "observation", text: "x", event_date: "8 Nov" }, { source: "t" }), /event_date must be YYYY-MM-DD/);
});

test("the prompt keeps when it happened apart from when it was reported", () => {
  const p = memoryPrompt([{ kind: "observation", applies_to: "running", text: "Pain during strides", confirmed_at: "x", event_date: "2026-11-08", observed_on: "2026-11-13" }]);
  assert.match(p, /happened 2026-11-08; reported 2026-11-13/);
});
