-- pgTAP: run as ONE query; TAP output is the final row.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
create temp table _tap(line text);
insert into _tap select plan(16);

insert into topic(id, slug, name) values ('00000000-0000-0000-0000-00000000f001', 't-p2', 'P2');
insert into lesson(id, topic_id, title, status) values
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-00000000f001', 'L1', 'approved'),
  ('00000000-0000-0000-0000-00000000c002', '00000000-0000-0000-0000-00000000f001', 'L2', 'approved');
-- Dhaka user (UTC+6)
insert into app_user(id, telegram_user_id, chat_id, timezone, delivery_time, onboarded_at) values
  ('00000000-0000-0000-0000-0000000000d1', 900001, 900001, 'Asia/Dhaka', '09:00', now());

-- day 1: 23:50 Dhaka = 17:50 UTC
insert into user_lesson(id, user_id, lesson_id) values ('00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-00000000c001');
insert into _tap select is((select streak from complete_user_lesson('00000000-0000-0000-0000-0000000001a1', 3, 3, '2026-11-29 17:50+00')), 1, 'first lesson starts streak at 1');
insert into _tap select is((select xp from app_user where id='00000000-0000-0000-0000-0000000000d1'), 50, 'perfect 3/3 = 30 + 20 bonus');
insert into _tap select is((select xp from complete_user_lesson('00000000-0000-0000-0000-0000000001a1', 3, 3, '2026-11-29 17:55+00')), 50, 'completing twice is idempotent');
insert into _tap select is((select xp from app_user where id='00000000-0000-0000-0000-0000000000d1'), 50, 'no double XP');

-- 00:10 Dhaka next day = 18:10 UTC same UTC day → new local day
insert into user_lesson(id, user_id, lesson_id) values ('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-00000000c002');
insert into _tap select ok((select first_today from complete_user_lesson('00000000-0000-0000-0000-0000000001a2', 1, 2, '2026-11-29 18:10+00')), 'local midnight starts a new day (timezone math)');
insert into _tap select is((select current_streak from app_user where id='00000000-0000-0000-0000-0000000000d1'), 2, 'streak 2 on consecutive local days');

-- skip one local day → freeze used
insert into user_lesson(id, user_id, lesson_id) values ('00000000-0000-0000-0000-0000000001a3', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-00000000c001');
insert into _tap select is((select freezes_used from complete_user_lesson('00000000-0000-0000-0000-0000000001a3', 1, 1, '2026-12-02 10:00+00')), 1, 'one missed day consumes one freeze');
insert into _tap select is((select current_streak from app_user where id='00000000-0000-0000-0000-0000000000d1'), 3, 'streak kept by freeze');
-- skip three days with 1 freeze left → reset
insert into user_lesson(id, user_id, lesson_id) values ('00000000-0000-0000-0000-0000000001a4', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-00000000c002');
insert into _tap select is((select streak from complete_user_lesson('00000000-0000-0000-0000-0000000001a4', 1, 1, '2026-12-05 10:00+00')), 1, 'too many missed days resets streak');
insert into _tap select is((select longest_streak from app_user where id='00000000-0000-0000-0000-0000000000d1'), 3, 'longest streak kept');

-- redo: half XP, no streak credit
insert into user_lesson(id, user_id, lesson_id, is_redo) values ('00000000-0000-0000-0000-0000000001a5', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-00000000c001', true);
insert into _tap select is((select xp from complete_user_lesson('00000000-0000-0000-0000-0000000001a5', 2, 2, '2026-12-06 10:00+00')), 20, 'redo gives half XP (40/2)');
insert into _tap select is((select last_active_date from app_user where id='00000000-0000-0000-0000-0000000000d1'), '2026-12-05'::date, 'redo does not credit the day');

-- delivery window: 09:00 Dhaka = 03:00 UTC
insert into _tap select is((select count(*)::int from users_due_for_delivery('2026-12-07 02:59+00') where user_id='00000000-0000-0000-0000-0000000000d1'), 0, 'not due before chosen time');
insert into _tap select is((select count(*)::int from users_due_for_delivery('2026-12-07 03:05+00') where user_id='00000000-0000-0000-0000-0000000000d1'), 1, 'due just after chosen time');
insert into delivery(user_id, local_date, kind, sent_at) values ('00000000-0000-0000-0000-0000000000d1', '2026-12-07', 'daily', '2026-12-07 03:05+00');
insert into _tap select is((select count(*)::int from users_due_for_delivery('2026-12-07 03:10+00') where user_id='00000000-0000-0000-0000-0000000000d1'), 0, 'never delivered twice a day');
-- nudge after 4h with nothing done
insert into _tap select is((select count(*)::int from users_due_for_nudge('2026-12-07 07:10+00') where user_id='00000000-0000-0000-0000-0000000000d1'), 1, 'one reminder 4h later if nothing done');

insert into _tap select * from finish();
select string_agg(line, E'\n') as tap from _tap;
rollback;
