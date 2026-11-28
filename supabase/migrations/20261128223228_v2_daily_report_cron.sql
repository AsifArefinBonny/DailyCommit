-- Owner health report every day at 02:00 UTC (08:00 Asia/Dhaka).
select cron.schedule('dc-daily-report', '0 2 * * *', $$select public.invoke_scheduler('daily-report')$$);
