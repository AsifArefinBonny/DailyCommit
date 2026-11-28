-- pgTAP: run as ONE query (MCP execute_sql / SQL editor); TAP output is the final row.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
create temp table _tap(line text);
insert into _tap select plan(19);

-- budget split: 1000 * 0.9 = 900 → bank 630, on_demand 270
select ai_budget_ensure('t_groq', 1000, '2026-11-29 10:00+00');
insert into _tap select is(
  (select limit_requests from ai_budget_day where provider='t_groq' and bucket='bank' and day='2026-11-29'),
  630, 'bank limit = floor(limit*0.9*0.7)');
insert into _tap select is(
  (select limit_requests from ai_budget_day where provider='t_groq' and bucket='on_demand' and day='2026-11-29'),
  270, 'on_demand limit = rest of 90%');
select ai_budget_ensure('t_groq', 1000, '2026-11-29 11:00+00');
insert into _tap select is(
  (select count(*)::int from ai_budget_day where provider='t_groq'), 2, 'ensure is idempotent');

-- bank exhausts at 630 before 18:00 UTC
insert into _tap select is(
  (select count(*)::int from generate_series(1, 631) g
     where ai_budget_reserve('t_groq', 'bank', '2026-11-29 10:00+00')),
  630, '631st bank reservation refused before 18:00');
insert into _tap select is(
  (select used from ai_budget_day where provider='t_groq' and bucket='on_demand' and day='2026-11-29'),
  0, 'on_demand untouched before 18:00');
-- after 18:00 bank borrows on_demand
insert into _tap select ok(ai_budget_reserve('t_groq', 'bank', '2026-11-29 18:30+00'),
  'bank borrows from on_demand after 18:00');
insert into _tap select is(
  (select used from ai_budget_day where provider='t_groq' and bucket='on_demand' and day='2026-11-29'),
  1, 'borrowed reservation charged to on_demand');
-- on_demand never borrows from bank
select ai_budget_ensure('t_small', 10, '2026-11-29 10:00+00');  -- bank 6, on_demand 3
insert into _tap select is(
  (select count(*)::int from generate_series(1, 5) g
     where ai_budget_reserve('t_small', 'on_demand', '2026-11-29 19:00+00')),
  3, 'on_demand capped at its own share');
-- reserve without ensure refuses (no row)
insert into _tap select ok(not ai_budget_reserve('t_unknown', 'bank', '2026-11-29 10:00+00'),
  'reserve refuses when no budget row');
-- new day gets fresh budget
select ai_budget_ensure('t_groq', 1000, '2026-11-30 01:00+00');
insert into _tap select ok(ai_budget_reserve('t_groq', 'bank', '2026-11-30 01:00+00'),
  'new UTC day has fresh budget');

-- job claim: priority first, locked rows skipped
insert into topic(id, slug, name) values ('00000000-0000-0000-0000-0000000000f1', 't-claim', 'Claim');
insert into ai_job(id, kind, priority, topic_id, created_at) values
  ('00000000-0000-0000-0000-00000000a001', 'bank_lesson', 0,  '00000000-0000-0000-0000-0000000000f1', now() - interval '2 hours'),
  ('00000000-0000-0000-0000-00000000a002', 'bank_lesson', 10, '00000000-0000-0000-0000-0000000000f1', now()),
  ('00000000-0000-0000-0000-00000000a003', 'bank_lesson', 50, '00000000-0000-0000-0000-0000000000f1', now());
update ai_job set state = 'done' where id = '00000000-0000-0000-0000-00000000a003';
insert into _tap select is((select id from ai_job_claim(120)),
  '00000000-0000-0000-0000-00000000a002'::uuid, 'highest-priority open job claimed first');
insert into _tap select is((select id from ai_job_claim(120)),
  '00000000-0000-0000-0000-00000000a001'::uuid, 'locked job skipped, next one claimed');
insert into _tap select is((select count(*)::int from ai_job_claim(120)), 0, 'nothing left to claim');
insert into _tap select ok(
  (select locked_until > now() from ai_job where id = '00000000-0000-0000-0000-00000000a002'),
  'claim sets locked_until');

-- defense in depth: public roles have no access at all
insert into _tap select ok(
  not has_table_privilege('anon', 'public.app_user', 'select'), 'anon cannot select app_user');
insert into _tap select ok(
  not has_table_privilege('authenticated', 'public.ai_call_log', 'select'), 'authenticated cannot select ai_call_log');
insert into _tap select ok(
  not has_function_privilege('anon', 'public.ai_budget_reserve(text, text, timestamptz)', 'execute'),
  'anon cannot execute budget functions');

insert into _tap select ok(
  has_table_privilege('service_role', 'public.app_user', 'select,insert,update,delete'),
  'service_role keeps full table access');
insert into _tap select ok(
  has_function_privilege('service_role', 'public.ai_job_claim(int)', 'execute'),
  'service_role can claim jobs');
insert into _tap select * from finish();
select string_agg(line, E'\n') as tap from _tap;
rollback;
