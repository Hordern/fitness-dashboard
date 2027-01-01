import crypto from "node:crypto";
import express from "express";
import { getSetting, query } from "./db.js";
import { authorizeUrl, completeAuthorization, RECONNECT_FLAG, TOKEN_KEY as WITHINGS_TOKEN_KEY } from "./sources/withings.js";
import { SIGN_IN_FLAG } from "./sources/garmin.js";
import { blockReview } from "./block.js";
import { mountMcp } from "./mcp.js";
import { activeBlock, pauseRunning, recentChanges, resumeRunning } from "./plan/store.js";
import { latestOpenChat, lockIn, sendMessage, startChat } from "./coach/planning-chat.js";
import { recentCheckins, saveCheckin } from "./coach/checkins.js";
import { SOURCES, isSyncing, requestSync } from "./sync.js";
import { localDate, localDayEnd, nextSync } from "./schedule.js";
import { TYPE_LABEL } from "./coach/review.js";
import { liftingBlock, recentLifting, weekAdherence } from "./lifting/analysis.js";
import { DASHBOARD, maxHistoryDays } from "./dashboard-config.js";
import { healthInsights } from "./health/insights.js";
import { latestReading } from "./health/reading.js";
import { liftingWorkbook } from "./lifting/workbook.js";
import { mountAuth, requireAuth } from "./auth.js";
import { ask, closeChat, latestChat } from "./coach/ask.js";
import { activeMemory, addMemory, closeGoal, confirmMemory, editAndConfirm, holdFor, retireMemory, updateGoal } from "./memory/store.js";
import { todaySummary } from "./insights/today.js";
import { activityContext, bodyEvidence, cachedInterpretation } from "./insights/interpret.js";
import { recoveryEvidence, trainingEvidence } from "./insights/context.js";
import { crossInsights } from "./insights/cross.js";
import { insightsBoard } from "./insights/board.js";
import { patternsEvidence } from "./insights/patterns.js";
import { GOAL_AREAS, GOAL_MEASURES, NUMERIC_MEASURES, goalProgress, goalValue } from "./insights/goals.js";
import { adminReport } from "./admin/report.js";
import { exerciseDrilldown } from "./lifting/session-detail.js";
import { judgeFinding, openFindings, runDiscovery } from "./discovery/findings.js";
import { MEASURES, approveExperiment, createExperiment, listExperiments, stopExperiment } from "./discovery/experiments.js";
import { setBudget, skippable } from "./ai/runs.js";
import { actionCentre, closeForMemory, confirmMemoryActions, decide } from "./actions/store.js";

const app = express();
app.set("trust proxy", 1); // Railway's proxy: req.ip is the visitor (for the PIN lockout)

// Health data is behind a single shared password (any username) when DASHBOARD_PASSWORD is set.
app.use((req, res, next) => {
  const password = process.env.DASHBOARD_PASSWORD;
  if (!password) return next();
  const [, encoded = ""] = (req.headers.authorization ?? "").split(" ");
  const supplied = Buffer.from(encoded, "base64").toString().split(":").slice(1).join(":");
  if (supplied === password) return next();
  res.set("WWW-Authenticate", 'Basic realm="Fitness dashboard"').status(401).send("Password required");
});

app.get("/robots.txt", (_req, res) => res.type("text/plain").send("User-agent: *\nDisallow: /\n"));

// Problems that need Daniel to do something, shown as a banner at the top of the page.
const GARMIN_LOGIN_CMD =
  "cd ~/Projects/health-dashboard && railway run --service Postgres sh -c 'DATABASE_URL=$DATABASE_PUBLIC_URL npm run garmin:login'";

const onDate = (flag) => new Date(flag.since).toLocaleDateString("en-AU");

async function alerts() {
  const [garminTokens, signInRequired, withingsTokens, withingsReconnect] = await Promise.all([
    getSetting("garmin_tokens"), getSetting(SIGN_IN_FLAG), getSetting(WITHINGS_TOKEN_KEY), getSetting(RECONNECT_FLAG),
  ]);
  const list = [];

  // Planning (block ended/stalled, pause review due) is in the action centre (src/actions/).

  // Withings: the developer-app variables come first, then the one-click OAuth connect.
  if (!process.env.WITHINGS_CLIENT_ID) {
    list.push({
      title: "Withings isn't set up",
      detail: "Create an app at developer.withings.com, then add WITHINGS_CLIENT_ID, WITHINGS_CLIENT_SECRET and WITHINGS_CALLBACK_URL to the web and daily services in Railway.",
    });
  } else if (withingsReconnect) {
    list.push({
      title: "Withings needs reconnecting",
      detail: `Withings stopped accepting the saved access on ${onDate(withingsReconnect)}, so no new weigh-ins are coming in.`,
      link: { href: "/withings/connect", text: "Reconnect Withings" },
    });
  } else if (!withingsTokens) {
    list.push({ title: "Withings isn't connected", detail: "Approve access once to start pulling weigh-ins.", link: { href: "/withings/connect", text: "Connect Withings" } });
  }

  if (!garminTokens) {
    list.push({ title: "Garmin isn't connected", detail: "Sign in once from your Mac:", command: GARMIN_LOGIN_CMD });
  } else if (signInRequired) {
    list.push({
      title: "Garmin needs a fresh sign-in",
      detail: `Garmin rejected the saved session on ${onDate(signInRequired)}, so no new Garmin data is coming in. Run this in Terminal:`,
      command: GARMIN_LOGIN_CMD,
    });
  }
  return list;
}

app.get("/api/dashboard", async (_req, res, next) => {
  try {
    const [weeks, days, health, weights, runs, recent, gym, note, syncs, gymPlan, lastByDay, block, runningBlock, planChanges, liftingPlan, status, checkins, [readiness]] = await Promise.all([
      query(`select * from plan_weeks order by start_date`),
      // Each day's run: the run that counts for it (maybe done later, actual_date),
      // or an extra unplanned run done that day.
      query(`select p.*, w.block, r.*
             from plan_days p join plan_weeks w on w.start_date = p.week_start
             left join lateral (
               select sum(distance_km) as actual_km, round(avg(avg_hr)) as actual_hr,
                      round(sum(duration_s) / 60) as actual_min, max(date)::text as actual_date
               from activities a where a.plan_date = p.date or (a.is_run and a.plan_date is null and a.date = p.date)
             ) r on true
             order by date`),
      query(`select * from health_daily where date > current_date - $1::int order by date`, [maxHistoryDays]),
      // Full history (about a reading a day, so ~1,000 rows); the page picks the range to show.
      query(`select measured_at, weight_kg, fat_ratio, muscle_kg from weights order by measured_at`),
      query(`select date, distance_km, avg_hr, duration_s from activities where is_run and date > current_date - $1::int order by start_local`, [maxHistoryDays]),
      query(`select date, start_local, type, name, distance_km, duration_s, avg_hr, max_hr, training_effect_label
             from activities where date > current_date - 10 order by start_local desc`),
      query(`select date, name, exercises from gym_sessions where date > current_date - 14 order by date desc`),
      query(`select date, model, body from coaching_notes order by date desc limit 1`),
      query(`select distinct on (source) source, started_at, ok, message from sync_runs order by source, started_at desc`),
      getSetting("gym_plan"),
      // When each routine day was last trained, for the gym plan's "last done".
      query(`select name, max(date)::text as last from gym_sessions where name is not null group by name`),
      blockReview(),
      activeBlock(),
      recentChanges(15),
      getSetting("lifting_plan"),
      dataStatus(),
      recentCheckins(7),
      query(`select date::text, flags, actions from readiness order by date desc limit 1`),
    ]);
    // Everything below is independent: one round of parallel queries. Activity
    // and strength are computed once and shared by the body, goal and training views.
    const today = localDate();
    const [lifting, insights, memory, actions, lastOk, [todaysRun], activity, cross, alertList, progress, reading, findings, experiments, board] = await Promise.all([
      liftingSummary(), healthInsights(), activeMemory(), actionCentre(),
      query(`select source, max(finished_at) filter (where ok) as last_ok from sync_runs where source = any($1) group by source`, [SOURCES]),
      query(`select run_type, planned_min, status from plan_days where date = $1`, [today]),
      activityContext(today), crossInsights(today), alerts(), blockProgress(runningBlock), latestReading(), openFindings(), listExperiments(),
      // The insights board is extra: if it fails, the rest of the page still loads.
      insightsBoard(today).catch((err) => ({ error: err.message }))]);
    const [context, goalView] = await Promise.all([contextData(today, activity, cross), goalData({ weights, health, runs, memory, activity, cross })]);
    res.json({
      config: DASHBOARD, alerts: alertList, weeks, days, health, weights, runs, recent, gym, note: note[0] ?? null, syncs,
      gymPlan, gymLastDone: Object.fromEntries(lastByDay.map((r) => [r.name, r.last])), block, runningBlock, planChanges, liftingPlan, status, checkins, readiness: readiness ?? null,
      blockProgress: progress,
      lifting, insights, memory, actions, reading, context, board,
      today: todaySummary({ insights, actions, memory, holds: lifting?.holds ?? [], syncs: lastOk, week: lifting?.week ?? [], run: todaysRun ?? null, today }),
      ...goalView,
      findings: labelHolds(findings, lifting),
      experiments: { list: experiments, measures: Object.fromEntries(Object.entries(MEASURES).map(([k, m]) => [k, m.label])) },
    });
  } catch (err) {
    next(err);
  }
});

// Recovery, training and patterns: the rule reading and Claude's cached
// interpretation of the same evidence (shown only while current).
async function contextData(today, activity, cross) {
  const [recovery, training, patterns] = await Promise.all([recoveryEvidence(today), trainingEvidence(today, activity, cross), patternsEvidence(today)]);
  const view = async (e) => ({ rule_reading: e.rule_reading, unknown: e.unknown, observed_until: e.observed_until, ai: await cachedInterpretation(e) });
  const [r, t, p] = await Promise.all([view(recovery), view(training), cachedInterpretation(patterns)]);
  return { recovery: r, training: t, patterns: { ...patterns, ai: p } };
}

// Discovery findings say whether the exercise behind them is held (confirmed
// constraint) or has a hold suggested (not confirmed), so a deliberate gap isn't
// read as an omission and an unreviewed one is visible (v1.4 R14-06).
function labelHolds(findings, lifting) {
  const status = (name) => !name ? null : holdFor(lifting?.holds ?? [], name) ? "held" : holdFor(lifting?.suggested_holds ?? [], name) ? "hold suggested" : null;
  return findings.map((f) => ({ ...f, hold_status: status(f.evidence?.exercise) }));
}

// Body composition, cross-source patterns and each goal's current value.
async function goalData({ weights, health, runs, memory, activity, cross }) {
  const now = localDayEnd(localDate());
  // The card and Claude read the same evidence object (v1.4 R14-02).
  const evidence = bodyEvidence(weights, memory, now, activity);
  const body = { ...evidence.body, interpretation: evidence.rule_reading, windows: evidence.weight_windows, activity: evidence.activity, unknown: evidence.unknown };
  const [ai, gymRows] = await Promise.all([cachedInterpretation(evidence), query(`select distinct date::text as d from gym_sessions where date > current_date - 28`)]);
  body.ai = ai; // shown only while `current`
  const gymDays = gymRows.map((r) => r.d);
  const goals = Object.fromEntries(memory.filter((m) => m.kind === "goal" && m.measure).map((m) => [m.id, goalValue(m.measure, { body, health, runs, gymDays, cross })]));
  for (const g of memory.filter((m) => m.kind === "goal" && m.measure)) {
    if (goals[g.id]) goals[g.id].progress_pct = goalProgress(g.baseline, g.target, goals[g.id].number);
  }
  return { body, cross, goals: { values: goals, measures: GOAL_MEASURES, areas: GOAL_AREAS, numeric: NUMERIC_MEASURES } };
}

// Only usable until Withings is connected, so a visitor can't swap in their own
// account when the dashboard has no password. If Withings later rejects the
// saved tokens, the daily sync deletes them, which reopens this route.
//
// The OAuth state lives in a short-lived cookie in the visitor's own browser, so
// another visit to /withings/connect can't overwrite it mid-flow.
const STATE_COOKIE = "withings_oauth_state";

// The lifting program as an Excel workbook, built fresh from the data on each download.
// Gym drill-down: one exercise's history, estimated strength and plateaus.
app.get("/api/lifting/exercise", async (req, res, next) => {
  try { res.json(await exerciseDrilldown(String(req.query.name ?? "").slice(0, 120))); } catch (err) { next(err); }
});

app.get("/api/lifting.xlsx", async (_req, res, next) => {
  try {
    const today = localDate();
    const wb = await liftingWorkbook(today);
    res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.set("Content-Disposition", `attachment; filename="lifting-program-${today}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
});

app.get("/withings/connect", async (_req, res, next) => {
  try {
    if (await getSetting(WITHINGS_TOKEN_KEY)) return res.status(409).send("Withings is already connected.");
    const state = crypto.randomUUID();
    res.cookie(STATE_COOKIE, state, { httpOnly: true, secure: true, sameSite: "lax", maxAge: 10 * 60_000 });
    res.redirect(await authorizeUrl(state));
  } catch (err) {
    next(err);
  }
});

app.get("/withings/callback", async (req, res, next) => {
  try {
    // Withings' "Test URL reachability" button calls this with no code; answer 200 so the test passes.
    if (!req.query.code) return res.send("Withings callback is reachable.");
    if (await getSetting(WITHINGS_TOKEN_KEY)) return res.status(409).send("Withings is already connected.");
    const cookieState = (req.headers.cookie ?? "").match(new RegExp(`(?:^|; )${STATE_COOKIE}=([^;]+)`))?.[1];
    if (!cookieState || req.query.state !== cookieState) {
      return res.status(400).send('Withings sign-in expired or was started elsewhere. <a href="/withings/connect">Try again</a>');
    }
    await completeAuthorization(String(req.query.code));
    res.clearCookie(STATE_COOKIE);
    res.send('Withings connected. Weights will appear after the next daily sync. <a href="/">Back to dashboard</a>');
  } catch (err) {
    next(err);
  }
});

mountMcp(app, express); // Claude connector at /mcp/<MCP_KEY>

mountAuth(app, express); // passkey / PIN sign-in, see src/auth.js

// Chats, Sync now and check-ins. The dashboard is public, but these change the
// plan or spend Anthropic credit, so they need a signed-in session (passkey or PIN).
const handle = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    console.error(req.path, err);
    res.status(400).json({ error: err.message });
  }
};
app.use("/api/coach", express.json(), requireAuth);
app.get("/api/coach/chat", handle(() => latestOpenChat()));
app.get("/api/coach/admin", handle(() => adminReport()));
app.post("/api/coach/admin/budget", handle((req) => setBudget(req.body?.daily_usd)));
app.post("/api/coach/chat", handle(() => startChat()));
app.post("/api/coach/chat/:id/messages", handle((req) => sendMessage(Number(req.params.id), String(req.body.text ?? "").slice(0, 4000))));
app.post("/api/coach/chat/:id/lock", handle((req) => lockIn(Number(req.params.id))));
app.post("/api/coach/sync", handle(() => requestSync()));
// Ask chats (running coach, lifting coach, Dr). Bigger body limit for screenshots.
app.get("/api/ask/:topic", requireAuth, handle((req) => latestChat(req.params.topic)));
app.post("/api/ask/:topic", requireAuth, express.json({ limit: "12mb" }), handle((req) => ask({
  topic: req.params.topic, id: req.body.id ? Number(req.body.id) : null,
  text: String(req.body.text ?? "").slice(0, 8000), images: Array.isArray(req.body.images) ? req.body.images : [],
})));
app.post("/api/ask/:topic/close", requireAuth, handle((req) => closeChat(req.params.topic)));
// Pause or resume running on the active block (logged in the plan change log).
app.post("/api/coach/running/pause", handle((req) => {
  const { from = localDate(), reason, review } = req.body ?? {};
  return pauseRunning({ from, reason: String(reason ?? "").trim().slice(0, 300), review: review || null }, { author: "Daniel (dashboard)", reason: "Paused running" });
}));
app.post("/api/coach/running/resume", handle(() => resumeRunning({ author: "Daniel (dashboard)", reason: "Resumed running" })));
// Shared memory: Daniel's own entries are confirmed; coaches' suggestions wait for his confirm.
app.post("/api/coach/memory", handle((req) => {
  const { kind, text, applies_to, review_on, event_date, observed_on, exercise } = req.body ?? {};
  return addMemory({ kind, text, applies_to, review_on, event_date, observed_on, exercise }, { source: "Daniel (dashboard)", confirmed: true });
}));
app.post("/api/coach/memory/:id/confirm", handle(async (req) => {
  const row = await confirmMemory(Number(req.params.id));
  await closeForMemory(row.id, "Confirmed in Shared memory");
  return row;
}));
app.post("/api/coach/memory/:id/goal", handle((req) => updateGoal(Number(req.params.id), req.body ?? {})));
app.post("/api/coach/memory/:id/close", handle((req) => closeGoal(Number(req.params.id), req.body ?? {})));
// Edit a coach's suggestion, then confirm it (the suggestion is kept, retired and linked).
app.post("/api/coach/memory/:id/edit-confirm", handle(async (req) => {
  const { text, exercise, review_on } = req.body ?? {};
  const row = await editAndConfirm(Number(req.params.id), { text, ...(exercise !== undefined ? { exercise } : {}), ...(review_on !== undefined ? { review_on } : {}) });
  await closeForMemory(Number(req.params.id), "Edited and confirmed in Shared memory");
  return row;
}));
app.post("/api/coach/memory/:id/retire", handle(async (req) => {
  const r = await retireMemory(Number(req.params.id));
  await closeForMemory(r.retired, "Dropped in Shared memory");
  return r;
}));
// Discovery: run on demand (also weekly from daily.js), and Daniel's verdict on a finding.
app.post("/api/coach/discovery/run", handle(() => skippable(() => runDiscovery(localDate()))));
app.post("/api/coach/findings/:id", handle((req) => judgeFinding(Number(req.params.id), String(req.body?.status ?? ""), req.body?.note)));
// Experiments: Daniel proposes, approves and can stop; nothing changes the plan.
app.post("/api/coach/experiments", handle((req) => createExperiment(req.body ?? {}, "Daniel (dashboard)")));
app.post("/api/coach/experiments/:id/approve", handle((req) => approveExperiment(Number(req.params.id))));
app.post("/api/coach/experiments/:id/stop", handle((req) => stopExperiment(Number(req.params.id), req.body?.reason)));
// Action centre decisions (src/actions/store.js): approve/reject/defer/close.
app.post("/api/coach/actions/confirm-memory", handle((req) => confirmMemoryActions((req.body?.ids ?? []).map(Number), "Daniel (dashboard)")));
app.post("/api/coach/actions/:id", handle((req) => decide(Number(req.params.id), String(req.body?.decision ?? ""), {
  by: "Daniel (dashboard)", note: req.body?.note ? String(req.body.note).slice(0, 500) : null,
})));
app.post("/api/coach/checkin", handle((req) => {
  const { date = localDate(), pain_during, pain_next_morning, rpe, note } = req.body ?? {};
  const num = (v) => (v === "" || v == null ? undefined : Number(v));
  return saveCheckin(date, { pain_during: num(pain_during), pain_next_morning: num(pain_next_morning), rpe: num(rpe), note: note || undefined }, "Daniel (dashboard)");
}));

// What the dashboard's Data status panel shows: each source's last success and
// last attempt, the next scheduled sync, and the plan's last edit.
async function dataStatus() {
  const [sources, [lastEdit]] = await Promise.all([
    query(`select source,
                  max(started_at) as last_attempt,
                  max(finished_at) filter (where ok) as last_ok,
                  (array_agg(ok order by started_at desc))[1] as last_ok_flag,
                  (array_agg(message order by started_at desc))[1] as last_message
           from sync_runs group by source order by source`),
    query(`select at, author, action, target from plan_changes order by at desc limit 1`),
  ]);
  return { sources, plan_last_edit: lastEdit ?? null, next_sync: nextSync(), syncing: isSyncing() };
}

// Lifting: the plan, the lifting block (week, key lifts), this week's sessions
// against the weekly template, and recent sessions compared with the plan.
async function liftingSummary() {
  const { plan, sessions, week_volume, holds, suggested_holds } = await recentLifting(14);
  if (!plan?.sessions) return null;
  const today = localDate();
  // The plan's change history: every prescription change, by whom and why.
  const changes = await query(`select at, author, action, target, before, after, reason from plan_changes
                               where action in ('update_lift', 'set_lifting_plan') order by at desc limit 30`);
  return { plan, block: await liftingBlock(plan, today), week: weekAdherence(plan, sessions, today, (names) => !!holdFor(holds, names)), week_volume, sessions, changes, holds, suggested_holds };
}

// The active block's label ("Base block 1 · Week 1 of 3 · Build") and minutes
// planned vs done per week, for the block progress bars.
async function blockProgress(block) {
  if (!block) return null;
  const weeks = await query(
    `select w.label, w.kind, w.start_date::text as start, w.end_date::text as "end",
            coalesce(sum(d.planned_min) filter (where coalesce(d.session, '') <> 'cross'), 0)::int as planned_min,
            coalesce((select round(sum(a.duration_s) / 60) from activities a where a.is_run and a.date between w.start_date and w.end_date), 0)::int as done_min
     from plan_weeks w join plan_days d on d.week_start = w.start_date where w.block = $1 group by w.start_date order by w.start_date`,
    [block.name]);
  const [{ n }] = await query(`select count(*)::int as n from training_blocks where block_type = $1 and start_date <= $2`, [block.block_type, block.start]);
  const today = localDate();
  const current = weeks.findIndex((w) => today >= w.start && today <= w.end);
  return {
    label: `${TYPE_LABEL[block.block_type] ?? "Training"} block ${n || 1}`,
    week: current === -1 ? null : current + 1, weeks_total: weeks.length,
    week_kind: current === -1 ? null : weeks[current].kind,
    weeks,
  };
}

app.use(express.static(new URL("../public", import.meta.url).pathname));

const port = process.env.PORT ?? 3000;
app.listen(port, () => console.log(`Dashboard on http://localhost:${port}`));
