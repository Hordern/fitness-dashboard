// Patterns and forecast (Phase B, made useful): what tomorrow morning is likely
// to look like, which habits line up with better or worse nights, and which
// recent nights were unusual. Rules calculate; Claude coaches on the result
// (topic "patterns" in interpret.js).
//
// The forecasts use the simple predictors that tested best on this data
// (research/fatigue_model.py): HRV = the 7-day mean, sleeping HR = the 28-day
// median. Load-and-sleep models didn't beat them. Each forecast reports its own
// typical miss over the last 60 days, so its accuracy is measured, not claimed.

import { query } from "../db.js";
import { workoutTotals } from "../lifting/totals.js";

const DAY = 86_400_000;
const r1 = (v) => Math.round(v * 10) / 10;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const nums = (xs) => xs.filter((x) => x != null && !Number.isNaN(x));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
// Robust SD (1.4826 × MAD), floored at 1 because Garmin reports whole units.
const robustSd = (xs) => { const m = median(xs); return Math.max(1.4826 * median(xs.map((x) => Math.abs(x - m))), 1); };

// Signals watched for unusual nights, and which direction is worse.
export const SIGNALS = {
  hrv: { label: "HRV", unit: "ms", worse: -1 },
  sleep_hr: { label: "sleeping HR", unit: "bpm", worse: +1 },
  resp: { label: "breathing rate", unit: "breaths/min", worse: +1 },
  stress: { label: "sleep stress", unit: "", worse: +1 },
};
const FORECASTS = {
  hrv: { label: "HRV", unit: "ms", window: 7, predict: (xs) => mean(xs), method: "7-day average" },
  sleep_hr: { label: "Sleeping HR", unit: "bpm", window: 28, predict: (xs) => median(xs), method: "28-day median" },
};
const MIN_GROUP = 8; // nights in each group before a pattern is reported

// days: [{ date, hrv, sleep_hr, resp, stress, sleep_h, readiness, gym_kg, run_min }], one per date, ascending.
export function recoveryPatterns(days) {
  if (days.length < 35) return { enough: false, summary: `Not enough history yet (${days.length} days; need 35).` };
  const before = (i, key, n) => nums(days.slice(Math.max(0, i - n), i).map((d) => d[key]));

  // Tomorrow's forecast, and how well the same rule did over the last 60 days.
  const forecast = Object.entries(FORECASTS).map(([key, f]) => {
    const misses = [];
    for (let i = Math.max(f.window, days.length - 60); i < days.length; i++) {
      const hist = before(i, key, f.window), actual = days[i][key];
      if (hist.length >= f.window * 0.7 && actual != null) misses.push(Math.abs(actual - f.predict(hist)));
    }
    const hist = before(days.length, key, f.window), last = days.at(-1);
    const expectedLast = before(days.length - 1, key, f.window);
    return {
      key, label: f.label, unit: f.unit, method: f.method,
      expected: r1(f.predict(hist)), typical_miss: r1(median(misses)), checked_nights: misses.length,
      usual_range: [r1(f.predict(hist) - robustSd(before(days.length, key, 28))), r1(f.predict(hist) + robustSd(before(days.length, key, 28)))],
      last_night: last[key] == null ? null : { date: last.date, value: last[key], expected: r1(f.predict(expectedLast)) },
    };
  });

  // Unusual nights in the last 60 days: 2+ signals at least 3 robust SDs on the
  // worse side of the previous 28 days.
  const unusual = [];
  for (let i = Math.max(21, days.length - 60); i < days.length; i++) {
    const off = Object.entries(SIGNALS).map(([key, s]) => {
      const hist = before(i, key, 28), v = days[i][key];
      if (hist.length < 21 || v == null) return null;
      const z = (s.worse * (v - median(hist))) / robustSd(hist);
      return z >= 3 ? `${s.label} ${v}${s.unit ? ` ${s.unit}` : ""} (usual ${r1(median(hist))})` : null;
    }).filter(Boolean);
    if (off.length >= 2) {
      const prev = days[i - 1];
      unusual.push({ date: days[i].date, signals: off, sleep_h: days[i].sleep_h,
        day_before: { gym_kg: prev?.gym_kg ?? 0, run_min: prev?.run_min ?? 0 } });
    }
  }

  // Patterns: two groups of mornings compared on the same measure. Reported only
  // with MIN_GROUP nights in each and a difference beyond 3 standard errors
  // (about 30 comparisons are checked, so 2 would let chance results through).
  const compare = (id, text, inA, key, unit) => {
    const a = nums(days.filter((d, i) => inA(d, i)).map((d) => d[key])), b = nums(days.filter((d, i) => !inA(d, i)).map((d) => d[key]));
    if (a.length < MIN_GROUP || b.length < MIN_GROUP) return null;
    const se = (xs) => Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1) / xs.length);
    const diff = mean(a) - mean(b), margin = 3 * Math.sqrt(se(a) ** 2 + se(b) ** 2);
    if (Math.abs(diff) <= margin) return null;
    return { id, measure: key, text: text(diff, unit), difference: r1(diff), unit, margin: r1(margin), nights: [a.length, b.length] };
  };
  const word = (diff, unit, hi, lo) => `${Math.abs(r1(diff))}${unit === "" ? " points" : ` ${unit}`} ${diff > 0 ? hi : lo}`;
  const gymKg = nums(days.map((d) => d.gym_kg)).filter((v) => v > 0).sort((a, b) => a - b);
  const heavy = gymKg[Math.floor(gymKg.length * 2 / 3)] ?? Infinity;
  const dow = (d) => new Date(d.date + "T00:00:00Z").getUTCDay();
  const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MEASURES = { hrv: ["HRV", "ms"], sleep_hr: ["sleeping HR", "bpm"], readiness: ["readiness", ""] };
  const candidates = [];
  for (const [key, [name, unit]] of Object.entries(MEASURES)) {
    const said = (d, u) => `${name} ${word(d, u, "higher", "lower")}`;
    for (let w = 0; w < 7; w++)
      candidates.push(compare(`weekday-${w}-${key}`, (d, u) => `${NAMES[w]} mornings: ${said(d, u)} than other mornings`, (d) => dow(d) === w, key, unit));
    candidates.push(compare(`after-heavy-gym-${key}`, (d, u) => `After your heaviest gym days (top third by volume): ${said(d, u)} the next morning`, (d, i) => (days[i - 1]?.gym_kg ?? 0) >= heavy, key, unit));
    candidates.push(compare(`after-run-${key}`, (d, u) => `After a run: ${said(d, u)} the next morning`, (d, i) => (days[i - 1]?.run_min ?? 0) > 0, key, unit));
    candidates.push(compare(`short-sleep-${key}`, (d, u) => `Nights under 6½ hours: ${said(d, u)}`, (d) => d.sleep_h != null && d.sleep_h < 6.5, key, unit));
  }
  // Strongest first: difference relative to its margin.
  const patterns = candidates.filter(Boolean).sort((a, b) => Math.abs(b.difference) / b.margin - Math.abs(a.difference) / a.margin).slice(0, 5);

  // Trend: the last 30 days against the 30 before.
  const trend = Object.entries({ hrv: "HRV", sleep_hr: "Sleeping HR" }).map(([key, label]) => {
    const recent = nums(days.slice(-30).map((d) => d[key])), prior = nums(days.slice(-60, -30).map((d) => d[key]));
    return recent.length >= 20 && prior.length >= 20 ? { key, label, recent: r1(mean(recent)), prior: r1(mean(prior)), change: r1(mean(recent) - mean(prior)) } : null;
  }).filter(Boolean);

  return { enough: true, days: days.length, from: days[0].date, to: days.at(-1).date, forecast, patterns, unusual, trend };
}

// Loads the last 180 days in the shape recoveryPatterns wants. Every calendar
// day is a row, so a missed night stays missing instead of closing the gap.
export async function loadPatternDays(today) {
  const [health, gym, runs] = await Promise.all([
    query(`select date::text, hrv_last_night hrv, readiness_score readiness, sleep_s,
        (raw->'sleep'->'dailySleepDTO'->>'avgHeartRate')::numeric sleep_hr,
        (raw->'sleep'->'dailySleepDTO'->>'averageRespirationValue')::numeric resp,
        (raw->'sleep'->'dailySleepDTO'->>'avgSleepStress')::numeric stress
      from health_daily where date > $1::date - 180 and date <= $1::date order by date`, [today]),
    query(`select date::text, exercises from gym_sessions where date > $1::date - 181 and date <= $1::date`, [today]),
    query(`select date::text, sum(duration_s) / 60 run_min from activities where is_run and date > $1::date - 181 and date <= $1::date group by date`, [today]),
  ]);
  if (!health.length) return [];
  const gymKg = new Map();
  for (const g of gym) gymKg.set(g.date, (gymKg.get(g.date) ?? 0) + workoutTotals(g.exercises ?? []).working_volume_kg);
  const runMin = new Map(runs.map((r) => [r.date, Number(r.run_min)]));
  const byDate = new Map(health.map((h) => [h.date, h]));
  const n = (v) => (v == null ? null : Number(v));
  const out = [];
  for (let t = Date.parse(health[0].date); t <= Date.parse(health.at(-1).date); t += DAY) {
    const d = iso(t), h = byDate.get(d) ?? {};
    out.push({ date: d, hrv: n(h.hrv), sleep_hr: n(h.sleep_hr), resp: n(h.resp), stress: n(h.stress), readiness: n(h.readiness),
      sleep_h: h.sleep_s == null ? null : r1(h.sleep_s / 3600), gym_kg: gymKg.get(d) ?? 0, run_min: Math.round(runMin.get(d) ?? 0) });
  }
  return out;
}

// The evidence Claude coaches on (and the card shows), cached by its hash.
export async function patternsEvidence(today) {
  const result = recoveryPatterns(await loadPatternDays(today));
  return {
    topic: "patterns",
    observed_until: result.to ?? null,
    method: "forecasts from the 7-day HRV average and 28-day sleeping-HR median (best on backtest); patterns need 8+ nights per group and a difference beyond 3 standard errors; unusual = 2+ signals 3 robust SDs worse than the previous 28 days",
    ...result,
    unknown: ["alcohol, illness, late nights, travel, caffeine and work stress"],
  };
}
