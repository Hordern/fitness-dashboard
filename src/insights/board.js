// The insights board: twelve answers to "so what?", computed from data the
// dashboard already has (Withings, Garmin, JEFIT and the lifting plan). Each
// insight is a pure function that returns a verdict in words, the numbers
// behind it and its sample size. Too little data gives "not enough data",
// never a guess. Comparisons carry a margin (about 2 standard errors) and a
// difference inside it is called "no clear difference".
//
//   1  cutProgress        weight trend against the target loss rate, fat vs muscle
//   2  projection         where the current trend lands, and when a target is hit
//   3  adherence          share of the plan's weekly sets actually done
//   4  strength           estimated 1RM trend for the main lifts
//   5  prs                new bests in the last 30 days
//   6  recoveryDrivers    what moves morning readiness (sleep, gym the day before)
//   7  badDays            do sessions go worse on low-readiness mornings?
//   8  sleepConsistency   bedtime spread, weekday vs weekend, effect on HRV
//   9  overreach          HRV falling while load climbs
//  10  muscleRange        weekly sets per muscle against a general 10–20 range
//  11  runningGap         days since the last run, against the running goal
//  12  scorecard          this week vs last week vs the 4-week average
//
// headline() turns the most important of these into one sentence and three
// numbers for the top of the page.

import { query, getSetting } from "../db.js";
import { trend, dailyMeans } from "./body.js";
import { workingSets } from "../lifting/totals.js";
import { muscleOf, secondaryOf, SECONDARY_WEIGHT } from "../lifting/muscles.js";
import { getLiftingPlan, muscleVolumeVsPlan } from "../lifting/analysis.js";
import { workoutsSince } from "../lifting/session-detail.js";
import { exerciseHolds, holdFor } from "../memory/store.js";

const DAY = 86_400_000;
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const tOf = (d) => Date.parse(String(d).slice(0, 10) + "T12:00:00Z");
const daysBetween = (a, b) => Math.round((tOf(b) - tOf(a)) / DAY);
const mondayOf = (d) => { const t = tOf(d); return iso(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY); };
const nice = (d) => new Date(tOf(d)).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
const sum = (xs) => xs.reduce((a, x) => a + x, 0);
const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);

// Mean, standard error and count.
export function stats(xs) {
  const n = xs.length;
  if (!n) return null;
  const m = mean(xs);
  const sd = Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / Math.max(1, n - 1));
  return { n, mean: m, sd, se: sd / Math.sqrt(n) };
}

// Two groups compared: difference of means and a margin of 2 combined SEs.
export function compare(a, b, min = 5) {
  if (a.length < min || b.length < min) return { enough: false, n_a: a.length, n_b: b.length };
  const sa = stats(a), sb = stats(b);
  const diff = sa.mean - sb.mean, margin = 2 * Math.sqrt(sa.se ** 2 + sb.se ** 2);
  return { enough: true, n_a: sa.n, n_b: sb.n, mean_a: sa.mean, mean_b: sb.mean, diff, margin, clear: Math.abs(diff) > margin };
}

// Epley estimated 1RM, only from sets of 12 reps or fewer (less reliable above).
export const e1rm = (kg, reps) => (kg > 0 && reps > 0 && reps <= 12 ? kg * (1 + reps / 30) : null);
const bestE1rm = (ex) => Math.max(0, ...workingSets(ex).map((s) => e1rm(s.weight_kg, s.reps) ?? 0));

// The cut, as Daniel set it: when it starts and the weekly loss he's aiming
// for. Stored in the "cut_goal" setting; the default is the plan he set on
// 31 Dec 2026: start 10 Jan 2027, 0.4–0.5 kg a week (about 1,510 kcal and
// 170 g protein a day). Before the start date the card shows the run-up.
export const DEFAULT_CUT = { start: "2027-01-10", rate_kg_per_week: [0.4, 0.5], target_kg: null };

// ---------- 1. Cut progress ----------

// Weekly rate from a fitted line over the last `window` days (one point per
// day weighed), with fat and muscle mass fitted the same way. The target band
// is a loss of rate_kg_per_week[0] to [1] kg a week.
export function cutProgress(weights, cut = DEFAULT_CUT, now = Date.now(), window = 21) {
  const days = dailyMeans(weights);
  const [slow, fast] = cut.rate_kg_per_week;
  const since = now - window * DAY;
  const recent = days.filter((d) => d.t > since && d.t <= now && d.weight_kg != null);
  const fit = (key) => {
    const pts = recent.filter((d) => d[key] != null).map((d) => ({ x: (d.t - since) / DAY, y: d[key] }));
    const t = trend(pts);
    return t && { per_week: r2(t.slope * 7), margin: r2(2 * t.se * 7), n: t.n };
  };
  const withFat = recent.map((d) => ({ ...d, fat_kg: d.fat_ratio != null ? (d.weight_kg * d.fat_ratio) / 100 : null }));
  const fitFat = (() => {
    const pts = withFat.filter((d) => d.fat_kg != null).map((d) => ({ x: (d.t - since) / DAY, y: d.fat_kg }));
    const t = trend(pts);
    return t && { per_week: r2(t.slope * 7), margin: r2(2 * t.se * 7), n: t.n };
  })();
  const weight = fit("weight_kg");
  const avg = (from, to) => { const ds = days.filter((d) => d.t > from && d.t <= to && d.weight_kg != null); return ds.length ? { avg: r1(mean(ds.map((d) => d.weight_kg))), n: ds.length } : null; };
  const startT = tOf(cut.start);
  const atStart = avg(startT - 7 * DAY, startT + DAY), nowAvg = avg(now - 7 * DAY, now);
  const weeks = r1((now - startT) / (7 * DAY));
  const base = {
    title: "Cut progress",
    target: { start: cut.start, loss_per_week: [slow, fast], target_kg: cut.target_kg ?? null },
    method: `A straight line fitted to one weight per day weighed over the last ${window} days; fat mass is weight × Withings body fat %. The margin is about 2 standard errors.`,
    since_start: atStart && nowAvg ? { start_avg: atStart.avg, now_avg: nowAvg.avg, change: r1(nowAvg.avg - atStart.avg), weeks, expected: [r1(-fast * weeks), r1(-slow * weeks)] } : null,
    series: days.filter((d) => d.t > startT - 28 * DAY && d.t <= now).map((d) => ({ date: d.date, kg: r2(d.weight_kg) })),
  };
  if (!weight || weight.n < 7) return { ...base, enough: false, verdict: "not enough data", summary: `Not enough weigh-ins in the last ${window} days (${recent.length}; need 7).` };
  const rate = weight.per_week, lo = rate - weight.margin, hi = rate + weight.margin;
  const verdict = rate <= -slow && rate >= -fast ? "on track"
    : rate < -fast ? (hi < -fast ? "faster than planned" : "on track, at the fast end")
    : rate > 0 ? (lo > 0 ? "gaining" : "flat")
    : hi < -slow ? "on track" : "slower than planned";
  const tone = verdict.startsWith("on track") ? "ok" : verdict === "faster than planned" ? "attention" : "warn";
  const before = now < startT, daysToGo = before ? Math.ceil((startT - now) / DAY) : 0;
  const recomp = fitFat && weight && fitFat.per_week < 0 && (fit("muscle_kg")?.per_week ?? 0) > 0;
  const kg = (v) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(2)} kg`;
  const muscle = fit("muscle_kg");
  const detail = fitFat && muscle ? `Fat mass ${kg(fitFat.per_week)} a week, muscle ${kg(muscle.per_week)} a week${recomp ? ": losing fat while gaining muscle, so the scale understates progress." : "."}` : null;
  if (before) return {
    ...base, enough: true, phase: "before", days_to_go: daysToGo, verdict: `starts in ${daysToGo} day${daysToGo === 1 ? "" : "s"}`, tone: rate > 0 ? "attention" : "info",
    rate_per_week: rate, margin: weight.margin, n: weight.n, fat: fitFat, muscle, recomp, baseline_kg: nowAvg?.avg ?? null, detail,
    summary: `Your cut starts ${nice(cut.start)}, in ${daysToGo} day${daysToGo === 1 ? "" : "s"}. Right now your weight is ${nowAvg ? `${nowAvg.avg} kg (7-day average), ` : ""}moving ${kg(rate)} a week.${rate > 0 ? " Holding steady until then makes a cleaner start." : ""}`,
  };
  return {
    ...base, enough: true, phase: "during", verdict, tone, rate_per_week: rate, margin: weight.margin, n: weight.n,
    fat: fitFat, muscle, recomp,
    summary: `Your weight is moving ${kg(rate)} a week (±${weight.margin.toFixed(2)}) against a target of −${slow} to −${fast} kg: ${verdict}.`,
    detail,
  };
}

// ---------- 2. Projection ----------

// Where the current trend and the plan's pace each land in 4 and 8 weeks, and
// the date a target weight is reached (only if a target is set and the trend
// is heading toward it).
export function projection(cutView, now = Date.now()) {
  const base = { title: "Projected goal date" };
  if (!cutView?.enough) return { ...base, enough: false, summary: "Needs a weight trend first." };
  const from = cutView.since_start?.now_avg ?? cutView.baseline_kg ?? cutView.series.at(-1)?.kg;
  const rate = cutView.rate_per_week, [slow, fast] = cutView.target.loss_per_week, mid = (slow + fast) / 2;
  if (cutView.phase === "before") {
    const start = tOf(cutView.target.start), target = cutView.target.target_kg;
    const end8 = iso(start + 56 * DAY), range = [r1(from - fast * 8), r1(from - slow * 8)];
    const reach = target != null && target < from ? [iso(start + ((from - target) / fast) * 7 * DAY), iso(start + ((from - target) / slow) * 7 * DAY)] : null;
    return {
      ...base, enough: true, from, target_kg: target, starts: cutView.target.start, after_8_weeks: { date: end8, kg: range },
      plan: { per_week: -mid, in_8_weeks: r1(from - mid * 8), target_date: reach?.[0] ?? null }, current: { per_week: rate, in_8_weeks: null, target_date: null },
      summary: `At ${slow}–${fast} kg a week from ${nice(cutView.target.start)}, you'd be about ${range[0]}–${range[1]} kg by ${nice(end8)}.${reach ? ` Target ${target} kg between ${nice(reach[0])} and ${nice(reach[1])}.` : " Set a target weight to get a date."}`,
    };
  }
  const at = (weeks, perWeek) => r1(from + perWeek * weeks);
  const target = cutView.target.target_kg;
  const weeksTo = (perWeek) => (target != null && perWeek < 0 && target < from ? (target - from) / perWeek : null);
  const dateIn = (weeks) => (weeks == null ? null : iso(now + weeks * 7 * DAY));
  return {
    ...base, enough: true, from, target_kg: target,
    current: { per_week: rate, in_4_weeks: at(4, rate), in_8_weeks: at(8, rate), target_date: dateIn(weeksTo(rate)) },
    plan: { per_week: -mid, in_4_weeks: at(4, -mid), in_8_weeks: at(8, -mid), target_date: dateIn(weeksTo(-mid)) },
    summary: rate >= 0
      ? `At the current trend the weight isn't heading down. At the plan's pace (−${mid} kg a week) you'd be about ${at(8, -mid)} kg in 8 weeks.`
      : `At the current trend you'd be about ${at(8, rate)} kg in 8 weeks; at the plan's pace, about ${at(8, -mid)} kg.${target != null ? ` Target ${target} kg: ${dateIn(weeksTo(rate)) ?? "not reached at this trend"}.` : " Set a target weight to get a date."}`,
  };
}

// ---------- 3. Plan adherence ----------

// From muscleVolumeVsPlan rows: each complete week's done sets, capped at the
// plan for each muscle (so extra chest can't hide missing hamstrings), over
// the planned total. Lists the muscles furthest behind and the planned
// exercises done in at most 1 of the 4 weeks.
export function adherence(volumeRows) {
  const base = { title: "Plan adherence", method: "Direct working sets per muscle, each capped at the plan's weekly figure, over the plan's weekly total. Last 4 complete weeks." };
  const rows = (volumeRows ?? []).filter((v) => v.planned_per_week > 0);
  if (!rows.length) return { ...base, enough: false, summary: "No lifting plan with weekly sets to compare against." };
  const planned = sum(rows.map((v) => v.planned_per_week));
  const weeks = rows[0].weeks.map((w, i) => ({ from: w.from, pct: Math.round((sum(rows.map((v) => Math.min(v.weeks[i].done, v.planned_per_week))) / planned) * 100) }));
  const avg = Math.round(mean(weeks.map((w) => w.pct)));
  const behind = rows.filter((v) => v.pct_of_plan != null).sort((a, b) => a.pct_of_plan - b.pct_of_plan).slice(0, 3).map((v) => ({ muscle: v.muscle, pct: v.pct_of_plan }));
  const skipped = rows.flatMap((v) => v.not_done.filter((x) => x.done_in_weeks <= 1).map((x) => ({ ...x, muscle: v.muscle })));
  const trendWord = weeks.at(-1).pct > weeks[0].pct + 5 ? "improving" : weeks.at(-1).pct < weeks[0].pct - 5 ? "slipping" : "steady";
  return {
    ...base, enough: true, avg_pct: avg, weeks, behind, skipped, trend: trendWord, planned_per_week: planned,
    tone: avg >= 85 ? "ok" : avg >= 70 ? "attention" : "warn",
    summary: `You did ${avg}% of the plan's weekly sets over the last 4 weeks (${trendWord}). Furthest behind: ${behind.map((b) => `${b.muscle} ${b.pct}%`).join(", ")}.`,
  };
}

// ---------- 4. Strength progression ----------

// For each exercise done in at least `min` workouts over `weeks` weeks: the
// best estimated 1RM per week, and the last 4 weeks' best vs the first 4
// weeks'. The most-trained exercises come first.
export function strength(workouts, now = Date.now(), { weeks = 12, min = 4, top = 6 } = {}) {
  const since = now - weeks * 7 * DAY;
  const by = new Map();
  for (const w of workouts) {
    const t = tOf(w.date);
    if (t <= since || t > now) continue;
    for (const ex of w.exercises ?? []) {
      const v = bestE1rm(ex);
      if (!v) continue;
      const k = ex.name.trim().toLowerCase(), e = by.get(k) ?? { name: ex.name, points: [] };
      e.points.push({ date: String(w.date).slice(0, 10), e1rm: v });
      by.set(k, e);
    }
  }
  const lifts = [...by.values()].filter((e) => e.points.length >= min).map((e) => {
    const pts = e.points.sort((a, b) => (a.date < b.date ? -1 : 1));
    const weekly = new Map();
    for (const p of pts) { const m = mondayOf(p.date); weekly.set(m, Math.max(weekly.get(m) ?? 0, p.e1rm)); }
    const series = [...weekly].map(([week, v]) => ({ week, e1rm: r1(v) }));
    const early = Math.max(...pts.filter((p) => tOf(p.date) <= since + 28 * DAY).map((p) => p.e1rm), 0) || pts[0].e1rm;
    const late = Math.max(...pts.filter((p) => tOf(p.date) > now - 28 * DAY).map((p) => p.e1rm), 0) || null;
    return { name: e.name, sessions: pts.length, series, first: r1(early), latest: late && r1(late), pct: late ? r1((late / early - 1) * 100) : null };
  }).sort((a, b) => b.sessions - a.sessions);
  const base = { title: "Strength progression", method: `Best estimated 1RM per week (Epley, working sets of 12 reps or fewer), last 4 weeks vs the first 4 of ${weeks}. Exercises done at least ${min} times.` };
  const judged = lifts.filter((l) => l.pct != null);
  if (judged.length < 3) return { ...base, enough: false, lifts: lifts.slice(0, top), summary: `Not enough repeated lifts with sets of 12 reps or fewer (${judged.length}; need 3).` };
  const up = judged.filter((l) => l.pct > 2.5), down = judged.filter((l) => l.pct < -2.5);
  const best = [...judged].sort((a, b) => b.pct - a.pct)[0];
  return {
    ...base, enough: true, lifts: lifts.slice(0, top), up: up.length, flat: judged.length - up.length - down.length, down: down.length,
    tone: down.length > up.length ? "warn" : "ok",
    summary: `Over ${weeks} weeks, ${up.length} of ${judged.length} main lifts are stronger, ${down.length} weaker. Biggest gain: ${best.name} ${best.pct > 0 ? "+" : ""}${best.pct}%.`,
  };
}

// ---------- 5. PRs ----------

// A best is an estimated 1RM, or a heavier top weight, above every earlier
// workout of that exercise (at least 2 earlier workouts, so a first log isn't a PR).
export function prs(workouts, now = Date.now(), days = 30, limit = 8) {
  const ordered = [...workouts].filter((w) => tOf(w.date) <= now).sort((a, b) => (a.date < b.date ? -1 : 1));
  const hist = new Map(), out = [];
  for (const w of ordered) {
    const recent = tOf(w.date) > now - days * DAY;
    for (const ex of w.exercises ?? []) {
      const sets = workingSets(ex);
      if (!sets.length) continue;
      const k = ex.name.trim().toLowerCase(), h = hist.get(k) ?? { n: 0, e1rm: 0, top: 0 };
      const e = bestE1rm(ex), top = Math.max(...sets.map((s) => s.weight_kg ?? 0));
      if (recent && h.n >= 2) {
        if (e > h.e1rm * 1.01 && h.e1rm > 0) out.push({ date: String(w.date).slice(0, 10), exercise: ex.name, kind: "estimated 1RM", value: r1(e), previous: r1(h.e1rm) });
        else if (top > h.top) out.push({ date: String(w.date).slice(0, 10), exercise: ex.name, kind: "heaviest weight", value: top, previous: h.top });
      }
      hist.set(k, { n: h.n + 1, e1rm: Math.max(h.e1rm, e), top: Math.max(h.top, top) });
    }
  }
  // Newest first, one entry per exercise (its latest best).
  const seen = new Set(), latest = out.reverse().filter((x) => !seen.has(x.exercise.toLowerCase()) && seen.add(x.exercise.toLowerCase()));
  const list = latest.slice(0, limit);
  return {
    title: "New bests", enough: true, list, count: out.length, exercises: latest.length,
    method: `A best is an estimated 1RM at least 1% above, or a top weight above, every earlier workout of that exercise (needs 2 earlier workouts). Last ${days} days.`,
    summary: out.length ? `${out.length} new best${out.length === 1 ? "" : "s"} across ${latest.length} exercise${latest.length === 1 ? "" : "s"} in the last ${days} days, latest ${list[0].exercise} (${list[0].kind} ${list[0].value} kg).` : `No new bests in the last ${days} days.`,
    tone: out.length ? "ok" : "info",
  };
}

// ---------- 6. Recovery drivers ----------

// health: [{date, readiness_score, sleep_s}], gymDates: Set of YYYY-MM-DD.
export function recoveryDrivers(health, gymDates, now = Date.now(), days = 120) {
  const rows = health.filter((h) => tOf(h.date) > now - days * DAY && h.readiness_score != null);
  const prev = (d) => iso(tOf(d) - DAY);
  const sleepOk = rows.filter((h) => h.sleep_s != null && h.sleep_s >= 7 * 3600).map((h) => h.readiness_score);
  const sleepShort = rows.filter((h) => h.sleep_s != null && h.sleep_s < 7 * 3600).map((h) => h.readiness_score);
  const afterGym = rows.filter((h) => gymDates.has(prev(h.date))).map((h) => h.readiness_score);
  const afterRest = rows.filter((h) => !gymDates.has(prev(h.date))).map((h) => h.readiness_score);
  const sleep = compare(sleepOk, sleepShort), gym = compare(afterGym, afterRest);
  const drivers = [
    sleep.enough && { factor: "7+ hours of sleep", diff: r1(sleep.diff), margin: r1(sleep.margin), clear: sleep.clear, n: [sleep.n_a, sleep.n_b] },
    gym.enough && { factor: "Rest day before (vs gym)", diff: r1(-gym.diff), margin: r1(gym.margin), clear: gym.clear, n: [gym.n_b, gym.n_a] },
  ].filter(Boolean).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  const base = { title: "What drives your recovery", method: `Morning readiness compared across the last ${days} days: nights of 7+ hours vs shorter, and mornings after a gym day vs after a rest day. Margin ≈ 2 standard errors.` };
  if (!drivers.length) return { ...base, enough: false, summary: "Not enough mornings in each group yet." };
  const top = drivers[0];
  return {
    ...base, enough: true, drivers,
    summary: top.clear
      ? `${top.factor} is worth about ${Math.abs(top.diff)} readiness points (±${top.margin}), your biggest lever.`
      : `No clear driver yet: the biggest difference is ${top.factor.toLowerCase()} at ${Math.abs(top.diff)} points (±${top.margin}).`,
    tone: "info",
  };
}

// ---------- 7. Bad-day predictor ----------

// Each workout scored as working volume against the previous workout with the
// same name; mornings with readiness under `cut` vs the rest.
export function badDays(workouts, health, cutoff = 70) {
  const ready = new Map(health.filter((h) => h.readiness_score != null).map((h) => [String(h.date).slice(0, 10), h.readiness_score]));
  const ordered = [...workouts].filter((w) => w.name).sort((a, b) => (a.date < b.date ? -1 : 1));
  const last = new Map(), low = [], high = [];
  const vol = (w) => sum((w.exercises ?? []).flatMap(workingSets).map((s) => (s.weight_kg ?? 0) * s.reps));
  for (const w of ordered) {
    const v = vol(w), prev = last.get(w.name), r = ready.get(String(w.date).slice(0, 10));
    if (prev && prev > 0 && v > 0 && r != null) (r < cutoff ? low : high).push((v / prev - 1) * 100);
    if (v > 0) last.set(w.name, v);
  }
  const c = compare(low, high, 4);
  const base = { title: "Low-readiness days", method: `Working volume vs the previous workout of the same name, on mornings with readiness under ${cutoff} vs ${cutoff} or more.` };
  if (!c.enough) return { ...base, enough: false, summary: `Not enough workouts on low-readiness mornings yet (${low.length}; need 4).` };
  return {
    ...base, enough: true, low: { n: c.n_a, avg_pct: r1(c.mean_a) }, high: { n: c.n_b, avg_pct: r1(c.mean_b) }, diff: r1(c.diff), margin: r1(c.margin), clear: c.clear,
    tone: c.clear && c.diff < 0 ? "attention" : "info",
    summary: c.clear
      ? `On mornings under ${cutoff}, sessions average ${r1(c.diff)} percentage points ${c.diff < 0 ? "less" : "more"} volume than on better mornings (±${r1(c.margin)}).`
      : `Low-readiness mornings don't clearly hurt your sessions: ${r1(c.mean_a)}% vs ${r1(c.mean_b)}% volume change (±${r1(c.margin)}).`,
  };
}

// ---------- 8. Sleep consistency ----------

// Bedtimes as minutes after noon (so 11:30 pm and 12:30 am sit an hour apart).
const bedMinutes = (ms) => { if (ms == null) return null; const d = new Date(Number(ms)); return ((d.getUTCHours() * 60 + d.getUTCMinutes()) - 720 + 1440) % 1440; };
const wakeMinutes = (ms) => { if (ms == null) return null; const d = new Date(Number(ms)); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const clockOf = (afterNoon) => { const m = (afterNoon + 720) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(Math.round(m % 60)).padStart(2, "0")}`; };

// health rows carry sleep_start_ms / sleep_end_ms (Garmin's local timestamps).
export function sleepConsistency(health, now = Date.now(), days = 28) {
  const rows = health.filter((h) => tOf(h.date) > now - days * DAY && h.sleep_start_ms != null).map((h) => ({
    date: String(h.date).slice(0, 10), bed: bedMinutes(h.sleep_start_ms), wake: wakeMinutes(h.sleep_end_ms), hrv: h.hrv_last_night,
    weekend: [0, 6].includes(new Date(tOf(h.date)).getUTCDay()), // the night before Sat or Sun morning
  }));
  const base = { title: "Sleep consistency", method: `Bedtime and wake time over the last ${days} nights (Garmin). HRV is compared between nights within 30 minutes of your usual bedtime and the rest.` };
  if (rows.length < 10) return { ...base, enough: false, summary: `Not enough nights with sleep times (${rows.length}; need 10).` };
  const bed = stats(rows.map((r) => r.bed)), wakes = rows.filter((r) => r.wake != null), wake = stats(wakes.map((r) => r.wake));
  const sorted = rows.map((r) => r.bed).sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)];
  const onTime = rows.filter((r) => Math.abs(r.bed - median) <= 30 && r.hrv != null).map((r) => r.hrv);
  const offTime = rows.filter((r) => Math.abs(r.bed - median) > 30 && r.hrv != null).map((r) => r.hrv);
  const hrv = compare(onTime, offTime, 4);
  const wkd = stats(rows.filter((r) => !r.weekend).map((r) => r.bed)), wke = stats(rows.filter((r) => r.weekend).map((r) => r.bed));
  const shift = wkd && wke ? Math.round(wke.mean - wkd.mean) : null;
  const spread = Math.round(bed.sd);
  return {
    ...base, enough: true, nights: rows.length, usual_bedtime: clockOf(median), bedtime_spread_min: spread,
    usual_wake: wake ? clockOf((wake.mean - 720 + 1440) % 1440) : null, wake_spread_min: wake ? Math.round(wake.sd) : null,
    weekend_shift_min: shift, hrv: hrv.enough ? { on_time: r1(hrv.mean_a), off_time: r1(hrv.mean_b), diff: r1(hrv.diff), margin: r1(hrv.margin), clear: hrv.clear, n: [hrv.n_a, hrv.n_b] } : null,
    nights_list: rows.map((r) => ({ date: r.date, bed: r.bed, wake: r.wake })),
    tone: spread > 60 ? "warn" : spread > 40 ? "attention" : "ok",
    summary: `Usual bedtime ${clockOf(median)}, varying by about ${spread} minutes${shift != null && Math.abs(shift) >= 20 ? `; weekends ${Math.abs(shift)} minutes ${shift > 0 ? "later" : "earlier"}` : ""}.${hrv.enough ? hrv.clear ? ` On-time nights give ${hrv.diff > 0 ? "higher" : "lower"} HRV (${r1(hrv.mean_a)} vs ${r1(hrv.mean_b)} ms).` : " No clear HRV difference between on-time and late nights yet." : ""}`,
  };
}

// ---------- 9. Overreach flag ----------

// A day is "strained" when overnight HRV is below the usual range (mean − 1 SD
// of the 60 days before the last 14) and the acute load is at least 10% above
// its 28-day average. Three strained days in a row is a flag.
export function overreach(health, now = Date.now()) {
  const rows = health.filter((h) => tOf(h.date) <= now).sort((a, b) => (a.date < b.date ? -1 : 1));
  const baseRows = rows.filter((h) => tOf(h.date) <= now - 14 * DAY && tOf(h.date) > now - 74 * DAY && h.hrv_last_night != null);
  const base = { title: "Overreach check", method: "A day is strained when overnight HRV is below your usual range (mean − 1 SD of the 60 days before the last 14) and acute load is 10% or more above its 28-day average. Three in a row is a flag." };
  const b = stats(baseRows.map((h) => h.hrv_last_night));
  if (!b || b.n < 20) return { ...base, enough: false, summary: "Not enough HRV history for a baseline." };
  const floor = b.mean - b.sd;
  const days = rows.filter((h) => tOf(h.date) > now - 21 * DAY).map((h) => {
    const prior = rows.filter((x) => x.acute_load != null && tOf(x.date) <= tOf(h.date) && tOf(x.date) > tOf(h.date) - 28 * DAY).map((x) => x.acute_load);
    const ratio = h.acute_load != null && prior.length >= 14 ? h.acute_load / mean(prior) : null;
    return { date: String(h.date).slice(0, 10), hrv: h.hrv_last_night, load_ratio: ratio && r2(ratio), strained: h.hrv_last_night != null && h.hrv_last_night < floor && ratio != null && ratio >= 1.1 };
  });
  let streak = 0;
  for (const d of [...days].reverse()) { if (d.strained) streak++; else break; }
  const strained = days.filter((d) => d.strained).length;
  const status = streak >= 3 ? "flag" : streak >= 1 || strained >= 4 ? "watch" : "clear";
  return {
    ...base, enough: true, status, streak, strained_days_21: strained, hrv_floor: r1(floor), days,
    tone: status === "flag" ? "warn" : status === "watch" ? "attention" : "ok",
    summary: status === "flag" ? `${streak} days in a row with low HRV and high load: a lighter day or two would help.`
      : status === "watch" ? `${strained} strained day${strained === 1 ? "" : "s"} in the last 3 weeks${streak ? ", including today" : ""}. Worth watching.`
      : "No sign of overreaching: HRV and load aren't moving the wrong way together.",
  };
}

// ---------- 10. Volume per muscle vs a general range ----------

// Weekly direct sets plus secondary sets at SECONDARY_WEIGHT, averaged over
// the last 4 complete weeks. 10–20 hard sets a week is a common general guide
// for building muscle, not a personal prescription; it's shown as one.
export const SET_RANGE = [10, 20];
export function muscleRange(workouts, now = Date.now(), weeks = 4) {
  const thisMonday = tOf(mondayOf(iso(now)));
  const from = thisMonday - weeks * 7 * DAY;
  const totals = new Map();
  for (const w of workouts) {
    const t = tOf(w.date);
    if (t < from || t >= thisMonday) continue;
    for (const ex of w.exercises ?? []) {
      const n = workingSets(ex).length;
      if (!n) continue;
      const m = muscleOf(ex.name);
      if (m) totals.set(m, (totals.get(m) ?? 0) + n);
      for (const s of secondaryOf(ex.name)) totals.set(s, (totals.get(s) ?? 0) + n * SECONDARY_WEIGHT);
    }
  }
  const [lo, hi] = SET_RANGE;
  const muscles = [...totals].map(([muscle, t]) => {
    const per = r1(t / weeks);
    return { muscle, per_week: per, status: per < lo ? "under" : per > hi ? "over" : "in range" };
  }).sort((a, b) => a.per_week - b.per_week);
  const base = { title: "Sets per muscle", range: SET_RANGE, method: `Average weekly working sets over the last ${weeks} complete weeks; secondary work counts as ${SECONDARY_WEIGHT} of a set. ${lo}–${hi} sets a week is a general guide for muscle growth, not a personal target.` };
  if (!muscles.length) return { ...base, enough: false, summary: "No workouts in the last 4 complete weeks." };
  const under = muscles.filter((m) => m.status === "under");
  return {
    ...base, enough: true, muscles,
    tone: under.length > 3 ? "attention" : "ok",
    summary: under.length ? `${under.length} muscle group${under.length === 1 ? " is" : "s are"} under ${lo} sets a week: ${under.slice(0, 4).map((m) => `${m.muscle} ${m.per_week}`).join(", ")}.` : `Every trained muscle gets ${lo} or more sets a week.`,
  };
}

// ---------- 11. Running gap ----------

export function runningGap(runs, now = Date.now()) {
  const dates = runs.map((r) => String(r.date).slice(0, 10)).filter((d) => tOf(d) <= now).sort();
  const today = iso(now);
  const base = { title: "Running" };
  if (!dates.length) return { ...base, enough: false, summary: "No runs recorded." };
  const last = dates.at(-1), since = daysBetween(last, today);
  const recent = runs.filter((r) => tOf(r.date) > now - 28 * DAY);
  const minutes = Math.round(sum(recent.map((r) => Number(r.duration_s ?? 0))) / 60);
  return {
    ...base, enough: true, last_run: last, days_since: since, runs_28d: recent.length, minutes_28d: minutes,
    tone: since > 21 ? "warn" : since > 7 ? "attention" : "ok",
    summary: since === 0 ? `Ran today; ${recent.length} runs in the last 4 weeks.` : `${since} days since your last run (${nice(last)}). ${recent.length} runs, ${minutes} minutes in the last 4 weeks.`,
  };
}

// ---------- 12. Weekly scorecard ----------

// This week so far (Mon to today), last week, and the average of the 4 weeks
// before that. Totals for gym days, sets and run minutes; averages for sleep,
// readiness, steps and weight.
export function scorecard({ workouts, runs, health, weights }, now = Date.now()) {
  const mon = tOf(mondayOf(iso(now)));
  const ranges = { this_week: [mon, now + DAY], last_week: [mon - 7 * DAY, mon], prior_4: [mon - 35 * DAY, mon - 7 * DAY] };
  const inR = (d, [a, b]) => { const t = tOf(d); return t >= a && t < b; };
  const weighDays = dailyMeans(weights);
  const per = (key) => {
    const [a, b] = ranges[key], div = key === "prior_4" ? 4 : 1;
    const ws = workouts.filter((w) => inR(w.date, [a, b])), hs = health.filter((h) => inR(h.date, [a, b]));
    const avgOf = (k, f = (x) => x) => { const v = hs.map((h) => h[k]).filter((x) => x != null).map(Number); return v.length ? f(mean(v)) : null; };
    const wd = weighDays.filter((d) => d.t >= a && d.t < b && d.weight_kg != null);
    return {
      gym_days: r1(new Set(ws.map((w) => String(w.date).slice(0, 10))).size / div),
      sets: r1(sum(ws.map((w) => (w.exercises ?? []).flatMap(workingSets).length)) / div),
      run_min: Math.round(sum(runs.filter((r) => inR(r.date, [a, b])).map((r) => Number(r.duration_s ?? 0))) / 60 / div),
      sleep_h: avgOf("sleep_s", (s) => r1(s / 3600)),
      readiness: avgOf("readiness_score", Math.round),
      steps: avgOf("steps", (s) => Math.round(s / 100) * 100),
      weight: wd.length ? r1(mean(wd.map((d) => d.weight_kg))) : null,
    };
  };
  const cols = Object.fromEntries(Object.keys(ranges).map((k) => [k, per(k)]));
  const rows = [
    ["gym_days", "Gym days", "total"], ["sets", "Working sets", "total"], ["run_min", "Run minutes", "total"],
    ["sleep_h", "Sleep (h a night)", "average"], ["readiness", "Readiness", "average"], ["steps", "Steps a day", "average"], ["weight", "Weight (kg)", "average"],
  ].map(([key, labelText, kind]) => ({ key, label: labelText, kind, this_week: cols.this_week[key], last_week: cols.last_week[key], prior_4: cols.prior_4[key] }))
    .filter((r) => r.this_week != null || r.last_week != null || r.prior_4 != null);
  const lw = cols.last_week;
  const better = rows.filter((r) => r.last_week != null && r.prior_4 != null && r.key !== "weight" && r.last_week > r.prior_4 * 1.05).map((r) => r.label.toLowerCase());
  return {
    title: "Weekly scorecard", enough: true, week_start: iso(mon), rows,
    method: "This week so far, last week (Mon–Sun), and the weekly average of the 4 weeks before. Totals for training, daily averages for the rest.",
    summary: `Last week: ${lw.gym_days} gym days, ${lw.sets} working sets, ${lw.run_min} run minutes${lw.sleep_h != null ? `, ${lw.sleep_h} h sleep a night` : ""}${better.length ? `. Up on the 4 weeks before: ${better.join(", ")}` : ""}.`,
    tone: "info",
  };
}

// ---------- Headline ----------

// One sentence and three numbers, for the top of the page: the cut first (the
// main goal), then whatever else most needs attention.
export function headline(b) {
  const parts = [];
  const c = b.cut;
  if (c?.enough && c.phase === "before") parts.push(`Your cut starts ${nice(c.target.start)}. Until then your weight is ${c.rate_per_week > 0.1 ? "creeping up" : c.rate_per_week < -0.1 ? "already drifting down" : "steady"} (${c.rate_per_week > 0 ? "+" : "−"}${Math.abs(c.rate_per_week).toFixed(1)} kg a week)${c.recomp ? ", with fat falling and muscle rising" : ""}.`);
  else if (c?.enough) parts.push(c.recomp && c.rate_per_week > -c.target.loss_per_week[0]
    ? `Weight is ${c.rate_per_week > 0 ? "up" : "down"} ${Math.abs(c.rate_per_week).toFixed(1)} kg a week against a ${c.target.loss_per_week.join("–")} kg loss target, but fat is falling and muscle rising: more a recomposition than a cut so far.`
    : `Your weight is ${({ gaining: "going up", flat: "flat", "slower than planned": "falling slower than planned", "faster than planned": "falling faster than planned" })[c.verdict] ?? c.verdict}: ${c.rate_per_week > 0 ? "+" : "−"}${Math.abs(c.rate_per_week).toFixed(1)} kg a week against a ${c.target.loss_per_week.join("–")} kg loss target.`);
  const flags = [
    b.overreach?.status === "flag" && "HRV and load say ease off for a day or two",
    b.adherence?.enough && b.adherence.avg_pct < 75 && `you're doing ${b.adherence.avg_pct}% of the planned sets`,
    b.running?.enough && b.running.days_since > 21 && `no run for ${b.running.days_since} days`,
    b.sleep?.enough && b.sleep.bedtime_spread_min > 60 && "bedtimes vary by over an hour",
  ].filter(Boolean);
  if (flags.length) parts.push(`Also: ${flags.slice(0, 2).join(", and ")}.`);
  const stat = (key, value, unit, caption, tone) => ({ key, value, unit, caption, tone });
  return {
    sentence: parts.join(" ") || "Not enough data for a headline yet.",
    stats: [
      c?.enough && c.phase === "before" ? stat("cut", `${c.days_to_go}`, "days", `to the cut · now ${c.rate_per_week > 0 ? "+" : "−"}${Math.abs(c.rate_per_week).toFixed(1)} kg/wk`, c.tone) : null,
      c?.enough && c.phase !== "before" ? stat("cut", `${c.rate_per_week > 0 ? "+" : "−"}${Math.abs(c.rate_per_week).toFixed(2)}`, "kg/wk", `target −${c.target.loss_per_week.join(" to −")}`, c.tone) : null,
      b.adherence?.enough ? stat("adherence", `${b.adherence.avg_pct}`, "%", "of planned sets, 4 weeks", b.adherence.tone) : null,
      b.scorecard?.rows.find((r) => r.key === "sleep_h")?.last_week != null ? stat("sleep", `${b.scorecard.rows.find((r) => r.key === "sleep_h").last_week}`, "h", "sleep a night, last week", null) : null,
    ].filter(Boolean),
  };
}

// ---------- What stands out ----------

// The cut always leads (it's the goal). The other insights are ranked by how
// much they ask of Daniel: a warning first, then something to watch, then a
// clear finding or a win, then plain information. The top `n` get the big
// cards; the rest go in the compact grid.
const STANDOUT_KEYS = ["adherence", "strength", "prs", "recovery", "bad_days", "sleep", "overreach", "muscles", "running"];
export function standoutScore(x) {
  if (!x?.enough) return -1;
  const base = { warn: 3, attention: 2, ok: 1, info: 0.5 }[x.tone] ?? 0.5;
  const bonus = (x.clear || x.drivers?.some((d) => d.clear) || x.hrv?.clear ? 0.5 : 0) + (x.count > 0 ? 0.3 : 0) + (x.status === "flag" ? 1 : 0);
  return base + bonus;
}
export function standouts(b, n = 2) {
  const ranked = STANDOUT_KEYS.map((k) => ({ key: k, score: standoutScore(b[k]) })).filter((x) => x.score >= 0).sort((a, b2) => b2.score - a.score);
  return { featured: ["cut", ...ranked.slice(0, n).map((x) => x.key)], rest: ranked.slice(n).map((x) => x.key) };
}

// ---------- Executive view: three areas, KPIs against targets ----------

// Targets the scorecards are judged against. Set by Daniel in the
// "dashboard_targets" setting; these defaults are starting points, shown on
// the page as targets, not as measurements.
export const DEFAULT_TARGETS = { runs_per_week: 3, run_min_per_week: 90, adherence_pct: 85, sleep_h: 7.5, readiness: 75, gym_days_per_week: 4 };

// Twelve weeks (Mon–Sun, the current week so far last), one row per week.
export function weeklySeries({ workouts, runs, health, weights }, now = Date.now(), weeks = 12) {
  const mon = tOf(mondayOf(iso(now)));
  const days = dailyMeans(weights);
  return Array.from({ length: weeks }, (_, i) => {
    const a = mon - (weeks - 1 - i) * 7 * DAY, b = a + 7 * DAY;
    const inR = (d) => { const t = tOf(d); return t >= a && t < b; };
    const hs = health.filter((h) => inR(h.date));
    const avgOf = (k) => { const v = hs.map((h) => h[k]).filter((x) => x != null).map(Number); return v.length ? mean(v) : null; };
    const ws = workouts.filter((w) => inR(w.date)), rs = runs.filter((r) => inR(r.date));
    const wd = days.filter((d) => d.t >= a && d.t < b && d.weight_kg != null);
    const sl = avgOf("sleep_s");
    return {
      week: iso(a), partial: i === weeks - 1,
      runs: rs.length, run_min: Math.round(sum(rs.map((r) => Number(r.duration_s ?? 0))) / 60),
      gym_days: new Set(ws.map((w) => String(w.date).slice(0, 10))).size,
      sets: sum(ws.map((w) => (w.exercises ?? []).flatMap(workingSets).length)),
      sleep_h: sl == null ? null : r1(sl / 3600), readiness: avgOf("readiness_score") == null ? null : Math.round(avgOf("readiness_score")),
      hrv: avgOf("hrv_last_night") == null ? null : r1(avgOf("hrv_last_night")), rhr: avgOf("resting_hr") == null ? null : r1(avgOf("resting_hr")),
      load: avgOf("acute_load") == null ? null : Math.round(avgOf("acute_load")),
      weight: wd.length ? r1(mean(wd.map((d) => d.weight_kg))) : null,
    };
  });
}

// A KPI against its target: "ok" when met, "attention" when within 15%,
// "warn" beyond. `higher` says which way is better.
export function kpiStatus(value, target, higher = true) {
  if (value == null || target == null) return "info";
  const gap = higher ? (value - target) / target : (target - value) / target;
  return gap >= 0 ? "ok" : gap >= -0.15 ? "attention" : "warn";
}

// Usual range: mean ± 1 SD of the 60 days before the last 14.
function usualRange(health, key, now) {
  const v = health.filter((h) => h[key] != null && tOf(h.date) <= now - 14 * DAY && tOf(h.date) > now - 74 * DAY).map((h) => Number(h[key]));
  const s = stats(v);
  return s && s.n >= 20 ? { lo: r1(s.mean - s.sd), hi: r1(s.mean + s.sd), mean: r1(s.mean) } : null;
}

export function areas(b, health, now = Date.now(), targets = DEFAULT_TARGETS) {
  const ser = b.series ?? [], full = ser.filter((w) => !w.partial), last4 = full.slice(-4), prev4 = full.slice(-8, -4);
  const avg4 = (k, rows = last4) => { const v = rows.map((w) => w[k]).filter((x) => x != null); return v.length ? r1(mean(v)) : null; };
  const delta = (k) => { const a = avg4(k), p = avg4(k, prev4); return a != null && p != null ? r1(a - p) : null; };
  const spark = (k) => ser.map((w) => w[k]);
  const K = (key, label, value, unit, target, targetText, status, d, sp) => ({ key, label, value, unit, target, target_text: targetText, status, delta: d, spark: sp });

  // Fitness: running and overall training load.
  const runsWk = avg4("runs"), runMin = avg4("run_min"), loadNow = b.overreach?.days?.at(-1)?.load_ratio ?? null;
  const gap = b.running?.days_since;
  const fitness = {
    title: "Fitness", color: "--run",
    kpis: [
      K("runs", "Runs a week", runsWk, "", targets.runs_per_week, `target ${targets.runs_per_week}`, kpiStatus(runsWk, targets.runs_per_week), delta("runs"), spark("runs")),
      K("run_min", "Run minutes a week", runMin, "min", targets.run_min_per_week, `target ${targets.run_min_per_week}`, kpiStatus(runMin, targets.run_min_per_week), delta("run_min"), spark("run_min")),
      K("load", "Training load", loadNow != null ? `×${loadNow}` : null, "", null, "healthy range ×0.8–1.3", loadNow == null ? "info" : loadNow > 1.3 || loadNow < 0.8 ? "attention" : "ok", null, spark("load")),
      K("gap", "Days since a run", gap ?? null, "days", 7, "target under 7", gap == null ? "info" : gap <= 7 ? "ok" : gap <= 21 ? "attention" : "warn", null, null),
    ],
    trend: { key: "run_min", label: "Run minutes per week", target: targets.run_min_per_week, type: "bar", color: "--run" },
  };
  fitness.headline = gap == null ? "No runs recorded yet."
    : gap > 21 ? `Running has stopped: ${gap} days since the last run, so all training load now comes from the gym.`
    : runMin >= targets.run_min_per_week ? `Running is on target: ${runMin} minutes a week over the last 4 weeks.`
    : `Running is below target: ${runMin ?? 0} of ${targets.run_min_per_week} minutes a week over the last 4 weeks.`;
  fitness.tone = fitness.kpis.some((k) => k.status === "warn") ? "warn" : fitness.kpis.some((k) => k.status === "attention") ? "attention" : "ok";

  // Strength: plan delivery and progression.
  const a = b.adherence, st = b.strength, gymWk = avg4("gym_days"), setsWk = avg4("sets");
  const strength = {
    title: "Strength", color: "--gym",
    kpis: [
      K("adherence", "Plan delivered", a?.enough ? a.avg_pct : null, "%", targets.adherence_pct, `target ${targets.adherence_pct}% of planned sets`, a?.enough ? kpiStatus(a.avg_pct, targets.adherence_pct) : "info", a?.enough ? a.weeks.at(-1).pct - a.weeks[0].pct : null, a?.enough ? a.weeks.map((w) => w.pct) : null),
      K("progress", "Lifts progressing", st?.enough ? `${st.up}/${st.up + st.flat + st.down}` : null, "", null, "12 weeks, estimated 1-rep max", st?.enough ? (st.down > st.up ? "warn" : st.up >= (st.up + st.flat + st.down) / 2 ? "ok" : "attention") : "info", null, null),
      K("gym_days", "Gym days a week", gymWk, "", targets.gym_days_per_week, `target ${targets.gym_days_per_week}`, kpiStatus(gymWk, targets.gym_days_per_week), delta("gym_days"), spark("gym_days")),
      K("prs", "New bests, 30 days", b.prs?.count ?? 0, "", null, `${b.prs?.exercises ?? 0} exercises`, (b.prs?.count ?? 0) > 0 ? "ok" : "info", null, null),
    ],
    trend: { key: "sets", label: "Working sets per week", target: a?.enough ? a.planned_per_week : null, type: "bar", color: "--gym" },
  };
  const behind = a?.enough ? a.behind[0] : null;
  strength.headline = st?.enough && a?.enough
    ? `${st.up} of ${st.up + st.flat + st.down} main lifts are stronger over 12 weeks, on ${a.avg_pct}% of the planned sets${behind && behind.pct < 70 ? `; ${behind.muscle} is the gap at ${behind.pct}%` : ""}.`
    : st?.summary ?? a?.summary ?? "Not enough gym data yet.";
  strength.tone = strength.kpis.some((k) => k.status === "warn") ? "warn" : strength.kpis.some((k) => k.status === "attention") ? "attention" : "ok";

  // Health: Garmin recovery metrics and body weight.
  const hrvR = usualRange(health, "hrv_last_night", now), rhrR = usualRange(health, "resting_hr", now);
  const recent = (k, n = 7) => { const v = health.filter((h) => h[k] != null && tOf(h.date) > now - n * DAY).map((h) => Number(h[k])); return v.length ? r1(mean(v)) : null; };
  const hrv7 = recent("hrv_last_night"), rhr7 = recent("resting_hr"), sleep7 = recent("sleep_s") != null ? r1(recent("sleep_s") / 3600) : null, ready7 = recent("readiness_score") != null ? Math.round(recent("readiness_score")) : null;
  const inRange = (v, r, higher) => (v == null || !r ? "info" : higher ? (v >= r.lo ? "ok" : v >= r.lo - (r.hi - r.lo) / 2 ? "attention" : "warn") : (v <= r.hi ? "ok" : v <= r.hi + (r.hi - r.lo) / 2 ? "attention" : "warn"));
  const health_ = {
    title: "Health", color: "--hrv",
    kpis: [
      K("hrv", "HRV, 7-day average", hrv7, "ms", hrvR?.lo, hrvR ? `usual ${hrvR.lo}–${hrvR.hi}` : "no baseline yet", inRange(hrv7, hrvR, true), delta("hrv"), spark("hrv")),
      K("rhr", "Resting HR, 7-day", rhr7, "bpm", rhrR?.hi, rhrR ? `usual ${rhrR.lo}–${rhrR.hi}` : "no baseline yet", inRange(rhr7, rhrR, false), delta("rhr"), spark("rhr")),
      K("sleep", "Sleep a night", sleep7, "h", targets.sleep_h, `target ${targets.sleep_h} h`, kpiStatus(sleep7, targets.sleep_h), delta("sleep_h"), spark("sleep_h")),
      K("readiness", "Readiness, 7-day", ready7, "", targets.readiness, `target ${targets.readiness}`, kpiStatus(ready7, targets.readiness), delta("readiness"), spark("readiness")),
    ],
    trend: { key: "hrv", label: "HRV per week (ms)", band: hrvR, type: "line", color: "--hrv" },
  };
  const low = [hrv7 != null && hrvR && hrv7 < hrvR.lo && "HRV is below your usual range", rhr7 != null && rhrR && rhr7 > rhrR.hi && "resting HR is above normal", sleep7 != null && sleep7 < targets.sleep_h - 0.5 && `sleep is ${sleep7} h against ${targets.sleep_h}`].filter(Boolean);
  const top = b.recovery?.enough && b.recovery.drivers[0]?.clear ? ` Your biggest lever: ${b.recovery.drivers[0].factor.toLowerCase()} (worth ${Math.abs(b.recovery.drivers[0].diff)} readiness points).` : "";
  health_.headline = (low.length ? `Recovery is under pressure: ${low.join(", and ")}.` : "Recovery markers are in your normal range.") + top;
  health_.tone = health_.kpis.some((k) => k.status === "warn") ? "warn" : health_.kpis.some((k) => k.status === "attention") ? "attention" : "ok";
  return { fitness, strength, health: health_, targets };
}

// Four lines for the top of the page: the goal first, then one per area.
export function executiveSummary(b) {
  const c = b.cut, ar = b.areas;
  const goal = !c?.enough ? null : c.phase === "before"
    ? { area: "Goal", tone: c.tone, text: `Fat-loss cut starts ${nice(c.target.start)} at 0.4–0.5 kg a week; weight is ${c.rate_per_week > 0.1 ? "creeping up" : c.rate_per_week < -0.1 ? "already easing down" : "steady"} at ${c.rate_per_week > 0 ? "+" : "−"}${Math.abs(c.rate_per_week).toFixed(1)} kg a week in the run-up.` }
    : { area: "Goal", tone: c.tone, text: c.summary };
  return [goal, ...["fitness", "strength", "health"].map((k) => ar?.[k] && { area: ar[k].title, tone: ar[k].tone, text: ar[k].headline })].filter(Boolean);
}

// ---------- Everything together ----------

export function buildBoard({ weights, health, workouts, runs, volumeRows, cut = DEFAULT_CUT, targets = DEFAULT_TARGETS }, now = Date.now()) {
  const gymDates = new Set(workouts.map((w) => String(w.date).slice(0, 10)));
  const b = {
    cut: cutProgress(weights, cut, now),
    adherence: adherence(volumeRows),
    strength: strength(workouts, now),
    prs: prs(workouts, now),
    recovery: recoveryDrivers(health, gymDates, now),
    bad_days: badDays(workouts, health),
    sleep: sleepConsistency(health, now),
    overreach: overreach(health, now),
    muscles: muscleRange(workouts, now),
    running: runningGap(runs, now),
    scorecard: scorecard({ workouts, runs, health, weights }, now),
  };
  b.projection = projection(b.cut, now);
  b.headline = headline(b);
  b.standouts = standouts(b);
  b.series = weeklySeries({ workouts, runs, health, weights }, now);
  b.areas = areas(b, health, now, targets);
  b.executive = executiveSummary(b);
  return b;
}

// Garmin's raw payload holds sleep times and steps; read them defensively (a
// missing or odd field gives null, never an error).
const rawNum = (path) => `case when (${path}) ~ '^[0-9]+$' then (${path})::bigint end`;

export async function insightsBoard(today, now = Date.now()) {
  const plan = await getLiftingPlan();
  const [weights, health, workouts, runs, holds, cutSetting, targetSetting] = await Promise.all([
    query(`select measured_at, weight_kg, fat_ratio, muscle_kg from weights where measured_at >= $1::date - 180 order by measured_at`, [today]),
    query(`select date::text, readiness_score, hrv_last_night, acute_load, sleep_s, sleep_score, resting_hr,
             ${rawNum("raw->'sleep'->'dailySleepDTO'->>'sleepStartTimestampLocal'")} as sleep_start_ms,
             ${rawNum("raw->'sleep'->'dailySleepDTO'->>'sleepEndTimestampLocal'")} as sleep_end_ms,
             ${rawNum("raw->'summary'->>'totalSteps'")} as steps
           from health_daily where date >= $1::date - 150 order by date`, [today]),
    workoutsSince(120, plan),
    query(`select date::text, duration_s, distance_km from activities where is_run order by date`),
    exerciseHolds(),
    getSetting("cut_goal"),
    getSetting("dashboard_targets"),
  ]);
  const isHeld = (name) => !!holdFor(holds, name);
  const volumeRows = plan?.sessions ? muscleVolumeVsPlan(plan, workouts, today, 4, isHeld) : [];
  const num = (rows, keys) => rows.map((r) => ({ ...r, ...Object.fromEntries(keys.map((k) => [k, r[k] == null ? null : Number(r[k])])) }));
  return buildBoard({
    weights: num(weights, ["weight_kg", "fat_ratio", "muscle_kg"]),
    health: num(health, ["sleep_start_ms", "sleep_end_ms", "steps"]),
    workouts, runs: num(runs, ["duration_s", "distance_km"]), volumeRows,
    cut: { ...DEFAULT_CUT, ...(cutSetting ?? {}) },
    targets: { ...DEFAULT_TARGETS, ...(targetSetting ?? {}) },
  }, now);
}
