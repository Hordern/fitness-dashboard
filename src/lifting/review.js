// The coach's comment on each gym workout (7pm, src/daily.js, after the lifting
// check has frozen the comparison with the plan). One Claude call per workout,
// with the workout in full, the week's sets per muscle, the whole week's plan
// and Daniel's profile, so it judges the workout as a whole rather than line by
// line. Saved on every part of the workout (gym_sessions.coach_comment).

import Anthropic from "@anthropic-ai/sdk";
import { runAi } from "../ai/runs.js";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod";
import { getSetting, query } from "../db.js";
import { getLiftingPlan, joinParts, weekVolume, workoutState } from "./analysis.js";
import { liftSessionDetail } from "./session-detail.js";
import { activeMemory, memoryPrompt } from "../memory/store.js";

const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";

const Output = z.object({
  comment: z.string().describe("The review in markdown, 60–120 words, as described in the instructions."),
});

const SYSTEM = `You are Daniel's strength coach, writing a short review of a gym workout he has just logged. It appears on his fitness dashboard above a table that already lists every exercise, the sets, the change vs last time and the next target, so don't repeat that table.

How to write it:
- Plain, warm English, as you'd say it to him after the session. No jargon (no "e1RM", "rep drop-off", "under load", "below range"), no engine terms, no hedging.
- Judge the workout as a whole first: one or two sentences on how it went overall and why (progress on the main lifts, volume compared like with like, how it fits the week).
- Then what went well and what to work on, balanced and honest. Mention only the lifts that tell the story, usually two to four; most lines need no comment. Positives are as important as things to improve.
- Use the week: the sets done so far per muscle and what the remaining plan sessions this week will add. Say if a muscle is short or well covered for the week, and whether anything needs adding or can be dropped in the next session.
- Volume: total tonnage rises when exercises are added, so compare the same exercises (same_exercises_pct) before calling it strength progress.
- Finish with the one or two most useful things for next time, as a short line. If something needs Daniel's decision (e.g. the plan's load looks out of date), ask it as a question.
- Format: a short opening paragraph, then at most four '- ' bullets, each starting with a **bold** lift or muscle. No headings, no tables.
- Facts come only from the JSON. Working sets exclude warm-ups and drop sets. If something is missing, leave it out rather than guess.`;

// Workouts checked against the plan whose parts haven't all been reviewed (last 3
// days). A workout still missing exercises on its own day waits a day: a part 2
// may follow, and the review should see the whole workout.
export async function liftingToReview(plan, today = localToday()) {
  const rows = await query(`select id, date::text, name, exercises, raw, plan_check, coach_comment from gym_sessions where date >= current_date - 10`);
  const since = new Date(Date.parse(today) - 3 * 86_400_000).toISOString().slice(0, 10);
  return joinParts(rows, plan).reverse()
    .filter((w) => w.parts.every((p) => p.plan_check) && w.parts.some((p) => !p.coach_comment) && w.parts.at(-1).date >= since)
    .filter((w) => workoutState(w.parts.at(-1).plan_check, today) !== "in_progress");
}

const localToday = () => new Date().toLocaleDateString("en-CA", { timeZone: process.env.TZ ?? "Australia/Melbourne" });

async function contextFor(w, plan) {
  const history = joinParts(await query(`select id, date::text, name, exercises, raw from gym_sessions where date >= $1::date - 120 and date <= $1`, [w.parts.at(-1).date]), plan);
  const detail = await liftSessionDetail(w, { plan, history });
  return {
    workout: { ...detail, plan_check: w.parts.at(-1).plan_check },
    ...(w.parts.length > 1 && { parts_note: `Done in ${w.parts.length} parts; review the whole workout.` }),
    week_sets_per_muscle: weekVolume(plan, history, w.parts.at(-1).date),
    week_plan: plan.sessions.map((ps) => ({
      session: ps.name, weekday: ps.weekday,
      exercises: ps.parts.flatMap((p) => p.exercises.map((e) => `${e.name}: ${e.load_kg != null ? `${e.load_kg} kg ` : ""}${e.sets_min === e.sets_max ? e.sets_max : `${e.sets_min}–${e.sets_max}`} × ${e.reps_min}–${e.reps_max}`)),
    })),
    lifting_block: plan.block ?? null,
    weight_last_4_weeks: await query(`select measured_at::date::text as date, weight_kg from weights where measured_at >= now() - interval '28 days' order by measured_at`),
  };
}

export async function composeLiftReview(w, plan) {
  const [profile, memory] = await Promise.all([getSetting("athlete_profile"), activeMemory("lifting")]);
  const context = await contextFor(w, plan);
  const response = await runAi("gym-review", { event_key: `gym-review:${w.parts.map((p) => p.id).join("+")}`, discretionary: true }, () => new Anthropic().messages.parse({
    model: MODEL,
    max_tokens: 4000,
    output_config: { effort: "medium", format: zodOutputFormat(Output) },
    system: [
      { type: "text", text: SYSTEM },
      { type: "text", text: `# Athlete profile\n\n${profile ?? "(not imported)"}`, cache_control: { type: "ephemeral" } },
      { type: "text", text: memoryPrompt(memory) },
    ],
    messages: [{ role: "user", content: "```json\n" + JSON.stringify(context) + "\n```" }],
  }));
  if (response.stop_reason === "refusal") throw new Error(`Claude declined: ${response.stop_details?.category ?? "unknown"}`);
  const out = response.parsed_output;
  if (!out) throw new Error(`No structured output (stop_reason ${response.stop_reason})`);
  return { comment: out.comment.trim(), usage: response.usage };
}

export async function reviewLifting() {
  const plan = await getLiftingPlan();
  if (!plan?.sessions) return "no lifting plan";
  const notes = [];
  for (const w of await liftingToReview(plan)) {
    const { comment, usage } = await composeLiftReview(w, plan);
    await query(`update gym_sessions set coach_comment = $2 where id = any($1) and coach_comment is null`, [w.parts.map((p) => p.id), comment]);
    notes.push(`${w.date} (${usage.input_tokens} in / ${usage.output_tokens} out)`);
  }
  return notes.length ? `reviewed ${notes.join("; ")}` : "nothing to review";
}
