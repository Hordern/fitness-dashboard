// The coach's review of each gym workout (src/daily.js, after the lifting check
// has frozen the comparison with the plan). One Claude call per workout, with
// the workout in full, the week's sets per muscle, the whole week's plan and
// Daniel's profile, so it judges the workout as a whole.
//
// A workout still in progress is reviewed too ("so far", with what's left to do
// today), and reviewed again whenever its sets change (a part 2, more sets).
// The review is stored as JSON in gym_sessions.coach_comment on every part:
// { v: 2, rating, headline, assessments, discussion, still_to_do, next_time,
//   state, hash, reviewed_at }. Numbers on the card come from code, not from here.

import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { runAi, skippable } from "../ai/runs.js";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod";
import { getSetting, query } from "../db.js";
import { getLiftingPlan, joinParts, weekVolume, workoutState } from "./analysis.js";
import { liftSessionDetail } from "./session-detail.js";
import { activeMemory, memoryPrompt } from "../memory/store.js";

const MODEL = process.env.CLAUDE_MODEL ?? "claude-opus-5-5";

const Output = z.object({
  rating: z.number().describe("Overall score out of 10, in half points (e.g. 7.5). For a workout in progress, the score so far."),
  headline: z.string().describe("One sentence: how the workout went overall."),
  assessments: z.array(z.object({
    exercise: z.string().describe("The plan's name for it, exactly as in workout.vs_plan.exercises[].exercise (the dashboard matches on it); for an exercise not in the plan, its name from workout.exercises"),
    verdict: z.string().describe("At most 8 words, e.g. 'Excellent progression' or 'Down from 12/11/10'"),
  })).describe("One per exercise done, in the order done"),
  discussion: z.string().describe("Markdown, 100–200 words: the coach's discussion, as described in the instructions"),
  still_to_do: z.array(z.object({
    exercise: z.string(),
    target: z.string().describe("Load × sets and the rep target, e.g. '66 kg × 3, 10–12 reps'"),
  })).describe("Planned work still to do today or as a part 2 (empty when the workout is complete, or when nothing more should be added)"),
  next_time: z.string().describe("One or two short lines: what to do next time this session comes round"),
});

const SYSTEM = `You are Daniel's strength coach, reviewing a gym workout he has logged. Your review sits under a card that already shows the score you give, the working sets, reps, volume and duration, and a table of every exercise with the sets, the change vs last time and the next target.

What to write:
- rating: an honest score out of 10 in half points, judged on effort and progress against this session's last outing and the plan, not on volume alone. A solid, ordinary session is 7; a clear progression day 8–9; a flat or cut-short one 5–6. If state is "in_progress", score what's done so far.
- headline: one plain sentence on the workout overall.
- assessments: a few words per exercise, named as in workout.vs_plan.exercises, like "Excellent progression", "Solid; correct 2-set dose", "Down from 12/11/10", "Only 3 weighted sets".
- discussion: talk him through it like a good coach after the session. Lead with the biggest positive, with the numbers that prove it (e.g. "42 reps on 24 Nov, 45 today"). Then what was flat and what to do about it (e.g. "don't increase either next time"), and whether it's a concern from one session. Use the week's sets per muscle: say if a muscle is short or already well covered. Short paragraphs, warm and direct, no jargon ("e1RM", "under load"), no headings or tables.
- still_to_do: if planned exercises are missing (workout.vs_plan.missing) and it's in progress or recent, list what's left with load, sets and rep target from the plan, so it can be done as a part 2. Leave out anything held by a confirmed constraint, and anything you'd advise skipping today; say why in the discussion.
- next_time: the one or two most useful things for next time.
- Comparisons: the table beside your review compares each exercise with workout.vs_plan.vs_last_same_session (the last time this session was done). Verdicts use that same comparison, so they never contradict the table. If you also cite an older session in the discussion, give its date.
- Keep the headline, discussion and still_to_do consistent: if you advise skipping something, don't count it as still to do.
- Facts come only from the JSON. Working sets exclude warm-ups and drop sets. Compare like with like (same_exercises_pct) before calling it progress. If something is missing, leave it out rather than guess.`;

// A fingerprint of the workout's sets: the review is redone when it changes.
export const workoutHash = (w) => crypto.createHash("sha1")
  .update(JSON.stringify([w.parts.map((p) => p.id), w.exercises.map((e) => [e.name, (e.sets ?? []).map((st) => [st.type, st.weight_kg, st.reps])])]))
  .digest("hex").slice(0, 16);

const storedHash = (text) => { try { return JSON.parse(text)?.hash ?? null; } catch { return null; } };

// Workouts from the last 3 days, checked against the plan, whose review is
// missing or was written for different sets. In-progress workouts included.
export async function liftingToReview(plan, today = localToday()) {
  const rows = await query(`select id, date::text, name, exercises, raw, plan_check, coach_comment from gym_sessions where date >= current_date - 10`);
  const since = new Date(Date.parse(today) - 3 * 86_400_000).toISOString().slice(0, 10);
  return joinParts(rows, plan).reverse()
    .filter((w) => w.parts.every((p) => p.plan_check) && w.parts.at(-1).date >= since)
    .filter((w) => w.parts.some((p) => storedHash(p.coach_comment) !== workoutHash(w)));
}

const localToday = () => new Date().toLocaleDateString("en-CA", { timeZone: process.env.TZ ?? "Australia/Melbourne" });

async function contextFor(w, plan, today = localToday()) {
  const history = joinParts(await query(`select id, date::text, name, exercises, raw from gym_sessions where date >= $1::date - 120 and date <= $1`, [w.parts.at(-1).date]), plan);
  const detail = await liftSessionDetail(w, { plan, history });
  return {
    workout: { ...detail, plan_check: w.parts.at(-1).plan_check },
    // From the fresh comparison: the frozen plan_check may predate later sets.
    state: detail.vs_plan ? workoutState({ ...detail.vs_plan, date: w.parts.at(-1).date }, today) : null,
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
  const hash = workoutHash(w);
  const response = await runAi("gym-review", { event_key: `gym-review:v2:${hash}`, discretionary: true }, () => new Anthropic().messages.parse({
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
  const review = { v: 2, ...out, state: context.state, hash, reviewed_at: new Date().toISOString(), model: response.model };
  return { review, usage: response.usage };
}

export async function reviewLifting() {
  const plan = await getLiftingPlan();
  if (!plan?.sessions) return "no lifting plan";
  const notes = [];
  for (const w of await liftingToReview(plan)) {
    // A skipped workout (already reviewed for these sets, or budget reached) doesn't stop the others.
    const result = await skippable(() => composeLiftReview(w, plan));
    if (typeof result === "string") { notes.push(`${w.date} ${result}`); continue; }
    const { review, usage } = result;
    await query(`update gym_sessions set coach_comment = $2 where id = any($1)`, [w.parts.map((p) => p.id), JSON.stringify(review)]);
    notes.push(`${w.date} ${review.rating}/10${review.state === "in_progress" ? " so far" : ""} (${usage.input_tokens} in / ${usage.output_tokens} out)`);
  }
  return notes.length ? `reviewed ${notes.join("; ")}` : "nothing to review";
}
