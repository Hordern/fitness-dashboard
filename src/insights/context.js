// Contextual evidence beyond body composition (feedback v1.4 R14-03): recovery
// (readiness, HRV, resting HR, sleep) and training (load, gym, running,
// strength, running efficiency). Same pattern as bodyEvidence: code calculates
// every number with its sample size and uncertainty and writes a rule
// conclusion; Claude (src/insights/interpret.js) only interprets, cached by
// evidence hash under the daily budget. Correlations are never causes, and
// nothing here changes a plan.

import { query } from "../db.js";
import { crossInsights } from "./cross.js";
import { aerobicEfficiency } from "../discovery/findings.js";

const DAY = 86_400_000;
const r1 = (v) => Math.round(v * 10) / 10;
const mean = (xs) => xs.reduce((a, x) => a + x, 0) / xs.length;

// One metric: today's value (dated), 7/14/30-day means with counts, and a
// 90-day baseline. The 7-day mean is "above/below usual" only when it differs
// from the baseline by more than 2 standard errors; otherwise "within usual".
export function metricSummary(rows, key, { label, unit, today, higherIsBetter = null }) {
  const pts = rows.filter((r) => r[key] != null).map((r) => ({ date: r.date, v: Number(r[key]) })).sort((a, b) => (a.date < b.date ? -1 : 1));
  const since = (d) => new Date(Date.parse(today) - d * DAY).toISOString().slice(0, 10);
  const win = (d) => { const xs = pts.filter((p) => p.date > since(d) && p.date <= today).map((p) => p.v); return { days: d, n: xs.length, mean: xs.length ? r1(mean(xs)) : null }; };
  const base = pts.filter((p) => p.date > since(90) && p.date <= since(7)).map((p) => p.v);
  const baseline = base.length >= 14 ? { days: "8–90 days ago", n: base.length, mean: r1(mean(base)), sd: r1(Math.sqrt(mean(base.map((x) => (x - mean(base)) ** 2)))) } : null;
  const windows = [7, 14, 30].map(win);
  const w7 = windows[0];
  let verdict = "not enough data";
  if (baseline && w7.n >= 4) {
    const margin = 2 * (baseline.sd / Math.sqrt(w7.n));
    verdict = Math.abs(w7.mean - baseline.mean) <= margin ? "within usual" : w7.mean > baseline.mean ? "above usual" : "below usual";
  }
  const last = pts.at(-1);
  return { label, unit, latest: last ? { date: last.date, value: last.v, today: last.date === today } : null, windows, baseline, verdict_7d: verdict, higher_is_better: higherIsBetter };
}

const word = (m) => `${m.label} ${m.windows[0].mean ?? "–"}${m.unit ? ` ${m.unit}` : ""} (7-day mean, ${m.windows[0].n} days) is ${m.verdict_7d}${m.baseline ? ` (usual ${m.baseline.mean})` : ""}`;

export async function recoveryEvidence(today) {
  const rows = await query(`select date::text, readiness_score, hrv_last_night, resting_hr, sleep_score from health_daily where date > $1::date - 91 and date <= $1::date order by date`, [today]);
  const metrics = {
    readiness: metricSummary(rows, "readiness_score", { label: "Readiness", unit: "", today, higherIsBetter: true }),
    hrv: metricSummary(rows, "hrv_last_night", { label: "HRV", unit: "ms", today }),
    resting_hr: metricSummary(rows, "resting_hr", { label: "Resting HR", unit: "bpm", today }),
    sleep: metricSummary(rows, "sleep_score", { label: "Sleep score", unit: "", today, higherIsBetter: true }),
  };
  const notToday = Object.values(metrics).filter((m) => !m.latest?.today).map((m) => m.label);
  const outside = Object.values(metrics).filter((m) => /above|below/.test(m.verdict_7d));
  return {
    topic: "recovery",
    observed_until: rows.at(-1)?.date ?? null,
    method: "7/14/30-day means vs a baseline from 8–90 days ago; 'above/below usual' only beyond 2 standard errors of the 7-day mean",
    metrics,
    rule_reading: {
      conclusion: outside.length ? `${outside.map(word).join("; ")}.` : "Recovery measures are within your usual range this week.",
      lines: Object.values(metrics).map(word),
      not_in_today: notToday,
    },
    unknown: ["illness, alcohol, stress and caffeine are not recorded", ...(notToday.length ? [`not in yet for today: ${notToday.join(", ")}`] : [])],
  };
}

// Training: the activity split (last 7 days vs the weekly average before),
// strength (best e1RM, 6 weeks vs the 6 before) and running efficiency (HR at
// the same pace, 8 weeks vs the 8 before).
// `cross` (crossInsights for today) can be passed in when the caller already has it.
export async function trainingEvidence(today, activity, cross = null) {
  const [runs, c] = await Promise.all([
    query(`select date::text, avg_hr, distance_km, duration_s from activities where is_run and date >= $1::date - 112 and avg_hr is not null and distance_km > 0.5`, [today]),
    cross ?? crossInsights(today)]);
  const strength = c.strength;
  const eff = aerobicEfficiency(runs, today);
  const pct = (a, b) => (b ? Math.round((a / b - 1) * 100) : null);
  const sets = activity?.gym_working_sets, mins = activity?.run_minutes;
  const parts = [
    sets && `gym ${Math.round(sets.last_7_days)} working sets in 7 days vs ${Math.round(sets.weekly_avg_prior_21_days)}/week before${pct(sets.last_7_days, sets.weekly_avg_prior_21_days) != null ? ` (${pct(sets.last_7_days, sets.weekly_avg_prior_21_days) > 0 ? "+" : ""}${pct(sets.last_7_days, sets.weekly_avg_prior_21_days)}%)` : ""}`,
    mins && `running ${Math.round(mins.last_7_days)} min vs ${Math.round(mins.weekly_avg_prior_21_days)}/week before`,
    strength?.enough ? `strength (6 weeks vs 6 before): ${strength.up} lifts up, ${strength.flat} level, ${strength.down} down` : "strength: not enough comparable exercises",
    eff ? `running efficiency: ${eff.clear ? `HR at the same pace ${eff.diff > 0 ? "+" : ""}${eff.diff} bpm (±${eff.margin})` : `no clear change (${eff.diff > 0 ? "+" : ""}${eff.diff} ± ${eff.margin} bpm)`}` : "running efficiency: not enough runs to compare (need 5 in each 8-week period)",
  ].filter(Boolean);
  return {
    topic: "training",
    observed_until: today,
    activity,
    strength: strength?.enough ? { up: strength.up, flat: strength.flat, down: strength.down, compared: strength.exercises_compared, method: strength.method, caveats: strength.caveats, exercises: strength.exercises } : { enough: false, summary: strength?.summary },
    running_efficiency: eff ?? { enough: false },
    rule_reading: { conclusion: `${parts[0][0].toUpperCase()}${parts.join("; ").slice(1)}.`, lines: parts },
    unknown: ["perceived effort for gym sessions is not recorded", "weather and terrain for runs are not controlled"],
  };
}
