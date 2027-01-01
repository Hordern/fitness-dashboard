// Scheduled job (Railway cron, see src/schedule.js): sync every source, then on
// the 7pm run also the rules engine's readiness check and the nightly coach.
// A failing step is recorded in sync_runs and skipped, never fatal.

import { pool, query, recordSync } from "./db.js";
import { syncData } from "./sync.js";
import { dailyReadiness } from "./coach/readiness.js";
import { runNightlyCoach } from "./coach/nightly-coach.js";
import { COACH_HOUR_LOCAL, localDate, localDayEnd, localHour } from "./schedule.js";
import { activeBlock } from "./plan/store.js";
import { blockStatus } from "./plan/status.js";
import { reviewBlock } from "./coach/review.js";
import { checkLifting } from "./lifting/coach.js";
import { reviewLifting } from "./lifting/review.js";
import { writeReading } from "./health/reading.js";
import { activityContext, bodyEvidence, interpret } from "./insights/interpret.js";
import { patternsEvidence } from "./insights/patterns.js";
import { recoveryEvidence, trainingEvidence } from "./insights/context.js";
import { activeMemory } from "./memory/store.js";
import { detectActions } from "./actions/detect.js";
import { skippable } from "./ai/runs.js";
import { runDiscovery } from "./discovery/findings.js";
import { evaluateExperiments } from "./discovery/experiments.js";

await syncData();

// The morning reading of the Fitness numbers, once today's readiness has synced.
const today = localDate();
await recordSync("reading", () => skippable(() => writeReading(today)));

// Contextual interpretation (body, recovery, training, patterns): Claude is called for a
// topic only when its evidence has changed since the last one, within budget.
await recordSync("interpret", async () => {
  const weights = await query(`select measured_at, weight_kg, fat_ratio, muscle_kg from weights where measured_at >= now() - interval '100 days' order by measured_at`);
  const activity = await activityContext(today);
  const topics = [
    bodyEvidence(weights, await activeMemory(), localDayEnd(today), activity),
    await recoveryEvidence(today),
    await trainingEvidence(today, activity),
    await patternsEvidence(today),
  ];
  const out = [];
  for (const e of topics) out.push(`${e.topic}: ${await skippable(() => interpret(e))}`);
  return out.join("; ");
});

// Coach runs once a day: on the 7pm sync, or the 10pm one if 7pm failed.
const [{ done }] = await query(
  `select count(*) > 0 as done from sync_runs where source = 'coach' and ok and (started_at at time zone $2)::date = $1`,
  [today, process.env.TZ ?? "Australia/Melbourne"],
);
if (localHour() >= COACH_HOUR_LOCAL && !done) {
  await recordSync("rules", async () => {
    const r = await dailyReadiness(today);
    return `${r.flags.length} flags${r.flags.length ? ` (${r.flags.map((f) => f.flag).join(", ")})` : ""}; ${r.actions.join("; ") || "no actions"}`;
  });
  // End-of-block review (spec §5, §8): on the block's last day, or early if it
  // has stalled. Saved on the block; the coach explains it and the dashboard
  // offers "Plan next block" with the recommendation.
  await recordSync("review", async () => {
    const block = await activeBlock();
    if (!block || block.review) return "no review due";
    const status = await blockStatus(block, today);
    if (today < block.end && !status.new_plan_due) return `not due (block ends ${block.end})`;
    const review = await reviewBlock({ ...block, end: today < block.end ? today : block.end });
    await query(`update training_blocks set review = $2, review_at = now() where name = $1`, [block.name, JSON.stringify(review)]);
    return `${review.progress} / ${review.recovery} → ${review.decision}; recommends ${review.recommended_block.type}`;
  });
  await recordSync("lifting", () => checkLifting());
  await recordSync("lift-review", () => skippable(() => reviewLifting()));
  await recordSync("coach", () => skippable(() => runNightlyCoach()));
  // Discovery is weekly (Sundays), not every sync; experiments are checked daily for their review date.
  if (new Date(today + "T00:00:00Z").getUTCDay() === 0) await recordSync("discovery", () => skippable(() => runDiscovery(today)));
  await recordSync("experiments", async () => `${await evaluateExperiments(today)} evaluated`);
}

// The action centre's findings (deterministic, idempotent): after every sync.
await recordSync("actions", () => detectActions(today));

await pool.end();
