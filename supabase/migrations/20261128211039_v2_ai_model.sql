-- Models known per provider: config models (status tracked) + discovered free fallbacks.
-- Filled daily by the model-discovery job; the router skips retired / disabled-today models.
create table if not exists ai_model (
  provider         text not null,
  model_id         text not null,
  family           text,
  roles            text[] not null default '{}',
  source           text not null default 'config' check (source in ('config','discovered')),
  status           text not null default 'active' check (status in ('active','retired')),
  disabled_until   timestamptz,
  last_error_class text,
  last_seen_at     timestamptz,
  created_at       timestamptz not null default now(),
  primary key (provider, model_id)
);
alter table ai_model enable row level security;
revoke all on ai_model from anon, authenticated;

select cron.schedule('dc-model-discovery', '10 0 * * *', $$select public.invoke_scheduler('model-discovery')$$);
