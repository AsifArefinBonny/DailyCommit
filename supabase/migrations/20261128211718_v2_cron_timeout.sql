-- Scheduler runs are capped at ~50s; wait at most 60s so pg_net's queue never backs up.
create or replace function public.invoke_scheduler(p_job text)
returns bigint
language sql security definer set search_path = public, extensions as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'scheduler_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body := jsonb_build_object('job', p_job),
    timeout_milliseconds := 60000);
$$;
revoke all on function public.invoke_scheduler(text) from public, anon, authenticated;
