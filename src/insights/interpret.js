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
import { getSetting, setSetting } from "../db.js";
import { runAi } from "../ai/runs.js";
import { bodyComposition, bodyInterpretation } from "./body.js";

const MODEL = "claude-sonnet-5-5";
const DAY = 86_400_000;
const TZ = process.env.TZ ?? "Australia/Melbourne";
export const evidenceHash = (v) => crypto.createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);
const r2 = (v) => Math.round(v * 100) / 100;

// Mean weight over the last `days`, with the number of weigh-ins.
function windowMean(weights, days, now) {
  const ws = weights.filter((w) => Date.parse(w.measured_at) > now - days * DAY);
  return { days, n: ws.length, avg_kg: ws.length ? r2(ws.reduce((a, w) => a + Number(w.weight_kg), 0) / ws.length) : null };
}

// The body-composition evidence: everything Claude may use, and nothing else.
// `memory` is the active shared memory; only confirmed entries go in, and
// unconfirmed constraints are only counted.
// `now` is the end of the local day (localDayEnd), so the evidence and its hash
// stay the same all day until a new weigh-in arrives.
export function bodyEvidence(weights, memory = [], now = Date.now()) {
  const body = bodyComposition(weights, now);
  const latest = weights.reduce((a, w) => (!a || Date.parse(w.measured_at) > Date.parse(a.measured_at) ? w : a), null);
  const missing = [
    !body.weight_7d.n && "no weigh-ins in the last 7 days",
    !body.weight_7d.prev_n && "no weigh-ins in the 7 days before that",
    !body.fat_30d.enough && "fewer than 5 body-fat readings in 30 days",
    !body.muscle_90d.enough && "fewer than 5 muscle-mass readings in 90 days",
    "food intake, hydration and supplement timing are not recorded",
    "training load is recorded elsewhere on the dashboard but not included in this evidence",
  ].filter(Boolean);
  const confirmed = memory.filter((m) => m.confirmed_at && ["goal", "constraint", "observation", "preference"].includes(m.kind));
  return {
    topic: "body",
    observed_until: latest ? new Date(latest.measured_at).toLocaleDateString("en-CA", { timeZone: TZ }) : null,
    weight_windows: [7, 14, 30, 90].map((d) => windowMean(weights, d, now)),
    weight_7d: body.weight_7d,
    fat_30d: body.fat_30d,
    muscle_90d: body.muscle_90d,
    rule_reading: bodyInterpretation(body),
    confirmed_memory: confirmed.map((m) => ({ kind: m.kind, text: m.text, ...(m.exercise ? { exercise: m.exercise } : {}) })),
    unconfirmed_constraints: memory.filter((m) => m.kind === "constraint" && !m.confirmed_at).length,
    missing,
  };
}

const Output = z.object({
  finding: z.string().describe("One sentence: what changed, with the numbers that matter"),
  contributors: z.array(z.string()).describe("2–4 possible contributors, each worded as a possibility (e.g. 'may reflect…'), never a diagnosis"),
  confidence: z.enum(["low", "moderate", "high"]).describe("Confidence that the contributors explain the change"),
  next: z.string().describe("One proportionate next step; 'nothing to act on' is fine"),
  question: z.string().nullable().describe("One question only if Daniel's answer would materially change the interpretation, else null"),
});

const SYSTEM =
  "You interpret Daniel's body-composition trends for his fitness dashboard. Code has already calculated the numbers, their sample " +
  "counts and uncertainty; facts come only from the JSON. Rules: never infer fat gain or loss from weight alone; a body-fat or muscle " +
  "change marked 'no clear change' is not a change. Consider water, glycogen, food, salt, measurement timing and variability, " +
  "supplementation and training changes, and word every contributor as a hypothesis. Respect confirmed constraints and goals; if they " +
  "conflict, name the conflict and don't choose between them. Don't propose plan changes, diets or medical advice. Ask a question only " +
  "if the answer would materially change the interpretation. Address Daniel as 'you'. Plain Australian English, short sentences.";

// Reads the cached interpretation for `evidence`: { ...interpretation, current } or null.
export async function cachedInterpretation(evidence) {
  const saved = await getSetting(`interpretation:${evidence.topic}`);
  if (!saved) return null;
  return { ...saved, current: saved.hash === evidenceHash(evidence) };
}

// Interprets `evidence` if it changed since the last interpretation. Discretionary:
// skipped (and recorded) when the day's AI budget is reached.
export async function interpret(evidence, { client = null } = {}) {
  const hash = evidenceHash(evidence);
  const saved = await getSetting(`interpretation:${evidence.topic}`);
  if (saved?.hash === hash) return "unchanged evidence";
  const response = await runAi(`interpret-${evidence.topic}`, { event_key: `interpret:${evidence.topic}:${hash}`, discretionary: true }, () =>
    (client ?? new Anthropic()).messages.parse({
      model: MODEL,
      max_tokens: 1500,
      output_config: { effort: "low", format: zodOutputFormat(Output) },
      system: SYSTEM,
      messages: [{ role: "user", content: "```json\n" + JSON.stringify(evidence) + "\n```" }],
    }));
  if (response.stop_reason === "refusal") throw new Error("Claude declined to interpret");
  const out = response.parsed_output;
  if (!out) throw new Error(`No interpretation returned (stop_reason ${response.stop_reason})`);
  await setSetting(`interpretation:${evidence.topic}`, { ...out, hash, observed_until: evidence.observed_until, interpreted_at: new Date().toISOString(), model: response.model });
  return `interpreted ${evidence.topic} (${hash})`;
}
