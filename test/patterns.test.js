// Patterns & forecast (src/insights/patterns.js) on synthetic nights: a real
// weekday effect is found, noise alone finds nothing, an unusual night is
// flagged, and the forecast's typical miss is measured.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { recoveryPatterns } = await import("../src/insights/patterns.js");

// Deterministic noise in [-1, 1].
const noise = (i, k) => Math.sin(i * 12.9898 + k * 78.233) * 43758.5453 % 1;
function nights(n, tweak = () => ({})) {
  return Array.from({ length: n }, (_, i) => {
    const date = new Date(Date.UTC(2026, 6, 20) + i * 86_400_000).toISOString().slice(0, 10);
    return { date, hrv: Math.round(42 + 4 * noise(i, 1)), sleep_hr: Math.round(57 + 1.5 * noise(i, 2)), resp: 13, stress: Math.round(20 + 2 * noise(i, 3)),
      readiness: Math.round(75 + 8 * noise(i, 4)), sleep_h: 7 + 0.4 * noise(i, 5), gym_kg: i % 7 === 3 ? 0 : 12000 + 3000 * noise(i, 6), run_min: 0, ...tweak(date, i) };
  });
}
const sunday = (d) => new Date(d + "T00:00:00Z").getUTCDay() === 0;

test("a consistent Sunday HRV dip is reported, with its nights counted", () => {
  const r = recoveryPatterns(nights(140, (d, i) => (sunday(d) ? { hrv: Math.round(34 + 3 * noise(i, 1)) } : {})));
  const p = r.patterns.find((x) => x.id === "weekday-0-hrv");
  assert.ok(p, "Sunday pattern found");
  assert.ok(p.difference < -5);
  assert.equal(p.nights[0], 20);
  assert.match(p.text, /^Sunday mornings: HRV [\d.]+ ms lower/);
});

test("noise alone produces no patterns", () => {
  assert.deepEqual(recoveryPatterns(nights(140)).patterns, []);
});

test("a night with high sleeping HR and stress is flagged as unusual", () => {
  const days = nights(140, (d, i) => (i === 130 ? { sleep_hr: 80, stress: 70 } : {}));
  const u = recoveryPatterns(days).unusual;
  assert.deepEqual(u.map((x) => x.date), [days[130].date]);
  assert.equal(u[0].signals.length, 2);
});

test("forecasts report a measured typical miss and last night against what was expected", () => {
  const r = recoveryPatterns(nights(140));
  const hrv = r.forecast.find((f) => f.key === "hrv");
  assert.equal(hrv.checked_nights, 60);
  assert.ok(hrv.typical_miss > 0 && hrv.typical_miss < 5);
  assert.equal(hrv.last_night.date, r.to);
});

test("too little history says so instead of guessing", () => {
  const r = recoveryPatterns(nights(20));
  assert.equal(r.enough, false);
  assert.match(r.summary, /Not enough history/);
});
