# Plan 1 — Foundation + Content Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A cleaned-up repo with the v2 database, locked-down security, and a fully automatic content engine that fills a cross-reviewed lesson bank using several free AI providers, with every AI call and job logged and failures alerted to the owner on Telegram.

**Architecture:** Supabase only. `pg_cron` calls one Edge Function, `scheduler`, every minute with a job name; the scheduler runs small bounded steps (one AI call per pipeline step) so no call exceeds Edge Function limits. Shared TypeScript modules in `supabase/functions/_shared/` are pure where possible and take their side effects (DB, fetch, clock) as injected dependencies so they are unit-testable with `deno test`. SQL behaviour is tested with pgTAP against the local Supabase stack.

**Tech Stack:** Deno 2 + TypeScript, Supabase (Postgres 15, Edge Functions, pg_cron, pg_net, Vault), `@supabase/supabase-js@2`, `zod@3`, pgTAP via `supabase test db`, GitHub Actions for CI only.

**Spec:** `docs/superpowers/specs/2026-11-29-dailycommit-v2-design.md` (§3, §5, §7, §8, §9, §10, §11, §15). This is plan 1 of 5: (1) foundation + content engine, (2) chat lessons, onboarding, dispatch, streak, (3) Mini App, (4) news, (5) owner report, alerts dashboard, admin, share card.

## Global Constraints

- $0 cost: only free tiers; no paid model ids anywhere; every provider/model id lives in `_shared/config/providers.ts`, never inline.
- Budget split per provider per UTC day: usable = configured daily limit × **0.9**; **70% `bank` / 30% `on_demand`**; after **18:00 UTC** `bank` may borrow unused `on_demand`.
- No lesson reaches `status='approved'` without passing review by a **different provider** than its writer.
- AI output never supplies URLs; lesson JSON containing `http://` or `https://` fails validation.
- English only.
- Secrets only via `Deno.env` (Function secrets) or Supabase Vault; never in repo, logs, alerts or `ai_call_log.error_message` (redact anything matching the configured secret values before storing).
- Env names: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `OWNER_TELEGRAM_ID`, `CRON_SECRET`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `CEREBRAS_API_KEY`.
- Error classes (exact strings): `rate_limited`, `quota_exhausted`, `model_unavailable`, `invalid_output`, `auth`, `network`, `timeout`.
- Bank target: ≥ **14** approved lessons per active topic not yet seen by every follower; lesson = **3–5 steps**; `read` step ≤ **60 words**; levels `beginner|intermediate|advanced`.
- Widgets (exact): `read`, `mcq`, `true_false`, `order_steps`, `fill_blank`, `code_predict`, `diagram_label`.
- Retention: `ai_call_log` and `event` 90 days; `callback_action` 2 days.
- Alerts: format `⚠️ <title> · service: <svc> · <status>\nreason: <reason>\naction: <action>`; deduped to one per `(service, reason)` per hour.

## Review Focus

1. A provider returns HTTP 200 with prose or fenced ```json around the JSON → expected: extract the JSON object if one is present, else `invalid_output`, never a crash.
2. Two scheduler runs overlap (cron fires while a slow step is still running) → expected: a job is processed by at most one run (row lock / `locked_until`), no double AI spend.
3. Every provider is disabled or out of budget → expected: pipeline steps no-op with `job_run.status='skipped'`, one owner alert, jobs resume next day; no error loop.
4. Reviewer marks the correct answer differently only by case/whitespace or option order → expected: answers are compared after normalization (trim, lowercase; for `order_steps` exact sequence), so trivial differences don't reject good lessons.
5. An error message from a provider echoes the API key or `Authorization` header → expected: stored and alerted text has secrets redacted.

---

## File Structure

```
supabase/
  config.toml                                  # created by `supabase init`
  migrations/
    20261129000001_v2_foundation.sql           # tables, legacy schema, RLS lockdown
    20261129000002_v2_ai_functions.sql         # budget + job-claim SQL functions
    20261129000003_v2_cron.sql                 # vault-backed pg_cron schedules
  tests/
    v2_foundation_test.sql                     # pgTAP
    v2_ai_functions_test.sql                   # pgTAP
  functions/
    deno.json                                  # imports map + tasks (test, check, fmt)
    _shared/
      env.ts            # getEnv / getOptionalEnv
      log.ts            # structured JSON logger
      redact.ts         # redactSecrets
      errors.ts         # classifyHttpError, ErrorClass
      db.ts             # createDb()
      telegram.ts       # tgSend (minimal; Plan 2 extends)
      alert.ts          # notifyOwner (dedupe via alert_log)
      jobs.ts           # withJobRun
      config/
        catalog.ts      # fields → topics → concepts (source of truth)
        providers.ts    # providers, models, limits, roles
      ai/
        client.ts       # chatCompletion (OpenAI-compatible)
        json.ts         # extractJson
        router.ts       # callAI (budget, fallback, logging)
      lesson/
        schema.ts       # zod LessonDraft + ReviewResult
        prompts.ts      # writer / reviewer / revise prompts
        grade.ts        # normalizeAnswer, answersMatch
        pipeline.ts     # advanceJob state machine
        planner.ts      # planBankJobs
    scheduler/index.ts  # cron entry: routes job names
    tests/*.test.ts     # deno tests (one per _shared module)
.github/workflows/ci.yml                       # deno test + check + gitleaks
```

Deviation from spec §7.1, decided here: the catalog source of truth moves from `config/topics.yaml` to `_shared/config/catalog.ts`, because Edge Functions can import TS modules but cannot read repo YAML at runtime. `config/topics.yaml` is deleted.

---

### Task 1: Repo cleanup and tooling

**Files:**
- Remove: every root `*.md` except `README.md`, `CLAUDE.md`, `SPEC.md`; root scripts `*.sh`, `check_error.py`, `deploy_webhook_api.py`, `manual_ux_test.py`, `run_secure_tests.py`, `test_*.py`, `test_*.json`, `*_results.txt`; `bot/`, `tests/`, `htmlcov/`, `pytest.ini`, `.coverage`, `config/`, `spec-files/`
- Delete: `.github/workflows/daily.yml`, `weekly.yml`, `notify-users.yml`, `sync-secrets.yml`, `test.yml`
- Modify: `.gitignore` (add `venv/`, `.coverage`, `htmlcov/`, `supabase/.temp/`, `supabase/.branches/`, `.env`, `.DS_Store`)
- Create: `supabase/config.toml` (via `supabase init`), `supabase/functions/deno.json`, `.github/workflows/ci.yml`
- Modify: `CLAUDE.md` (stack: Edge Functions only, no Python Actions; env names from Global Constraints; repo structure from this plan)

- [ ] **Step 1:** `brew install deno` then `deno --version` → prints `deno 2.x`.
- [ ] **Step 2:** `git rm` the files listed above; delete the five workflows.
- [ ] **Step 3:** Run a secret scan of the working tree (gitleaks) and confirm it is clean.
- [ ] **Step 4:** `supabase init` (answer no to VS Code settings). In `config.toml` set `[functions.telegram-webhook] verify_jwt = false` and `[functions.scheduler] verify_jwt = false`.
- [ ] **Step 5:** Create `supabase/functions/deno.json` with imports `"zod": "npm:zod@3.23.8"`, `"@supabase/supabase-js": "npm:@supabase/supabase-js@2.45.4"`, `"@std/assert": "jsr:@std/assert@1.0.8"` and tasks `test: deno test -A tests/`, `check: deno check scheduler/index.ts telegram-webhook/index.ts`.
- [ ] **Step 6:** Create `ci.yml`: on push/PR → job `deno` (setup-deno v2, `cd supabase/functions && deno task check && deno task test`) and job `gitleaks` (gitleaks/gitleaks-action@v2 using existing `.gitleaks.toml`).
- [ ] **Step 7:** `cd supabase/functions && deno task check` → passes for the existing webhook (fix only import-map breakage if any; no behaviour change).
- [ ] **Step 8: Commit** `chore: remove v1 scripts, add deno tooling and CI`.

### Task 2: v2 foundation schema + RLS lockdown

**Files:**
- Create: `supabase/migrations/20261129000001_v2_foundation.sql`
- Test: `supabase/tests/v2_foundation_test.sql`

**Interfaces — Produces (tables, exact columns beyond `id uuid pk default gen_random_uuid()` and `created_at timestamptz default now()`):**
- `legacy` schema; `question`, `attempt`, `completed_lesson`, `review_item` moved into it via `alter table … set schema legacy` (if exists).
- `app_user` add: `chat_id bigint`, `lessons_per_day int not null default 1 check (lessons_per_day between 1 and 5)`, `delivery_time time not null default '09:00'`, `news_enabled bool not null default true`, `nudge_enabled bool not null default true`, `paused bool not null default false`, `onboarded_at timestamptz`, `language_code text`, `last_seen_at timestamptz`, `public_profile bool not null default false`, `public_slug text unique`. Drop column `current_lesson_id` if exists.
- `topic` add: `field text not null default 'general'`, `parent_id uuid references topic(id)`, `source text not null default 'config' check (source in ('config','user','trend'))`, `status text not null default 'active' check (status in ('active','pending','needs_attention','retired'))`, `concepts text[] not null default '{}'`.
- `user_topic(user_id uuid references app_user on delete cascade, topic_id uuid references topic on delete cascade, weight numeric not null default 1, level text not null default 'intermediate', added_at timestamptz default now(), primary key(user_id, topic_id))`.
- `lesson` alter: `lesson_date` drop not null; add `level text not null default 'intermediate' check (level in ('beginner','intermediate','advanced'))`, `status text not null default 'draft' check (status in ('draft','approved','rejected','hidden'))`, `writer_provider text`, `writer_model text`, `reviewer_provider text`, `reviewer_model text`, `review_score numeric`, `report_count int not null default 0`, `version int not null default 1`, `supersedes uuid references lesson(id)`, `estimated_seconds int`. Index `(topic_id, level, status)`.
- `lesson_step(lesson_id uuid not null references lesson on delete cascade, idx int not null, widget text not null check (widget in ('read','mcq','true_false','order_steps','fill_blank','code_predict','diagram_label')), content jsonb not null, answer jsonb, why text, concept_tag text, diagram_mermaid text, diagram_file_id text, unique(lesson_id, idx))`.
- `user_lesson(user_id, lesson_id, started_at timestamptz default now(), completed_at timestamptz, correct int not null default 0, total int not null default 0, xp int not null default 0, channel text check (channel in ('chat','miniapp')), is_redo bool not null default false)`; index `(user_id, completed_at desc)`.
- `step_attempt(user_id, step_id uuid references lesson_step on delete cascade, user_lesson_id uuid references user_lesson on delete cascade null, answer jsonb, is_correct bool not null, ms int, at timestamptz default now())`.
- `review_item` (recreated in public): `user_id, concept_tag text, step_id uuid references lesson_step on delete set null, ease numeric default 2.5, interval_days int default 1, repetitions int default 0, due_date date default current_date, last_result text, unique(user_id, concept_tag)`.
- `ai_job(kind text check (kind in ('bank_lesson','custom_lesson')), priority int not null default 0, topic_id uuid references topic, level text not null default 'intermediate', requested_by uuid references app_user on delete set null, custom_topic_text text, state text not null default 'write' check (state in ('write','review','revise','rereview','done','rejected','failed')), draft jsonb, review jsonb, writer_provider text, writer_model text, attempts int not null default 0, last_error text, locked_until timestamptz, lesson_id uuid references lesson, updated_at timestamptz default now())`; index `(state, priority desc, created_at)`.
- `ai_call_log(at timestamptz default now(), provider text, model text, purpose text check (purpose in ('bank_write','bank_review','bank_revise','custom_write','custom_review','custom_revise','on_demand','news','profile')), bucket text check (bucket in ('bank','on_demand')), latency_ms int, prompt_tokens int, completion_tokens int, status text check (status in ('ok','error')), error_class text, error_message text, http_status int, job_id uuid, lesson_id uuid)`; index `(at desc)`, `(provider, at desc)`.
- `ai_budget_day(provider text, day date, bucket text, limit_requests int not null, used int not null default 0, primary key(provider, day, bucket))`.
- `ai_provider_state(provider text primary key, disabled_until timestamptz, consecutive_failures int not null default 0, last_error_class text)`.
- `job_run(job text not null, started_at timestamptz default now(), finished_at timestamptz, status text check (status in ('running','ok','error','skipped')), detail jsonb)`; index `(job, started_at desc)`.
- `alert_log(service text, reason text, sent_at timestamptz default now())`; index `(service, reason, sent_at desc)`.
- `event(at timestamptz default now(), user_id uuid references app_user on delete cascade, name text not null, props jsonb)`; index `(name, at desc)`.
- `content_report(user_id uuid references app_user on delete cascade, lesson_id uuid references lesson on delete cascade, step_id uuid, reason text, at timestamptz default now())`.
- `delivery`, `news_*`, `user_profile_fact` are created in Plans 2 and 4.
- RLS: `enable row level security` on every public table; **drop all existing `anon_read_*` policies and views `v_public_stats`, `v_recent_lessons`**; create no anon/authenticated policies (service key only).

- [ ] **Step 1: Write pgTAP tests** in `supabase/tests/v2_foundation_test.sql`:
  - `has_table` for each new table above; `has_column('app_user','lessons_per_day')`.
  - `throws_ok($$insert into app_user(telegram_user_id, lessons_per_day) values (1, 6)$$, '23514')`.
  - `throws_ok($$insert into lesson_step(lesson_id, idx, widget, content) values (gen_random_uuid(), 0, 'essay', '{}')$$)` (check or FK violation).
  - `is((select count(*)::int from pg_policies where schemaname='public' and roles @> '{anon}'), 0, 'no anon policies')`.
  - `ok((select bool_and(relrowsecurity) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'), 'RLS on all public tables')`.
  - `has_table('legacy','question')`.
- [ ] **Step 2:** `supabase start && supabase test db` → FAIL (tables missing). (Local stack applies `schema.sql`? No — first copy `supabase/schema.sql` + existing `supabase/migrations/*.sql` into a baseline migration `20260801000000_v1_baseline.sql` so local matches prod, and delete the two old undated migration files.)
- [ ] **Step 3:** Write the migration; every statement idempotent (`if not exists`, `drop policy if exists`) because prod already has v1 tables.
- [ ] **Step 4:** `supabase db reset && supabase test db` → all pass.
- [ ] **Step 5: Commit** `feat(db): v2 foundation schema, legacy archive, RLS lockdown`.

### Task 3: Shared core — env, log, redact, errors, db, telegram, alert, jobs

**Files:** Create `_shared/{env,log,redact,errors,db,telegram,alert,jobs}.ts`; Test `tests/{redact,errors,alert,jobs}.test.ts`

**Interfaces — Produces:**
- `getEnv(name: string): string` (throws `Error("missing env <name>")`), `getOptionalEnv(name): string | undefined`.
- `log(level: "debug"|"info"|"warn"|"error", msg: string, fields?: Record<string, unknown>): void` → one JSON line `{ts, level, msg, ...fields}` with values passed through `redactSecrets`.
- `redactSecrets(text: string, secrets?: string[]): string` — default secrets = values of all env names in Global Constraints that are set and ≥ 8 chars; also redacts `Bearer\s+\S+` and `sb_secret_\S+`. Replacement `[REDACTED]`.
- `type ErrorClass = "rate_limited"|"quota_exhausted"|"model_unavailable"|"invalid_output"|"auth"|"network"|"timeout"`; `classifyHttpError(status: number, body: string): { cls: ErrorClass; retryAfterSec?: number; reason: string }`.
- `type Db = SupabaseClient`; `createDb(): Db` using `SUPABASE_URL` + `SUPABASE_SECRET_KEY`.
- `tgSend(chatId: number | string, text: string, opts?: { parseMode?: "HTML"; replyMarkup?: unknown }, f?: typeof fetch): Promise<{ ok: boolean; messageId?: number; status: number; description?: string }>`.
- `notifyOwner(db: Db, a: { title: string; service: string; status: string; reason: string; action: string; context?: string }, deps?: { send?: typeof tgSend; now?: () => Date }): Promise<"sent"|"deduped"|"failed">` — dedupe on `alert_log` (same service+reason within 60 min), text per Global Constraints, HTML-escaped, redacted.
- `withJobRun<T>(db: Db, job: string, fn: () => Promise<{ status: "ok"|"skipped"; detail?: Record<string, unknown> } & T>): Promise<T>` — inserts `job_run(running)`, updates to result; on throw sets `error` with redacted message, calls `notifyOwner` only if the previous run of the same job also errored, rethrows nothing (returns `{status:"error"}`).

- [ ] **Step 1: Write failing tests:**
  - `redact`: `redactSecrets("key=abcd1234efgh", ["abcd1234efgh"]) === "key=[REDACTED]"`; `"Authorization: Bearer xyz.123"` → contains `Bearer [REDACTED]`; secrets shorter than 8 chars are not redacted.
  - `errors`: `(429, '{"error":{"message":"Rate limit"}}')` → `rate_limited`; `(429, 'free-models-per-day limit')` → `quota_exhausted`; `(401,'')`/`(403,'')` → `auth`; `(402,'')` → `quota_exhausted`; `(503,'')` and `(404,'{"error":{"message":"No endpoints found"}}')` → `model_unavailable`; `(429, '{"error":{"metadata":{"retry_after":30}}}')` → `retryAfterSec === 30`.
  - `alert`: with fake db where `alert_log` has a row for same service+reason 10 min ago → returns `"deduped"` and `send` not called; 61 min ago → `"sent"`, message starts with `⚠️ ` and contains `service: OpenRouter`; reason containing an env secret is sent redacted.
  - `jobs`: fn throws `Error("boom key=SECRETVALUE1")` → job_run updated with `status:'error'` and redacted detail; notifyOwner called only when prior run status was `error`.
  Fake `Db`: a small in-memory stub in `tests/fakes.ts` implementing only `from(table).select/insert/update/eq/gte/order/limit/maybeSingle` used by these modules.
- [ ] **Step 2:** `deno task test` → FAIL (modules missing).
- [ ] **Step 3:** Implement the modules to the signatures above.
- [ ] **Step 4:** `deno task test` → PASS.
- [ ] **Step 5: Commit** `feat(core): env, logging, redaction, error classes, owner alerts, job runs`.

### Task 4: Config — catalog and providers, plus catalog sync

**Files:** Create `_shared/config/catalog.ts`, `_shared/config/providers.ts`, `_shared/catalog_sync.ts`; Test `tests/config.test.ts`, `tests/catalog_sync.test.ts`

**Interfaces — Produces:**
- `type Field = { slug: string; name: string; emoji: string; topics: TopicDef[] }`; `type TopicDef = { slug: string; name: string; concepts: string[]; weight?: number }`; `export const CATALOG: Field[]`.
  Fields (exact slugs): `qa` (Testing & QA), `automation` (Test Automation), `devops` (DevOps & Cloud), `python`, `javascript` (JavaScript/TypeScript), `ai` (AI & LLMs), `data` (Data & SQL), `cs` (CS Fundamentals), `security`, `career` (Tech Career & Interviews). 3–5 topics each (≈ 35 total), seeded from the old `config/topics.yaml` topics where they fit; each topic 5–10 concept strings.
- `type ModelDef = { id: string; roles: ("writer"|"reviewer"|"helper")[]; family: string }`; `type ProviderDef = { id: "openrouter"|"groq"|"gemini"|"cerebras"; baseUrl: string; apiKeyEnv: string; dailyRequestLimit: number; perMinuteLimit: number; models: ModelDef[]; extraHeaders?: Record<string,string> }`; `export const PROVIDERS: ProviderDef[]`.
  Base URLs: openrouter `https://openrouter.ai/api/v1`, groq `https://api.groq.com/openai/v1`, gemini `https://generativelanguage.googleapis.com/v1beta/openai`, cerebras `https://api.cerebras.ai/v1`. OpenRouter `extraHeaders`: `{"HTTP-Referer":"https://github.com/<owner>/DailyCommit","X-Title":"DailyCommit"}`. Initial models: groq `llama-3.3-70b-versatile` (family `llama`); openrouter models must end in `:free`; others set during Task 9 verification. Limits start conservative (openrouter 50/day, groq 1000/day, gemini 200/day, cerebras 1000/day) and are corrected in Task 9.
- `syncCatalog(db: Db): Promise<{ upserted: number }>` — upsert `topic` by `slug` (`name`, `field`, `concepts`, `weight`, `source='config'`); topics no longer in catalog with `source='config'` → `status='retired'`.

- [ ] **Step 1: Failing tests:** every topic slug unique; every field has ≥ 3 topics; every openrouter model id ends with `:free`; no provider has `dailyRequestLimit <= 0`; every model has ≥ 1 role; at least two distinct `family` values exist across writer-capable models; `syncCatalog` against fake db upserts `CATALOG.flatMap(f=>f.topics).length` rows and retires a pre-existing `source='config'` topic not in the catalog.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Delete `config/topics.yaml` (already removed in Task 1 — confirm no imports reference it). **Commit** `feat(config): topic catalog, AI provider config, catalog sync`.

### Task 5: AI budget + job-claim SQL functions

**Files:** Create `supabase/migrations/20261129000002_v2_ai_functions.sql`; Test `supabase/tests/v2_ai_functions_test.sql`

**Interfaces — Produces (SQL, `security definer`, `set search_path = public`):**
- `ai_budget_ensure(p_provider text, p_daily_limit int) returns void` — for `current_date at time zone 'utc'` insert rows `bank` = `floor(p_daily_limit*0.9*0.7)`, `on_demand` = `floor(p_daily_limit*0.9) - bank` if absent.
- `ai_budget_reserve(p_provider text, p_bucket text) returns boolean` — atomically `used = used + 1` where `used < limit_requests`; if `p_bucket='bank'` and none left and `(now() at time zone 'utc')::time >= '18:00'`, take from `on_demand` instead. Returns whether reserved.
- `ai_job_claim(p_lock_seconds int default 120) returns setof ai_job` — picks 1 row with `state in ('write','review','revise','rereview') and (locked_until is null or locked_until < now())` ordered by `priority desc, created_at`, `for update skip locked`, sets `locked_until = now() + p_lock_seconds`, returns it.

- [ ] **Step 1: pgTAP tests:** `ai_budget_ensure('groq', 1000)` → bank limit 630, on_demand 270; 630 reserves succeed then the 631st returns false (use a loop in a DO block or `select count(*) from generate_series(1,631) where ai_budget_reserve('groq','bank')` = 630) when the test pins time before 18:00 — implement the 18:00 rule via an overload `ai_budget_reserve(p_provider, p_bucket, p_now timestamptz)` the 2-arg version calls with `now()`, and test both sides of 18:00; `ai_job_claim` on two queued jobs with priorities 0 and 10 returns the priority-10 one and a second immediate claim returns the other (first is locked).
- [ ] **Step 2:** `supabase test db` → FAIL. **Step 3:** Implement. **Step 4:** `supabase db reset && supabase test db` → PASS.
- [ ] **Step 5: Commit** `feat(db): AI budget reservation and job claiming functions`.

### Task 6: AI client, JSON extraction, router

**Files:** Create `_shared/ai/{client,json,router}.ts`; Test `tests/ai_json.test.ts`, `tests/ai_router.test.ts`

**Interfaces — Consumes:** `classifyHttpError`, `redactSecrets`, `log`, `notifyOwner`, `PROVIDERS`, SQL `ai_budget_ensure` / `ai_budget_reserve`, tables `ai_call_log`, `ai_provider_state`.

**Produces:**
- `type ChatMessage = { role: "system"|"user"|"assistant"; content: string }`.
- `chatCompletion(p: ProviderDef, model: string, messages: ChatMessage[], opts: { temperature?: number; maxTokens?: number; json?: boolean; timeoutMs?: number }, f?: typeof fetch): Promise<{ ok: true; text: string; promptTokens?: number; completionTokens?: number; latencyMs: number } | { ok: false; cls: ErrorClass; reason: string; httpStatus?: number; retryAfterSec?: number; latencyMs: number }>` — POST `${baseUrl}/chat/completions`, `Authorization: Bearer <env>`, `response_format: {type:"json_object"}` when `json` (omit for providers where it 400s — on a 400 mentioning `response_format`, retry once without it), timeout default 45 000 ms → `timeout`, fetch throw → `network`.
- `extractJson(text: string): unknown | null` — tries `JSON.parse`, then the first fenced ```json block, then the substring from first `{` to its matching `}`.
- `callAI(db: Db, req: { purpose: AiPurpose; bucket: "bank"|"on_demand"; role: "writer"|"reviewer"|"helper"; messages: ChatMessage[]; json?: boolean; excludeProviders?: string[]; preferDifferentFamilyFrom?: string; jobId?: string }, deps?: { complete?: typeof chatCompletion; now?: () => Date }): Promise<{ ok: true; text: string; provider: string; model: string } | { ok: false; reason: "no_budget"|"all_failed"; attempts: { provider: string; model: string; cls: ErrorClass }[] }>`
  Algorithm: candidates = providers with the env key set, not in `excludeProviders`, not `disabled_until > now`, models having `role`; order by (different family first when `preferDifferentFamilyFrom`), then by remaining budget desc. For each: `ai_budget_ensure` then `ai_budget_reserve` (skip if false); call; insert `ai_call_log` row (redacted error_message); on ok reset `consecutive_failures`; on `auth` set `disabled_until = end of UTC day` and `notifyOwner`; on 3 consecutive failures disable until end of UTC day and `notifyOwner`; on `rate_limited` with `retryAfterSec ≤ 10` wait and retry the same model once; else next candidate. Max 4 attempts total.

- [ ] **Step 1: Failing tests:**
  - `extractJson('```json\n{"a":1}\n```')` deep-equals `{a:1}`; `extractJson('Sure! {"a":{"b":2}} hope this helps')` → `{a:{b:2}}`; `extractJson('no json')` → `null`.
  - router with fake complete: first provider returns `{ok:false, cls:"model_unavailable"}`, second ok → result `ok`, two `ai_call_log` rows (statuses `error`,`ok`).
  - `excludeProviders:["groq"]` → groq never called.
  - `preferDifferentFamilyFrom:"llama"` → a non-llama model is tried first.
  - all reserves return false → `{ok:false, reason:"no_budget"}` and complete never called.
  - `auth` error → `ai_provider_state.disabled_until` set and owner notified once.
  - error reason containing the API key value is stored redacted.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(ai): OpenAI-compatible client, JSON extraction, budgeted multi-provider router`.

### Task 7: Lesson schema, grading normalization, prompts

**Files:** Create `_shared/lesson/{schema,grade,prompts}.ts`; Test `tests/lesson_schema.test.ts`, `tests/grade.test.ts`

**Interfaces — Produces:**
- zod `StepSchema` (discriminated union on `widget`):
  - `read`: `{ widget:"read", text: string (≤ 60 words), diagram_mermaid?: string }`
  - `mcq`: `{ widget:"mcq", prompt: string ≤ 200 chars, options: string[2..4] each ≤ 60 chars, answer: number (index), why: string ≤ 240 chars, concept: string }`
  - `true_false`: `{ widget, prompt, answer: boolean, why, concept }`
  - `order_steps`: `{ widget, prompt, items: string[3..5] (in correct order), why, concept }` (answer = identity order; display shuffles)
  - `fill_blank`: `{ widget, prompt containing exactly one "___", options: string[2..4], answer: number, why, concept }`
  - `code_predict`: `{ widget, prompt, code: string ≤ 12 lines, language: string, options: string[2..4], answer: number, why, concept }`
  - `diagram_label`: `{ widget, prompt, diagram_mermaid: string, options: string[2..4], answer: number, why, concept }`
- `LessonDraftSchema = { title: string ≤ 60, level: "beginner"|"intermediate"|"advanced", estimated_seconds: int 60..300, steps: Step[3..5] }` with refinements: first step is `read`; ≥ 2 interactive steps; no string anywhere matches `/https?:\/\//i`; `options` unique within a step.
- `ReviewResultSchema = { answers: (number|boolean|string[])[] /* one per interactive step, in order */, factual_errors: string[], clarity: 1..5, too_long: boolean, notes: string }`.
- `normalizeAnswer(v: unknown): string` (trim, lowercase, collapse whitespace; arrays → normalized items joined by `|`); `answersMatch(widget: Step["widget"], key: unknown, given: unknown): boolean` — for index widgets compare indices; `true_false` booleans (also accept "true"/"false" strings); `order_steps` exact normalized sequence.
- `writerPrompt(input: { topicName: string; field: string; concepts: string[]; level: string; avoidTitles: string[]; customRequest?: string }): ChatMessage[]`; `reviewerPrompt(draft: LessonDraft): ChatMessage[]` (steps sent **without** answers/why; reviewer must return `ReviewResultSchema` JSON); `revisePrompt(draft: LessonDraft, review: ReviewResult, mismatches: number[]): ChatMessage[]`.
  Writer system prompt must state: output only JSON matching the schema; English; ≤ 5-minute lesson; teach one idea; every question answerable from the read step(s); no URLs; Mermaid only for `read.diagram_mermaid` / `diagram_label`, `graph TD`/`sequenceDiagram`/`flowchart` only, ≤ 12 nodes; include the JSON schema text generated from the zod schema.

- [ ] **Step 1: Failing tests:** a valid fixture lesson (`tests/fixtures/lesson_valid.json`, API idempotency example from spec §6 sketch) parses; fixtures failing for: first step not `read`; 6 steps; a `read` of 61 words; a `why` containing `https://example.com`; duplicate options; `fill_blank` without `___`. `answersMatch("mcq", 1, 1)` true; `answersMatch("true_false", true, "True")` true; `answersMatch("order_steps", ["A","B"], [" a ","b"])` true; `["A","B"]` vs `["B","A"]` false. `reviewerPrompt(valid)` JSON-serialized content contains no `"answer"` or `"why"` keys.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(lesson): widget schema, answer normalization, writer/reviewer prompts`.

### Task 8: Writer/reviewer pipeline state machine

**Files:** Create `_shared/lesson/pipeline.ts`; Test `tests/pipeline.test.ts`

**Interfaces — Consumes:** `callAI`, `extractJson`, `LessonDraftSchema`, `ReviewResultSchema`, `answersMatch`, prompts, `notifyOwner`.

**Produces:** `advanceJob(db: Db, job: AiJob, deps?: { callAI?: typeof callAI }): Promise<{ state: AiJob["state"]; note: string }>` — performs exactly **one** AI step and persists the job:
- `write`: `callAI(role writer, purpose bank_write|custom_write, bucket bank|on_demand per kind)` → parse+validate; invalid → `attempts++`, stay in `write` with `last_error`, after 2 invalid attempts → `failed`. Valid → store `draft`, `writer_provider/model`, state `review`.
- `review` / `rereview`: `callAI(role reviewer, excludeProviders:[writer_provider], preferDifferentFamilyFrom: writer family)` → parse `ReviewResultSchema` (invalid → retry next run, max 2) → compute `mismatches` (interactive step indices where `!answersMatch`). Pass = no mismatches && `factual_errors.length===0` && `clarity>=3`. Pass → `insertApprovedLesson` (lesson `status='approved'` + `lesson_step` rows, `review_score = clarity`), state `done`, `lesson_id` set. Fail in `review` → store `review`, state `revise`. Fail in `rereview` → state `rejected`; for `custom_lesson` set topic `status='needs_attention'`.
- `revise`: `callAI(role writer, same writer provider preferred)` with `revisePrompt` → validate → new `draft`, state `rereview`.
- `callAI` returns `no_budget` → job unchanged, note `no_budget` (not an attempt).
- Always clears `locked_until` and sets `updated_at`.
- `insertApprovedLesson(db, job, draft, review, reviewer: {provider, model}): Promise<string /* lesson id */>` — maps widgets to `lesson_step` (`content` = step minus `answer`/`why`/`concept`; `answer` = jsonb of key; `why`; `concept_tag` = `<topic slug>:<slugified concept>`; `diagram_mermaid`).

- [ ] **Step 1: Failing tests** (fake `callAI` returning queued responses, fake db):
  - happy path: write(valid) → review(matching answers, no errors, clarity 4) → `done`, one `lesson` with `status:'approved'`, `lesson_step` count = draft steps, reviewer provider ≠ writer provider.
  - reviewer disagrees on step 2 → `revise` → revised draft → rereview passes → `done`.
  - rereview still disagrees → `rejected`, no lesson row.
  - writer returns invalid JSON twice → `failed`.
  - `no_budget` → state unchanged, `attempts` unchanged.
  - custom job rejected → its topic `status === 'needs_attention'`.
  - inserted `lesson_step.content` for an mcq has no `answer` or `why` key.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(lesson): cross-provider write/review/revise pipeline`.

### Task 9: Bank planner, scheduler function, cron, cleanup — and live verification

**Files:** Create `_shared/lesson/planner.ts`, `scheduler/index.ts`, `supabase/migrations/20261129000003_v2_cron.sql`; Test `tests/planner.test.ts`, `tests/scheduler.test.ts`; Modify `_shared/config/providers.ts` (verified models/limits)

**Interfaces — Produces:**
- `planBankJobs(db: Db, opts?: { target?: number /* 14 */; maxNewJobs?: number /* 3 */ }): Promise<{ created: { topicId: string; level: string }[] }>` — for each active topic with ≥ 1 follower in `user_topic` (if no users yet: all active topics, weight 1): deficit = `target − (approved lessons at that level not completed by all of its followers) − (open ai_job for topic+level)`; level mix proportional to followers' `user_topic.level` (default intermediate); create up to `maxNewJobs` `bank_lesson` jobs for the largest weighted deficits (weight = followers × topic weight). `avoidTitles` for prompts = last 20 approved titles of the topic.
- Scheduler HTTP contract: `POST /scheduler` with header `x-cron-secret: <CRON_SECRET>` and JSON `{ "job": "bank-plan" | "ai-jobs" | "catalog-sync" | "cleanup" }`; wrong/missing secret → 401; unknown job → 400; otherwise `withJobRun(job, …)` and 200 `{status}`.
  - `ai-jobs`: claim and `advanceJob` up to **3** jobs or until 100 s elapsed, whichever first.
  - `cleanup`: delete `callback_action` past `expires_at`, `ai_call_log`/`event` older than 90 days, `alert_log` older than 7 days, `job_run` older than 30 days; unlock jobs with `locked_until < now() - 10 min`.
- Cron (migration, uses Vault secrets `scheduler_url` and `cron_secret`, read via `vault.decrypted_secrets`): `ai-jobs` every minute; `bank-plan` every 10 min; `catalog-sync` daily 00:05 UTC; `cleanup` daily 03:00 UTC. Unschedule v1 job `process-snooze-reminders` if present.

- [ ] **Step 1: Failing tests:** planner — topic with 14 approved lessons → no job; topic with 0 and one open job → deficit 13; respects `maxNewJobs`; followers at `beginner` produce beginner jobs. Scheduler — request without secret → 401; `{"job":"nope"}` → 400; `{"job":"ai-jobs"}` with fake claim returning nothing → 200 `{status:"skipped"}`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `deno task test && deno task check` → PASS.
- [ ] **Step 5: Commit** `feat(scheduler): bank planner, cron-driven job runner, cleanup`.
- [ ] **Step 6 (needs owner keys; owner approves each deploy):** Verify providers live: for each provider with a key, `GET <baseUrl>/models` and pick currently-free models (OpenRouter: ids ending `:free`; others: check the provider's free-tier docs page); update `providers.ts` ids, `family`, and real daily/minute limits; ensure ≥ 2 writer/reviewer families. Commit `chore(ai): verified free models and limits`.
- [ ] **Step 7:** Owner rotates the Supabase secret key. Set Function secrets (`supabase secrets set …`) and Vault secrets (`select vault.create_secret('<url>/functions/v1/scheduler','scheduler_url'); select vault.create_secret('<random>','cron_secret');`) — same `CRON_SECRET` value in both places.
- [ ] **Step 8:** Push migrations to prod (`supabase db push` — after confirming with owner; prod has v1 data), deploy `scheduler` (`supabase functions deploy scheduler`).
- [ ] **Step 9: Live check:** trigger once manually `curl -X POST <url>/functions/v1/scheduler -H "x-cron-secret: …" -d '{"job":"catalog-sync"}'` → 200; then `bank-plan`, then `ai-jobs` ×4. Expected in SQL editor: `select state, count(*) from ai_job group by 1` shows progress; `select provider, status, error_class, count(*) from ai_call_log group by 1,2,3` shows calls across ≥ 2 providers; within ~1 hour of cron running ≥ 1 `lesson` with `status='approved'`. Read one approved lesson end-to-end and sanity-check correctness by hand.
- [ ] **Step 10:** Force a failure (temporarily set one provider key to an invalid value) → owner receives exactly one Telegram alert classified `auth`; restore key. Commit nothing; record results in the PR description.
