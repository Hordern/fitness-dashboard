// The insights board: pure functions, checked on small made-up data.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const B = await import("../src/insights/board.js");

const DAY = 86_400_000, now = Date.parse("2026-12-31T12:00:00Z"); // a Thursday
const day = (d) => new Date(now - d * DAY).toISOString().slice(0, 10);
const cut = { start: "2026-12-13", rate_kg_per_week: [0.4, 0.5], target_kg: 78 };

// Weigh-ins: a straight line at `perWeek` kg/week with a little alternating noise.
const weighIns = (perWeek, days = 40, fat = 18, fatPerWeek = 0, muscle = 64, musclePerWeek = 0) =>
  Array.from({ length: days }, (_, i) => ({
    measured_at: `${day(i)}T07:00:00Z`,
    weight_kg: 82 - (perWeek / 7) * i + (i % 2 ? 0.15 : -0.15),
    fat_ratio: fat - (fatPerWeek / 7) * i, muscle_kg: muscle - (musclePerWeek / 7) * i,
  }));

test("cut: losing 0.45 kg a week is on track", () => {
  const c = B.cutProgress(weighIns(-0.45), cut, now);
  assert.equal(c.enough, true);
  assert.equal(c.verdict, "on track");
  assert.ok(Math.abs(c.rate_per_week + 0.45) < 0.05);
});

test("cut: gaining 0.5 kg a week is called gaining, and fat down with muscle up is a recomposition", () => {
  const c = B.cutProgress(weighIns(0.5, 40, 18, -0.3, 64, 0.4), cut, now);
  assert.equal(c.verdict, "gaining");
  assert.equal(c.recomp, true);
  assert.match(B.headline({ cut: c }).sentence, /recomposition/);
});

test("cut: a slow loss is slower than planned; a fast one faster", () => {
  assert.equal(B.cutProgress(weighIns(-0.15), cut, now).verdict, "slower than planned");
  assert.equal(B.cutProgress(weighIns(-1.0), cut, now).verdict, "faster than planned");
});

test("cut: too few weigh-ins says so", () => {
  const c = B.cutProgress(weighIns(-0.45, 4), cut, now);
  assert.equal(c.enough, false);
  assert.match(c.summary, /Not enough/);
});

test("projection: a target date only when heading toward the target", () => {
  const down = B.projection(B.cutProgress(weighIns(-0.5), cut, now), now);
  assert.ok(down.current.target_date > "2027-01-01");
  const up = B.projection(B.cutProgress(weighIns(0.5), cut, now), now);
  assert.equal(up.current.target_date, null);
  assert.match(up.summary, /isn't heading down/);
});

const vrow = (muscle, planned, done, notDone = []) => ({ muscle, planned_per_week: planned, weeks: done.map((d, i) => ({ from: day(28 - 7 * i), done: d })), pct_of_plan: Math.round((done.reduce((a, b) => a + b, 0) / (planned * done.length)) * 100), not_done: notDone });

test("adherence: extra sets on one muscle can't hide missing sets on another", () => {
  const a = B.adherence([vrow("Chest", 10, [20, 20, 20, 20]), vrow("Hamstrings", 10, [0, 0, 0, 0], [{ exercise: "Seated leg curl", session: "Legs A", done_in_weeks: 0 }])]);
  assert.equal(a.avg_pct, 50);
  assert.equal(a.behind[0].muscle, "Hamstrings");
  assert.equal(a.skipped[0].exercise, "Seated leg curl");
});

const set = (w, r, type = "default") => ({ weight_kg: w, reps: r, type });
const workout = (d, name, exs) => ({ date: day(d), name, exercises: exs.map(([n, sets]) => ({ name: n, sets })) });

test("strength: rising estimated 1RM on most lifts is reported as stronger", () => {
  const ws = [];
  for (let i = 0; i < 12; i++) {
    const d = 80 - i * 7, k = i * 2.5;
    ws.push(workout(d, "A", [["Leg press", [set(140 + k, 10)]], ["Machine bench press", [set(50 + k / 2, 10)]], ["Barbell RDL", [set(70 + k / 2, 8)]], ["Machine seated row", [set(80 - k / 5, 10)]]]));
  }
  const s = B.strength(ws, now);
  assert.equal(s.enough, true);
  assert.equal(s.up, 3);
  assert.equal(s.down, 1);
});

test("PRs: a new best after two earlier workouts counts; a first log doesn't", () => {
  const ws = [workout(60, "A", [["Leg press", [set(140, 10)]]]), workout(50, "A", [["Leg press", [set(140, 10)]]]), workout(10, "A", [["Leg press", [set(150, 10)]]]),
    workout(5, "B", [["Machine fly", [set(80, 10)]]])];
  const p = B.prs(ws, now);
  assert.equal(p.count, 1);
  assert.equal(p.list[0].exercise, "Leg press");
});

const healthDays = (n, f) => Array.from({ length: n }, (_, i) => ({ date: day(n - 1 - i), ...f(n - 1 - i) }));

test("recovery drivers: short sleep costing 15 points is found as the main lever", () => {
  const h = healthDays(90, (d) => ({ sleep_s: d % 3 ? 7.5 * 3600 : 6 * 3600, readiness_score: (d % 3 ? 80 : 65) + (d % 2) }));
  const r = B.recoveryDrivers(h, new Set(), now);
  assert.equal(r.enough, true);
  assert.equal(r.drivers[0].factor, "7+ hours of sleep");
  assert.equal(r.drivers[0].clear, true);
});

test("bad days: sessions on low-readiness mornings that drop volume are flagged", () => {
  const ws = [], h = [];
  for (let i = 0; i < 20; i++) {
    const d = 100 - i * 4, low = i % 2 === 1;
    ws.push(workout(d, "Legs", [["Leg press", [set(low ? 120 : 150 + (i % 4), 10)]]]));
    h.push({ date: day(d), readiness_score: low ? 55 : 85 });
  }
  const b = B.badDays(ws, h);
  assert.equal(b.enough, true);
  assert.ok(b.diff < 0);
  assert.equal(b.clear, true);
});

test("sleep consistency: bedtimes across midnight are measured as close, not 23 hours apart", () => {
  const ms = (d, hh, mm) => Date.parse(`${day(d)}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00Z`);
  const h = healthDays(20, (d) => ({ sleep_start_ms: d % 2 ? ms(d, 23, 40) : ms(d, 0, 20), sleep_end_ms: ms(d, 7, 0), hrv_last_night: 40 }));
  const s = B.sleepConsistency(h, now);
  assert.equal(s.enough, true);
  assert.ok(s.bedtime_spread_min < 30, `spread ${s.bedtime_spread_min}`);
});

test("overreach: three days of low HRV with high load is a flag", () => {
  const h = healthDays(90, (d) => ({ hrv_last_night: d < 3 ? 30 : 40 + (d % 5), acute_load: d < 3 ? 160 : 100 }));
  const o = B.overreach(h, now);
  assert.equal(o.status, "flag");
  assert.equal(o.streak, 3);
  const calm = B.overreach(healthDays(90, (d) => ({ hrv_last_night: 40 + (d % 5), acute_load: 100 })), now);
  assert.equal(calm.status, "clear");
});

test("muscle range: secondary work counts as half a set, and low muscles are listed", () => {
  const ws = [];
  for (let w = 1; w <= 4; w++) ws.push(workout(7 * w - 1, "A", [["Machine bench press", Array(12).fill(set(60, 10))], ["Seated leg curl", Array(3).fill(set(40, 12))]]));
  const m = B.muscleRange(ws, now);
  const chest = m.muscles.find((x) => x.muscle === "Chest"), front = m.muscles.find((x) => x.muscle === "Front delts");
  assert.equal(chest.per_week, 12);
  assert.equal(front.per_week, 6);
  assert.match(m.summary, /Hamstrings 3/);
});

test("running gap: days since the last run", () => {
  const r = B.runningGap([{ date: day(52), duration_s: 1800 }, { date: day(60), duration_s: 1800 }], now);
  assert.equal(r.days_since, 52);
  assert.equal(r.runs_28d, 0);
  assert.equal(r.tone, "warn");
});

test("scorecard and the whole board build from one call", () => {
  const ws = Array.from({ length: 30 }, (_, i) => workout(i * 2, i % 2 ? "Legs A" : "Back & Chest A", [["Leg press", [set(150, 12), set(150, 12)]]]));
  const h = healthDays(120, (d) => ({ readiness_score: 75, hrv_last_night: 40, acute_load: 100, sleep_s: 7 * 3600, steps: 6000 }));
  const board = B.buildBoard({ weights: weighIns(0.3), health: h, workouts: ws, runs: [{ date: day(52), duration_s: 1800 }], volumeRows: [vrow("Quads", 4, [4, 2, 4, 4])], cut }, now);
  for (const k of ["cut", "projection", "adherence", "strength", "prs", "recovery", "bad_days", "sleep", "overreach", "muscles", "running", "scorecard", "headline"]) assert.ok(board[k], k);
  const sets = board.scorecard.rows.find((r) => r.key === "sets");
  assert.equal(sets.last_week, 8); // 4 workouts × 2 sets in Mon 21 – Sun 27 Dec (every other day)
  assert.ok(board.headline.stats.length >= 2);
});

test("cut: before the start date the card shows the run-up, and the projection starts from the start date", () => {
  const before = { start: "2027-01-10", rate_kg_per_week: [0.4, 0.5], target_kg: 78 };
  const c = B.cutProgress(weighIns(0.3), before, now);
  assert.equal(c.phase, "before");
  assert.equal(c.days_to_go, 10);
  assert.match(c.summary, /starts 10 Jan/);
  const p = B.projection(c, now);
  assert.equal(p.starts, "2027-01-10");
  assert.match(p.summary, /from 10 Jan/);
  assert.match(B.headline({ cut: c }).sentence, /cut starts 10 Jan/);
});

test("standouts: the cut leads, then warnings before information", () => {
  const b = { cut: { enough: true }, running: { enough: true, tone: "warn" }, prs: { enough: true, tone: "ok", count: 2 }, scorecard: { enough: true, tone: "info" }, sleep: { enough: true, tone: "info" } };
  const s = B.standouts(b);
  assert.deepEqual(s.featured, ["cut", "running", "prs"]);
  assert.ok(s.rest.includes("sleep"));
});

test("executive view: twelve weekly rows, three areas with four scorecards each, and a summary led by the goal", () => {
  const ws = Array.from({ length: 40 }, (_, i) => workout(i * 2, i % 2 ? "Legs A" : "Back & Chest A", [["Leg press", [set(150, 12), set(150, 12)]]]));
  const h = healthDays(120, (d) => ({ readiness_score: 70, hrv_last_night: d < 10 ? 32 : 42 + (d % 3), resting_hr: 53 + (d % 2), acute_load: 100, sleep_s: 6.5 * 3600 }));
  const board = B.buildBoard({ weights: weighIns(0.3), health: h, workouts: ws, runs: [{ date: day(52), duration_s: 1800 }], volumeRows: [vrow("Quads", 4, [4, 2, 4, 4])], cut: { ...cut, start: "2027-01-10" } }, now);
  assert.equal(board.series.length, 12);
  assert.equal(board.series.at(-1).partial, true);
  for (const k of ["fitness", "strength", "health"]) assert.equal(board.areas[k].kpis.length, 4, k);
  assert.equal(board.areas.fitness.tone, "warn"); // 52 days since a run
  assert.match(board.areas.health.headline, /HRV is below your usual range/);
  assert.equal(board.executive[0].area, "Goal");
  assert.match(board.executive[0].text, /starts 10 Jan/);
});

test("kpi status: met is ok, within 15% is attention, beyond is warn; lower-is-better flips it", () => {
  assert.equal(B.kpiStatus(90, 85), "ok");
  assert.equal(B.kpiStatus(75, 85), "attention");
  assert.equal(B.kpiStatus(50, 85), "warn");
  assert.equal(B.kpiStatus(50, 55, false), "ok");
});
