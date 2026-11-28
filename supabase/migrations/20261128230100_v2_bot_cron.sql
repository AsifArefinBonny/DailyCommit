-- Daily lesson delivery (every 5 min checks who is due), reminders, custom-lesson ready notices.
select cron.schedule('dc-dispatch',     '*/5 * * * *',  $$select public.invoke_scheduler('dispatch')$$);
select cron.schedule('dc-nudge',        '*/30 * * * *', $$select public.invoke_scheduler('nudge')$$);
select cron.schedule('dc-custom-ready', '*/2 * * * *',  $$select public.invoke_scheduler('custom-ready')$$);
