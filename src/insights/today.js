// Today's intelligence (feedback v1.3): a short, rule-based summary at the top
// of Fitness. Each line says what the data shows and, where it matters, what to
// do, with a link to where it is. Calculated from the same insights the cards
// use; Claude's morning reading is shown beside it, never instead of it, so the
// summary still works when AI is unavailable or over budget.

const TZ = process.env.TZ ?? "Australia/Melbourne";
const STALE_HOURS = 36;

export function todaySummary({ insights, actions, memory = [], holds = [], syncs = [], now = Date.now() }) {
  const lines = [];
  const add = (text, href = null, tone = "info") => lines.push({ text, href, tone });
  const rd = insights?.readiness, load = insights?.load, rhr = insights?.resting_hr, hrv = insights?.hrv;
  if (rd) {
    const limiter = rd.limiter ? ` ${rd.limiter.label} is the weakest factor (${rd.limiter.pct}%).` : "";
    add(`Readiness ${rd.score} (${String(rd.level ?? "").toLowerCase()}).${limiter}`, "#fitness", rd.verdict?.tone === "good" ? "good" : "watch");
  }
  const flags = [hrv?.verdict?.tone !== "good" && hrv && `HRV ${hrv.value} ms is ${hrv.verdict.text.toLowerCase()}`,
    rhr?.delta >= 3 && `resting HR is ${rhr.delta} bpm above normal`].filter(Boolean);
  if (flags.length) add(`${flags.join("; ")}.`.replace(/^./, (c) => c.toUpperCase()), "#fitness", "watch");
  if (load?.ratio != null) {
    const state = load.ratio > (load.band?.[1] ?? 1.3) ? "ramping up" : load.ratio < (load.band?.[0] ?? 0.8) ? "lighter than usual" : "steady";
    add(`Training load is ${state}: the 7-day load is ${Math.round(load.ratio * 100)}% of your 4-week average.`, "#training");
  }
  if (holds.length) add(`${holds.length === 1 ? `${cap(holds[0].exercise)} is` : `${holds.length} exercises are`} suspended by a confirmed constraint.`, "#gym", "attention");
  const unconfirmedConstraints = memory.filter((m) => m.kind === "constraint" && !m.confirmed_at);
  if (unconfirmedConstraints.length) add(`${unconfirmedConstraints.length} constraint${unconfirmedConstraints.length === 1 ? " is" : "s are"} suggested but not confirmed: review before changing the training plan.`, "#coach", "attention");
  for (const c of constraintConflicts(memory, actions)) add(c.text, "#coach", "attention");
  const waiting = actions ? actions.clarifications.length + actions.decisions.length : 0;
  if (waiting) add(`${waiting} decision${waiting === 1 ? "" : "s"} waiting in the action centre.`, "#coach");
  for (const s of syncs) {
    const hours = s.last_ok ? (now - Date.parse(s.last_ok)) / 3_600_000 : Infinity;
    if (hours >= STALE_HOURS) add(`${cap(s.source)} hasn't synced since ${s.last_ok ? new Date(s.last_ok).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: TZ }) : "ever"}: numbers from it may be out of date.`, null, "attention");
  }
  return { lines, observed: insights?.date ?? null, calculated_at: new Date(now).toISOString() };
}

// Constraints that disagree, found by code, never resolved by it: two active
// constraints naming the same exercise, or an open load question about an
// exercise a confirmed constraint holds. Daniel decides which applies.
export function constraintConflicts(memory = [], actions = null) {
  const out = [];
  const constraints = memory.filter((m) => m.kind === "constraint" && m.exercise);
  for (const exercise of new Set(constraints.map((m) => m.exercise))) {
    const list = constraints.filter((m) => m.exercise === exercise);
    if (list.length > 1) out.push({ exercise, ids: list.map((m) => m.id), text: `${list.length} constraints name ${exercise} (#${list.map((m) => m.id).join(", #")}): confirm which applies.` });
  }
  const open = actions ? [...actions.clarifications, ...actions.decisions] : [];
  for (const a of open) {
    const ex = String(a.evidence?.exercise ?? "").toLowerCase();
    const hold = ex && constraints.find((m) => m.confirmed_at && ex.includes(m.exercise));
    if (hold) out.push({ exercise: hold.exercise, ids: [hold.id], action: a.id, text: `"${a.title}" asks about ${a.evidence.exercise}, which constraint #${hold.id} holds: the constraint stands until you retire it.` });
  }
  return out;
}

const cap = (s) => `${String(s)[0].toUpperCase()}${String(s).slice(1)}`;
