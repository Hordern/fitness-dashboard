// Discovery and experiments (src/discovery/): pure comparisons, no database.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { compareMeasure } = await import("../src/discovery/experiments.js");
const { aerobicEfficiency } = await import("../src/discovery/findings.js");

test("experiment measure: too little data in either period gives no verdict", () => {
  assert.equal(compareMeasure([40, 41, 42], [45, 46, 47, 48, 49, 50, 51]).enough, false);
});

test("experiment measure: overlapping noise is 'no clear change'; a real shift isn't", () => {
  const base = [40, 44, 38, 46, 41, 43, 39, 45], same = [42, 39, 45, 40, 44, 41, 43, 38];
  assert.equal(compareMeasure(base, same).verdict, "no clear change");
  const higher = base.map((v) => v + 15);
  assert.equal(compareMeasure(base, higher).verdict, "higher");
});

const DAY = 86_400_000, today = "2026-12-02";
const run = (daysAgo, hr, pace) => ({ date: new Date(Date.parse(today) - daysAgo * DAY).toISOString().slice(0, 10), avg_hr: hr, distance_km: 5, duration_s: pace * 5 * 60 });

test("aerobic efficiency: needs five runs in each period", () => {
  assert.equal(aerobicEfficiency([run(3, 140, 7), run(70, 145, 7)], today), null);
});

test("aerobic efficiency: lower HR at the same paces recently is a clear finding", () => {
  const paces = [6.8, 7, 7.2, 7.4, 7.1, 6.9];
  const runs = [...paces.map((p, i) => run(5 + i * 7, 135 + (p - 7) * -10 + (i % 2), p)), ...paces.map((p, i) => run(60 + i * 7, 147 + (p - 7) * -10 + (i % 2), p))];
  const r = aerobicEfficiency(runs, today);
  assert.equal(r.clear, true);
  assert.ok(r.diff < 0);
});
