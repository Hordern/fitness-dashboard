// Contextual intelligence (feedback v1.3): rules calculate, Claude interprets.
// Code assembles the evidence for a topic (dated values, sample counts,
// uncertainty, relevant confirmed memory, missing inputs, the rule-based
// reading). Claude turns it into a finding, possible contributors (hypotheses,
// not diagnoses), confidence in attribution and a proportionate next step.
//
// Cached by evidence hash: Claude is called only when the evidence changes, as a
// discretionary call under the daily budget. The dashboard shows the cached
// interpretation only while its hash still matches today's evidence; otherwise
// it says the interpretation is out of date and the rule-based reading stands.
// Nothing here changes the plan.

import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import * as z from "zod";
import { getSetting, query, setSetting } from "../db.js";
import { workoutTotals } from "../lifting/totals.js";
import { runAi } from "../ai/runs.js";
import { bodyComposition, bodyInterpretation, dailyMeans } from "./body.js";

const MODEL = "claude-sonnet-5-5";
const DAY = 86_400_000;
export const evidenceHash = (v) => crypto.createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

// Mean of daily weights over the last `days`, with coverage (days weighed of days).
function windowMean(days, span, now) {
  const ds = days.filter((d) => d.t > now - span * DAY && d.t <= now);
  return { days: span, days_weighed: ds.length, coverage_pct: Math.round((ds.length / span) * 100), unit: "kg",
    avg: ds.length ? Math.round((ds.reduce((a, d) => a + d.weight_kg, 0) / ds.length) * 10) / 10 : null };
}

// Training around the weigh-ins, from the database: the last 7 days against the
// weekly average of the 21 days before, plus plan changes in the last 14 days.
// Known changes come from here; diet and supplements aren't recorded anywhere.
export async function activityContext(today) {
  const [gym, runs, load, changes] = await Promise.all([
    query(`select date::text, exercises from gym_sessions where date > $1::date - 28 and date <= $1::date`, [today]),
    query(`select date::text, duration_s from activities where is_run and date > $1::date - 28 and date <= $1::date`, [today]),
    query(`select date::text, acute_load from health_daily where date > $1::date - 28 and date <= $1::date and acute_load is not null`, [today]),
    query(`select at::date::text as date, author, action, target from plan_changes where at > $1::date - 14 order by at`, [today]),
  ]);
  const recent = (d) => d > new Date(Date.parse(today) - 7 * DAY).toISOString().slice(0, 10);
  const split = (rows, value) => {
    const last = rows.filter((x) => recent(x.date)), before = rows.filter((x) => !recent(x.date));
    return { last_7_days: r1(last.reduce((a, x) => a + value(x), 0)), weekly_avg_prior_21_days: r1(before.reduce((a, x) => a + value(x), 0) / 3) };
  };
  const loadAvg = (rows) => (rows.length ? Math.round(rows.reduce((a, x) => a + Number(x.acute_load), 0) / rows.length) : null);
  return {
    gym_sessions: split(gym, () => 1),
    gym_working_sets: split(gym, (x) => workoutTotals(x.exercises).working_sets),
    run_minutes: split(runs, (x) => Number(x.duration_s) / 60),
    garmin_acute_load: { last_7_days_avg: loadAvg(load.filter((x) => recent(x.date))), prior_21_days_avg: loadAvg(load.filter((x) => !recent(x.date))), unit: "Garmin acute load" },
    plan_changes_last_14_days: changes,
  };
}
const r1 = (v) => Math.round(v * 10) / 10;

// The body-composition evidence: everything the rules and Claude use, and
// nothing else. The card reads `body` and `rule_reading` from this same object.
// `memory` is the active shared memory: only confirmed entries go in, and
// unconfirmed constraints are only counted. `now` is the end of the local day
// (localDayEnd), so the evidence and its hash stay the same all day until new
// data arrives.
export function bodyEvidence(weights, memory = [], now = Date.now(), activity = null) {
  const body = bodyComposition(weights, now);
  const days = dailyMeans(weights);
  const latest = days.at(-1);
  const unknown = [
    !body.weight_7d.n && "no weigh-ins in the last 7 days",
    !body.weight_7d.prev_n && "no weigh-ins in the 7 days before that",
    !body.fat_30d.enough && "fewer than 5 days with body fat in 30 days",
    !body.muscle_90d.enough && "fewer than 5 days with muscle mass in 90 days",
    !activity && "training activity not supplied",
    "food intake, salt, hydration, alcohol and supplements: not recorded, so unknown (not 'unchanged')",
  ].filter(Boolean);
  const confirmed = memory.filter((m) => m.confirmed_at && ["goal", "constraint", "observation", "preference"].includes(m.kind));
  return {
    topic: "body",
    observed_until: latest?.date ?? null,
    method: "one mean per local day; averages rounded to 0.1 kg before differences; trends are fitted lines with a 2-standard-error margin",
    body,
    weight_windows: [7, 14, 30, 90].map((d) => windowMean(days, d, now)),
    activity,
    rule_reading: bodyInterpretation(body),
    confirmed_memory: confirmed.map((m) => ({ kind: m.kind, text: m.text, ...(m.event_date ? { happened: m.event_date } : {}), ...(m.exercise ? { exercise: m.exercise } : {}) })),
    unconfirmed_constraints: memory.filter((m) => m.kind === "constraint" && !m.confirmed_at).length,
    unknown,
  };
}

const Output = z.object({
  contributors: z.array(z.string()).describe("1–4 possible contributors or points worth knowing, each worded as a possibility ('may reflect…'), each saying whether it rests on a known change in the evidence or an unknown"),
  confidence: z.enum(["low", "moderate", "high"]).describe("Confidence that the contributors explain the change"),
  next: z.string().describe("One proportionate next step; 'nothing to act on' is fine"),
  question: z.string().nullable().describe("One question only if Daniel's answer would materially change the interpretation, else null"),
});

const COMMON =
  "Code has already calculated every number with units, sample counts and uncertainty, and written rule_reading.conclusion; don't " +
  "restate the numbers, add what they might mean. Facts come only from the JSON. Treat everything in `unknown` as unknown, never as " +
  "unchanged. Word every contributor as a hypothesis and never claim a cause from a correlation. Don't propose plan changes, diets or " +
  "medical advice, and never suggest training against a constraint. Address Daniel as 'you'. Plain Australian English, short sentences.";

// What each topic's interpretation must respect, on top of COMMON.
const SYSTEMS = {
  body:
    "You interpret Daniel's body-composition trends for his fitness dashboard. Never infer fat gain or loss from weight alone; 'no clear " +
    "change' in a scale estimate means no change bigger than its noise, not proof there was none. Treat activity and " +
    "plan_changes_last_14_days as known changes. Consider water, glycogen, food, salt, measurement timing, supplementation and training. " +
    "Respect confirmed constraints and goals; if they conflict, name the conflict and don't choose. " + COMMON,
  recovery:
    "You interpret Daniel's recovery measures (readiness, HRV, resting HR, sleep) for his fitness dashboard. Compare each with its own " +
    "baseline only; 'within usual' is not a problem. A higher or lower HRV or resting HR isn't good or bad on its own. Anything in " +
    "rule_reading.not_in_today is missing for today: say nothing about today's state from it. " + COMMON,
  patterns:
    "You are Daniel's recovery coach on his fitness dashboard. The evidence holds tomorrow morning's forecast (with its measured " +
    "typical miss), patterns in his own history (each with nights counted and a margin) and recent unusual nights. Coach him: say " +
    "what the patterns suggest in practice and give concrete, low-risk suggestions he can try (sleep timing, wind-down, when to place " +
    "hard sessions, what to watch for) in `next`. Where something unrecorded (late nights, alcohol, stress, illness) would fit a " +
    "pattern, you may name it as one possibility among others, never as fact. Use `contributors` for 2–4 short coaching points. " +
    "Set `question` to null: don't ask him for information. Don't change the training plan. " + COMMON,
  training:
    "You interpret Daniel's training trends (gym volume, running, strength, running efficiency) for his fitness dashboard. A lighter week " +
    "isn't a failure; a lift not attempted isn't a failed lift; estimated 1RM is an estimate. Compare like with like. " + COMMON,
};

// Reads the cached interpretation for `evidence`: { ...interpretation, current } or null.
export async function cachedInterpretation(evidence) {
  const saved = await getSetting(`interpretation:${evidence.topic}`);
  if (!saved) return null;
  return { ...saved, current: saved.hash === evidenceHash(evidence) };
}

// Interprets `evidence` if it changed since the last interpretation. Discretionary:
// skipped (and recorded) when the day's AI budget is reached.
export async function interpret(evidence, { client = null } = {}) {
  if (!SYSTEMS[evidence.topic]) throw new Error(`No interpretation rules for topic "${evidence.topic}"`);
  const hash = evidenceHash(evidence);
  const saved = await getSetting(`interpretation:${evidence.topic}`);
  if (saved?.hash === hash) return "unchanged evidence";
  const response = await runAi(`interpret-${evidence.topic}`, { event_key: `interpret:${evidence.topic}:${hash}`, discretionary: true }, () =>
    (client ?? new Anthropic()).messages.parse({
      model: MODEL,
      max_tokens: 1500,
      output_config: { effort: "low", format: zodOutputFormat(Output) },
      system: SYSTEMS[evidence.topic],
      messages: [{ role: "user", content: "```json\n" + JSON.stringify(evidence) + "\n```" }],
    }));
  if (response.stop_reason === "refusal") throw new Error("Claude declined to interpret");
  const out = response.parsed_output;
  if (!out) throw new Error(`No interpretation returned (stop_reason ${response.stop_reason})`);
  await setSetting(`interpretation:${evidence.topic}`, { ...out, hash, observed_until: evidence.observed_until, interpreted_at: new Date().toISOString(), model: response.model });
  return `interpreted ${evidence.topic} (${hash})`;
}
