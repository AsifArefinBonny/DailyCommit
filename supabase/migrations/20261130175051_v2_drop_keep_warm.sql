-- Edge workers shut down ~15 s after a request, so a 2-minute ping never kept them warm; it only spent free invocations.
select cron.unschedule('dc-warm') where exists (select 1 from cron.job where jobname = 'dc-warm');
