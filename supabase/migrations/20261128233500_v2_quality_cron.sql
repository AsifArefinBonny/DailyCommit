-- AI test users twice a day; quality check (auto-hide lessons learners show are broken) daily.
select cron.schedule('dc-ai-tester',      '20 9,17 * * *', $$select public.invoke_scheduler('ai-tester')$$);
select cron.schedule('dc-quality-check', '50 1 * * *',     $$select public.invoke_scheduler('quality-check')$$);
