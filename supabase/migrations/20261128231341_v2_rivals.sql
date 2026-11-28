-- AI study rivals for the weekly league (always labelled as AI) + their simulated, imperfect activity.
create table if not exists ai_rival (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  field       text not null,
  emoji       text not null,
  bio         text not null,
  skill       numeric not null check (skill between 0 and 1),
  consistency numeric not null check (consistency between 0 and 1),
  active      bool not null default true
);
create table if not exists rival_activity (
  rival_id uuid not null references ai_rival(id) on delete cascade,
  day      date not null,
  lessons  int not null default 0,
  xp       int not null default 0,
  correct  int not null default 0,
  total    int not null default 0,
  primary key (rival_id, day)
);
alter table ai_rival enable row level security;
alter table rival_activity enable row level security;
revoke all on ai_rival, rival_activity from anon, authenticated;
insert into ai_rival(name, field, emoji, bio, skill, consistency) values
  ('Ada','qa','🧪','QA engineer who loves boundary cases',0.78,0.82),
  ('Ravi','automation','🤖','SDET building Playwright suites',0.74,0.75),
  ('Mei','devops','⚙️','Platform engineer, CI/CD tinkerer',0.70,0.70),
  ('Tom','python','🐍','Backend dev learning pytest deeply',0.66,0.68),
  ('Lina','javascript','🟨','Frontend dev moving into testing',0.62,0.78),
  ('Omar','ai','🧠','ML engineer curious about evals',0.80,0.60),
  ('Sara','data','🗄️','Data analyst sharpening SQL',0.72,0.72),
  ('Ken','security','🔐','AppSec engineer, OWASP fan',0.76,0.65)
on conflict (name) do nothing;
select cron.schedule('dc-rivals', '7 * * * *', $$select public.invoke_scheduler('rivals')$$);
