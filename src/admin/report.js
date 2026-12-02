// Administrator view (v2 spec, stage 8): a read-only summary over records the
// system already keeps. Nothing here is computed for the everyday dashboard, and
// nothing new is logged for it. Where a record doesn't exist (e.g. rules that
// were evaluated but didn't fire), the view says so rather than estimating.
//
//   pipelines    sync_runs           last success, runs, failures, duration
//   rules        plan_changes, coach_actions, gym_sessions.plan_check
//   ai           ai_runs             calls, tokens, cost, latency, errors, skips; budget
//   decisions    coach_memory, coach_actions
//   evaluation   coach_actions outcomes, findings, experiments

import { query } from "../db.js";
import { budgetStatus } from "../ai/runs.js";

const DAYS = 30;

export async function adminReport() {
  const [pipelines, recentFailures, ruleChanges, actionsByType, checks, aiByWorkflow, aiRecent, memory, outcomes, findings, experiments, budget] = await Promise.all([
    query(`select source,
             max(finished_at) filter (where ok) as last_ok,
             max(started_at) as last_run,
             count(*)::int as runs,
             count(*) filter (where ok is false)::int as failures,
             count(*) filter (where ok is null)::int as unfinished,
             round(avg(extract(epoch from finished_at - started_at)) filter (where ok))::int as avg_seconds
           from sync_runs where started_at > now() - make_interval(days => $1) group by source order by source`, [DAYS]),
    query(`select source, started_at, message from sync_runs where ok is false and started_at > now() - make_interval(days => $1)
           order by started_at desc limit 10`, [DAYS]),
    query(`select author, action, count(*)::int as n, max(at) as last from plan_changes
           where at > now() - make_interval(days => $1) group by author, action order by last desc`, [DAYS]),
    query(`select type, status, count(*)::int as n from coach_actions where created_at > now() - make_interval(days => $1)
           group by type, status order by type, status`, [DAYS]),
    query(`select count(*)::int as workouts, count(plan_check)::int as frozen,
             count(*) filter (where plan_check is not null and plan_check->>'plan_version' is not null)::int as with_version
           from gym_sessions where date > current_date - $1::int`, [DAYS]),
    query(`select workflow, count(*)::int as calls,
             count(*) filter (where status = 'ok')::int as ok,
             count(*) filter (where status = 'error')::int as errors,
             count(*) filter (where status = 'skipped')::int as skipped,
             coalesce(sum(input_tokens), 0)::int as input_tokens, coalesce(sum(output_tokens), 0)::int as output_tokens,
             coalesce(sum(cost_usd), 0)::float as cost_usd, round(avg(ms) filter (where status = 'ok'))::int as avg_ms,
             string_agg(distinct model, ', ') as models
           from ai_runs where at > now() - make_interval(days => $1) group by workflow order by cost_usd desc`, [DAYS]),
    query(`select at, workflow, trigger, model, status, cost_usd::float, ms, note from ai_runs
           where status <> 'ok' and at > now() - make_interval(days => $1) order by at desc limit 10`, [DAYS]),
    query(`select count(*) filter (where retired_at is null)::int as active,
             count(*) filter (where retired_at is null and confirmed_at is not null)::int as confirmed,
             count(*) filter (where retired_at is null and confirmed_at is null)::int as unconfirmed,
             count(*) filter (where superseded_by is not null)::int as corrected,
             count(*) filter (where retired_at is not null and superseded_by is null)::int as retired,
             count(*) filter (where created_at > now() - make_interval(days => $1))::int as created_recently
           from coach_memory`, [DAYS]),
    query(`select coalesce(outcome, 'pending') as outcome, count(*)::int as n from coach_actions
           where type in ('progression', 'clarification') and (outcome is not null or status = 'monitoring') group by 1 order by 1`),
    query(`select status, count(*)::int as n from findings group by status order by status`),
    query(`select status, count(*)::int as n from experiments group by status order by status`),
    budgetStatus(),
  ]);
  const ai = {
    days: DAYS, budget, by_workflow: aiByWorkflow, recent_problems: aiRecent,
    total_usd: Math.round(aiByWorkflow.reduce((a, w) => a + w.cost_usd, 0) * 100) / 100,
  };
  return {
    days: DAYS,
    pipelines: { sources: pipelines, recent_failures: recentFailures },
    rules: {
      plan_changes: ruleChanges, actions: actionsByType, frozen_checks: checks[0],
      not_recorded: "Rules that were evaluated but didn't fire, or were suppressed by a constraint, aren't logged.",
    },
    ai,
    decisions: { memory: memory[0], actions: actionsByType },
    evaluation: { outcomes, findings, experiments, tests: "Run locally with npm test; the decision lifecycle with npm run check:lifecycle." },
  };
}
