-- =============================================================================
-- DailyCommit v2 — schedules. pg_cron POSTs to the `scheduler` Edge Function.
-- Requires Vault secrets (created once, never committed):
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1/scheduler', 'scheduler_url');
--   select vault.create_secret('<same value as CRON_SECRET function secret>', 'cron_secret');
-- =============================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.invoke_scheduler(p_job text)
returns bigint
language sql security definer set search_path = public, extensions as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'scheduler_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := jsonb_build_object('job', p_job),
    timeout_milliseconds := 150000);
$$;
revoke all on function public.invoke_scheduler(text) from public, anon, authenticated;

do $$
begin
  perform cron.unschedule(jobname) from cron.job
   where jobname in ('process-snooze-reminders', 'dc-ai-jobs', 'dc-bank-plan', 'dc-catalog-sync', 'dc-cleanup');
end $$;

select cron.schedule('dc-ai-jobs',      '* * * * *',     $$select public.invoke_scheduler('ai-jobs')$$);
select cron.schedule('dc-bank-plan',    '*/10 * * * *',  $$select public.invoke_scheduler('bank-plan')$$);
select cron.schedule('dc-catalog-sync', '5 0 * * *',     $$select public.invoke_scheduler('catalog-sync')$$);
select cron.schedule('dc-cleanup',      '0 3 * * *',     $$select public.invoke_scheduler('cleanup')$$);
