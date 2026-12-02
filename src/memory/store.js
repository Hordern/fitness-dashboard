// Shared memory: what every coach should keep in mind about Daniel. That covers
// goals, constraints and observations (the knee, his schedule), preferences (how
// he likes advice) and decisions (with the reason). The nightly coach, the gym
// review, the Ask chats and the claude.ai connector all read it.
//
// Entries Daniel adds are confirmed. Entries a coach suggests are stored
// unconfirmed and shown as such until he confirms them. Nothing is deleted:
// retired and replaced entries stay for history.
//
// It's free text, so nothing here changes the plan. Plan changes stay with the
// rules engine and src/plan/store.js (a running pause is the structured constraint).

import { query } from "../db.js";
import { GOAL_MEASURES, NUMERIC_MEASURES } from "../insights/goals.js";

export const KINDS = ["goal", "constraint", "observation", "preference", "decision"];
export const AREAS = ["all", "running", "lifting", "health"];
const MAX_TEXT = 500;

const COLUMNS = `id, kind, text, applies_to, source, confirmed_at, review_on::text, created_at, target, baseline, success_criteria,
  event_date::text, observed_on::text, exercise, measure`;

// Active entries for an area (its own plus "all"), or every active entry.
export async function activeMemory(area) {
  return query(
    `select ${COLUMNS} from coach_memory
     where retired_at is null and ($1::text is null or applies_to in ('all', $1))
     order by array_position($2::text[], kind), created_at`,
    [area ?? null, KINDS],
  );
}

// The memory as a prompt section. Unconfirmed entries are marked so a coach
// doesn't treat a suggestion as something Daniel said.
export function memoryPrompt(rows) {
  if (!rows.length) return "# Shared memory\n\n(Nothing recorded yet.)";
  const today = new Date().toLocaleDateString("en-CA", { timeZone: process.env.TZ ?? "Australia/Melbourne" });
  const lines = rows.map((m) => {
    const notes = [
      m.event_date && `happened ${m.event_date}`, m.observed_on && m.observed_on !== m.event_date && `reported ${m.observed_on}`,
      m.exercise && `holds plan exercises matching "${m.exercise}"`,
      !m.confirmed_at && "suggested by a coach, not confirmed by Daniel",
      m.review_on && (m.review_on <= today ? `review was due ${m.review_on}` : `review ${m.review_on}`),
    ].filter(Boolean);
    const measures = [m.target && `target: ${m.target}`, m.baseline && `baseline: ${m.baseline}`, m.success_criteria && `success: ${m.success_criteria}`].filter(Boolean);
    return `- ${m.kind} (${m.applies_to}): ${m.text}${measures.length ? ` (${measures.join("; ")})` : ""}${notes.length ? ` [${notes.join("; ")}]` : ""}`;
  });
  return "# Shared memory\n\nWhat Daniel wants every coach to keep in mind. Respect his preferences, constraints and decisions; " +
    "don't contradict a decision without saying why it might need revisiting.\n\n" + lines.join("\n");
}

function clean({ kind, text, applies_to = "all", review_on = null, event_date = null, observed_on = null, exercise = null }) {
  if (!KINDS.includes(kind)) throw new Error(`Kind must be one of ${KINDS.join(", ")}`);
  if (!AREAS.includes(applies_to)) throw new Error(`Area must be one of ${AREAS.join(", ")}`);
  const t = String(text ?? "").trim();
  if (!t) throw new Error("Text is required");
  if (t.length > MAX_TEXT) throw new Error(`Keep it under ${MAX_TEXT} characters`);
  for (const [k, v] of Object.entries({ review_on, event_date, observed_on })) if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${k} must be YYYY-MM-DD`);
  if (exercise && kind !== "constraint") throw new Error("Only a constraint can hold an exercise");
  return { kind, text: t, applies_to, review_on: review_on || null, event_date: event_date || null, observed_on: observed_on || null,
    exercise: exercise ? String(exercise).trim().toLowerCase().slice(0, 80) || null : null };
}

// Adds an entry. If an identical active entry exists, returns it instead.
// `replaces` retires an older entry and points it at the new one.
export async function addMemory(entry, { source, confirmed = false, replaces = null }) {
  const e = clean(entry);
  const [same] = await query(`select ${COLUMNS} from coach_memory where retired_at is null and lower(text) = lower($1)`, [e.text]);
  if (same) return same;
  const [row] = await query(
    `insert into coach_memory (kind, text, applies_to, review_on, source, confirmed_at, event_date, observed_on, exercise)
     values ($1, $2, $3, $4, $5, case when $6 then now() end, $7, $8, $9) returning ${COLUMNS}`,
    [e.kind, e.text, e.applies_to, e.review_on, source, confirmed, e.event_date, e.observed_on, e.exercise],
  );
  if (replaces) await query(`update coach_memory set retired_at = now(), superseded_by = $2 where id = $1 and retired_at is null`, [replaces, row.id]);
  return row;
}

export async function confirmMemory(id) {
  const [row] = await query(`update coach_memory set confirmed_at = coalesce(confirmed_at, now()) where id = $1 and retired_at is null returning ${COLUMNS}`, [id]);
  if (!row) throw new Error("No such active entry");
  return row;
}

// A goal's measurable parts, set by Daniel. Empty strings clear them.
export async function updateGoal(id, { target, baseline, success_criteria, measure, review_on }) {
  const v = (x) => (x == null ? null : String(x).trim().slice(0, 200) || null);
  if (review_on && !/^\d{4}-\d{2}-\d{2}$/.test(review_on)) throw new Error("Review date must be YYYY-MM-DD");
  if (measure && !GOAL_MEASURES[measure]) throw new Error(`Unknown measure "${measure}"`);
  // A numeric measure needs numeric targets, so progress is calculated, never read from prose.
  if (NUMERIC_MEASURES.includes(measure)) for (const [name, x] of [["Target", target], ["Baseline", baseline]]) {
    if (v(x) != null && !Number.isFinite(Number(v(x)))) throw new Error(`${name} must be a number in the measure's unit (${GOAL_MEASURES[measure]})`);
  }
  const [row] = await query(
    `update coach_memory set target = $2, baseline = $3, success_criteria = $4, measure = $5, review_on = $6
     where id = $1 and kind = 'goal' and retired_at is null returning ${COLUMNS}`,
    [id, v(target), v(baseline), v(success_criteria), v(measure), review_on || null]);
  if (!row) throw new Error("No such active goal");
  return row;
}

// Closes a goal with its outcome: the goal is retired and a confirmed decision
// records what happened, so the history says how it ended.
export const GOAL_OUTCOMES = { achieved: "achieved", not_achieved: "not achieved", dropped: "dropped" };
export async function closeGoal(id, { outcome, note = null }) {
  if (!GOAL_OUTCOMES[outcome]) throw new Error(`Outcome must be one of ${Object.keys(GOAL_OUTCOMES).join(", ")}`);
  const [goal] = await query(`select ${COLUMNS} from coach_memory where id = $1 and kind = 'goal' and retired_at is null`, [id]);
  if (!goal) throw new Error("No such active goal");
  const today = new Date().toLocaleDateString("en-CA", { timeZone: process.env.TZ ?? "Australia/Melbourne" });
  const text = `Goal closed (${GOAL_OUTCOMES[outcome]}): ${goal.text}${goal.target ? ` (target ${goal.target})` : ""}${note ? `. ${String(note).trim().slice(0, 200)}` : ""}`;
  const decision = await addMemory({ kind: "decision", text, applies_to: goal.applies_to, event_date: today, observed_on: today }, { source: "Daniel (dashboard)", confirmed: true });
  await query(`update coach_memory set retired_at = now(), superseded_by = $2 where id = $1`, [id, decision.id]);
  return { closed: id, outcome, decision: decision.id };
}

// Edit a suggested entry, then confirm it: the edited text is saved as a new
// confirmed entry that replaces the suggestion (kept, retired, linked).
export async function editAndConfirm(id, entry) {
  const [old] = await query(`select ${COLUMNS} from coach_memory where id = $1 and retired_at is null`, [id]);
  if (!old) throw new Error("No such active entry");
  const edited = { kind: old.kind, applies_to: old.applies_to, event_date: old.event_date, observed_on: old.observed_on, review_on: old.review_on, exercise: old.exercise, ...entry };
  const unchanged = String(edited.text ?? "").trim() === old.text && (edited.exercise || null) === (old.exercise || null) && (edited.review_on || null) === (old.review_on || null);
  if (unchanged) return confirmMemory(id);
  // The edited text matches another active entry: confirm that one and retire the suggestion.
  const [dup] = await query(`select id from coach_memory where retired_at is null and id <> $1 and lower(text) = lower($2)`, [id, String(edited.text ?? "").trim()]);
  if (dup) {
    await query(`update coach_memory set retired_at = now(), superseded_by = $2 where id = $1 and retired_at is null`, [id, dup.id]);
    return confirmMemory(dup.id);
  }
  return addMemory(edited, { source: "Daniel (dashboard, edited)", confirmed: true, replaces: id });
}

export async function retireMemory(id) {
  const [row] = await query(`update coach_memory set retired_at = now() where id = $1 and retired_at is null returning id`, [id]);
  if (!row) throw new Error("No such active entry");
  return { retired: id };
}

// Constraints that name a plan exercise. Confirmed ones hold it; suggested
// (unconfirmed) ones are shown prominently until reviewed but change nothing.
// Released only by retiring the entry; a passed review date flags it, never releases it.
const HOLD_COLUMNS = "id, text, exercise, review_on::text";
export const exerciseHolds = () => query(`select ${HOLD_COLUMNS} from coach_memory where kind = 'constraint' and exercise is not null and confirmed_at is not null and retired_at is null`);
export const suggestedHolds = () => query(`select ${HOLD_COLUMNS} from coach_memory where kind = 'constraint' and exercise is not null and confirmed_at is null and retired_at is null`);

// Exercise names compared as words: case, punctuation and plurals ignored, so
// "leg extension" matches "Leg Extensions (machine)" but "row" doesn't match "narrow".
export const exerciseWords = (s) => ` ${String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)).join(" ")} `;

// The hold (if any) matching an exercise, by its name or any alias (JEFIT names).
export function holdFor(holds, names) {
  const all = (Array.isArray(names) ? names : [names]).filter(Boolean).map(exerciseWords);
  return holds.find((h) => all.some((n) => n.includes(exerciseWords(h.exercise)))) ?? null;
}

// What a coach may suggest in its structured output (stored unconfirmed).
export async function saveSuggestions(suggestions = [], source) {
  const saved = [];
  const today = new Date().toLocaleDateString("en-CA", { timeZone: process.env.TZ ?? "Australia/Melbourne" });
  for (const s of suggestions.slice(0, 3)) saved.push((await addMemory({ ...s, observed_on: today }, { source })).id);
  return saved;
}
