// Cross-source insights, starting small (v2 spec, stage 5). Two questions:
//   1. Is strength holding while weight changes? Same exercises, best
//      estimated 1RM (Epley, sets of 12 reps or fewer) in the last six weeks vs
//      the six weeks before, next to the change in average weight.
//   2. Does leg training come before higher running HR? Runs on the day of or
//      the day after a legs workout vs other runs, with pace taken out by a
//      straight-line fit of HR on pace. Knee discomfort is checked against
//      check-ins, and needs enough of them to say anything.
// Each result carries its sample size, method and other explanations. Too
// little data gives "not enough data", never a finding. These are personal
// correlations: nothing here claims a cause.

import { query } from "../db.js";

const DAY = 86_400_000;
const r1 = (v) => Math.round(v * 10) / 10;
const e1rm = (kg, reps) => (kg > 0 && reps > 0 && reps <= 12 ? kg * (1 + reps / 30) : null);
const working = (ex) => (ex.sets ?? []).filter((s) => (s.type ?? "default") === "default" && s.weight_kg > 0 && s.reps > 0);

export const MIN_EXERCISES = 4;
export const MIN_RUNS = 5;

// sessions: [{date, exercises}], weights: [{measured_at, weight_kg}]
export function strengthVsWeight(sessions, weights, today, days = 42) {
  const t = Date.parse(today);
  const period = (d) => { const x = t - Date.parse(d); return x < days * DAY ? "recent" : x < 2 * days * DAY ? "before" : null; };
  const best = new Map();
  for (const s of sessions) {
    const p = period(s.date);
    if (!p) continue;
    for (const ex of s.exercises ?? []) for (const set of working(ex)) {
      const v = e1rm(set.weight_kg, set.reps);
      if (!v) continue;
      const k = ex.name.toLowerCase(), cur = best.get(k) ?? { name: ex.name };
      cur[p] = Math.max(cur[p] ?? 0, v);
      best.set(k, cur);
    }
  }
  const both = [...best.values()].filter((b) => b.recent && b.before).map((b) => ({ name: b.name, before: r1(b.before), recent: r1(b.recent), pct: r1((b.recent / b.before - 1) * 100) }));
  const avgW = (p) => { const ws = weights.filter((w) => period(w.measured_at) === p); return ws.length ? { avg: r1(ws.reduce((a, w) => a + Number(w.weight_kg), 0) / ws.length), n: ws.length } : null; };
  const wBefore = avgW("before"), wRecent = avgW("recent");
  const base = { question: "Is strength holding while weight changes?", method: `Best estimated 1RM per exercise (Epley, sets of 12 reps or fewer, working sets only) in the last ${days} days vs the ${days} days before; average weight over the same periods.`, exercises_compared: both.length };
  if (both.length < MIN_EXERCISES || !wBefore || !wRecent) return { ...base, enough: false, summary: `Not enough data: ${both.length} exercises done in both periods (need ${MIN_EXERCISES}) ${!wBefore || !wRecent ? "and weigh-ins in both" : ""}.`.trim() };
  const up = both.filter((b) => b.pct > 2.5).length, down = both.filter((b) => b.pct < -2.5).length, flat = both.length - up - down;
  const dw = r1(wRecent.avg - wBefore.avg);
  return {
    ...base, enough: true, weight_change_kg: dw, weight: { before: wBefore, recent: wRecent }, up, flat, down, exercises: both.sort((a, b) => a.pct - b.pct),
    summary: `Weight ${dw > 0 ? "+" : ""}${dw} kg (average ${wBefore.avg} → ${wRecent.avg}). Of ${both.length} exercises done in both periods, ${up} up, ${flat} within ±2.5%, ${down} down.`,
    caveats: ["Estimated 1RM is an estimate, less reliable above 8–10 reps", "Exercise selection and rep ranges changed between blocks", "A/B days are pooled; the best set usually comes from the A day"],
  };
}

// Mean and standard error.
const stats = (xs) => { const n = xs.length, m = xs.reduce((a, x) => a + x, 0) / n; const sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, n - 1)); return { n, mean: m, se: sd / Math.sqrt(n) }; };

// runs: [{date, avg_hr, distance_km, duration_s}], legDays: Set of YYYY-MM-DD, checkins: [{date, pain_during, pain_next_morning}]
export function legsBeforeRunning(runs, legDays, checkins) {
  const prevDay = (d) => new Date(Date.parse(d) - DAY).toISOString().slice(0, 10);
  const usable = runs.filter((r) => r.avg_hr && r.distance_km > 0.5 && r.duration_s > 0)
    .map((r) => ({ date: String(r.date).slice(0, 10), hr: Number(r.avg_hr), pace: r.duration_s / 60 / r.distance_km }));
  const base = {
    question: "Does leg training come before higher running HR or knee discomfort?",
    method: "Runs on the day of or the day after a legs workout vs other runs. Pace is taken out with a straight-line fit of average HR on pace across all runs; the groups are compared on what's left.",
    caveats: ["Terrain, heat and time of day aren't controlled", "Most days carry some gym load, so the comparison group isn't rest", "Average HR includes the finishing hill"],
  };
  const pain = checkins.filter((c) => c.pain_during != null || c.pain_next_morning != null);
  const knee = pain.length < MIN_RUNS
    ? `Not enough check-ins with a pain score (${pain.length}) to look at knee discomfort.`
    : `${pain.filter((c) => legDays.has(c.date) || legDays.has(prevDay(c.date))).length} of ${pain.length} pain check-ins followed a legs day.`;
  if (usable.length < 2 * MIN_RUNS) return { ...base, enough: false, knee, summary: `Not enough runs (${usable.length}).` };
  const p = stats(usable.map((u) => u.pace)), h = stats(usable.map((u) => u.hr));
  const slope = usable.reduce((a, u) => a + (u.pace - p.mean) * (u.hr - h.mean), 0) / usable.reduce((a, u) => a + (u.pace - p.mean) ** 2, 0);
  const resid = (u) => u.hr - (h.mean + slope * (u.pace - p.mean));
  const after = usable.filter((u) => legDays.has(u.date) || legDays.has(prevDay(u.date)));
  const other = usable.filter((u) => !after.includes(u));
  if (after.length < MIN_RUNS || other.length < MIN_RUNS) return { ...base, enough: false, knee, runs_after_legs: after.length, other_runs: other.length, summary: `Not enough runs in each group (${after.length} after legs, ${other.length} other; need ${MIN_RUNS}).` };
  const a = stats(after.map(resid)), o = stats(other.map(resid));
  const diff = a.mean - o.mean, margin = 2 * Math.sqrt(a.se ** 2 + o.se ** 2);
  return {
    ...base, enough: true, knee, runs_after_legs: a.n, other_runs: o.n, hr_difference: r1(diff), margin: r1(margin),
    summary: Math.abs(diff) <= margin
      ? `At the same pace, runs after legs averaged ${diff >= 0 ? "+" : ""}${r1(diff)} bpm vs other runs (±${r1(margin)}): no clear difference. ${a.n} vs ${o.n} runs.`
      : `At the same pace, runs after legs averaged ${diff > 0 ? "+" : ""}${r1(diff)} bpm vs other runs (±${r1(margin)}), from ${a.n} vs ${o.n} runs. Exploratory: worth watching, not proof.`,
  };
}

export async function crossInsights(today) {
  const [sessions, weights, runs, legs, checkins] = await Promise.all([
    query(`select date::text, exercises from gym_sessions where date >= $1::date - 84`, [today]),
    query(`select measured_at, weight_kg from weights where measured_at >= $1::date - 84`, [today]),
    query(`select date::text, avg_hr, distance_km, duration_s from activities where is_run and date >= $1::date - 180`, [today]),
    query(`select distinct date::text from gym_sessions where date >= $1::date - 181 and (plan_check->>'plan_session' ilike 'legs%' or name ilike '%leg%')`, [today]),
    query(`select date::text, pain_during, pain_next_morning from checkins where date >= $1::date - 180`, [today]),
  ]);
  return { strength: strengthVsWeight(sessions, weights, today), legs: legsBeforeRunning(runs, new Set(legs.map((l) => l.date)), checkins) };
}
