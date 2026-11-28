-- =============================================================================
-- DailyCommit v2 — foundation schema (built from scratch; v1 had no data to keep)
-- Spec: docs/superpowers/specs/2026-11-29-dailycommit-v2-design.md §8
-- All tables are private: RLS on, no anon/authenticated policies. Only the
-- service (secret) key used by Edge Functions can read/write.
-- =============================================================================

create extension if not exists pgcrypto;

-- ---- drop v1 objects --------------------------------------------------------
drop view if exists v_public_stats, v_recent_lessons, user_progress_stats cascade;
drop function if exists complete_lesson(uuid, uuid, int) cascade;
drop table if exists
  completed_lesson, callback_action, scheduled_reminders, user_badge, badge,
  journal_entry, review_item, daily_activity, attempt, question, lesson, topic, app_user
  cascade;

-- ---- users -----------------------------------------------------------------
create table app_user (
  id               uuid primary key default gen_random_uuid(),
  telegram_user_id bigint unique not null,
  chat_id          bigint,
  display_name     text,                       -- Telegram first name only (greetings)
  language_code    text,                       -- analytics only; lessons are English
  timezone         text not null default 'UTC',
  lessons_per_day  int  not null default 1 check (lessons_per_day between 1 and 5),
  delivery_time    time not null default '09:00',
  news_enabled     bool not null default true,
  nudge_enabled    bool not null default true,
  paused           bool not null default false,
  onboarded_at     timestamptz,
  last_seen_at     timestamptz,
  current_streak   int  not null default 0,
  longest_streak   int  not null default 0,
  last_active_date date,
  streak_freezes   int  not null default 2,
  xp               int  not null default 0,
  public_profile   bool not null default false,
  public_slug      text unique,
  created_at       timestamptz not null default now()
);

-- ---- catalog -----------------------------------------------------------------
create table topic (
  id         uuid primary key default gen_random_uuid(),
  slug       text unique not null,
  name       text not null,
  field      text not null default 'general',
  parent_id  uuid references topic(id),
  weight     numeric not null default 1.0,
  concepts   text[] not null default '{}',
  source     text not null default 'config' check (source in ('config','user','trend')),
  status     text not null default 'active'
             check (status in ('active','pending','needs_attention','retired')),
  created_at timestamptz not null default now()
);

create table user_topic (
  user_id  uuid not null references app_user(id) on delete cascade,
  topic_id uuid not null references topic(id) on delete cascade,
  weight   numeric not null default 1,
  level    text not null default 'intermediate'
           check (level in ('beginner','intermediate','advanced')),
  added_at timestamptz not null default now(),
  primary key (user_id, topic_id)
);

-- ---- lesson bank ---------------------------------------------------------------
create table lesson (
  id                uuid primary key default gen_random_uuid(),
  topic_id          uuid not null references topic(id),
  title             text not null,
  level             text not null default 'intermediate'
                    check (level in ('beginner','intermediate','advanced')),
  status            text not null default 'draft'
                    check (status in ('draft','approved','rejected','hidden')),
  estimated_seconds int,
  writer_provider   text,
  writer_model      text,
  reviewer_provider text,
  reviewer_model    text,
  review_score      numeric,
  report_count      int not null default 0,
  version           int not null default 1,
  supersedes        uuid references lesson(id),
  created_at        timestamptz not null default now()
);
create index idx_lesson_topic_level_status on lesson(topic_id, level, status);

create table lesson_step (
  id              uuid primary key default gen_random_uuid(),
  lesson_id       uuid not null references lesson(id) on delete cascade,
  idx             int not null,
  widget          text not null check (widget in
                  ('read','mcq','true_false','order_steps','fill_blank','code_predict','diagram_label')),
  content         jsonb not null,
  answer          jsonb,
  why             text,
  concept_tag     text,
  diagram_mermaid text,
  diagram_file_id text,
  unique (lesson_id, idx)
);

-- ---- learning activity ------------------------------------------------------------
create table user_lesson (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references app_user(id) on delete cascade,
  lesson_id    uuid not null references lesson(id) on delete cascade,
  started_at   timestamptz not null default now(),
  completed_at timestamptz,
  correct      int not null default 0,
  total        int not null default 0,
  xp           int not null default 0,
  channel      text check (channel in ('chat','miniapp')),
  is_redo      bool not null default false
);
create index idx_user_lesson_user_completed on user_lesson(user_id, completed_at desc);

create table step_attempt (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references app_user(id) on delete cascade,
  step_id        uuid not null references lesson_step(id) on delete cascade,
  user_lesson_id uuid references user_lesson(id) on delete cascade,
  answer         jsonb,
  is_correct     bool not null,
  ms             int,
  at             timestamptz not null default now()
);
create index idx_step_attempt_user_at on step_attempt(user_id, at desc);

create table daily_activity (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references app_user(id) on delete cascade,
  activity_date     date not null,
  lessons_completed int not null default 0,
  correct_count     int not null default 0,
  total_count       int not null default 0,
  xp_earned         int not null default 0,
  unique (user_id, activity_date)
);

create table review_item (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references app_user(id) on delete cascade,
  concept_tag   text not null,
  step_id       uuid references lesson_step(id) on delete set null,
  ease          numeric not null default 2.5,
  interval_days int not null default 1,
  repetitions   int not null default 0,
  due_date      date not null default current_date,
  last_result   text,
  unique (user_id, concept_tag)
);
create index idx_review_due on review_item(user_id, due_date);

create table callback_action (
  token       text primary key,
  action_type text not null,
  user_id     uuid references app_user(id) on delete cascade,
  payload     jsonb,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '2 days'
);
create index idx_callback_expiry on callback_action(expires_at);

-- ---- AI engine ------------------------------------------------------------------
create table ai_job (
  id                uuid primary key default gen_random_uuid(),
  kind              text not null check (kind in ('bank_lesson','custom_lesson')),
  priority          int not null default 0,
  topic_id          uuid references topic(id),
  level             text not null default 'intermediate'
                    check (level in ('beginner','intermediate','advanced')),
  requested_by      uuid references app_user(id) on delete set null,
  custom_topic_text text,
  state             text not null default 'write'
                    check (state in ('write','review','revise','rereview','done','rejected','failed')),
  draft             jsonb,
  review            jsonb,
  writer_provider   text,
  writer_model      text,
  attempts          int not null default 0,
  last_error        text,
  locked_until      timestamptz,
  lesson_id         uuid references lesson(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index idx_ai_job_queue on ai_job(state, priority desc, created_at);

create table ai_call_log (
  id                uuid primary key default gen_random_uuid(),
  at                timestamptz not null default now(),
  provider          text not null,
  model             text not null,
  purpose           text not null check (purpose in
                    ('bank_write','bank_review','bank_revise','custom_write','custom_review',
                     'custom_revise','on_demand','news','profile')),
  bucket            text not null check (bucket in ('bank','on_demand')),
  latency_ms        int,
  prompt_tokens     int,
  completion_tokens int,
  status            text not null check (status in ('ok','error')),
  error_class       text,
  error_message     text,
  http_status       int,
  job_id            uuid,
  lesson_id         uuid
);
create index idx_ai_call_log_at on ai_call_log(at desc);
create index idx_ai_call_log_provider_at on ai_call_log(provider, at desc);

create table ai_budget_day (
  provider       text not null,
  day            date not null,
  bucket         text not null check (bucket in ('bank','on_demand')),
  limit_requests int  not null,
  used           int  not null default 0,
  primary key (provider, day, bucket)
);

create table ai_provider_state (
  provider             text primary key,
  disabled_until       timestamptz,
  consecutive_failures int not null default 0,
  last_error_class     text
);

-- ---- ops / analytics ----------------------------------------------------------------
create table job_run (
  id          uuid primary key default gen_random_uuid(),
  job         text not null,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  status      text not null check (status in ('running','ok','error','skipped')),
  detail      jsonb
);
create index idx_job_run_job_started on job_run(job, started_at desc);

create table alert_log (
  id      uuid primary key default gen_random_uuid(),
  service text not null,
  reason  text not null,
  sent_at timestamptz not null default now()
);
create index idx_alert_log_lookup on alert_log(service, reason, sent_at desc);

create table event (
  id      uuid primary key default gen_random_uuid(),
  at      timestamptz not null default now(),
  user_id uuid references app_user(id) on delete cascade,
  name    text not null,
  props   jsonb
);
create index idx_event_name_at on event(name, at desc);

create table content_report (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid references app_user(id) on delete cascade,
  lesson_id uuid references lesson(id) on delete cascade,
  step_id   uuid,
  reason    text,
  at        timestamptz not null default now()
);

-- ---- RLS: private by default --------------------------------------------------------------
do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', r.tablename);
  end loop;
  for r in select policyname, tablename from pg_policies where schemaname = 'public' loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;
