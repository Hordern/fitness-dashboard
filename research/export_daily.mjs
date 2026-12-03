// Phase B (B2): one row per calendar day of every signal the dashboard actually
// stores, for offline research. Read-only. The CSV holds health data, so it is
// written OUTSIDE the repo (default ~/Projects/health-dashboard-captures/phase-b/data).
//
//   node research/export_daily.mjs [outDir]
//
// The feature dictionary (features.json, in the repo) says where each column
// comes from; this script is the only place those paths are read.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { query } from "../src/db.js";
import { workoutTotals } from "../src/lifting/totals.js";

const outDir = process.argv[2] ?? `${homedir()}/Projects/health-dashboard-captures/phase-b/data`;
const num = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const TZ = process.env.TZ ?? "Australia/Melbourne"; // the app's own default (src/insights/body.js)
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// NightSignal-style overnight HR: mean of sleep HR samples timed 00:00–06:59
// local. Garmin gives 2-minute samples in GMT; the local offset is taken from
// the same night's sleep start (local minus GMT), so daylight saving is handled.
function overnightHr(sleep) {
  const dto = sleep?.dailySleepDTO, samples = sleep?.sleepHeartRate;
  if (!Array.isArray(samples) || !dto?.sleepStartTimestampLocal || !dto?.sleepStartTimestampGMT) return null;
  const offset = dto.sleepStartTimestampLocal - dto.sleepStartTimestampGMT;
  const vals = samples.filter((s) => s?.value > 0 && new Date(s.startGMT + offset).getUTCHours() < 7).map((s) => s.value);
  return vals.length >= 30 ? Math.round(mean(vals) * 10) / 10 : null; // at least an hour of samples
}

const days = new Map();
const day = (d) => days.get(d) ?? days.set(d, { date: d }).get(d);

for (const r of await query(`select date::text, resting_hr, hrv_last_night, readiness_score, acute_load, sleep_score, sleep_s, deep_s, rem_s, awake_s,
    body_battery_wake, body_battery_high, body_battery_low, raw from health_daily order by date`)) {
  const s = r.raw?.sleep, dto = s?.dailySleepDTO, sum = r.raw?.summary;
  Object.assign(day(r.date), {
    resting_hr: num(r.resting_hr),
    overnight_hr: overnightHr(s),
    sleep_avg_hr: num(dto?.avgHeartRate),
    hrv_overnight: num(r.hrv_last_night),
    hrv_weekly_avg: num(r.raw?.hrv?.hrvSummary?.weeklyAvg),
    readiness: num(r.readiness_score),
    acute_load: num(r.acute_load),
    sleep_score: num(r.sleep_score),
    sleep_h: r.sleep_s == null ? null : Math.round((r.sleep_s / 3600) * 100) / 100,
    deep_h: r.deep_s == null ? null : Math.round((r.deep_s / 3600) * 100) / 100,
    rem_h: r.rem_s == null ? null : Math.round((r.rem_s / 3600) * 100) / 100,
    awake_h: r.awake_s == null ? null : Math.round((r.awake_s / 3600) * 100) / 100,
    sleep_resp: num(dto?.averageRespirationValue),
    waking_resp: num(sum?.avgWakingRespirationValue),
    sleep_spo2: num(dto?.averageSpO2Value),
    sleep_stress: num(dto?.avgSleepStress),
    day_stress: num(sum?.averageStressLevel) > 0 ? num(sum.averageStressLevel) : null, // Garmin uses -1/-2 for "not measured"
    body_battery_wake: num(r.body_battery_wake),
    body_battery_high: num(r.body_battery_high),
    body_battery_low: num(r.body_battery_low),
    steps: num(sum?.totalSteps),
    vigorous_min: num(sum?.vigorousIntensityMinutes),
    skin_temp_available: s?.skinTempDataExists === true ? 1 : 0,
    garmin_device: s?.dailySleepDTO?.sleepNeed?.deviceId ?? r.raw?.readiness?.[0]?.deviceId ?? null,
  });
}

for (const a of await query(`select date::text, is_run, duration_s, distance_km, avg_hr, raw from activities order by date`)) {
  const d = day(a.date), min = num(a.duration_s) / 60 || 0, load = num(a.raw?.activityTrainingLoad) ?? 0;
  d.activity_load = Math.round(((d.activity_load ?? 0) + load) * 10) / 10;
  if (a.is_run) {
    d.run_min = Math.round(((d.run_min ?? 0) + min) * 10) / 10;
    d.run_km = Math.round(((d.run_km ?? 0) + (num(a.distance_km) ?? 0)) * 100) / 100;
  } else d.strength_min = Math.round(((d.strength_min ?? 0) + min) * 10) / 10;
}

for (const g of await query(`select date::text, exercises from gym_sessions order by date`)) {
  const d = day(g.date), t = workoutTotals(g.exercises ?? []);
  d.gym_working_sets = (d.gym_working_sets ?? 0) + t.working_sets;
  d.gym_working_volume_kg = (d.gym_working_volume_kg ?? 0) + t.working_volume_kg;
}

// Withings: one mean per local day (same rule as the dashboard's daily weight).
for (const w of await query(`select (measured_at at time zone $1)::date::text d, avg(weight_kg)::float kg, count(*)::int n from weights group by 1 order by 1`, [TZ]))
  Object.assign(day(w.d), { weight_kg: Math.round(w.kg * 100) / 100, weigh_ins: w.n });

for (const c of await query(`select date::text, rpe, pain_during, pain_next_morning from checkins order by date`))
  Object.assign(day(c.date), { rpe: num(c.rpe), pain_during: num(c.pain_during), pain_next_morning: num(c.pain_next_morning) });

// A full calendar from the first Garmin day, so missing days are explicit rows.
const garminDays = [...days.values()].filter((d) => "resting_hr" in d).map((d) => d.date).sort();
const rows = [];
for (let t = Date.parse(garminDays[0] + "T00:00:00Z"), end = Date.parse(garminDays.at(-1) + "T00:00:00Z"); t <= end; t += 864e5) {
  const iso = new Date(t).toISOString().slice(0, 10);
  rows.push({ ...(days.get(iso) ?? {}), date: iso });
}
// Training columns: no session that day is a real zero, not missing.
for (const r of rows) for (const k of ["run_min", "run_km", "strength_min", "activity_load", "gym_working_sets", "gym_working_volume_kg"]) r[k] ??= 0;

const cols = [...new Set(rows.flatMap(Object.keys))];
cols.splice(cols.indexOf("date"), 1); cols.unshift("date");
const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => r[c] ?? "").join(","))].join("\n") + "\n";
mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/daily.csv`, csv);
// Weight history before Garmin starts is useful context; kept in its own file.
const allWeights = await query(`select (measured_at at time zone $1)::date::text date, round(avg(weight_kg)::numeric, 2)::float weight_kg from weights group by 1 order by 1`, [TZ]);
writeFileSync(`${outDir}/weight_daily.csv`, "date,weight_kg\n" + allWeights.map((w) => `${w.date},${w.weight_kg}`).join("\n") + "\n");
console.log(`daily.csv: ${rows.length} days (${rows[0].date} to ${rows.at(-1).date}), ${cols.length - 1} columns; weight_daily.csv: ${allWeights.length} days → ${outDir}`);
process.exit(0);
