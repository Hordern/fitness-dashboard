// Gym analysis (src/lifting/analysis.js): pure functions, no database.
// Run with `npm test`.
process.env.DATABASE_URL ??= "postgres://test@localhost/none"; // db.js needs one set; nothing connects

import { test } from "node:test";
import assert from "node:assert/strict";
const { analyseSession, joinParts, weekVolume, weekAdherence, workoutState, muscleVolumeVsPlan } = await import("../src/lifting/analysis.js");

const ex = (name, jefit, load_kg, sets, reps_min, reps_max) => ({ name, jefit: [jefit], load_kg, step_kg: 2.5, sets_min: sets, sets_max: sets, reps_min, reps_max });
const plan = {
  sessions: [
    { name: "Arms A", weekday: "Wed", parts: [{ name: "Main", exercises: [
      ex("Close-grip bench", "Barbell Bench Press (Close Grip)", 62.5, 3, 8, 12),
      ex("V-bar pushdown", "Cable Tricep Pushdown (V-Bar)", 38.6, 3, 10, 12),
      ex("Cable lateral raise", "Cable Lateral Raise", 6.8, 3, 12, 15),
      ex("Overhead extension", "Cable Rope Overhead Tricep Extension", 18.1, 3, 12, 15),
    ] }] },
    { name: "Arms B", weekday: "Sat", parts: [{ name: "Main", exercises: [
      ex("Close-grip bench", "Barbell Bench Press (Close Grip)", 52.5, 3, 15, 20),
    ] }] },
  ],
};
const set = (type, weight_kg, reps) => ({ type, weight_kg, reps });
const W = (kg, reps) => set("default", kg, reps);
let nextId = 1;
const session = (date, exercises) => ({ id: nextId++, date, name: "Arms", raw: { date: Date.parse(date) / 1000 + nextId }, exercises });

const lastA = session("2026-11-25", [
  { name: "Barbell Bench Press (Close Grip)", sets: [set("warm-up", 40, 12), W(62.5, 13), W(62.5, 11), W(62.5, 11), set("drop", 50, 5)] },
  { name: "Cable Tricep Pushdown (V-Bar)", sets: [W(34, 18), W(36.3, 14), W(36.3, 13)] },
  { name: "Cable Lateral Raise", sets: [W(6.8, 17), W(9.1, 8), W(9.1, 8)] },
]);
const armsB = session("2026-11-28", [
  { name: "Barbell Bench Press (Close Grip)", sets: [W(52.5, 19), W(52.5, 17), W(52.5, 18)] },
  { name: "Cable Rope Overhead Tricep Extension", sets: [W(15.9, 13), W(15.9, 14), W(15.9, 14)] },
]);
const today = session("2026-12-02", [
  { name: "Barbell Bench Press (Close Grip)", sets: [set("warm-up", 50, 8), W(62.5, 13), W(62.5, 12), W(62.5, 11), set("drop", 50, 6)] },
  { name: "Cable Tricep Pushdown (V-Bar)", sets: [W(34, 16), W(36.3, 14), W(36.3, 15)] },
  { name: "Cable Lateral Raise", sets: [W(6.8, 14), W(9.1, 9), W(9.1, 9), set("drop", 4.5, 8)] },
  { name: "Cable Rope Overhead Tricep Extension", sets: [W(18.1, 14), W(18.1, 14), W(18.1, 14)] },
]);
const history = [today, armsB, lastA].map((s) => ({ ...s, parts: [s] }));
const check = analyseSession(today, plan, history);
const byName = (n) => check.exercises.find((e) => e.exercise === n);

test("classifies today as Arms A", () => assert.equal(check.plan_session, "Arms A"));

test("drop sets are not working sets and can't cause a below-range flag", () => {
  const bench = byName("Close-grip bench");
  assert.equal(bench.done, "62.5×13, 62.5×12, 62.5×11");
  assert.equal(bench.drops, "50×6");
  assert.notEqual(bench.status, "below_range");
});

test("compares A with the last A, not the B session in between, and names the date", () => {
  assert.equal(byName("Close-grip bench").progress.text, "+1 reps at 62.5 kg vs 25 Nov");
  assert.equal(byName("V-bar pushdown").progress.text, "+2 reps at 36.3 kg vs 25 Nov");
});

test("an exercise skipped last time says so instead of comparing with an older session", () => {
  assert.equal(byName("Overhead extension").progress.kind, "back");
  assert.equal(byName("Overhead extension").progress.text, "not done 25 Nov");
});

test("working above the prescribed load sets the next target at the heavier weight", () => {
  assert.equal(byName("Cable lateral raise").next.text, "9.1 kg × 3: 10, 10, 10 (last 9, 9) (plan says 6.8 kg)");
});

test("next targets are specific: one more rep per comparable set, capped at the top of the range", () => {
  assert.equal(byName("Close-grip bench").next.text, "62.5 kg × 3: 12, 12, 12 (last 13, 12, 11)");
  assert.equal(byName("Overhead extension").next.text, "18.1 kg × 3: 15, 15, 15 (last 14, 14, 14)");
});

test("no comparable sets at the target load: aim for the bottom of the range", () => {
  assert.equal(byName("V-bar pushdown").next.text, "38.6 kg × 3 × 10+");
});

test("a prescribed load not attempted two sessions running becomes a question", () => {
  assert.match(byName("V-bar pushdown").next.clarify, /^The plan says 38\.6 kg, but this time and on 25 Nov you used 36\.3 kg both times/);
  assert.equal(byName("Close-grip bench").next.clarify, undefined);
});

test("every set at the top of the range earns the step up", () => {
  const top = session("2026-12-09", [{ name: "Barbell Bench Press (Close Grip)", sets: [W(62.5, 12), W(62.5, 12), W(62.5, 13)] }]);
  const c = analyseSession(top, plan, [{ ...top, parts: [top] }, ...history]);
  assert.equal(c.exercises[0].status, "progress_ready");
  assert.equal(c.exercises[0].next.load_kg, 65);
  assert.match(c.exercises[0].next.text, /^65 kg × 3 × 8\+/);
});

test("workout state: in progress on its own day, partial after, complete when nothing is missing", () => {
  assert.equal(workoutState({ date: "2026-12-02", missing: [{ exercise: "Dips" }] }, "2026-12-02"), "in_progress");
  assert.equal(workoutState({ date: "2026-12-02", missing: [{ exercise: "Dips" }] }, "2026-12-03"), "partial");
  assert.equal(workoutState({ date: "2026-12-02", missing: [] }, "2026-12-02"), "complete");
});

test("week adherence: a planned day gone by with nothing done is missed; later days are not yet", () => {
  const sessions = [{ date: "2026-12-02", plan_session: "Arms A", exercises: [{ exercise: "Close-grip bench" }] }];
  const onThu = weekAdherence(plan, sessions, "2026-12-03");
  assert.equal(onThu.find((w) => w.session === "Arms A").state, "partial");
  assert.equal(onThu.find((w) => w.session === "Arms B").state, "not_yet");
  const onSun = weekAdherence(plan, [], "2026-12-06");
  assert.equal(onSun.find((w) => w.session === "Arms B").state, "missed");
  assert.equal(weekAdherence(plan, sessions, "2026-12-02").find((w) => w.session === "Arms A").state, "in_progress");
});

test("each check records the plan version it was compared with", () => {
  const versioned = { ...plan, updated_at: "2026-11-20T10:00:00Z" };
  assert.equal(analyseSession(today, versioned, history).plan_version, "2026-11-20T10:00:00Z");
});

test("session totals exclude warm-ups and drops, and compare like with like", () => {
  const t = check.totals;
  assert.equal(t.working_sets, 12);
  assert.equal(t.drop_sets, 2);
  assert.equal(t.vs_last.date, "2026-11-25");
  // Same exercises only (bench, pushdown, lateral): 62.5×36 + 34×16 + 36.3×29 + 6.8×14 + 9.1×18 vs last A.
  const now = 62.5 * 36 + 34 * 16 + 36.3 * 29 + 6.8 * 14 + 9.1 * 18;
  const before = 62.5 * 35 + 34 * 18 + 36.3 * 27 + 6.8 * 17 + 9.1 * 16;
  assert.equal(t.vs_last.same_exercises_pct, Math.round((now / before - 1) * 1000) / 10);
});

test("a workout split into two sessions on the same day is joined once", () => {
  const p1 = session("2026-12-09", [{ name: "Barbell Bench Press (Close Grip)", sets: [W(62.5, 12), W(62.5, 12), W(62.5, 12)] }]);
  const p2 = session("2026-12-09", [{ name: "Cable Lateral Raise", sets: [W(6.8, 15), W(6.8, 15), W(6.8, 15)] }]);
  const workouts = joinParts([p2, p1], plan);
  assert.equal(workouts.length, 1);
  assert.equal(workouts[0].parts.length, 2);
  assert.deepEqual(workouts[0].exercises.map((e) => e.name), ["Barbell Bench Press (Close Grip)", "Cable Lateral Raise"]);
});

// v1.5 A3 fixture: Arms B split over Saturday and Sunday is one workout, not two.
test("a workout split over Saturday and Sunday is joined into one", () => {
  const armsPlan = { sessions: [
    { name: "Arms A", weekday: "Wed", parts: [{ name: "Main", exercises: [ex("Close-grip bench", "Barbell Bench Press (Close Grip)", 62.5, 3, 8, 12), ex("V-bar pushdown", "Cable Tricep Pushdown (V-Bar)", 38.6, 3, 10, 12)] }] },
    { name: "Arms B", weekday: "Sat", parts: [{ name: "Main", exercises: [
      ex("Close-grip bench", "Barbell Bench Press (Close Grip)", 52.5, 3, 15, 20), ex("Cable curl", "Cable Curl", 25, 3, 12, 15),
      ex("Hammer curl", "Dumbbell Hammer Curl", 14, 3, 12, 15), ex("Rope pushdown", "Cable Rope Pushdown", 25, 3, 15, 20),
    ] }] },
  ] };
  const sat = session("2026-11-28", [
    { name: "Barbell Bench Press (Close Grip)", sets: [W(52.5, 19), W(52.5, 17), W(52.5, 18)] },
    { name: "Cable Curl", sets: [W(25, 14), W(25, 13), W(25, 12)] },
  ]);
  const sun = session("2026-11-29", [
    { name: "Dumbbell Hammer Curl", sets: [W(14, 15), W(14, 14), W(14, 13)] },
    { name: "Cable Rope Pushdown", sets: [W(25, 18), W(25, 17), W(25, 16)] },
  ]);
  const workouts = joinParts([sun, sat], armsPlan);
  assert.equal(workouts.length, 1);
  assert.equal(workouts[0].parts.length, 2);
  assert.equal(workouts[0].exercises.length, 4);
});

test("a repeat of the same workout on the same day is not joined", () => {
  const a = session("2026-12-16", [{ name: "Barbell Bench Press (Close Grip)", sets: [W(62.5, 12)] }]);
  const b = session("2026-12-16", [{ name: "Barbell Bench Press (Close Grip)", sets: [W(62.5, 12)] }]);
  assert.equal(joinParts([a, b], plan).length, 2);
});

test("weekly sets: done since Monday, plus planned sessions still to come", () => {
  const wv = weekVolume(plan, history, "2026-12-02"); // a Wednesday
  assert.equal(wv.from, "2026-11-30");
  const triceps = wv.muscles.find((m) => m.muscle === "Triceps");
  assert.equal(triceps.done, 9); // bench 3 + pushdown 3 + overhead 3; last week's sessions excluded
  assert.equal(triceps.planned, 3); // Arms B on Saturday
  assert.deepEqual(wv.sessions_left, ["Arms B (Sat)"]);
});

test("weekly sets: Sunday belongs to the week that started the Monday before", () => {
  assert.equal(weekVolume(plan, history, "2026-12-06").from, "2026-11-30");
});

test("weekly sets: secondary muscles are counted separately, at the stated fraction", () => {
  const wv = weekVolume(plan, history, "2026-12-02");
  const chest = wv.muscles.find((m) => m.muscle === "Chest");
  assert.equal(chest.done, 0); // nothing in the plan trains chest directly
  assert.equal(chest.done_secondary, 3 * wv.secondary_weight); // close-grip bench, 3 working sets
  assert.equal(wv.muscles.find((m) => m.muscle === "Triceps").done, 9); // direct count unchanged
  assert.equal(wv.muscles.find((m) => m.muscle === "Side delts").done_secondary, 0); // no pressing credit for side delts
});

test("a load raised after the workout isn't questioned as 'not attempted'", () => {
  // Plan raised to 65 after today's 62.5 kg workout: today's sets at 62.5 aren't "under the plan".
  const raised = { ...plan, sessions: plan.sessions.map((ps) => ps.name !== "Arms A" ? ps : { ...ps, parts: [{ ...ps.parts[0], exercises: ps.parts[0].exercises.map((e) => e.name === "Close-grip bench" ? { ...e, load_kg: 65 } : e) }] }) };
  const live = analyseSession(today, raised, history).exercises.find((e) => e.exercise === "Close-grip bench");
  const frozen = byName("Close-grip bench");
  assert.notEqual(live.prescribed.load_kg, frozen.prescribed.load_kg); // the case recentLifting drops the question for
});

test("muscle volume vs plan: complete weeks only, gaps traced to the exercises not done", () => {
  const v = muscleVolumeVsPlan(plan, history, "2026-12-09", 2); // weeks of 23 Nov and 30 Nov
  const side = v.find((m) => m.muscle === "Side delts");
  assert.equal(side.planned_per_week, 3);
  assert.deepEqual(side.weeks.map((w) => w.done), [3, 3]); // lateral raise 25 Nov and 2 Dec
  const tri = v.find((m) => m.muscle === "Triceps");
  assert.equal(tri.planned_per_week, 12); // close-grip A + B, pushdown, overhead
  assert.deepEqual(tri.weeks.map((w) => w.done), [12, 9]); // 23 Nov week: Arms A (6) + Arms B (6)
  // Arms B was done once in the two weeks (28 Nov), credited to its own session, not to Arms A.
  assert.equal(tri.not_done.find((x) => x.exercise === "Close-grip bench" && x.session === "Arms B").done_in_weeks, 1);
  assert.equal(tri.not_done.some((x) => x.exercise === "Close-grip bench" && x.session === "Arms A"), false);
});

test("a held exercise leaves the planned figure but its actual sets still count", () => {
  const free = muscleVolumeVsPlan(plan, history, "2026-12-09", 2).find((m) => m.muscle === "Triceps");
  const held = muscleVolumeVsPlan(plan, history, "2026-12-09", 2, (names) => names.includes("Overhead extension")).find((m) => m.muscle === "Triceps");
  assert.ok(held.planned_per_week < free.planned_per_week);
  assert.deepEqual(held.weeks.map((w) => w.done), free.weeks.map((w) => w.done));
  assert.equal(held.not_done.some((x) => x.exercise === "Overhead extension"), false);
  assert.ok(held.held.some((x) => x.exercise === "Overhead extension"));
});

test("totals: working and drop sets and volume are defined once and labelled", async () => {
  const { workoutTotals } = await import("../src/lifting/totals.js");
  const t = workoutTotals([{ sets: [
    { type: "warm-up", weight_kg: 60, reps: 10 }, { type: "default", weight_kg: 145, reps: 24 },
    { type: "default", weight_kg: 145, reps: 24 }, { type: "drop", weight_kg: 115, reps: 13 }, { type: "default", weight_kg: 0, reps: 0 },
  ] }]);
  assert.deepEqual(t, { working_sets: 2, working_reps: 48, working_volume_kg: 6960, drop_sets: 1, drop_volume_kg: 1495, volume_kg: 6960 });
});
