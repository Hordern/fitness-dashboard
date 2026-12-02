// Feedback v1.4 gate 1: stale advice and schedule contradictions (R14-01),
// provisional holds and alias matching (R14-04). Pure functions, no database.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test } from "node:test";
import assert from "node:assert/strict";
const { todaySummary, todaysSchedule } = await import("../src/insights/today.js");
const { holdFor, exerciseWords } = await import("../src/memory/store.js");

// Thursday 3 Dec 2026: Legs B planned, nothing logged, no run planned.
const week = [
  { session: "Arms & Shoulders A", date: "2026-12-02", dates: ["2026-12-02"], exercises_done: 6, exercises_total: 7, state: "partial" },
  { session: "Legs B", date: "2026-12-03", dates: [], exercises_done: 0, exercises_total: 4, state: "not_yet" },
];
const yesterday = { date: "2026-12-02", readiness: { score: 89, level: "HIGH", verdict: { tone: "good" } }, hrv: { value: 48, verdict: { tone: "good", text: "Normal" } },
  resting_hr: { value: 53, delta: 0 }, load: { ratio: 0.46, band: [0.8, 1.3] } };

test("before the morning sync: yesterday's numbers are dated, nothing claims today's readiness, Legs B stays visible", () => {
  const now = Date.parse("2026-12-02T13:30:00Z"); // 00:30 Thu in Melbourne
  const s = todaySummary({ insights: yesterday, week, run: null, today: "2026-12-03", syncs: [{ source: "garmin", last_ok: "2026-12-02T11:00:00Z" }], now });
  const text = s.lines.map((l) => l.text).join(" | ");
  assert.equal(s.lines[0].text, "Today: Legs B (gym, planned, not logged yet).");
  assert.match(text, /Not in yet for today: readiness, HRV, training load \(Garmin last synced Wed/);
  assert.doesNotMatch(text, /Readiness 89/);
  assert.doesNotMatch(text, /Training load is/);
  assert.doesNotMatch(text, /rest/i);
});

test("missing inputs today: resting HR is today's, the rest are named as missing", () => {
  const s = todaySummary({ insights: { date: "2026-12-03", resting_hr: { value: 56, delta: 3 } }, week, today: "2026-12-03", now: Date.parse("2026-12-02T22:00:00Z") });
  const text = s.lines.map((l) => l.text).join(" | ");
  assert.match(text, /Not in yet for today: readiness, HRV, training load/);
  assert.match(text, /Resting HR is 3 bpm above normal\./);
  assert.doesNotMatch(text, /\(from /);
});

test("delayed sync: an old flag is labelled with its date", () => {
  const s = todaySummary({ insights: { ...yesterday, resting_hr: { value: 57, delta: 4 } }, week, today: "2026-12-03", now: Date.parse("2026-12-03T01:00:00Z") });
  assert.ok(s.lines.some((l) => l.text === "Resting HR is 4 bpm above normal (from Wed, 2 Dec)."));
});

test("an empty running day is not a rest day when lifting is planned; both empty is", () => {
  assert.deepEqual(todaysSchedule({ week, run: { run_type: null }, today: "2026-12-03" }), { text: "Today: Legs B (gym, planned, not logged yet).", rest: false });
  assert.equal(todaysSchedule({ week, run: { run_type: "Easy", planned_min: 30, status: "planned" }, today: "2026-12-03" }).text,
    "Today: Legs B (gym, planned, not logged yet) and Easy run 30 min (planned).");
  assert.deepEqual(todaysSchedule({ week, run: null, today: "2026-12-06" }), { text: "Today: no gym or running session planned.", rest: true });
  assert.match(todaysSchedule({ week, today: "2026-12-02" }).text, /Arms & Shoulders A \(gym, 6 of 7 exercises logged\)/);
});

test("holds: exact, aliased and plural names match; a word fragment inside another word doesn't", () => {
  const holds = [{ id: 7, exercise: "leg extension", review_on: "2026-11-30" }, { id: 8, exercise: "row" }];
  assert.equal(holdFor(holds, "Leg extension")?.id, 7);
  assert.equal(holdFor(holds, "Leg Extensions (machine)")?.id, 7);
  assert.equal(holdFor(holds, ["Quad extension", "Leg Extension"])?.id, 7); // plan name + JEFIT alias
  assert.equal(holdFor(holds, "Narrow-grip bench"), null);
  assert.equal(holdFor(holds, "Seated cable row")?.id, 8);
  assert.equal(holdFor([{ id: 9, exercise: "leg extensions" }], "Leg extension")?.id, 9);
  assert.equal(exerciseWords("Dips"), " dip ");
});

test("holds: a passed review date doesn't release a hold; only the listed (confirmed) holds count", () => {
  const confirmed = [{ id: 7, exercise: "leg extension", review_on: "2026-11-01" }];
  assert.equal(holdFor(confirmed, "Leg extension")?.id, 7); // still held: release is retiring the entry
  assert.equal(holdFor([], "Leg extension"), null);         // a suggested hold is never passed as a hold
});
