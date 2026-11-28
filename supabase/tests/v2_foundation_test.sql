-- pgTAP: run inside a rolled-back transaction.
-- Runs as ONE query (MCP execute_sql / SQL editor); TAP output is the final row.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
create temp table _tap(line text);
insert into _tap select plan(13);

insert into _tap select ok(
  (select count(*) from pg_tables where schemaname='public' and tablename = any(array[
    'app_user','topic','user_topic','lesson','lesson_step','user_lesson','step_attempt',
    'ai_job','ai_call_log','ai_budget_day','ai_provider_state','job_run','alert_log','event',
    'content_report','daily_activity','review_item','callback_action'])) = 18,
  'all 18 v2 tables exist');

insert into _tap select has_column('public','app_user','lessons_per_day','app_user.lessons_per_day');
insert into _tap select has_column('public','lesson','level','lesson.level');
insert into _tap select has_column('public','ai_job','locked_until','ai_job.locked_until');

insert into _tap select throws_ok(
  $$insert into app_user(telegram_user_id, lessons_per_day) values (1, 6)$$,
  '23514', null, 'lessons_per_day max 5');
insert into _tap select throws_ok(
  $$insert into app_user(telegram_user_id, lessons_per_day) values (2, 0)$$,
  '23514', null, 'lessons_per_day min 1');

insert into topic(slug, name) values ('t-test', 'Test topic');
insert into lesson(id, topic_id, title)
  values ('00000000-0000-0000-0000-0000000000aa', (select id from topic where slug='t-test'), 'L');
insert into _tap select throws_ok(
  $$insert into lesson_step(lesson_id, idx, widget, content)
    values ('00000000-0000-0000-0000-0000000000aa', 0, 'essay', '{}')$$,
  '23514', null, 'unknown widget rejected');
insert into _tap select lives_ok(
  $$insert into lesson_step(lesson_id, idx, widget, content)
    values ('00000000-0000-0000-0000-0000000000aa', 0, 'read', '{"text":"hi"}')$$,
  'read widget accepted');
insert into _tap select throws_ok(
  $$insert into lesson(topic_id, title, level) values ((select id from topic where slug='t-test'), 'x', 'expert')$$,
  '23514', null, 'unknown level rejected');

insert into _tap select is(
  (select count(*)::int from pg_policies where schemaname='public'),
  0, 'no RLS policies at all (service key only)');
insert into _tap select ok(
  (select bool_and(c.relrowsecurity) from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='public' and c.relkind='r'),
  'RLS enabled on every public table');
insert into _tap select hasnt_table('public','question','v1 question table removed');
insert into _tap select hasnt_view('public','v_public_stats','v1 public stats view removed');

insert into _tap select * from finish();
select string_agg(line, E'\n') as tap from _tap;
rollback;
