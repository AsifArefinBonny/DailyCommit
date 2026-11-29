-- Content quality first (owner, 2026-11-29)

-- 1/5: stricter gate bookkeeping; existing lessons (version 1) get re-checked by the strict reviewer
alter table lesson add column if not exists usefulness int;
alter table lesson add column if not exists quality_version int not null default 1;
create index if not exists idx_lesson_recheck on lesson(quality_version) where status = 'approved';

-- 4: learners rate every lesson
create table if not exists lesson_rating (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references app_user(id) on delete cascade,
  lesson_id  uuid not null references lesson(id) on delete cascade,
  useful     boolean not null,
  created_at timestamptz not null default now(),
  unique (user_id, lesson_id)
);
create index if not exists idx_lesson_rating_lesson on lesson_rating(lesson_id);
alter table lesson_rating enable row level security;
revoke all on lesson_rating from anon, authenticated;

-- 6: "What's new" lessons from fact-checked news
alter table topic drop constraint if exists topic_source_check;
alter table topic add constraint topic_source_check check (source in ('config','user','trend','news'));
alter table ai_job drop constraint if exists ai_job_kind_check;
alter table ai_job add constraint ai_job_kind_check check (kind in ('bank_lesson','custom_lesson','news_lesson'));
alter table ai_job add column if not exists news_id uuid references daily_news(id) on delete set null;

-- 5: re-check old lessons, 2 every 10 minutes
select cron.schedule('dc-quality-recheck', '*/10 * * * *', $$select public.invoke_scheduler('quality-recheck')$$);
