-- Claim the next open job, skipping ids this run has already advanced.
create or replace function ai_job_claim(p_lock_seconds int, p_exclude uuid[])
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
        and not (id = any(coalesce(p_exclude, '{}')))
      order by priority desc, created_at
      limit 1
      for update skip locked)
  returning j.*;
end $$;
revoke all on function ai_job_claim(int, uuid[]) from public, anon, authenticated;
grant execute on function ai_job_claim(int, uuid[]) to service_role;
