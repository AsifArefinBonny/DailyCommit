# CLAUDE.md — project instructions

This is **DailyCommit**, a daily learning Telegram bot. **Read `SPEC.md` for the full spec
and feature list, and `supabase/schema.sql` for the data model.** This file tells you how
to build it.

## What we're building
A Telegram bot that sends one read-first micro-lesson per day (a passage to read, then
questions grounded in it), tracks a streak, and compounds learning via spaced repetition.
Everything runs on free tiers. See SPEC.md §3 for the complete feature list.

## Stack (v2 — see docs/superpowers/specs/2026-11-29-dailycommit-v2-design.md)
- **Supabase Edge Functions (Deno/TypeScript)** — everything: `telegram-webhook` (chat),
  `scheduler` (called by pg_cron: bank-fill, AI job queue, dispatch, news, reports, cleanup),
  `miniapp-api` (Telegram Mini App backend). Shared code in `supabase/functions/_shared/`.
- **Supabase Postgres + pg_cron + Vault** — all data, schedules, cron secrets.
- **Free AI providers** — OpenRouter (`:free` models only), Groq, Google Gemini (no-billing
  project). Configured only in `_shared/config/providers.ts`. Writer and reviewer must be
  different providers.
- **GitHub Pages** — Telegram Mini App (static). **GitHub Actions** — CI only (deno test, gitleaks).
- The v1 Python `bot/` and old workflows were retired.

## Env / secret names
`SUPABASE_URL` (auto-injected), `DB_SECRET_KEY` (Supabase reserves the SUPABASE_ prefix), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`,
`OWNER_TELEGRAM_ID`, `CRON_SECRET`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`.

## Free-tier guardrails (never incur charges)
- Gemini key must come from a Google Cloud project with **billing disabled** (AI Studio shows "Free tier").
- Groq and Cloudflare accounts stay on their free plans with **no payment method**.
- OpenRouter: no payment method, key credit cap $1, only `:free` models (discovery enforces price 0).
- The router stays under 90% of each daily limit and 80% of each per-minute limit, and backs off on 429s.

## Dev commands
- Deno lives in `~/.deno/bin` (official release; Homebrew can't build on macOS 13).
- `cd supabase/functions && deno task test` / `deno task check`
- `supabase start && supabase test db` (pgTAP tests in `supabase/tests/`)

## Build order (ship v1 first — see SPEC.md §6)
1. **v1:** daily read-first lesson + grounded quiz + streak + `/stats`, with the full
   error/alert layer from SPEC.md §4. Get this working end-to-end before anything else.
2. **v2:** spaced repetition, web dashboard, snooze reminders.
3. **v3:** predict-first, confidence tap, misconception distractors, journal resurfacing,
   weak-area days, audio mode, `/export_summary`, tutor toggles, spot-the-bug copy/diff.

## Conventions (important)
- **All time/day/streak math happens in the DB using the user's stored `timezone`**, never
  from when an Action happens to run (Actions drift 15–45 min).
- **Wrap every external call** (OpenRouter, Telegram, Supabase) so any failure calls the
  `notify_admin(service, status, reason, context)` helper and pings Telegram with the
  human-readable reason. Never fail silently. See SPEC.md §4 for the taxonomy.
- **Validate all LLM JSON with Pydantic** before writing to Supabase.
- **Free OpenRouter models only** (`:free` suffix); model ids come from `config/topics.yaml`,
  with a fallback chain. Never hardcode a paid model.
- **Never invent URLs** in lesson content. If a "go deeper" link is included, use only
  canonical doc roots (e.g. official docs), never a guessed deep link.
- **Secrets** live in GitHub Actions secrets and Supabase Function secrets. Never commit
  them; never print them in logs or alerts.

## Setup runbook (the human does these once; you can't create accounts)
1. Create the Telegram bot via **@BotFather** → `TELEGRAM_BOT_TOKEN`.
2. Create an **OpenRouter** account → `OPENROUTER_API_KEY`.
3. Create a **Supabase** project → `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.
4. Run `supabase/schema.sql` in the Supabase SQL editor.
5. Enable the `pg_cron` and `pg_net` extensions, then run `supabase/pg_cron.sql`.
6. Deploy the Edge Function; set `TELEGRAM_WEBHOOK_SECRET` + the Supabase secrets on it.
7. Register the webhook: `setWebhook` with `url=<edge fn url>&secret_token=<TELEGRAM_WEBHOOK_SECRET>`,
   and verify the `X-Telegram-Bot-Api-Secret-Token` header inside the function.
8. Add all secrets as **GitHub Actions secrets**.
9. Enable **GitHub Pages** serving `/dashboard`.
10. Insert your `app_user` row (`telegram_user_id`, `timezone`, e.g. `Asia/Dhaka`).

## Definition of done for v1
You receive a lesson each morning, can read it and answer inline, your streak and `/stats`
update correctly, and any failure of OpenRouter / Telegram / Supabase produces a clear
Telegram alert stating the service and reason.
