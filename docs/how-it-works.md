# How it works

This is the engineering side of the Fitness Dashboard: how data gets in, how
decisions are made, who approves them, how the system checks whether they
worked, and what it costs to run. The examples below use made-up numbers. The
structure, field names and wording match the real system.

## The shape of it

```
 Garmin ─┐                    ┌─ rules engine ──── plan change (logged)
 Withings┼─ sync ─ Postgres ──┤                        │
 JEFIT  ─┘   (sync_runs)      ├─ detectors ─── action centre ── Daniel decides
                              │                        │
                              ├─ Claude (explains, reviews, interprets)
                              │      └─ ai_runs: tokens, cost, budget
                              └─ outcome checks ─ results reviews ─┘
```

One rule runs through all of it: **deterministic code decides, the model
explains.** Loads, volumes and plan changes come from code you can read and
test. Claude writes the narrative, interprets findings and chats, but it can't
change the plan on its own.

## 1. Ingestion and normalisation

Three sources, each with its own client (`src/sources/`):

| Source | What it gives | How |
|---|---|---|
| Garmin | runs (laps, HR zones, per-second data), sleep, HRV, readiness, body battery | `python-garminconnect`, called from Node |
| Withings | weight, body fat, muscle mass | official OAuth API |
| JEFIT | gym sessions, sets, reps, loads | Open Training API, read-only token |

Each sync is recorded in `sync_runs` (source, start, finish, ok, message). A
failing source is logged and skipped, so one outage never blocks the rest.

Normalisation decisions that matter downstream:

- **Local dates.** Everything is dated in the athlete's timezone, not UTC. (A
  UTC date once made morning syncs miss "today".)
- **Working sets only.** JEFIT marks sets as default, warm-up or drop. Volume,
  set counts and progression use working sets; drops are counted separately.
  Every view uses the same definition, so the narrative and the numbers agree.
- **Split workouts.** A gym session finished the next day is joined into one
  workout only when the second part is the same plan session with mostly
  different exercises. One short session on its own is just a short workout.
- **Runs to planned runs.** Each run is matched to its planned day, or to the
  most recent missed run that week, or marked as an extra.

## 2. Orchestration

A Railway cron runs `src/daily.js` five times a day. Every run syncs. The
evening run adds the decision steps, in order:

```
sync → recovery check → end-of-block review → lifting check (freeze + progress)
     → gym review (Claude) → nightly note (Claude) → experiments
     → discovery (Sundays, Claude) → detectors → action centre
```

Each step is wrapped so that a failure is recorded and the next step still
runs. Steps that call Claude can also be *skipped* (budget reached, already
done), and the skip is recorded as a normal outcome, not an error.

## 3. Deterministic rules

**Double progression** (`src/lifting/coach.js`). When every prescribed set of
an exercise reaches the top of its rep range at the prescribed load, the load
goes up by that exercise's step. The change goes through the plan store with
author `rules-engine` and a reason.

**Frozen checks.** When a workout is checked against the plan, the comparison
is frozen onto the workout (`gym_sessions.plan_check`) with the plan version
it was compared to. Later plan edits never rewrite what a past workout was
judged against.

**Running rules** follow a written spec (`docs/coach-rules.md`): readiness
gates, block stalls, end-of-block reviews.

## 4. Persistent state

| Table | Holds |
|---|---|
| `plan_changes` | every plan edit: who, what, before, after, why |
| `coach_memory` | shared context every coach reads: goals, constraints, observations, preferences, decisions. Each entry records when it happened, when it was reported, and whether it's confirmed |
| `coach_actions` | everything waiting on a decision or being watched |
| `findings`, `experiments` | discovery results and personal experiments |
| `ai_runs` | every Claude call: workflow, model, tokens, cost, time, status (prompts aren't stored) |

**Memory is suggested, then confirmed.** Coaches can suggest an entry, but it
stays unconfirmed until it's approved. A confirmed constraint can name an
exercise, and that exercise then stops getting automatic load raises. Free
text never changes the plan by itself.

## 5. Human oversight: the action centre

Detectors (`src/actions/detect.js`) run after every sync and propose actions:
load questions, memory to confirm, planning due, sources not syncing, results
to review. The rules for proposals:

- **One action per finding and plan version.** The key is
  `subject@version`, so re-running a detector never duplicates anything, and a
  dismissed finding doesn't come back until the plan changes.
- **A newer version supersedes an older one** for the same subject.
- **Approval applies once.** The row is claimed with a conditional update, so
  two simultaneous clicks can't both win.
- **Stale proposals can't apply.** Approval re-checks the plan version inside
  the same transaction as the edit. If the plan changed since the proposal,
  nothing is written and the action is marked superseded.
- **Reject and defer never touch the plan.** A deferred action hides until its
  review date, then comes back.

## 6. A traceable decision, end to end (made-up numbers)

1. **Workout.** Cable row, plan says 60 kg × 10–12. Logged: 55 kg × 12, 12, 11.
   Two weeks earlier, also 55 kg.
2. **Frozen check.** Status `under_load`, plan version `2026-01-10T08:00Z`.
3. **Detector.** The load was below plan twice running, and the plan said 60 kg
   at the time of both workouts. It proposes:

   > Cable row: keep 60 kg, or change the plan to 55 kg?

   Key `clarify:Back B:Cable row@2026-01-10T08:00Z`, with the evidence: plan at
   the time, what was done, when.
4. **Decision.** Approve → the plan store writes 55 kg (author: the approver,
   reason: the action's title) and returns the `plan_changes` id, which is
   stored on the action. The action moves to `monitoring` with review criteria:

   > Cable row at 55 kg: every prescribed set within the rep range in the next
   > two Back B workouts

5. **Outcome.** The outcome check reads the frozen checks of the next attempts
   at 55 kg and records `successful` (two attempts, both in range),
   `unsuccessful` (two attempts, neither in range), `not_attempted` (workouts
   without trying the load), `deferred` (the exercise is held) or
   `inconclusive`. A results review is proposed, linked back to the decision by
   `parent_id`.

From any plan value, you can walk back: plan change → action → evidence →
frozen check → logged sets.

## 7. Feedback loops and discovery

- **Outcome reviews** close the loop on every load change, automatic or
  approved.
- **Contextual interpretation** (`src/insights/interpret.js`, `context.js`):
  for body composition, recovery and training, code builds one evidence object
  (dated values, sample counts, uncertainty, coverage, confirmed memory, and
  what's unknown) and writes a rule conclusion. Claude interprets the same
  object only when its hash changes, within the daily budget, and the page
  shows that interpretation only while it still matches the evidence.
- **Discovery** (weekly, `src/discovery/`) looks for patterns with explicit
  thresholds: muscles under 70% of planned weekly sets in at least 3 of 4
  weeks, exercises skipped repeatedly, plateaus (no progress over 3+ sessions
  within a window), aerobic efficiency trends. Code finds the candidates. One
  Claude call interprets them, and is re-run only when the evidence changes
  (an evidence hash).
- **Experiments** compare a baseline period with an intervention period on
  named measures, with stop conditions. Nothing starts until it's approved.

## 8. Validation

- `npm test`: unit tests for the rules, outcome logic, memory validation,
  muscle volume, body-composition trends and cost maths.
- `npm run check:lifecycle`: runs the whole decision lifecycle against a
  database (duplicate keys, defer, reject, stale versions, failed applies,
  simultaneous decisions, linked outcomes) using a session that doesn't exist,
  then confirms the plan version and change log are untouched.
- Trends report their uncertainty. A body-fat change smaller than its margin
  is called "no clear change", never a gain or a loss.

## 9. Cost control

Every Claude call goes through `runAi()` (`src/ai/runs.js`):

- **Recorded:** model, tokens, estimated cost, time, status.
- **Idempotent:** a scheduled call has an event key, and runs once per event.
- **Budgeted:** scheduled extras (gym review, nightly note, morning reading,
  discovery) are skipped once the day's spend reaches a configurable budget
  (default US$1), and the skip is recorded with its reason. Anything the
  athlete starts (chats) always runs, and no deterministic check depends on the
  budget.

Typical spend is cents a day: a gym review is about US$0.05, and a weekly
discovery run about US$0.02.

## 10. Monitoring and access

An admin page (`/admin.html`, signed-in only) summarises the system's own
records over 30 days:

- syncs per source: last success, failures, duration
- AI calls, cost and the daily budget
- rule-driven plan changes, and how many workouts have frozen checks
- memory and decisions
- outcomes, findings and experiments

It reports what is recorded and says so when something isn't (rules that were
evaluated but didn't fire aren't logged).

Access: the dashboard is read-only to the public by choice. Anything that
changes data or spends API credit needs a passkey or PIN. The Claude connector's
SQL tool runs as a read-only database role with no access to settings or
tokens.
