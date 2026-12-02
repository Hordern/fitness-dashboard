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

export function goalValue(measure, { body, health, runs, gymDays, cross, now = Date.now() }) {
  const since = (d) => new Date(now - d * DAY).toISOString().slice(0, 10);
  switch (measure) {
    case "weight_7d": return body?.weight_7d?.avg != null ? { value: `${body.weight_7d.avg.toFixed(1)} kg`, n: body.weight_7d.n } : null;
    case "body_fat_30d": return body?.fat_30d?.enough ? { value: `${body.fat_30d.verdict} (${body.fat_30d.change > 0 ? "+" : ""}${body.fat_30d.change} ± ${body.fat_30d.margin} pts)`, n: body.fat_30d.n } : null;
    case "runs_per_week": { const r = runs.filter((x) => String(x.date).slice(0, 10) > since(28)); return { value: `${r1(r.length / 4)} a week`, n: r.length }; }
    case "run_minutes_per_week": { const r = runs.filter((x) => String(x.date).slice(0, 10) > since(28)); return { value: `${Math.round(r.reduce((a, x) => a + Number(x.duration_s ?? 0), 0) / 60 / 4)} min a week`, n: r.length }; }
    case "readiness_7d": { const h = health.filter((x) => String(x.date).slice(0, 10) > since(7) && x.readiness_score != null); return h.length ? { value: `${Math.round(h.reduce((a, x) => a + x.readiness_score, 0) / h.length)}`, n: h.length } : null; }
    case "gym_days_per_week": { const g = gymDays.filter((d) => d > since(28)); return { value: `${r1(g.length / 4)} a week`, n: g.length }; }
    case "strength": return cross?.strength?.enough ? { value: `${cross.strength.up} lifts up, ${cross.strength.flat} level, ${cross.strength.down} down`, n: cross.strength.exercises_compared } : null;
    default: return null;
  }
}
