// The one place Claude calls are recorded, priced and budgeted (v2 spec, stages
// 6 and 8). Wrap each call in runAi(); it records model, tokens, estimated cost,
// time and status in ai_runs (prompts aren't stored), and:
//   - event_key: a scheduled call runs once per event. If an earlier call with
//     the same key worked, it's skipped (repeated events are idempotent).
//   - discretionary: scheduled extras (nightly note, gym review, morning
//     reading, discovery) are skipped once today's spend reaches the daily
//     budget, and the skip is recorded with the reason. Calls Daniel starts
//     himself (Ask, planning chat) always run; deterministic checks never
//     depend on this.

import { getSetting, query, setSetting } from "../db.js";

// USD per million tokens, from Anthropic's published prices (Dec 2026).
// Haiku's rate is for prompts of 100K tokens or fewer. Cache writes are the
// 5-minute rate (1.25× input). Estimates: the Anthropic console is the bill.
export const PRICES = {
  "claude-opus-5-5": { input: 4, output: 20, cache_read: 0.2, cache_write: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cache_read: 0.01, cache_write: 0.125 },
};
export const DEFAULT_BUDGET = { daily_usd: 1.0 };

export function costOf(model, u = {}) {
  const key = Object.keys(PRICES).find((k) => String(model ?? "").startsWith(k));
  if (!key) return null;
  const p = PRICES[key];
  return ((u.input_tokens ?? 0) * p.input + (u.output_tokens ?? 0) * p.output +
    (u.cache_read_input_tokens ?? 0) * p.cache_read + (u.cache_creation_input_tokens ?? 0) * p.cache_write) / 1e6;
}

const TZ = process.env.TZ ?? "Australia/Melbourne";

export async function budgetStatus() {
  const budget = { ...DEFAULT_BUDGET, ...((await getSetting("ai_budget")) ?? {}) };
  const [{ spent }] = await query(
    `select coalesce(sum(cost_usd), 0)::float as spent from ai_runs where (at at time zone $1)::date = (now() at time zone $1)::date`, [TZ]);
  return { ...budget, spent_today: Math.round(spent * 10000) / 10000, reached: spent >= budget.daily_usd };
}

// Daniel sets the daily budget in the admin view. Deterministic checks never depend on it.
export async function setBudget(daily_usd) {
  const v = Number(daily_usd);
  if (!Number.isFinite(v) || v < 0 || v > 20) throw new Error("Daily budget must be between US$0 and US$20");
  await setSetting("ai_budget", { daily_usd: Math.round(v * 100) / 100 });
  return budgetStatus();
}

const record = (row) => query(
  `insert into ai_runs (workflow, trigger, event_key, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, ms, status, note)
   values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict do nothing`,
  [row.workflow, row.trigger, row.event_key ?? null, row.model ?? null, row.u?.input_tokens ?? null, row.u?.output_tokens ?? null,
    row.u?.cache_read_input_tokens ?? null, row.u?.cache_creation_input_tokens ?? null, row.cost ?? null, row.ms ?? null, row.status, row.note ?? null]);

// Thrown when a call isn't made (already done, or over budget). Callers report it as a skip.
export class Skipped extends Error {}

// fn() makes one Claude call and returns the API response.
export async function runAi(workflow, { trigger = "schedule", event_key = null, discretionary = false } = {}, fn) {
  if (event_key) {
    const [done] = await query(`select id from ai_runs where event_key = $1 and status = 'ok'`, [event_key]);
    if (done) throw new Skipped(`already done (${event_key})`);
  }
  if (discretionary) {
    const b = await budgetStatus();
    if (b.reached) {
      const note = `daily AI budget reached (US$${b.spent_today.toFixed(2)} of US$${Number(b.daily_usd).toFixed(2)})`;
      await record({ workflow, trigger, status: "skipped", note });
      throw new Skipped(note);
    }
  }
  const t0 = Date.now();
  try {
    const response = await fn();
    await record({ workflow, trigger, event_key, model: response.model, u: response.usage, cost: costOf(response.model, response.usage), ms: Date.now() - t0, status: "ok", note: response.stop_reason });
    return response;
  } catch (err) {
    await record({ workflow, trigger, event_key, status: "error", ms: Date.now() - t0, note: String(err.message).slice(0, 300) });
    throw err;
  }
}

// For scheduled steps: a skipped call is a normal outcome, reported as such.
export async function skippable(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Skipped) return `skipped: ${err.message}`;
    throw err;
  }
}
