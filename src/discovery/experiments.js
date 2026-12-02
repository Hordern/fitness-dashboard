// Personal experiments (v2 spec, stage 7). Daniel proposes one: hypothesis,
// baseline period, intervention, duration, measures, confounders, constraints,
// stop conditions. He approves it to start and can stop it any time. The system
// never changes the plan or nutrition to run one: the intervention is his. At
// the review date the measures are compared with the baseline. A difference
// inside its uncertainty, or too little data, makes the result inconclusive.
// Outcomes are personal observations, not proof of cause.

import { query } from "../db.js";

const DAY = 86_400_000;
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
const r1 = (v) => Math.round(v * 10) / 10;

// Each measure: how to read it, and whether it's a daily reading or a weekly total.
export const MEASURES = {
  hrv: { label: "Overnight HRV (ms)", per: "day", sql: `select date::text as d, hrv_last_night::float as v from health_daily where hrv_last_night is not null and date between $1 and $2` },
  resting_hr: { label: "Resting HR (bpm)", per: "day", sql: `select date::text as d, resting_hr::float as v from health_daily where resting_hr is not null and date between $1 and $2` },
  sleep_score: { label: "Sleep score", per: "day", sql: `select date::text as d, sleep_score::float as v from health_daily where sleep_score is not null and date between $1 and $2` },
  weight: { label: "Weight (kg)", per: "day", sql: `select measured_at::date::text as d, avg(weight_kg)::float as v from weights where measured_at::date between $1 and $2 group by 1` },
  gym_days: { label: "Gym days per week", per: "week", sql: `select date::text as d, 1::float as v from gym_sessions where date between $1 and $2 group by date` },
  working_sets: { label: "Working sets per week", per: "week", sql: `select s.date::text as d, count(*)::float as v from gym_sessions s, jsonb_array_elements(s.exercises) e, jsonb_array_elements(e->'sets') st
    where s.date between $1 and $2 and coalesce(st->>'type', 'default') = 'default' and (st->>'reps')::int > 0 group by s.date` },
};

// Compares two periods of values: means, difference and its margin (2 standard
// errors). Too few values in either period gives no verdict.
export function compareMeasure(base, test, { min = 7 } = {}) {
  if (base.length < min || test.length < min) return { enough: false, base_n: base.length, test_n: test.length };
  const st = (xs) => { const m = xs.reduce((a, x) => a + x, 0) / xs.length; return { m, se: Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1) / xs.length) }; };
  const a = st(base), b = st(test);
  const diff = b.m - a.m, margin = 2 * Math.sqrt(a.se ** 2 + b.se ** 2);
  return { enough: true, base: r1(a.m), test: r1(b.m), diff: r1(diff), margin: r1(margin), base_n: base.length, test_n: test.length,
    verdict: Math.abs(diff) <= margin ? "no clear change" : diff > 0 ? "higher" : "lower" };
}

// Daily readings as they are; weekly measures summed per Monday-to-Sunday week (weeks with nothing count as 0).
function series(rows, per, from, to) {
  if (per === "day") return rows.map((r) => r.v);
  const weeks = [];
  for (let s = from; s <= to; s = addDays(s, 7)) {
    const e = addDays(s, 6) < to ? addDays(s, 6) : to;
    weeks.push(rows.filter((r) => r.d >= s && r.d <= e).reduce((a, r) => a + r.v, 0));
  }
  return weeks;
}

async function measure(key, from, to) {
  const m = MEASURES[key];
  return series(await query(m.sql, [from, to]), m.per, from, to);
}

export async function createExperiment(x, by) {
  const need = ["title", "hypothesis", "intervention", "baseline_from", "baseline_to", "start_date", "weeks"];
  for (const k of need) if (!x[k]) throw new Error(`${k} is required`);
  const measures = (Array.isArray(x.measures) ? x.measures : String(x.measures ?? "").split(",")).map((s) => s.trim()).filter(Boolean);
  if (!measures.length || measures.some((m) => !MEASURES[m])) throw new Error(`Measures must be some of: ${Object.keys(MEASURES).join(", ")}`);
  const weeks = Number(x.weeks);
  if (!(weeks >= 1 && weeks <= 26)) throw new Error("Weeks must be 1 to 26");
  if (x.baseline_to >= x.start_date) throw new Error("The baseline must end before the experiment starts");
  const review_on = addDays(x.start_date, weeks * 7);
  const [row] = await query(
    `insert into experiments (title, hypothesis, intervention, baseline_from, baseline_to, start_date, weeks, measures, confounders, constraints, stop_conditions, review_on, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id, status, review_on::text`,
    [x.title, x.hypothesis, x.intervention, x.baseline_from, x.baseline_to, x.start_date, weeks, measures, x.confounders || null, x.constraints || null, x.stop_conditions || null, review_on, by]);
  return row;
}

export async function approveExperiment(id) {
  const [row] = await query(`update experiments set status = 'running', approved_at = now() where id = $1 and status = 'proposed' returning id, status`, [id]);
  if (!row) throw new Error("Only a proposed experiment can be approved");
  return row;
}

export async function stopExperiment(id, reason) {
  const [row] = await query(`update experiments set status = 'stopped', stopped_at = now(), conclusion = $2 where id = $1 and status in ('proposed', 'running') returning id, status`, [id, reason || "Stopped by Daniel"]);
  if (!row) throw new Error("Only a proposed or running experiment can be stopped");
  return row;
}

// At the review date: compare each measure with the baseline and conclude.
export async function evaluateExperiments(today) {
  const due = await query(`select id, baseline_from::text, baseline_to::text, start_date::text, review_on::text, measures, confounders from experiments where status = 'running' and review_on <= $1`, [today]);
  for (const x of due) {
    const end = addDays(x.review_on, -1);
    const result = {};
    for (const key of x.measures) {
      const per = MEASURES[key].per;
      result[key] = { label: MEASURES[key].label, ...compareMeasure(await measure(key, x.baseline_from, x.baseline_to), await measure(key, x.start_date, end), { min: per === "day" ? 7 : 2 }) };
    }
    const clear = Object.values(result).filter((r) => r.enough && r.verdict !== "no clear change");
    const missing = Object.values(result).filter((r) => !r.enough);
    const conclusion = missing.length
      ? `Inconclusive: not enough data for ${missing.map((r) => r.label).join(", ")}.`
      : clear.length ? `${clear.map((r) => `${r.label} ${r.verdict} (${r.base} → ${r.test}, ±${r.margin})`).join("; ")}. A personal observation, not proof: illness, sleep, diet${x.confounders ? `, ${x.confounders}` : ""} weren't controlled.`
        : "Inconclusive: no measure changed by more than its uncertainty.";
    await query(`update experiments set status = 'completed', result = $2, conclusion = $3 where id = $1`, [x.id, JSON.stringify(result), conclusion]);
  }
  return due.length;
}

export const listExperiments = () => query(`select id, title, hypothesis, intervention, baseline_from::text, baseline_to::text, start_date::text, weeks, measures,
  confounders, constraints, stop_conditions, review_on::text, status, result, conclusion from experiments order by created_at desc limit 10`);
