-- Custom-lesson "ready" notices + an app_error log that feeds the admin Issues page.
alter table ai_job add column if not exists notified_at timestamptz;
create table if not exists app_error (
  id       uuid primary key default gen_random_uuid(),
  at       timestamptz not null default now(),
  source   text not null,
  message  text not null,
  context  jsonb,
  user_id  uuid references app_user(id) on delete set null,
  resolved bool not null default false
);
create index if not exists idx_app_error_at on app_error(at desc);
alter table app_error enable row level security;
revoke all on app_error from anon, authenticated;
alter table feedback add column if not exists source text not null default 'user' check (source in ('user','ai_tester'));
