// What the four Fitness numbers mean today, against Daniel's own normal:
// readiness and what's holding it back, HRV against Garmin's personal baseline,
// resting HR against the last 30 days, and training load against the 4-week
// average. Deterministic: the page shows these, and the daily reading
// (reading.js) explains them in words.

import { query } from "../db.js";

const NORMAL_DAYS = 30; // resting HR "normal" = the middle of the last 30 days
const CHRONIC_DAYS = 28; // training load is compared with its 4-week average
const LOAD_BAND = [0.8, 1.3]; // acute ÷ 4-week average: the usual safe range

// Garmin's readiness factors, in the order they're listed.
const FACTORS = [
  ["sleepScore", "Last night's sleep"],
  ["sleepHistory", "Sleep, last 3 nights"],
  ["hrv", "HRV"],
  ["recoveryTime", "Recovery time"],
  ["acwr", "Training load"],
  ["stressHistory", "Stress"],
];

const round = (n, dp = 0) => (n == null ? null : Math.round(n * 10 ** dp) / 10 ** dp);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };
const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))] : null; };
const nums = (rows, key) => rows.map((r) => r[key]).filter((v) => v != null).map(Number);
// tone: good | watch | low (the page colours them green / amber / red)
const verdict = (tone, text) => ({ tone, text });

function readinessInsight(today, raw) {
  if (today?.readiness_score == null) return null;
  // The wake-up reading, as the headline score uses (sources/garmin.js).
  const readings = Array.isArray(raw?.readiness) ? raw.readiness : [];
  const wake = readings.find((r) => r.inputContext === "AFTER_WAKEUP_RESET") ?? readings.at(-1) ?? {};
  const factors = FACTORS
    .map(([key, label]) => ({ key, label, pct: wake[`${key}FactorPercent`] ?? null, feedback: wake[`${key}FactorFeedback`] ?? null }))
    .filter((f) => f.pct != null);
  const weakest = [...factors].sort((a, b) => a.pct - b.pct)[0] ?? null;
  const level = today.readiness_level;
  const tone = ["PRIME", "HIGH"].includes(level) ? "good" : level === "MODERATE" ? "watch" : "low";
  return {
    score: today.readiness_score, level, factors,
    limiter: weakest && weakest.pct < 80 ? weakest : null,
    verdict: verdict(tone, weakest && weakest.pct < 80 ? `${weakest.label} is holding it back` : "Nothing holding it back"),
  };
}

function hrvInsight(today, raw) {
  if (today?.hrv_last_night == null) return null;
  const s = raw?.hrv?.hrvSummary ?? {};
  const b = s.baseline ?? {};
  const band = b.balancedLow != null && b.balancedUpper != null ? [b.balancedLow, b.balancedUpper] : null;
  const v = today.hrv_last_night;
  const tone = !band ? "good" : v < (b.lowUpper ?? band[0]) ? "low" : v < band[0] ? "watch" : "good";
  const where = !band ? "" : v < band[0] ? "below your usual range" : v > band[1] ? "above your usual range" : "in your usual range";
  return {
    value: v, weekly_avg: s.weeklyAvg ?? null, band, status: today.hrv_status,
    verdict: verdict(tone, where ? `${where[0].toUpperCase()}${where.slice(1)}` : (today.hrv_status ?? "").toLowerCase()),
  };
}

function restingInsight(today, history) {
  if (today?.resting_hr == null) return null;
  const recent = nums(history.filter((h) => h.date < today.date), "resting_hr");
  if (recent.length < 7) return { value: today.resting_hr, normal: null, band: null, delta: null, verdict: verdict("good", "Not enough history yet") };
  const normal = round(median(recent));
  const delta = today.resting_hr - normal;
  const tone = delta >= 5 ? "low" : delta >= 3 ? "watch" : "good";
  const text = delta >= 3 ? `${delta} bpm above your normal` : delta <= -2 ? `${-delta} bpm below your normal` : "At your normal";
  return { value: today.resting_hr, normal, band: [quantile(recent, 0.2), quantile(recent, 0.8)], delta, verdict: verdict(tone, text) };
}

function loadInsight(today, history) {
  if (today?.acute_load == null) return null;
  const chronic = round(median(nums(history.slice(-CHRONIC_DAYS), "acute_load")) ?? null);
  if (!chronic) return { value: today.acute_load, chronic: null, ratio: null, verdict: verdict("good", "Not enough history yet") };
  const ratio = round(today.acute_load / chronic, 2);
  const [lo, hi] = LOAD_BAND;
  const tone = ratio > 1.5 ? "low" : ratio > hi ? "watch" : "good";
  const text = ratio > hi ? "Ramping up fast" : ratio < lo ? "Lighter than your 4-week average" : "Steady";
  return { value: today.acute_load, chronic, ratio, band: LOAD_BAND, verdict: verdict(tone, text) };
}

// Today's (or the latest day's) insights, plus the last week's numbers for context.
export async function healthInsights() {
  const history = await query(
    `select date::text, resting_hr, hrv_last_night, hrv_status, readiness_score, readiness_level, acute_load, sleep_score
     from health_daily where date > current_date - $1::int order by date`, [NORMAL_DAYS + 1]);
  const today = [...history].reverse().find((h) => h.readiness_score != null || h.resting_hr != null) ?? null;
  if (!today) return null;
  const [{ raw } = {}] = await query(`select raw from health_daily where date = $1`, [today.date]);
  return {
    date: today.date,
    readiness: readinessInsight(today, raw),
    hrv: hrvInsight(today, raw),
    resting_hr: restingInsight(today, history),
    load: loadInsight(today, history),
    last_7_days: history.slice(-7),
  };
}
