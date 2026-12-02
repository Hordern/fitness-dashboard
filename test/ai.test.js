// AI cost estimate (src/ai/runs.js): pure pricing, no database.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { costOf, skippable, Skipped } = await import("../src/ai/runs.js");

test("cost uses the model's input, output and cache rates", () => {
  // 10k in, 2k out, 50k cache read, 4k cache write on Opus 5.5: 0.04 + 0.04 + 0.01 + 0.02
  const c = costOf("claude-opus-5-5", { input_tokens: 10_000, output_tokens: 2_000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 4_000 });
  assert.equal(Math.round(c * 1e6) / 1e6, 0.11);
});

test("an unknown model has no cost rather than a guessed one", () => {
  assert.equal(costOf("some-other-model", { input_tokens: 1000 }), null);
});

test("a skipped call is reported as a skip, other errors still fail", async () => {
  assert.equal(await skippable(async () => { throw new Skipped("daily AI budget reached"); }), "skipped: daily AI budget reached");
  await assert.rejects(skippable(async () => { throw new Error("boom"); }), /boom/);
});
