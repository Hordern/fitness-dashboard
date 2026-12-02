-- Fitness dashboard schema. Safe to re-run: every statement is idempotent.

-- Small key/value store for OAuth tokens, coach instructions and similar.
create table if not exists settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

-- Garmin activities (runs, strength, walks, ...).
create table if not exists activities (
  id                    bigint primary key,
  date                  date not null,
  start_local           timestamp not null,
  type                  text not null,
  name                  text,
  distance_km           numeric(7, 2),
  duration_s            numeric(9, 1),
  avg_hr                integer,
  max_hr                integer,
  elevation_gain_m      numeric(7, 1),
  training_effect_label text,
  raw                   jsonb not null
);
create index if not exists activities_date_idx on activities (date);
-- Full Garmin record for runs (laps, HR zones, per-second metrics, weather), fetched once.
alter table activities add column if not exists details jsonb;

-- One row per day of Garmin recovery data. Raw payloads are kept so new
-- fields can be promoted to columns later without re-fetching.
create table if not exists health_daily (
  date            date primary key,
  resting_hr      integer,
  hrv_last_night  integer,
  hrv_status      text,
  readiness_score integer,
  readiness_level text,
  acute_load      integer,
  sleep_score     integer,
  sleep_s         integer,
  deep_s          integer,
  light_s         integer,
  rem_s           integer,
  awake_s         integer,
  raw             jsonb not null
);

-- Withings weigh-ins.
create table if not exists weights (
  measured_at timestamptz primary key,
  weight_kg   numeric(5, 2) not null,
  fat_ratio   numeric(4, 1),
  muscle_kg   numeric(5, 2),
  raw         jsonb not null
);

-- JEFIT workout sessions with their logged sets.
create table if not exists gym_sessions (
  id        text primary key,
  date      date not null,
  name      text,
  exercises jsonb not null,
  raw       jsonb not null
);
create index if not exists gym_sessions_date_idx on gym_sessions (date);

-- The running plan, imported from CURRENT_PLAN.md.
create table if not exists plan_weeks (
  start_date       date primary key,
  end_date         date not null,
  label            text not null,
  planned_total_km numeric(5, 1),
  summary          text
);

-- Which training block a week belongs to ("Comeback", "Reset block", …).
alter table plan_weeks add column if not exists block text;

create table if not exists plan_days (
  date       date primary key,
  week_start date not null references plan_weeks (start_date) on delete cascade,
  gym        text,
  run_type   text,
  planned_km numeric(5, 1),
  hr_guide   text,
  shoe       text,
  status     text not null,
  notes      text
);

-- Training blocks (e.g. the Reset block): dates, rules and success measure.
-- plan_weeks.block holds the block name. One block is active at a time.
create table if not exists training_blocks (
  name       text primary key,
  start_date date not null,
  end_date   date not null,
  summary    text,
  rules      jsonb not null default '[]',
  success    text,
  active     boolean not null default false
);

-- Who last changed a plan day. Every change is also logged in plan_changes.
alter table plan_days add column if not exists updated_at timestamptz;
alter table plan_days add column if not exists updated_by text;
-- Two decimals so actual-style distances like 4.17 km aren't rounded.
alter table plan_days alter column planned_km type numeric(5, 2);

-- Audit trail for every edit to the plan, by any editor (Daniel via claude.ai,
-- the nightly coach, other agents). before/after hold only the changed fields.
create table if not exists plan_changes (
  id     serial primary key,
  at     timestamptz not null default now(),
  author text not null,
  action text not null,
  target text not null,
  before jsonb,
  after  jsonb,
  reason text not null
);
create index if not exists plan_changes_at_idx on plan_changes (at desc);

-- The daily Claude coaching write-up.
create table if not exists coaching_notes (
  date       date primary key,
  model      text not null,
  body       text not null,
  created_at timestamptz not null default now()
);

-- One row per source per daily run, so failures are visible on the dashboard.
create table if not exists sync_runs (
  id          serial primary key,
  source      text not null,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  ok          boolean,
  message     text
);

-- Planning chats: Daniel and the coach agree the next block. messages are the
-- raw Claude API messages (kept exactly, so thinking blocks replay correctly);
-- proposal is the latest block the coach proposed; locking it in creates the block.
create table if not exists coach_chats (
  id         serial primary key,
  created_at timestamptz not null default now(),
  status     text not null default 'open', -- open | locked | closed
  messages   jsonb not null default '[]',
  proposal   jsonb,
  block_name text
);
-- plan = the "Plan next block" chat; running / lifting / health = the Ask chats (src/coach/ask.js).
alter table coach_chats add column if not exists topic text not null default 'plan';

-- Coach rules engine (docs/coach-rules.md). Runs are planned in minutes; the km
-- shown alongside is an estimate from recent easy pace.
alter table plan_days add column if not exists planned_min integer;
alter table plan_days add column if not exists session text; -- easy | long | strides | benchmark | quality | cross
alter table plan_weeks add column if not exists kind text;   -- build | deload
alter table training_blocks add column if not exists block_type text; -- FITNESS_BASE, …
alter table training_blocks add column if not exists review jsonb;    -- end-of-block review (spec section 10)
alter table training_blocks add column if not exists review_at timestamptz;

-- Manual daily check-in: pain (0–10) during running and the next morning, and
-- session RPE. Garmin doesn't record these; the PAIN flag depends on them.
create table if not exists checkins (
  date              date primary key,
  pain_during       integer check (pain_during between 0 and 10),
  pain_next_morning integer check (pain_next_morning between 0 and 10),
  rpe               integer check (rpe between 1 and 10),
  note              text,
  updated_at        timestamptz not null default now(),
  updated_by        text
);

-- The rules engine's daily readiness result: which recovery flags were active
-- and what it did about them. One row per day.
create table if not exists readiness (
  date    date primary key,
  flags   jsonb not null,  -- [{ flag, evidence }]
  actions jsonb not null,  -- what the engine changed or recommends
  at      timestamptz not null default now()
);

-- Garmin Body Battery: latest reading, at wake, and the day's high/low.
alter table health_daily add column if not exists body_battery integer;
alter table health_daily add column if not exists body_battery_wake integer;
alter table health_daily add column if not exists body_battery_high integer;
alter table health_daily add column if not exists body_battery_low integer;

-- The coach's comment on a gym session (written by the nightly coach).
alter table gym_sessions add column if not exists coach_comment text;

-- The session compared with the lifting plan as it stood when reviewed (frozen
-- so later plan changes don't rewrite history). See src/lifting/analysis.js.
alter table gym_sessions add column if not exists plan_check jsonb;

-- Any kind of run counts (outdoor, treadmill, trail, track): Garmin's type for
-- all of them ends in "running".
alter table activities add column if not exists is_run boolean generated always as (type like '%running%') stored;

-- The planned run this run counts for (src/plan/assign-runs.js): usually its
-- own day; a late run makes up the most recent missed run of its plan week.
-- Null = an extra, unplanned run. plan_assigned_at is set once it's decided.
alter table activities add column if not exists plan_date date;
alter table activities add column if not exists plan_assigned_at timestamptz;

-- The morning reading of the Fitness numbers (src/health/reading.js): one per
-- day, written once Garmin's wake-up readiness has synced.
create table if not exists daily_readings (
  date       date primary key,
  headline   text not null,
  body       text not null,
  model      text,
  created_at timestamptz not null default now()
);

-- A running block can be paused (e.g. for an injury): from that date nothing is
-- scored as missed and no new plan is asked for until it's resumed. The pause
-- never ends by itself; pause_review is the date to look at it again.
alter table training_blocks add column if not exists paused_at date;
alter table training_blocks add column if not exists pause_reason text;
alter table training_blocks add column if not exists pause_review date;

-- Shared memory (src/memory/store.js): what every coach should keep in mind,
-- e.g. goals, constraints, observations, preferences and decisions. Entries Daniel
-- adds are confirmed; a coach's suggestion stays unconfirmed until he confirms
-- it. Retired entries are kept for history. Free text: nothing here changes the plan.
create table if not exists coach_memory (
  id            serial primary key,
  kind          text not null check (kind in ('goal', 'constraint', 'observation', 'preference', 'decision')),
  text          text not null,
  applies_to    text not null default 'all' check (applies_to in ('all', 'running', 'lifting', 'health')),
  source        text not null,
  confirmed_at  timestamptz,
  review_on     date,
  created_at    timestamptz not null default now(),
  retired_at    timestamptz,
  superseded_by int references coach_memory (id)
);

-- Action centre (src/actions/): everything waiting on Daniel or being watched.
-- Lifecycle: proposed → awaiting (a question) → approved/rejected/deferred →
-- implemented → monitoring → closed, plus superseded and failed. `key` dedupes
-- a finding against the plan version it was found on; a real plan change is
-- still logged in plan_changes (plan_change_id links to it), and an outcome
-- review points at its original decision through parent_id.
create table if not exists coach_actions (
  id              serial primary key,
  key             text not null unique,
  type            text not null check (type in ('progression', 'clarification', 'observation', 'planning', 'investigation', 'outcome_review')),
  priority        int not null default 2,
  title           text not null,
  detail          text,
  evidence        jsonb,
  plan_version    text,
  current_value   jsonb,
  proposed_value  jsonb,
  status          text not null default 'proposed' check (status in ('proposed', 'awaiting', 'approved', 'rejected', 'deferred', 'implemented', 'monitoring', 'closed', 'superseded', 'failed')),
  decision        text,
  decided_by      text,
  decided_at      timestamptz,
  review_criteria text,
  review_on       date,
  outcome         text check (outcome in ('successful', 'unsuccessful', 'not_attempted', 'deferred', 'inconclusive')),
  outcome_note    text,
  parent_id       int references coach_actions (id),
  plan_change_id  int references plan_changes (id),
  memory_id       int references coach_memory (id),
  source          text not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists coach_actions_open_idx on coach_actions (status) where status not in ('closed', 'superseded', 'rejected');

-- Goals in shared memory can carry a measurable target, the baseline it's
-- judged from and what success looks like. Daniel sets these; nothing is assumed.
alter table coach_memory add column if not exists target text;
alter table coach_memory add column if not exists baseline text;
alter table coach_memory add column if not exists success_criteria text;

-- Every Claude call (src/ai/runs.js): which workflow, what triggered it, the
-- model, tokens, estimated cost, time taken and whether it worked. event_key
-- makes a scheduled call happen once per event; skipped calls (budget reached,
-- already done) are recorded too, with the reason. Prompts aren't stored.
create table if not exists ai_runs (
  id                 serial primary key,
  at                 timestamptz not null default now(),
  workflow           text not null,
  trigger            text not null,
  event_key          text,
  model              text,
  input_tokens       int,
  output_tokens      int,
  cache_read_tokens  int,
  cache_write_tokens int,
  cost_usd           numeric(10, 5),
  ms                 int,
  status             text not null check (status in ('ok', 'error', 'skipped')),
  note               text
);
create index if not exists ai_runs_at_idx on ai_runs (at desc);
create unique index if not exists ai_runs_event_ok_idx on ai_runs (event_key) where status = 'ok' and event_key is not null;

-- Discovery (src/discovery/): the hypothesis register. Deterministic detectors
-- find candidates weekly or on demand; evidence_hash changes only when the
-- evidence does, so an unchanged finding is never re-interpreted by AI.
-- Findings that stop qualifying are closed with a conclusion, never deleted.
create table if not exists findings (
  id               serial primary key,
  key              text not null unique,
  kind             text not null,
  title            text not null,
  evidence         jsonb not null,
  evidence_hash    text not null,
  sample_size      int,
  uncertainty      text,
  proposed_action  text,
  status           text not null default 'open' check (status in ('open', 'supported', 'disproven', 'inconclusive', 'closed')),
  next_review      date,
  conclusion       text,
  interpretation   text,
  interpreted_hash text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Personal experiments Daniel proposes and approves. Nothing here changes the
-- plan: the intervention is his to carry out; the system compares the measures
-- with the baseline at the review date, allowing an inconclusive result.
create table if not exists experiments (
  id              serial primary key,
  title           text not null,
  hypothesis      text not null,
  intervention    text not null,
  baseline_from   date not null,
  baseline_to     date not null,
  start_date      date not null,
  weeks           int not null check (weeks between 1 and 26),
  measures        text[] not null,
  confounders     text,
  constraints     text,
  stop_conditions text,
  review_on       date not null,
  status          text not null default 'proposed' check (status in ('proposed', 'running', 'stopped', 'completed')),
  result          jsonb,
  conclusion      text,
  created_by      text not null,
  created_at      timestamptz not null default now(),
  approved_at     timestamptz,
  stopped_at      timestamptz
);

-- Shared memory provenance: when the thing happened (event_date) is kept apart
-- from when it was reported (observed_on). `exercise` links a constraint to the
-- plan exercises it holds (a lower-case name fragment, e.g. 'leg extension'):
-- once confirmed, the rules engine won't raise their load, and suggestions that
-- conflict with it are flagged with the reason.
alter table coach_memory add column if not exists event_date date;
alter table coach_memory add column if not exists observed_on date;
alter table coach_memory add column if not exists exercise text;

-- What a goal is measured by (a key from src/insights/goals.js), so its card can
-- show the current value next to Daniel's target.
alter table coach_memory add column if not exists measure text;

-- Outcome categories (feedback v1.2, QA-01): adherence separate from effectiveness.
alter table coach_actions drop constraint if exists coach_actions_outcome_check;
update coach_actions set outcome = 'successful' where outcome = 'achieved';
update coach_actions set outcome = 'unsuccessful' where outcome = 'not_achieved';
alter table coach_actions add constraint coach_actions_outcome_check
  check (outcome in ('successful', 'unsuccessful', 'not_attempted', 'deferred', 'inconclusive'));
