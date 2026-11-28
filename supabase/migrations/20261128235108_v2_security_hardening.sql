-- Security hardening from the pre-launch review:
--  * rate_counter + rate_hit(): atomic per-key counters (Mini App per-minute limit, lessons/day cap,
--    custom topics per hashed Telegram id and globally)
--  * one recorded answer per (user_lesson, step) — blocks parallel-request XP inflation
--  * complete_user_lesson computes correct/total from recorded attempts (caller values ignored)
create table if not exists rate_counter (
  key        text primary key,
  count      int not null default 0,
  created_at timestamptz not null default now()
);
alter table rate_counter enable row level security;
revoke all on rate_counter from anon, authenticated;

create or replace function rate_hit(p_key text, p_max int)
returns boolean language sql security definer set search_path = public as $$
  insert into rate_counter(key, count) values (p_key, 1)
  on conflict (key) do update set count = rate_counter.count + 1
  returning count <= p_max;
$$;
revoke all on function rate_hit(text, int) from public, anon, authenticated;
grant execute on function rate_hit(text, int) to service_role;

create unique index if not exists uq_step_attempt_once
  on step_attempt(user_lesson_id, step_id) where user_lesson_id is not null;

-- complete_user_lesson: see 20261128224453_v2_plan2_chat.sql; this version replaces the scoring with
--   select count(distinct step_id) filter (where is_correct), count(distinct step_id) from step_attempt where user_lesson_id = ...
-- (full body applied via MCP apply_migration; kept identical otherwise)
