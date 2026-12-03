// Feedback v1.4 gate 4: source failure handling. A failing sync step is
// recorded in sync_runs and never stops the steps after it; the dashboard
// says when a source has stopped syncing instead of presenting old numbers as
// current. The database is a small fake (pool.query replaced).
process.env.DATABASE_URL ??= "postgres://test@localhost/none";

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
const { pool, recordSync } = await import("../src/db.js");
const { todaySummary } = await import("../src/insights/today.js");

let runs;
beforeEach(() => { runs = []; });
pool.query = async (sql, p = []) => {
  if (/^insert into sync_runs/.test(sql)) { runs.push({ id: runs.length + 1, source: p[0], ok: null }); return { rows: [{ id: runs.length }] }; }
  if (/^update sync_runs/.test(sql)) { Object.assign(runs[p[0] - 1], { ok: /ok = true/.test(sql), message: p[1] }); return { rows: [] }; }
  throw new Error(`unexpected SQL: ${sql}`);
};
const quiet = (fn) => async () => { const e = console.error; console.error = () => {}; try { await fn(); } finally { console.error = e; } };

test("a failing source is recorded as failed and doesn't throw", quiet(async () => {
  await recordSync("withings", async () => { throw new Error("401 token expired"); });
  assert.deepEqual(runs, [{ id: 1, source: "withings", ok: false, message: "401 token expired" }]);
}));

test("steps after a failed source still run and are recorded", quiet(async () => {
  await recordSync("garmin", async () => { throw new Error("Garmin timeout"); });
  await recordSync("withings", async () => "3 weigh-ins");
  await recordSync("jefit", async () => undefined);
  assert.deepEqual(runs.map((r) => [r.source, r.ok, r.message]), [["garmin", false, "Garmin timeout"], ["withings", true, "3 weigh-ins"], ["jefit", true, null]]);
}));

const now = Date.parse("2026-12-03T09:00:00+11:00");
test("a source that stopped syncing is named, with the last good date", () => {
  const s = todaySummary({ today: "2026-12-03", now, syncs: [{ source: "garmin", last_ok: "2026-12-03T05:00:00+11:00" }, { source: "withings", last_ok: "2026-11-30T07:00:00+11:00" }] });
  const stale = s.lines.filter((l) => /hasn't synced/.test(l.text));
  assert.equal(stale.length, 1);
  assert.match(stale[0].text, /^Withings hasn't synced since 30 Nov/);
});

test("a source that never synced says so rather than showing a date", () => {
  const s = todaySummary({ today: "2026-12-03", now, syncs: [{ source: "jefit", last_ok: null }] });
  assert.ok(s.lines.some((l) => l.text === "Jefit has never synced: numbers from it may be out of date."));
});
