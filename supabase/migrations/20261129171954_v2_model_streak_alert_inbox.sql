-- Model failure streak: a model failing 3 calls in a row rests until 00:00 UTC.
alter table ai_model add column if not exists fail_streak int not null default 0;

-- Always-busy free model: never use it again.
update ai_model set status = 'retired', last_error_class = 'rate_limited'
 where provider = 'openrouter' and model_id = 'google/gemma-4-31b-it:free';

-- Alerts go to the Admin panel inbox instead of the owner's Telegram chat.
alter table alert_log add column if not exists title    text;
alter table alert_log add column if not exists status   text;
alter table alert_log add column if not exists action   text;
alter table alert_log add column if not exists context  text;
alter table alert_log add column if not exists urgent   boolean not null default false;
alter table alert_log add column if not exists resolved boolean not null default false;
create index if not exists idx_alert_log_open on alert_log(sent_at desc) where not resolved;
