// The morning reading: two or three plain sentences on what today's Fitness
// numbers mean together and for today's training. Claude explains the
// deterministic insights (insights.js); it doesn't work the numbers out itself.
// Written once a day, on the first sync after Garmin's wake-up readiness lands.

import Anthropic from "@anthropic-ai/sdk";
import { runAi } from "../ai/runs.js";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod";
import { query } from "../db.js";
import { healthInsights } from "./insights.js";
import { getLiftingPlan } from "../lifting/analysis.js";
import { activeMemory, memoryPrompt } from "../memory/store.js";

const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";

const Output = z.object({
  headline: z.string().describe("Today's state in at most 7 words, e.g. 'Well recovered, sleep the weak spot'"),
  body: z.string().describe("Two or three short sentences: what the numbers say together, the one thing worth watching (if any), and what it means for today's planned session (or rest day)"),
});

export const latestReading = async () => (await query(`select date::text, headline, body, created_at from daily_readings order by date desc limit 1`))[0] ?? null;

// Today's reading from today's insights, or null if today's readiness isn't in yet.
export async function composeReading(today) {
  const insights = await healthInsights();
  if (insights?.date !== today || !insights.readiness) return null;
  const [plan] = await query(`select run_type, planned_min, gym, notes from plan_days where date = $1`, [today]);
  const [checkin] = await query(`select date::text, pain_during, pain_next_morning, rpe, note from checkins where date >= $1::date - 3 order by date desc limit 1`, [today]);
  const [block] = await query(`select name, rules from training_blocks where active limit 1`);
  // Both plans: the lifting session for today's weekday, with any held or provisional exercises.
  const weekday = new Date(today + "T12:00:00Z").toLocaleDateString("en-AU", { weekday: "short", timeZone: "UTC" }).slice(0, 3);
  const lifting = (await getLiftingPlan())?.sessions?.find((ps) => ps.weekday === weekday) ?? null;
  const memory = memoryPrompt(await activeMemory());
  const todaysLifting = lifting && { session: lifting.name, exercises: lifting.parts.flatMap((p) => p.exercises.map((e) => e.name)) };
  const response = await runAi("morning-reading", { event_key: `reading:${today}`, discretionary: true }, () => new Anthropic().messages.parse({
    model: MODEL,
    max_tokens: 2000,
    output_config: { effort: "low", format: zodOutputFormat(Output) },
    system:
      "You read Daniel's morning health numbers for his fitness dashboard. Each metric is already compared with his own normal " +
      "(verdict, band, delta); explain them together in plain words, like a coach glancing at his watch with him. Facts come only " +
      "from the JSON. Don't repeat every number, don't diagnose, and don't give medical advice. Never suggest training beyond " +
      "todays_running_plan or todays_lifting_session, or against the active block's rules or a constraint. Today is a rest day only if " +
      "BOTH todays_running_plan has no run and todays_lifting_session is null; an empty running day with a lifting session is a gym day. " +
      "Treat unconfirmed memory as unconfirmed. At most three sentences, " +
      "under 70 words. Australian spelling.",
    messages: [{
      role: "user",
      content: `Today is ${today}.\n\n\`\`\`json\n${JSON.stringify({ insights, todays_running_plan: plan ?? null, todays_lifting_session: todaysLifting, active_block: block ?? null, latest_checkin: checkin ?? null })}\n\`\`\`\n\n${memory}`,
    }],
  }));
  if (response.stop_reason === "refusal") throw new Error("Claude declined to write the reading");
  const out = response.parsed_output;
  if (!out) throw new Error(`No reading returned (stop_reason ${response.stop_reason})`);
  return { headline: out.headline.trim(), body: out.body.trim(), model: response.model, usage: response.usage };
}

// Writes today's reading if there isn't one yet and today's readiness is in.
export async function writeReading(today) {
  const [{ exists }] = await query(`select exists (select 1 from daily_readings where date = $1)`, [today]);
  if (exists) return "already written";
  const r = await composeReading(today);
  if (!r) return "waiting for today's readiness";
  await query(`insert into daily_readings (date, headline, body, model) values ($1, $2, $3, $4) on conflict (date) do nothing`,
    [today, r.headline, r.body, r.model]);
  return `${r.headline}; ${r.usage.input_tokens} in / ${r.usage.output_tokens} out`;
}
