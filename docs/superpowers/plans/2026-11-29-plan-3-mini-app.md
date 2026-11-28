# Plan 3 — Telegram Mini App Implementation Plan

> REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** A Mini App inside Telegram with a rich lesson player, progress (heatmap, accuracy, topics),
history with full review of past answers, settings, and a weekly leaderboard with clearly labelled
AI rivals — served free from GitHub Pages, backed by a `miniapp-api` Edge Function that trusts only
Telegram-signed `initData`.

**Spec:** design §6.4, §8 (security), §17.1–17.2, §19.

## Global Constraints
- Every API call carries `X-Telegram-Init-Data`; the server verifies the HMAC
  (secret = HMAC_SHA256("WebAppData", bot_token)), rejects `auth_date` older than 24 h, and takes the
  user id only from the signed `user` field. Client-sent user ids are never trusted.
- CORS allows only `https://asifarefinbonny.github.io`.
- Answers are graded on the server; lesson content sent to the client never contains answers,
  `why` or `option_whys` until that step is answered.
- A user can review only their own completed lessons.
- AI rivals are always labelled "🤖 … (AI)" in API output and UI.
- Static site: no build step; scripts only from cdn.jsdelivr.net / telegram.org with pinned versions.

## Review Focus
1. Forged / expired / missing initData → 401, no data.
2. `review` of another user's `user_lesson` id → 404.
3. `answer` for a step already answered → returns the stored result, no second attempt row.
4. Settings patch with unknown fields or out-of-range values → rejected, nothing written.
5. Leaderboard never shows paused/opted-out users or more than first name/nickname.

## Tasks
1. `_shared/webapp_auth.ts` — `verifyInitData(raw, botToken, now)`; tests with real HMACs.
2. `_shared/miniapp/*` + `miniapp-api` function — ops: me, progress, history, review, next, answer,
   finish, settings, topics, leaderboard; tests per op incl. isolation.
3. Leaderboard + rivals: tables `ai_rival`, `rival_activity`; scheduler job `rivals` (daily
   simulated, imperfect activity); seed 8 personas; tests.
4. Frontend `docs/app/` (index.html, app.js, styles.css): Home, Lesson player (drag-to-reorder,
   tap-the-line code, Mermaid diagrams, per-option explanations), Progress (heatmap), History +
   Review, Settings, Leaderboard; Telegram theme colours; landing page at `docs/index.html`.
5. Bot integration: chat menu button opens the Mini App; "✨ Open in app" on lesson cards; bot-setup.
6. Deploy + live check.
