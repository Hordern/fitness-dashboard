// Stage 5 analytics: body composition, cross-source insights, plateaus. Pure functions.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { bodyComposition } = await import("../src/insights/body.js");
const { strengthVsWeight, legsBeforeRunning } = await import("../src/insights/cross.js");
const { plateau } = await import("../src/lifting/session-detail.js");

const DAY = 86_400_000, now = Date.parse("2026-12-02T12:00:00Z");
const ago = (d) => new Date(now - d * DAY).toISOString();

test("body composition: noisy readings with no real trend say 'no clear change'", () => {
  const ws = Array.from({ length: 30 }, (_, i) => ({ measured_at: ago(i), weight_kg: 83, fat_ratio: 7 + (i % 2 ? 0.4 : -0.4), muscle_kg: 75 }));
  const b = bodyComposition(ws, now);
  assert.equal(b.fat_30d.verdict, "no clear change");
  assert.equal(b.weight_7d.avg, 83);
  assert.equal(b.weight_7d.change, 0);
});

test("body composition: a steady fall beyond the noise is called falling", () => {
  const ws = Array.from({ length: 30 }, (_, i) => ({ measured_at: ago(i), weight_kg: 83, fat_ratio: 7 + i * 0.05, muscle_kg: null }));
  const b = bodyComposition(ws, now);
  assert.equal(b.fat_30d.verdict, "falling");
  assert.equal(b.muscle_90d.enough, false); // no muscle readings: says so, no zeros
});

const sess = (d, name, sets) => ({ date: ago(d).slice(0, 10), exercises: [{ name, sets: sets.map(([w, r]) => ({ type: "default", weight_kg: w, reps: r })) }] });

test("strength vs weight: too few exercises in both periods gives no finding", () => {
  const r = strengthVsWeight([sess(10, "Bench", [[60, 8]]), sess(60, "Bench", [[60, 8]])], [{ measured_at: ago(10), weight_kg: 82 }, { measured_at: ago(60), weight_kg: 84 }], "2026-12-02");
  assert.equal(r.enough, false);
  assert.match(r.summary, /Not enough data/);
});

test("strength vs weight: compares the same exercises across the two periods", () => {
  const names = ["A", "B", "C", "D"];
  const sessions = names.flatMap((n) => [sess(10, n, [[100, 5]]), sess(60, n, [[100, 5]])]);
  sessions.push(sess(5, "A", [[110, 5]]), sess(70, "Only before", [[50, 5]]));
  const r = strengthVsWeight(sessions, [{ measured_at: ago(10), weight_kg: 82 }, { measured_at: ago(60), weight_kg: 84 }], "2026-12-02");
  assert.equal(r.enough, true);
  assert.equal(r.exercises_compared, 4);
  assert.deepEqual([r.up, r.flat, r.down], [1, 3, 0]);
  assert.equal(r.weight_change_kg, -2);
});

test("legs before running: groups too small give no finding; knee needs enough check-ins", () => {
  const runs = Array.from({ length: 12 }, (_, i) => ({ date: ago(i * 3).slice(0, 10), avg_hr: 145, distance_km: 5, duration_s: 2100 }));
  const r = legsBeforeRunning(runs, new Set([ago(0).slice(0, 10)]), [{ date: "2026-11-13", pain_during: 3 }]);
  assert.equal(r.enough, false);
  assert.match(r.knee, /Not enough check-ins/);
});

test("plateau: three workouts over three weeks with no gain is a candidate; any gain isn't", () => {
  const row = (date, top_kg, reps_at_top) => ({ date, top_kg, reps_at_top });
  const flat = [row("2026-12-01", 60, 8), row("2026-11-20", 60, 8), row("2026-11-10", 60, 7), row("2026-11-01", 60, 8)];
  assert.match(plateau(flat, "Legs A").text, /no gain/);
  const gained = [row("2026-12-01", 62.5, 6), ...flat.slice(1)];
  assert.equal(plateau(gained, "Legs A"), null);
  assert.equal(plateau(flat.slice(0, 3), "Legs A"), null); // nothing earlier to compare with
});

test("plateau: an exercise not done in the last three weeks isn't a plateau; nor are workouts months apart", () => {
  const row = (date, top_kg, reps_at_top) => ({ date, top_kg, reps_at_top });
  const flat = [row("2026-12-01", 60, 8), row("2026-11-20", 60, 8), row("2026-11-10", 60, 7), row("2026-11-01", 60, 8)];
  assert.equal(plateau(flat, "Legs A", { today: "2027-01-15" }), null);
  const spread = [row("2026-12-01", 60, 8), row("2026-10-01", 60, 8), row("2026-08-01", 60, 7), row("2026-07-01", 60, 8)];
  assert.equal(plateau(spread, "Legs A", { today: "2026-12-02" }), null);
  assert.ok(plateau(flat, "Legs A", { today: "2026-12-02" }));
});

// Feedback v1.3: interpretation and today's summary.
const { bodyInterpretation } = await import("../src/insights/body.js");
const { todaySummary } = await import("../src/insights/today.js");

test("+0.8 kg with no clear body-fat change: never claims fat gain, and 'no clear change' isn't proof of none", () => {
  const r = bodyInterpretation({ weight_7d: { avg: 82.3, n: 7, prev_avg: 81.5, prev_n: 8, change: 0.8 },
    fat_30d: { enough: true, verdict: "no clear change", change: 0.3, margin: 0.9, n: 20 }, muscle_90d: { enough: true, verdict: "no clear change", n: 60 } });
  assert.match(r.finding, /82\.3 kg 7-day average, \+0\.8 kg vs the 7 days before \(7 and 8 days weighed\)/);
  assert.equal(r.conclusion, "Weight up 0.8 kg on the week; this alone doesn't show fat gain.");
  assert.match(r.composition, /not proof of none/);
  assert.doesNotMatch(Object.values(r).join(" "), /you (have )?gained fat|fat gain of|no fat (gain|change)/i);
  assert.equal(r.confidence, "low");
});

test("body interpretation with missing data says so", () => {
  assert.match(bodyInterpretation({ weight_7d: { avg: null, n: 0 } }).finding, /No weigh-ins/);
  assert.match(bodyInterpretation({ weight_7d: { avg: 82, n: 3, change: null, prev_n: 0 }, fat_30d: { enough: false } }).composition, /not enough readings/);
});

test("today's summary: stale sync, holds and unconfirmed constraints are surfaced; works without AI", () => {
  const now = Date.parse("2026-12-02T08:00:00Z");
  const s = todaySummary({
    insights: { date: "2026-12-02", readiness: { score: 89, level: "HIGH", limiter: { label: "Sleep", pct: 64 }, verdict: { tone: "good" } }, load: { ratio: 0.46, verdict: { text: "Lighter than your 4-week average" } } },
    actions: { clarifications: [1, 2], decisions: [3] },
    memory: [{ kind: "constraint", confirmed_at: null }],
    holds: [{ exercise: "leg extension" }],
    syncs: [{ source: "withings", last_ok: "2026-11-29T00:00:00Z" }, { source: "garmin", last_ok: "2026-12-02T04:00:00Z" }],
    now,
  });
  const text = s.lines.map((l) => l.text).join(" | ");
  assert.match(text, /Readiness 89 \(high\)\. Sleep is the weakest factor \(64%\)/);
  assert.match(text, /Leg extension is suspended/);
  assert.match(text, /1 constraint is suggested but not confirmed/);
  assert.match(text, /3 decisions waiting/);
  assert.match(text, /Withings hasn't synced since 29 Nov/);
  assert.doesNotMatch(text, /Garmin hasn't/);
});
