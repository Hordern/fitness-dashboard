// v1.5 A3: confirmed holds are enforced through progression, and an inferred
// (derived) prescription is never raised before Daniel confirms it, so nothing
// is approved silently. src/lifting/coach.js against a small fake database
// (pool.query and pool.connect replaced) that understands only its statements.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { pool } = await import("../src/db.js");
const { checkLifting } = await import("../src/lifting/coach.js");

const today = new Date().toLocaleDateString("en-CA");
const ex = (name, jefit, load_kg, extra = {}) => ({ name, jefit: [jefit], load_kg, step_kg: 2.5, sets_min: 3, sets_max: 3, reps_min: 10, reps_max: 12, ...extra });
const freshPlan = () => ({ updated_at: "2026-12-01T00:00:00Z", sessions: [{ name: "Legs B", weekday: "Thu", parts: [{ name: "Main", exercises: [
  ex("Leg press", "Leg Press", 150),
  ex("Leg extension", "Leg Extensions", 40),
  ex("Seated leg curl", "Seated Leg Curl", 40, { derived: "Derived from the sessions of 20 and 27 Nov" }),
  ex("Calf raise", "Calf Raise", 120),
] }] }] });
// Every set at the top of the range at the prescribed load: all four earn a raise.
const top = (kg) => [{ type: "default", weight_kg: kg, reps: 12 }, { type: "default", weight_kg: kg, reps: 12 }, { type: "default", weight_kg: kg, reps: 12 }];
const workout = { id: 1, date: today, name: "Legs", raw: { date: Date.now() / 1000 }, plan_check: null, exercises: [
  { name: "Leg Press", sets: top(150) }, { name: "Leg Extensions", sets: top(40) },
  { name: "Seated Leg Curl", sets: top(40) }, { name: "Calf Raise", sets: top(120) },
] };

function fakeDb({ confirmedHolds }) {
  const state = { plan: freshPlan(), changes: [] };
  const run = async (sql, p = []) => {
    if (/^(begin|commit|rollback)$/.test(sql)) return { rows: [] };
    if (/from gym_sessions/.test(sql)) return { rows: [structuredClone(workout)] };
    if (/^update gym_sessions set plan_check/.test(sql)) return { rows: [] };
    if (/from coach_memory where kind = 'constraint' and exercise is not null and confirmed_at is not null/.test(sql)) return { rows: confirmedHolds };
    if (/^select value from settings where key = (\$1|'lifting_plan')/.test(sql)) return { rows: [{ value: structuredClone(state.plan) }] };
    if (/^insert into settings/.test(sql)) { state.plan = JSON.parse(p[0]); return { rows: [] }; }
    if (/^insert into plan_changes/.test(sql)) { state.changes.push({ author: p[0], target: p[2], after: JSON.parse(p[4]) }); return { rows: [{ id: state.changes.length }] }; }
    throw new Error(`unexpected SQL: ${sql}`);
  };
  pool.query = run;
  pool.connect = async () => ({ query: run, release() {} });
  return state;
}

test("a confirmed hold stops the automatic raise; an unheld lift is raised and logged", async () => {
  const state = fakeDb({ confirmedHolds: [{ id: 7, text: "Leg extension only once the knee is pain-free", exercise: "leg extension", review_on: null }] });
  const notes = await checkLifting();
  assert.deepEqual(state.changes.map((c) => c.target).sort(), ["Legs B: Calf raise", "Legs B: Leg press"]);
  assert.ok(state.changes.every((c) => c.author === "rules-engine"));
  assert.match(notes, /Leg extension held, not raised/);
  const lift = (n) => state.plan.sessions[0].parts[0].exercises.find((e) => e.name === n);
  assert.equal(lift("Leg extension").load_kg, 40);
  assert.equal(lift("Leg press").load_kg, 152.5);
});

test("an inferred prescription isn't raised or confirmed by the rules engine", async () => {
  const state = fakeDb({ confirmedHolds: [] });
  const notes = await checkLifting();
  assert.match(notes, /Seated leg curl not raised: prescription not confirmed/);
  const curl = state.plan.sessions[0].parts[0].exercises.find((e) => e.name === "Seated leg curl");
  assert.equal(curl.load_kg, 40);
  assert.ok(curl.derived, "still provisional: only Daniel's edit confirms it");
  assert.ok(!state.changes.some((c) => c.target === "Legs B: Seated leg curl"));
});

test("a suggested (unconfirmed) hold changes nothing: the lift progresses as normal", async () => {
  // Suggested holds aren't read by the progression step at all; only confirmed ones are.
  const state = fakeDb({ confirmedHolds: [] });
  await checkLifting();
  assert.ok(state.changes.some((c) => c.target === "Legs B: Leg extension"));
});
