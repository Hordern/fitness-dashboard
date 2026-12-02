// Contextual intelligence (feedback v1.3, step 3): evidence, cache by evidence
// hash, the daily AI budget, and conflicting constraints. The database is a
// fake in memory (pool.query is replaced), and Claude is a stub client, so no
// real calls are made.
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
const { pool } = await import("../src/db.js");
const { bodyEvidence, interpret, cachedInterpretation, evidenceHash } = await import("../src/insights/interpret.js");
const { Skipped } = await import("../src/ai/runs.js");
const { todaySummary, constraintConflicts } = await import("../src/insights/today.js");

// The fake database: settings, ai_runs and today's spend.
let db;
beforeEach(() => { db = { settings: {}, runs: [], spent: 0 }; });
pool.query = async (sql, params = []) => {
  if (/from settings/.test(sql)) return { rows: params[0] in db.settings ? [{ value: db.settings[params[0]] }] : [] };
  if (/insert into settings/.test(sql)) { db.settings[params[0]] = JSON.parse(params[1]); return { rows: [] }; }
  if (/sum\(cost_usd\)/.test(sql)) return { rows: [{ spent: db.spent }] };
  if (/from ai_runs where event_key/.test(sql)) return { rows: db.runs.filter((r) => r.event_key === params[0] && r.status === "ok") };
  if (/insert into ai_runs/.test(sql)) { db.runs.push({ workflow: params[0], event_key: params[2], status: params[10], note: params[11] }); return { rows: [] }; }
  throw new Error(`unexpected SQL in test: ${sql}`);
};

// A stub Claude: counts calls and returns a fixed interpretation.
const stub = () => {
  const c = { calls: 0 };
  c.messages = { parse: async () => {
    c.calls++;
    return { model: "claude-sonnet-5-5", stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 150 },
      parsed_output: { finding: "Weight is 0.8 kg higher; body fat shows no clear change.", contributors: ["may reflect water or glycogen"], confidence: "low", next: "Watch the 7-day average.", question: null } };
  } };
  return c;
};

// +0.8 kg week on week (7 and 8 weigh-ins), 30 days of flat body fat.
const NOW = Date.parse("2026-12-03T13:00:00Z");
const day = (d, kg, fat = 0.22) => ({ measured_at: new Date(NOW - d * 86_400_000 + 3_600_000).toISOString(), weight_kg: kg, fat_ratio: fat, muscle_kg: 60 });
const weights = [
  ...Array.from({ length: 8 }, (_, i) => day(13 - i * 0.85, 81.5)),
  ...Array.from({ length: 7 }, (_, i) => day(6.5 - i * 0.9, 82.3)),
  ...Array.from({ length: 15 }, (_, i) => day(29 - i, 81.4, 0.22 + (i % 2 ? 0.004 : -0.004))),
];
const memory = [
  { id: 1, kind: "goal", text: "Lean out to 80 kg", confirmed_at: "2026-11-01" },
  { id: 2, kind: "constraint", text: "Knee: no leg extension", exercise: "leg extension", confirmed_at: "2026-11-20" },
  { id: 3, kind: "observation", text: "Started creatine", confirmed_at: null },
];

test("evidence: dated windows, sample counts, missing inputs, confirmed memory only", () => {
  const e = bodyEvidence(weights, memory, NOW);
  assert.equal(e.weight_7d.n, 7);
  assert.equal(e.weight_7d.prev_n, 8);
  assert.equal(e.weight_7d.change, 0.8);
  assert.deepEqual(e.weight_windows.map((w) => w.days), [7, 14, 30, 90]);
  assert.equal(e.fat_30d.verdict, "no clear change");
  assert.match(e.rule_reading.meaning, /doesn't show fat gain/);
  assert.ok(e.missing.some((m) => /food intake/.test(m)));
  assert.deepEqual(e.confirmed_memory.map((m) => m.text), ["Lean out to 80 kg", "Knee: no leg extension"]); // the unconfirmed creatine note isn't evidence
  assert.equal(evidenceHash(e), evidenceHash(bodyEvidence(weights, memory, NOW)));
});

test("missing data: no weigh-ins is evidence too, not an error", () => {
  const e = bodyEvidence([], [], NOW);
  assert.equal(e.observed_until, null);
  assert.ok(e.missing.includes("no weigh-ins in the last 7 days"));
  assert.match(e.rule_reading.finding, /No weigh-ins/);
});

test("cache: Claude is called once per evidence hash; new evidence makes the old interpretation out of date", async () => {
  const e = bodyEvidence(weights, memory, NOW), client = stub();
  assert.match(await interpret(e, { client }), /interpreted body/);
  assert.equal(await interpret(e, { client }), "unchanged evidence");
  assert.equal(client.calls, 1);
  assert.equal((await cachedInterpretation(e)).current, true);
  const newer = bodyEvidence([...weights, day(0.2, 83.0)], memory, NOW);
  assert.equal((await cachedInterpretation(newer)).current, false);
});

test("AI budget exhausted: no call, the skip is recorded, the calculated reading still stands", async () => {
  db.spent = 1.2; // default budget US$1
  const e = bodyEvidence(weights, memory, NOW), client = stub();
  await assert.rejects(interpret(e, { client }), (err) => err instanceof Skipped && /daily AI budget reached/.test(err.message));
  assert.equal(client.calls, 0);
  assert.deepEqual(db.runs.map((r) => [r.workflow, r.status]), [["interpret-body", "skipped"]]);
  assert.equal(await cachedInterpretation(e), null);
  assert.match(e.rule_reading.finding, /82\.3 kg 7-day average, \+0\.8 kg/);
});

test("conflicting constraints are surfaced for Daniel to settle, never resolved by code", () => {
  const mem = [
    { id: 2, kind: "constraint", text: "Knee: no leg extension", exercise: "leg extension", confirmed_at: "2026-11-20" },
    { id: 7, kind: "constraint", text: "Leg extension light only", exercise: "leg extension", confirmed_at: null },
  ];
  const actions = { clarifications: [{ id: 40, title: "Leg extension: keep 45 kg?", evidence: { exercise: "Leg extension" } }], decisions: [] };
  const c = constraintConflicts(mem, actions);
  assert.equal(c.length, 2);
  assert.match(c[0].text, /2 constraints name leg extension \(#2, #7\): confirm which applies/);
  assert.match(c[1].text, /constraint #2 holds: the constraint stands until you retire it/);
  const text = todaySummary({ insights: null, actions, memory: mem, now: NOW }).lines.map((l) => l.text).join(" | ");
  assert.match(text, /confirm which applies/);
  assert.deepEqual(constraintConflicts([{ id: 1, kind: "constraint", exercise: "leg extension", confirmed_at: "x" }], { clarifications: [], decisions: [] }), []);
});
