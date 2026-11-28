-- Daily tech news: feeds → items → one checked story per field per day.
create table if not exists news_source (
  id     uuid primary key default gen_random_uuid(),
  field  text not null,
  name   text not null,
  url    text not null unique,
  active bool not null default true
);
create table if not exists news_item (
  id           uuid primary key default gen_random_uuid(),
  field        text not null,
  source_id    uuid references news_source(id) on delete set null,
  url          text not null unique,
  title        text not null,
  text         text not null default '',
  published_at timestamptz,
  fetched_at   timestamptz not null default now()
);
create index if not exists idx_news_item_field_pub on news_item(field, published_at desc);
create table if not exists daily_news (
  id             uuid primary key default gen_random_uuid(),
  field          text not null,
  day            date not null,
  news_item_id   uuid references news_item(id) on delete cascade,
  headline       text not null,
  summary        text,
  why_it_matters text,
  status         text not null check (status in ('approved','fallback')),
  writer         text,
  checker        text,
  note           text,
  created_at     timestamptz not null default now(),
  unique (field, day)
);
alter table news_source enable row level security;
alter table news_item enable row level security;
alter table daily_news enable row level security;
revoke all on news_source, news_item, daily_news from anon, authenticated;

insert into news_source(field, name, url) values
 ('qa','Google News: software testing','https://news.google.com/rss/search?q=%22software+testing%22+OR+%22quality+assurance%22+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('qa','dev.to #testing','https://dev.to/feed/tag/testing'),
 ('automation','Google News: test automation','https://news.google.com/rss/search?q=Playwright+OR+Selenium+OR+Cypress+OR+%22test+automation%22+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('automation','dev.to #playwright','https://dev.to/feed/tag/playwright'),
 ('devops','Google News: DevOps','https://news.google.com/rss/search?q=DevOps+OR+Kubernetes+OR+%22CI/CD%22+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('devops','dev.to #devops','https://dev.to/feed/tag/devops'),
 ('python','Google News: Python','https://news.google.com/rss/search?q=%22Python%22+programming+OR+PyPI+OR+CPython+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('python','dev.to #python','https://dev.to/feed/tag/python'),
 ('javascript','Google News: JavaScript','https://news.google.com/rss/search?q=JavaScript+OR+TypeScript+OR+Node.js+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('javascript','dev.to #javascript','https://dev.to/feed/tag/javascript'),
 ('ai','Google News: AI models','https://news.google.com/rss/search?q=%22large+language+model%22+OR+%22AI+model%22+release+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('ai','dev.to #ai','https://dev.to/feed/tag/ai'),
 ('data','Google News: data engineering','https://news.google.com/rss/search?q=%22data+engineering%22+OR+PostgreSQL+OR+%22SQL%22+database+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('cs','Google News: computer science','https://news.google.com/rss/search?q=%22computer+science%22+research+OR+algorithm+breakthrough+when:3d&hl=en-US&gl=US&ceid=US:en'),
 ('security','Google News: cybersecurity','https://news.google.com/rss/search?q=vulnerability+OR+CVE+OR+%22security+patch%22+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('security','dev.to #security','https://dev.to/feed/tag/security'),
 ('career','Google News: software careers','https://news.google.com/rss/search?q=%22software+engineer%22+jobs+OR+hiring+OR+layoffs+when:2d&hl=en-US&gl=US&ceid=US:en'),
 ('career','dev.to #career','https://dev.to/feed/tag/career')
on conflict (url) do nothing;

select cron.schedule('dc-news-fetch', '15 */3 * * *', $$select public.invoke_scheduler('news-fetch')$$);
select cron.schedule('dc-news-pick',  '35 0,1 * * *', $$select public.invoke_scheduler('news-pick')$$);
