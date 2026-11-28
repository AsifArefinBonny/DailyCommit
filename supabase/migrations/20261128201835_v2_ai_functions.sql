-- =============================================================================
-- DailyCommit v2 — AI budget + job queue functions, and public-role lockdown
-- Budget: usable = floor(limit * 0.9); bank = floor(usable * 0.7); on_demand = rest.
-- After 18:00 UTC the bank bucket may borrow unused on_demand. Days are UTC.
-- =============================================================================

create or replace function ai_budget_ensure(
  p_provider text, p_daily_limit int, p_now timestamptz default now()
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_day date := (p_now at time zone 'utc')::date;
  v_usable int := floor(p_daily_limit * 0.9);
  v_bank int := floor(v_usable * 0.7);
begin
  insert into ai_budget_day(provider, day, bucket, limit_requests)
  values (p_provider, v_day, 'bank', v_bank),
         (p_provider, v_day, 'on_demand', v_usable - v_bank)
  on conflict (provider, day, bucket) do nothing;
end $$;

create or replace function ai_budget_reserve(
  p_provider text, p_bucket text, p_now timestamptz default now()
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_day date := (p_now at time zone 'utc')::date;
  v_n int;
begin
  update ai_budget_day set used = used + 1
   where provider = p_provider and day = v_day and bucket = p_bucket and used < limit_requests;
  get diagnostics v_n = row_count;
  if v_n > 0 then return true; end if;

  if p_bucket = 'bank' and (p_now at time zone 'utc')::time >= time '18:00' then
    update ai_budget_day set used = used + 1
     where provider = p_provider and day = v_day and bucket = 'on_demand' and used < limit_requests;
    get diagnostics v_n = row_count;
    return v_n > 0;
  end if;
  return false;
end $$;

create or replace function ai_job_claim(p_lock_seconds int default 120)
returns setof ai_job
language plpgsql security definer set search_path = public as $$
begin
  return query
  update ai_job j
     set locked_until = now() + make_interval(secs => p_lock_seconds), updated_at = now()
   where j.id = (
     select id from ai_job
      where state in ('write','review','revise','rereview')
        and (locked_until is null or locked_until < now())
      order by priority desc, created_at
      limit 1
      for update skip locked)
  returning j.*;
end $$;

-- ---- lockdown: only service_role/postgres may touch anything in public ------------
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;
grant execute on function ai_budget_ensure(text, int, timestamptz),
                          ai_budget_reserve(text, text, timestamptz),
                          ai_job_claim(int) to service_role;
