// Today's intelligence (feedback v1.3, v1.4 R14-01): a short, rule-based
// summary at the top of Fitness. Current facts come first: today's schedule
// from BOTH plans (lifting and running; an empty running day is not a rest
// day), then what today's data says and what it's missing. Anything from an
// earlier day is labelled with its date, never presented as today's. Claude's
// reading is shown beside it only if it's today's; an older one is history.
// Works with no AI at all (unavailable or over budget).

const TZ = process.env.TZ ?? "Australia/Melbourne";
const STALE_HOURS = 36;
const dayLabel = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

// Today's sessions from both plans: { text, rest }.
export function todaysSchedule({ week = [], run = null, today }) {
  const gym = week.find((w) => w.dates?.includes(today)) ?? week.find((w) => w.date === today);
  const parts = [];
  if (gym) parts.push(`${gym.session} (gym, ${gym.dates?.includes(today) ? (gym.state === "done" ? "done" : `${gym.exercises_done} of ${gym.exercises_total} exercises logged`) : "planned, not logged yet"})`);
  if (run?.run_type && run.run_type !== "rest") parts.push(`${run.run_type} run${run.planned_min ? ` ${run.planned_min} min` : ""} (${run.status === "done" ? "done" : "planned"})`);
  return parts.length ? { text: `Today: ${parts.join(" and ")}.`, rest: false } : { text: "Today: no gym or running session planned.", rest: true };
}

export function todaySummary({ insights, actions, memory = [], holds = [], syncs = [], week = [], run = null, today = null, now = Date.now() }) {
  today ??= new Date(now).toLocaleDateString("en-CA", { timeZone: TZ });
  const lines = [];
  const add = (text, href = null, tone = "info") => lines.push({ text, href, tone });
  add(todaysSchedule({ week, run, today }).text, "#training");
  // Health numbers are today's only if Garmin has a row for today; otherwise
  // they're dated, and what's missing is said plainly.
  const current = insights?.date === today;
  const from = insights && !current ? ` (from ${dayLabel(insights.date)})` : "";
  const rd = insights?.readiness, load = insights?.load, rhr = insights?.resting_hr, hrv = insights?.hrv;
  const missing = [!(current && rd) && "readiness", !(current && hrv?.value != null) && "HRV", !(current && load?.ratio != null) && "training load"].filter(Boolean);
  if (missing.length) {
    const garmin = syncs.find((x) => x.source === "garmin")?.last_ok;
    add(`Not in yet for today: ${missing.join(", ")}${garmin ? ` (Garmin last synced ${new Date(garmin).toLocaleString("en-AU", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: TZ })})` : ""}. No readiness call is made without them.`, null, "attention");
  }
  if (rd && current) {
    const limiter = rd.limiter ? ` ${rd.limiter.label} is the weakest factor (${rd.limiter.pct}%).` : "";
    add(`Readiness ${rd.score} (${String(rd.level ?? "").toLowerCase()}).${limiter}`, "#fitness", rd.verdict?.tone === "good" ? "good" : "watch");
  }
  const flags = [hrv?.verdict?.tone !== "good" && hrv && `HRV ${hrv.value} ms is ${hrv.verdict.text.toLowerCase()}`,
    rhr?.delta >= 3 && `resting HR is ${rhr.delta} bpm above normal`].filter(Boolean);
  if (flags.length) add(`${flags.join("; ")}${from}.`.replace(/^./, (c) => c.toUpperCase()), "#fitness", "watch");
  if (load?.ratio != null && current) {
    const state = load.ratio > (load.band?.[1] ?? 1.3) ? "ramping up" : load.ratio < (load.band?.[0] ?? 0.8) ? "lighter than usual" : "steady";
    add(`Training load is ${state}: the 7-day load is ${Math.round(load.ratio * 100)}% of your 4-week average.`, "#training");
  }
  if (holds.length) add(`${holds.length === 1 ? `${cap(holds[0].exercise)} is` : `${holds.length} exercises are`} suspended by a confirmed constraint.`, "#gym", "attention");
  const unconfirmedConstraints = memory.filter((m) => m.kind === "constraint" && !m.confirmed_at);
  if (unconfirmedConstraints.length) add(`${unconfirmedConstraints.length} constraint${unconfirmedConstraints.length === 1 ? " is" : "s are"} suggested but not confirmed: review before changing the training plan.`, "#actionCentre", "attention");
  for (const c of constraintConflicts(memory, actions)) add(c.text, "#actionCentre", "attention");
  const waiting = actions ? actions.clarifications.length + actions.decisions.length : 0;
  if (waiting) add(`${waiting} decision${waiting === 1 ? "" : "s"} waiting in the action centre.`, "#actionCentre");
  for (const s of syncs) {
    const hours = s.last_ok ? (now - Date.parse(s.last_ok)) / 3_600_000 : Infinity;
    if (hours < STALE_HOURS) continue;
    const since = s.last_ok ? `hasn't synced since ${new Date(s.last_ok).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: TZ })}` : "has never synced";
    add(`${cap(s.source)} ${since}: numbers from it may be out of date.`, null, "attention");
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
