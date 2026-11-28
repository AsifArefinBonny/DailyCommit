-- News pick hourly 00:35–05:35 UTC so capacity fallbacks are retried before morning deliveries.
select cron.schedule('dc-news-pick', '35 0-5 * * *', $$select public.invoke_scheduler('news-pick')$$);
