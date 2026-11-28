# Plan 2 — Chat Experience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]`.

**Goal:** A Telegram user can press Start, onboard in three taps (all skippable), take interactive
lessons in chat (one message edited in place), see why wrong answers are wrong, keep a streak,
receive a daily lesson at their local time plus at most one reminder, change settings, request a
custom topic, and send feedback — with strict per-user isolation.

**Architecture:** `telegram-webhook` Edge Function (rewritten) verifies Telegram's secret header and
routes updates to small handlers in `_shared/bot/`. Handlers take a `Bot` dependency (Telegram calls)
and `Db`, so they're unit-tested with fakes. Streak/day math runs in SQL using the user's timezone.
Scheduled delivery and reminders are new `scheduler` jobs.

**Tech:** Deno/TypeScript, Supabase, Telegram Bot API (HTML parse mode, inline keyboards, editMessageText).

**Spec:** `docs/superpowers/specs/2026-11-29-dailycommit-v2-design.md` §6, §15, §17, §18.

## Global Constraints
- Store only Telegram user id, chat id, first name, language code, preferences, activity (§6.0).
- Only private chats are served; updates from groups/channels are ignored.
- Webhook rejects requests without the correct `X-Telegram-Bot-Api-Secret-Token` (401).
- Every callback token is bound to a user; a token used by another user does nothing.
- Bot-initiated messages per user per local day: ≤ 1 scheduled delivery + ≤ 1 reminder (§15.7).
- `lessons_per_day` 1–5; extra lessons are offered on the finish card, never pushed.
- Streak: first completed lesson of a local day (user timezone) credits the day; a missed day uses a
  streak freeze if available; redo lessons give half XP and no streak credit.
- XP: 10 per correct answer, +20 perfect-lesson bonus.
- English only; HTML-escape every dynamic string.
- Per-user rate limit: 30 updates/minute; feedback 5/day; custom topics 3/day.

## Review Focus
1. Another user's callback token / lesson id → nothing happens, no data leak.
2. Double taps on the same answer button → graded once.
3. User in UTC+6 finishing at 23:50 local and 00:10 local → two separate days.
4. A user with no topics chosen → defaults applied, still gets lessons.
5. Bank has no unseen lesson for the user → queue a job, send an honest "preparing" message, never repeat silently.

## Tasks
1. **DB:** `delivery(user_id, local_date, kind, sent_at, message_id, unique(user_id, local_date, kind))`,
   `feedback` (§18), `user_lesson.current_idx int`, `user_lesson.message_id bigint`, `bot_state(user_id pk, kind, payload, expires_at)` for awaiting text;
   SQL `complete_user_lesson(p_user_lesson uuid, p_correct int, p_total int)` → returns xp, streak, is_first_today;
   SQL `users_due_for_delivery(p_now timestamptz)` and `users_due_for_nudge(p_now)`.
   pgTAP tests incl. timezone day boundary and freeze use.
2. **Telegram client + callback tokens:** `tg(method, payload)`, `send`, `edit`, `answerCallback`, `sendPhoto`;
   `newToken(db, userId, action, payload)`, `takeToken(db, token, userId)` (owner check, expiry, single-use flag).
3. **Users, onboarding, settings:** `ensureUser(db, from, chatId)`, onboarding cards (fields multi-select → time → lessons/day & news), `/settings` cards, `/stop` `/resume`, timezone pick list.
4. **Lesson serving:** `pickLesson(db, userId)` — never-completed approved lessons in user topics & levels, least-seen concept first; none → enqueue bank job for that topic and report `preparing`; quick-recall items from `review_item` due today.
5. **Rendering:** per-widget chat cards (progress dots, title, read text, prompt, keyboards; spot_bug line buttons; order_steps tap-sequence; code in `<pre>`); feedback text with option_whys; Mermaid → PNG via kroki.io (cache `diagram_file_id`).
6. **Session engine:** start/continue lesson, answer handling (once per step), `step_attempt`, `review_item` SM-2 update, finish card (XP, streak, accuracy, next/feedback buttons), redo.
7. **Copy:** rotating motivational lines for welcome, greeting, correct, wrong (kind), finish, streak milestones (3, 7, 14, 30, 50, 100), comeback, pause/goodbye.
8. **Commands & feedback:** `/start /learn [topic] /settings /progress /history /feedback /help /stop /resume`; feedback flow + owner notice; custom topic → pending topic + priority job.
9. **Webhook:** secret check, private-only, rate limit, router; register webhook, commands menu, description; deploy.
10. **Scheduler:** `dispatch` (every 5 min: due users → daily card), `nudge` (hourly: streak-at-risk reminder), daily-report adds feedback/users counts; cron.
11. **Live E2E:** simulate updates against the deployed webhook for the owner's account; owner tries it in Telegram.
