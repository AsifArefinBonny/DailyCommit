-- Keep the user-facing functions warm so nobody waits ~2 s for a cold start (owner: "feels slow").
-- A GET boots the worker and returns instantly (401/405) without touching the DB. ~43k calls/month, well inside the free tier.
select cron.schedule('dc-warm', '*/2 * * * *', $$
  select net.http_get('https://ybblpzymovvngtllrsbn.supabase.co/functions/v1/telegram-webhook?forceFunctionRegion=ap-south-1', timeout_milliseconds => 5000);
  select net.http_get('https://ybblpzymovvngtllrsbn.supabase.co/functions/v1/miniapp-api?forceFunctionRegion=ap-south-1', timeout_milliseconds => 5000);
$$);
