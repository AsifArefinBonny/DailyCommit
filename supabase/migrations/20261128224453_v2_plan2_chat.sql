-- =============================================================================
-- Plan 2 — chat experience: deliveries, feedback, conversation state, streak & schedule logic
-- All day math uses the user's timezone (app_user.timezone).
-- =============================================================================

create table if not exists delivery (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references app_user(id) on delete cascade,
  local_date date not null,
  kind       text not null check (kind in ('daily','nudge')),
  sent_at    timestamptz not null default now(),
  message_id bigint,
  unique (user_id, local_date, kind)
);

create table if not exists feedback (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid references app_user(id) on delete cascade,
  type          text not null check (type in ('bug','idea','praise')),
  message       text not null check (char_length(message) between 1 and 2000),
  photo_file_id text,
  lesson_id     uuid references lesson(id) on delete set null,
  step_id       uuid,
  status        text not null default 'new' check (status in ('new','in_progress','done','wont_fix')),
  owner_reply   text,
  replied_at    timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists idx_feedback_status on feedback(status, created_at desc);

-- What the bot is waiting for from a user (e.g. feedback text, custom topic name).
create table if not exists bot_state (
  user_id    uuid primary key references app_user(id) on delete cascade,
  kind       text not null,
  payload    jsonb not null default '{}',
  expires_at timestamptz not null default now() + interval '30 minutes'
);

alter table user_lesson add column if not exists current_idx int not null default 0;
alter table user_lesson add column if not exists message_id bigint;
alter table callback_action add column if not exists used_at timestamptz;
alter table app_user add column if not exists nickname text;
alter table app_user add column if not exists show_on_leaderboard bool not null default true;

alter table delivery enable row level security;
alter table feedback enable row level security;
alter table bot_state enable row level security;
revoke all on delivery, feedback, bot_state from anon, authenticated;

-- ---- complete a lesson: XP, daily activity, streak (with freezes) in the user's timezone ----------
create or replace function complete_user_lesson(
  p_user_lesson uuid, p_correct int, p_total int, p_now timestamptz default now()
) returns table(xp int, streak int, longest int, first_today bool, freezes_used int)
language plpgsql security definer set search_path = public as $$
declare
  ul user_lesson%rowtype;
  u app_user%rowtype;
  v_day date;
  v_xp int;
  v_first bool := false;
  v_gap int;
  v_used int := 0;
  v_count int;
begin
  select * into ul from user_lesson where id = p_user_lesson for update;
  if not found then raise exception 'user_lesson % not found', p_user_lesson; end if;
  if ul.completed_at is not null then
    select * into u from app_user where id = ul.user_id;
    return query select ul.xp, u.current_streak, u.longest_streak, false, 0;
    return;
  end if;
  select * into u from app_user where id = ul.user_id for update;
  v_day := (p_now at time zone u.timezone)::date;
  v_xp := p_correct * 10 + case when p_total > 0 and p_correct = p_total then 20 else 0 end;
  if ul.is_redo then v_xp := v_xp / 2; end if;

  update user_lesson set completed_at = p_now, correct = p_correct, total = p_total, xp = v_xp
   where id = ul.id;

  insert into daily_activity(user_id, activity_date, lessons_completed, correct_count, total_count, xp_earned)
  values (u.id, v_day, case when ul.is_redo then 0 else 1 end, p_correct, p_total, v_xp)
  on conflict (user_id, activity_date) do update set
    lessons_completed = daily_activity.lessons_completed + case when ul.is_redo then 0 else 1 end,
    correct_count = daily_activity.correct_count + p_correct,
    total_count = daily_activity.total_count + p_total,
    xp_earned = daily_activity.xp_earned + v_xp
  returning lessons_completed into v_count;

  if not ul.is_redo and (u.last_active_date is null or u.last_active_date < v_day) then
    v_first := true;
    if u.last_active_date is null then
      u.current_streak := 1;
    elsif u.last_active_date = v_day - 1 then
      u.current_streak := u.current_streak + 1;
    else
      v_gap := (v_day - u.last_active_date) - 1;
      if u.streak_freezes >= v_gap then
        v_used := v_gap;
        u.streak_freezes := u.streak_freezes - v_gap;
        u.current_streak := u.current_streak + 1;
      else
        u.current_streak := 1;
      end if;
    end if;
    u.longest_streak := greatest(u.longest_streak, u.current_streak);
    u.last_active_date := v_day;
  end if;

  update app_user set xp = app_user.xp + v_xp, current_streak = u.current_streak,
    longest_streak = u.longest_streak, last_active_date = u.last_active_date,
    streak_freezes = u.streak_freezes, last_seen_at = p_now
   where id = u.id;

  return query select v_xp, u.current_streak, u.longest_streak, v_first, v_used;
end $$;

-- ---- who should get today's lesson now (within 3h after their chosen time) ----------------------
create or replace function users_due_for_delivery(p_now timestamptz default now())
returns table(user_id uuid, chat_id bigint, local_date date)
language sql security definer set search_path = public as $$
  select u.id, u.chat_id, (p_now at time zone u.timezone)::date
    from app_user u
   where not u.paused and u.chat_id is not null and u.onboarded_at is not null
     and (p_now at time zone u.timezone)::time >= u.delivery_time
     and (p_now at time zone u.timezone)::time <  u.delivery_time + interval '3 hours'
     and not exists (select 1 from delivery d where d.user_id = u.id
                      and d.local_date = (p_now at time zone u.timezone)::date and d.kind = 'daily');
$$;

-- ---- who gets the single reminder: daily sent >= 4h ago, nothing done today, before 22:00 local ----
create or replace function users_due_for_nudge(p_now timestamptz default now())
returns table(user_id uuid, chat_id bigint, local_date date, current_streak int)
language sql security definer set search_path = public as $$
  select u.id, u.chat_id, (p_now at time zone u.timezone)::date, u.current_streak
    from app_user u
    join delivery d on d.user_id = u.id and d.kind = 'daily'
                   and d.local_date = (p_now at time zone u.timezone)::date
   where not u.paused and u.nudge_enabled and u.chat_id is not null
     and d.sent_at <= p_now - interval '4 hours'
     and (p_now at time zone u.timezone)::time < time '22:00'
     and coalesce((select a.lessons_completed from daily_activity a
                     where a.user_id = u.id and a.activity_date = (p_now at time zone u.timezone)::date), 0) = 0
     and not exists (select 1 from delivery n where n.user_id = u.id
                      and n.local_date = (p_now at time zone u.timezone)::date and n.kind = 'nudge');
$$;

revoke all on function complete_user_lesson(uuid, int, int, timestamptz) from public, anon, authenticated;
revoke all on function users_due_for_delivery(timestamptz) from public, anon, authenticated;
revoke all on function users_due_for_nudge(timestamptz) from public, anon, authenticated;
grant execute on function complete_user_lesson(uuid, int, int, timestamptz),
  users_due_for_delivery(timestamptz), users_due_for_nudge(timestamptz) to service_role;
