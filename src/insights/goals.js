// Goal measures: what a goal can be tracked by, and its current value from data
// the dashboard already has. Daniel picks the measure and sets the target; the
// card shows "now" next to it. Nothing is inferred: no data, no value.

const DAY = 86_400_000;
const r1 = (v) => Math.round(v * 10) / 10;

export const GOAL_MEASURES = {
  weight_7d: "Weight, 7-day average (kg)",
  body_fat_30d: "Body fat trend, 30 days",
  runs_per_week: "Runs per week, last 4 weeks",
  run_minutes_per_week: "Running minutes per week, last 4 weeks",
  readiness_7d: "Readiness, 7-day average",
  gym_days_per_week: "Gym days per week, last 4 weeks",
  strength: "Strength, last 6 weeks vs the 6 before",
};

// Which area a measure belongs to, so body-composition, strength, running and
// recovery goals stay distinct (v1.4 R14-06).
export const GOAL_AREAS = {
  weight_7d: "Body composition", body_fat_30d: "Body composition",
  strength: "Strength", gym_days_per_week: "Strength",
  runs_per_week: "Running", run_minutes_per_week: "Running",
  readiness_7d: "Recovery",
};

// Measures with a single number: their target and baseline must be numbers in
// the measure's unit, so progress can be calculated rather than guessed.
export const NUMERIC_MEASURES = ["weight_7d", "runs_per_week", "run_minutes_per_week", "readiness_7d", "gym_days_per_week"];

// How far the current value has moved from baseline toward target, 0–100%
// (negative if it moved the other way). Null unless all three are numbers.
export function goalProgress(baseline, target, now) {
  const [b, t, n] = [baseline, target, now].map((x) => (x == null || x === "" ? NaN : Number(x)));
  if (![b, t, n].every(Number.isFinite) || t === b) return null;
  return Math.round(((n - b) / (t - b)) * 100);
}

export function goalValue(measure, { body, health, runs, gymDays, cross, now = Date.now() }) {
  const since = (d) => new Date(now - d * DAY).toISOString().slice(0, 10);
  switch (measure) {
    case "weight_7d": return body?.weight_7d?.avg != null ? { value: `${body.weight_7d.avg.toFixed(1)} kg`, number: body.weight_7d.avg, n: body.weight_7d.n } : null;
    case "body_fat_30d": return body?.fat_30d?.enough ? { value: `${body.fat_30d.verdict} (${body.fat_30d.change > 0 ? "+" : ""}${body.fat_30d.change} ± ${body.fat_30d.margin} pts)`, n: body.fat_30d.n } : null;
    case "runs_per_week": { const r = runs.filter((x) => String(x.date).slice(0, 10) > since(28)); return { value: `${r1(r.length / 4)} a week`, number: r1(r.length / 4), n: r.length }; }
    case "run_minutes_per_week": { const r = runs.filter((x) => String(x.date).slice(0, 10) > since(28)); const m = Math.round(r.reduce((a, x) => a + Number(x.duration_s ?? 0), 0) / 60 / 4); return { value: `${m} min a week`, number: m, n: r.length }; }
    case "readiness_7d": { const h = health.filter((x) => String(x.date).slice(0, 10) > since(7) && x.readiness_score != null); const v = h.length ? Math.round(h.reduce((a, x) => a + x.readiness_score, 0) / h.length) : null; return h.length ? { value: `${v}`, number: v, n: h.length } : null; }
    case "gym_days_per_week": { const g = gymDays.filter((d) => d > since(28)); return { value: `${r1(g.length / 4)} a week`, number: r1(g.length / 4), n: g.length }; }
    case "strength": return cross?.strength?.enough ? { value: `${cross.strength.up} lifts up, ${cross.strength.flat} level, ${cross.strength.down} down`, n: cross.strength.exercises_compared } : null;
    default: return null;
  }
}
