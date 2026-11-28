# DailyCommit v2 — Design

Date: 2026-11-29 · Status: draft for owner approval

## 1. Intent

A free, Brilliant-style micro-learning bot that lives **inside Telegram**, so it adds no new
app to anyone's life. Every day a user gets **one hot news item** from their field and **one
short interactive lesson** (≤ 5 min) on their favourite topics, can take as many extra lessons
as they like, and builds a streak. The owner (a QA engineer) built it because Brilliant is
too expensive, will use it daily, and will promote it on LinkedIn — so strangers must be able
to join with zero setup and the system must run unattended on free tiers.

Success: people who find it on LinkedIn start it, finish lessons, come back on following
days, and the owner can see that happening (analytics) and fix problems from logs alone.

## 2. Goals, non-goals, anti-goals

**Goals**
- Self-serve onboarding for any Telegram user.
- Per user: favourite topics (view/add/remove), lessons per day (1–5), delivery time + timezone,
  hot news on/off. All editable at any time.
- 1 completed lesson per local day keeps the streak; unlimited extra lessons.
- Lessons feel like real learning: short read → interact → instant "why" → next.
- Rich interaction: inline-button cards in chat **plus** a Telegram Mini App with diagrams,
  drag-to-order, code-predict, step animations, progress screen.
- Fully automatic: question bank, news, delivery, reports run on schedules.
- Multiple free AI providers that write and cross-review each other.
- Deep observability: every AI call, quota use per provider, errors, user analytics.

**Non-goals (for this version)**
- WhatsApp / Messenger / Instagram / LinkedIn hosting (Meta's 24-hour messaging window and
  LinkedIn's lack of a bot API rule them out today). Architecture keeps a channel layer so a
  second channel can be added later.
- Payments, ads, leaderboards across all users, audio mode, mobile app store builds.

**Anti-goals (it fails even if it "works" when…)**
- Lessons contain wrong answers or invented links.
- The bot spams: more than the user's chosen messages, or sends at the wrong local time.
- A free-AI outage or quota exhaustion means users get nothing (the bank must cover it).
- One user can see another user's private data.
- The owner learns about breakage from users instead of from alerts.

## 3. Constraints

- $0 running cost: Supabase free tier, Telegram, GitHub Pages, free AI tiers.
- Free AI tiers are rate- and quota-limited and change without notice → every provider/model id
  lives in config, never hardcoded; no paid model ids.
- Supabase free projects pause after 7 days without activity (daily jobs keep it alive).
- Edge Functions have per-invocation time limits → long work is chunked into many small runs.
- All day/streak/schedule math uses the user's stored timezone, done in the database.
- Secrets only in Supabase Function secrets (and GitHub secrets for CI); never in the repo,
  logs or alerts. Keys are rotated before launch.

## 4. Approaches considered

1. **Chat only** — editable card messages + diagram images. Fastest, but interaction is
   limited to button taps; can't feel like Brilliant.
2. **Chat for the quick daily lesson + Telegram Mini App for rich lessons, progress and
   settings.** ← **chosen by owner.** Keeps the 30-second in-chat path; the Mini App gives
   real interactivity and proper settings forms without leaving Telegram.
3. **Mini App for everything** — most app-like, but every lesson costs an extra tap and loses
   the "answer right in chat" ease.

Backend (builder's call, stated to owner): **everything automatic runs in Supabase** —
`pg_cron` triggers Edge Functions. One TypeScript codebase. The Python GitHub Actions jobs are
retired, because Actions start 15–45 min late and can't hit per-user delivery times.
GitHub Actions remains only for CI (tests, secret scanning) and Pages deploys.

## 5. System overview

```
              ┌──────────── Telegram ────────────┐
   user ⇄ chat (bot)              Mini App (GitHub Pages, static)
              │                         │  (initData signed by Telegram)
              ▼                         ▼
   Edge Fn: telegram-webhook     Edge Fn: miniapp-api
              │                         │
              └────────► Supabase Postgres ◄────────┐
                                ▲                   │
          pg_cron ──► Edge Fn: scheduler (one entry, routes jobs):
                       • dispatch   every 5 min: send due lessons/news per user
                       • bank-fill  every 10 min: generate+review 1 lesson (70% budget)
                       • news-fetch every 3 h: pull RSS, pick+summarise per field
                       • owner-report daily 08:00 owner tz
                       • cleanup    daily: expire tokens, old logs
                                │
                       AI router ─► OpenRouter / Groq / Gemini / Cerebras … (free)
```

## 6. User experience

### 6.0 Privacy and "no sign-up" rule (owner requirement)
- There is no sign-up. Pressing **Start** in Telegram *is* the account. No email, phone,
  password, real name, username, photo or location is ever asked for or stored.
- Stored identity = Telegram numeric user id + chat id (needed to deliver) + Telegram first
  name (only for greetings; may be blank) + language code. Everything else is preferences
  and learning activity.
- Every onboarding step is skippable; skipping applies defaults (all fields → general tech
  mix, 1 lesson/day, 09:00, news on, timezone UTC until the Mini App first reports one).
- "Get to know you" questions (§6.6) are optional, tap-answer, about learning only
  (role, level, goals) — never personal identifiers.
- `/help` and Settings show a one-paragraph privacy note; Settings has **Delete my data**
  (hard-deletes the user and all their rows).

### 6.1 Onboarding (`/start`)
Three tap-only steps in one edited message, ≤ 30 s:
1. Pick fields (multi-select chips: QA/Testing, Automation, DevOps, Python, JS, AI/ML, Data,
   CS fundamentals, Security, … from the topic catalog) → **Done**.
2. Daily time: buttons (Morning 08:00 · Lunch 13:00 · Evening 20:00 · Custom ▸ opens Mini App).
   Timezone: ask Telegram for nothing; default from the Mini App (browser tz) or a
   "Share timezone" button that opens the Mini App once; fallback buttons for common zones.
3. Hot news? Yes / No. Lessons per day: 1 (default) / 2 / 3.
Then immediately: "Want your first lesson now?" → starts lesson 1. No waiting for tomorrow.

### 6.2 Daily delivery
At the user's local time: one message with today's **🔥 news** (if on) and a **lesson card**
`[▶ Start in chat] [✨ Interactive]`. If `lessons_per_day > 1`, the extra lessons are offered
at the end of each completed one ("Next lesson ready — go?"), not pushed as separate spam.
One gentle nudge 4 h later only if today's lesson isn't done and the streak is at risk;
`[⏰ Remind me in 2h]` snooze available. Max 2 bot-initiated messages/day/user.

### 6.3 Lesson format (≤ 5 min)
A lesson = title + 3–5 **steps**. Each step is one of the fixed widget types:

| Widget | In chat | In Mini App |
|---|---|---|
| `read` (≤ 60 words, optional diagram) | text (+ diagram image) | text + live diagram |
| `mcq` (2–4 options) | buttons | tappable cards |
| `true_false` | 2 buttons | toggle |
| `order_steps` | numbered options, tap in order | drag to reorder |
| `fill_blank` (choice-based) | option buttons | inline chip picker |
| `code_predict` | code block + option buttons | highlighted code + options |
| `diagram_label` | — (falls back to mcq) | tap the right box |

Rule: every interactive step must be answerable by taps (no free typing in v2) so grading is
deterministic and costs no AI. Each step stores the correct answer + a one-line "why".

Chat flow uses **one message edited in place**: progress dots `●●○○○`, step content,
buttons → on tap the same message shows ✅/❌ + why + `[Next ▶]`. Extras on each answer:
`[💡 Explain simpler] [🛠 Real-world use]` (on-demand AI, from the 30% budget, cached per step).
Finish card: XP, streak 🔥, accuracy, `[Another lesson] [📊 Progress] [📤 Share]`,
`[🚩 Report a problem]`.

Diagrams: AI writes **Mermaid** source. Chat: render to PNG via a public renderer (kroki.io or
mermaid.ink); cache the image's Telegram `file_id` on the step so each diagram is uploaded once.
Mini App: render Mermaid client-side.

### 6.4 Mini App screens
- **Lesson player** — the interactive version of any lesson (same data as chat).
- **Progress** — streak, calendar heatmap, accuracy by topic, lessons done, badges.
- **History** (owner requirement) — every completed lesson, newest first, filterable by
  topic; shows date, score, XP. Tap → read-only replay showing each step, the user's answer,
  the correct answer and the "why"; `[Redo]` replays it for practice (no extra streak credit,
  XP halved). Tapping a heatmap day lists that day's lessons. Chat: `/history` lists the last
  10 with `[Open]` buttons into the Mini App.
- **Settings** — topics (catalog + "add your own"), lessons/day, time + timezone, news on/off,
  reminder nudge on/off, delete my data.
- **Share card** — generates an image (streak, topics, accuracy, "Learning with DailyCommit")
  for LinkedIn; also an optional public profile link (off by default).

### 6.5 Commands (chat)
`/start` onboarding · `/learn` next lesson now · `/learn <topic>` custom topic ·
`/news` today's news · `/progress` · `/history` · `/settings` (opens Mini App) · `/help` ·
`/stop` pause all.

### 6.6 Getting to know the user
At most one optional question per day, shown on the finish card (not as its own message):
e.g. "What's your role?", "Beginner/intermediate/advanced in X?", "What are you working on
this week?" Tap answers where possible. Stored in `user_profile_fact`; used to weight topics
and choose difficulty. Free-text answers are summarised by AI into tags (30% budget).

## 7. Content system

### 7.1 Topic catalog
`topic` table seeded from `config/topics.yaml` (fields → topics → subtopics/concepts).
Users' custom topics are inserted as `topic(source='user', status='pending')`; once a lesson
on it passes review it becomes available to everyone who picks it.
**Trending:** weekly, the news pipeline's top keywords per field propose new subtopics
(AI-classified into the catalog) so the bank follows what's current.

### 7.2 Question bank
- A **lesson** is generated once and shared by all users. Users are served the next unseen,
  `status='approved'` lesson in their topics, weighted by topic preference, their weak areas
  (accuracy < 60%), and spaced-repetition due items (concepts they got wrong come back in a
  later lesson as a review step).
- Bank target: keep ≥ 14 approved, unseen-by-anyone-active lessons per active topic;
  bank-fill picks the topic with the largest deficit (weighted by number of users).

### 7.3 Writer / reviewer pipeline
1. Writer (provider A) returns lesson JSON in the widget schema.
2. Schema validation (zod). Fail → one stricter retry → else discard and log `invalid_output`.
3. Reviewer (provider B ≠ A, ideally a different model family) receives the lesson and must
   answer each step **without** seeing the key, then rate factual accuracy, clarity, and
   length. Pass = reviewer's answers match the key on every step **and** no "factual error"
   flags. Disagreement → writer gets the reviewer notes for one revision → re-review → else
   reject.
4. Approved lessons get `status='approved'`, `writer`, `reviewer`, scores.
5. User 🚩 reports: 2 reports (or 1 from owner) → lesson auto-hidden and listed in the owner
   report.
Roles rotate across providers so each writes and reviews others.

### 7.4 Hot news
- `news_source` table of RSS/Atom feeds per field (seed list in config; e.g. Ministry of
  Testing, InfoQ, dev.to tags, Hacker News front page, Google News keyword feeds).
- Every 3 h fetch new items (dedupe by URL); once per day per field the AI picks the single
  most important story and writes a ≤ 3-line summary + "why it matters for a <field> person".
- The link is always the feed's real item URL. AI output never supplies URLs.
- No AI available → send the top item by source ranking with its feed title only.

### 7.5 AI router and budget
- Providers and models in `config/ai.yaml`: provider, base URL, model id, daily request
  limit, per-minute limit, role eligibility (writer/reviewer/helper). All OpenAI-compatible
  chat endpoints where possible.
- Starting set: OpenRouter (`:free` models), Groq, Google Gemini (AI Studio free tier),
  Cerebras. Builder verifies current free-tier terms at implementation time; any provider
  without a free tier is dropped.
- Daily budget per provider = configured limit × 0.9 safety margin, split **70% bank /
  30% on-demand** (custom topics, explain-simpler, profile summaries, news). Unused on-demand
  budget is released to bank-fill after 18:00 UTC.
- Classification of failures: `rate_limited`, `quota_exhausted`, `model_unavailable`,
  `invalid_output`, `auth`, `network`, `timeout`. On failure: backoff, then next provider/model
  in the chain. A provider with `auth` or 3 consecutive failures is disabled for the day and
  the owner is alerted once.
- On-demand requests when budget is gone: serve the closest approved bank lesson and tell the
  user "custom topic queued — ready tomorrow"; enqueue it as a priority bank job.

## 8. Data model (changes)

New/changed tables (existing ones kept where they fit; unused legacy columns can stay):

- `app_user` + `lessons_per_day int`, `delivery_time time`, `news_enabled bool`,
  `nudge_enabled bool`, `paused bool`, `onboarded_at`, `language_code`, `last_seen_at`,
  `public_profile bool default false`, `public_slug text unique`.
- `user_topic(user_id, topic_id, weight, added_at)`.
- `topic` + `parent_id`, `source ('config'|'user'|'trend')`, `status`.
- `lesson` → bank lesson: drop `lesson_date` requirement; add `status`, `writer_provider`,
  `writer_model`, `reviewer_provider`, `reviewer_model`, `review_score`, `report_count`,
  `version`.
- `lesson_step(id, lesson_id, idx, widget, content jsonb, answer jsonb, why text,
  concept_tag, diagram_mermaid, diagram_file_id)`. (Replaces `question`.)
- `user_lesson(user_id, lesson_id, started_at, completed_at, correct, total, xp, channel
  ('chat'|'miniapp'))` and `step_attempt(user_id, step_id, answer, is_correct, ms, at)`.
- `daily_activity` kept (streak/heatmap); `review_item` kept (SRS by concept).
- `news_source`, `news_item(url unique, field, title, published_at)`,
  `daily_news(field, date, news_item_id, summary)`, `user_news_delivery`.
- `delivery(user_id, local_date, kind, sent_at, telegram_message_id, status)` — guarantees
  at-most-once sends per user/day/kind.
- `user_profile_fact(user_id, key, value, source, at)`.
- `ai_call_log(id, at, provider, model, purpose ('bank_write'|'bank_review'|'on_demand'|
  'news'|...), budget_bucket, latency_ms, prompt_tokens, completion_tokens, status,
  error_class, error_message, lesson_id)`.
- `ai_budget_day(provider, date, bucket, limit, used)`.
- `job_run(id, job, started_at, finished_at, status, detail jsonb)`.
- `event(id, at, user_id, name, props jsonb)` — product analytics: `start`, `onboarded`,
  `lesson_started`, `lesson_completed`, `extra_lesson`, `news_opened`, `miniapp_opened`,
  `settings_changed`, `share_clicked`, `report`, `paused`, `blocked_bot`.
- `content_report(user_id, lesson_id, step_id, reason, at)`.

**Security:** remove the current anon read policies on `app_user`, `daily_activity`, etc.
Nothing private is readable with the anon key. All Mini App reads/writes go through
`miniapp-api`, which verifies Telegram `initData` (HMAC with the bot token, max age 24 h)
and scopes every query to that user. Public profile page reads only a view filtered by
`public_profile = true`.

## 9. Observability and analytics (for the owner)

- **Owner daily report** (Telegram, owner's chat): new users, DAU/WAU, lessons completed,
  % of active users who kept streak, retention D1/D7, top topics, news open rate; AI usage per
  provider (calls, success %, tokens, budget used vs limit, top error classes); bank health
  (approved lessons per topic, deficits, rejection rate by writer/reviewer); job failures;
  content reports.
- **Instant alerts** (rate-limited, deduped per hour): a job failing twice in a row, a provider
  disabled, bank below 3 lessons for any active topic, Telegram 401/429 storms, Supabase errors,
  dispatch lag > 15 min. Format: service · status · human reason · action taken · context.
  Never include secrets.
- **Admin page** (Mini App screens, enforced server-side to `OWNER_TELEGRAM_ID` only):
  - Overview: charts of the above over 30 days.
  - **Users** (owner requirement — see everything stored about every user): searchable,
    sortable list (first name, Telegram id, joined, last seen, timezone, streak, lessons
    done, accuracy, topics, status active/paused/blocked). Drill-down per user: all settings,
    topics, profile answers, full lesson history with every answer, deliveries sent, events
    timeline, reports filed. Actions: pause/unpause, reset streak, delete user.
  - AI: recent `ai_call_log` and per-provider budget, with filters.
  - Jobs: `job_run` history.
  - Content: bank per topic, rejected lessons with reviewer notes, report queue with
    approve/hide.
  Since the bot stores no real personal data (§6.0), "all information" is exactly that list.
- Logs are tables, so everything is queryable in the Supabase SQL editor; console logs are
  structured JSON with `job`, `provider`, `user_id` (never message content or secrets).
- Retention: `ai_call_log`/`event` 90 days, `callback_action` 2 days.

## 10. Reliability rules

- Every external call (AI, Telegram, RSS, renderer, DB) goes through a wrapper that
  classifies errors, logs, and alerts per §9.
- Dispatch is idempotent via `delivery` unique keys; a crashed run is safe to re-run.
- Telegram 403 (user blocked bot) → mark `paused`, log `blocked_bot`, stop sending.
- Respect Telegram limits (~30 msgs/s global, 1 msg/s per chat); dispatch batches accordingly.
- If the bank has no unseen lesson for a user, serve a review lesson (from SRS-due concepts)
  or the least-recently-seen lesson; never send nothing silently.
- Mini App works if opened from any lesson message even when the chat flow is mid-lesson
  (progress shared via `user_lesson`).

## 11. What gets reused vs retired

Reuse: Supabase project, `telegram-webhook` function (refactored), schema tables listed above,
`config/topics.yaml`, SM-2 logic, `callback_action` token pattern, test setup.
Retire: Python `bot/` jobs and `daily.yml`/`weekly.yml`/`notify-users.yml` workflows, the old
`docs/` dashboard (replaced by Mini App; Pages now serves the Mini App), root-level v1 notes
and one-off scripts (removed).

## 12. Rollout

1. Rotate keys; tighten RLS; repo cleanup.
2. Content engine (AI router, writer/reviewer, bank-fill, logs) — let it fill the bank for a few
   days before launch.
3. Chat lesson flow + onboarding + settings + dispatch + streak.
4. Mini App (lesson player, settings, progress) + diagrams.
5. News pipeline.
6. Owner report, alerts, admin page.
7. Share card + public profile → LinkedIn launch.

## 13. Accounts and keys the owner must create

| Service | Why | Secret(s) |
|---|---|---|
| Telegram @BotFather (existing bot) | the bot; also set Mini App URL via `/newapp` or menu button | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (any random string) |
| Supabase (existing project) | DB, Edge Functions, pg_cron | **rotate** secret key → `SUPABASE_SECRET_KEY`; `SUPABASE_URL` |
| OpenRouter | free models | `OPENROUTER_API_KEY` |
| Groq | free fast models | `GROQ_API_KEY` |
| Google AI Studio | Gemini free tier | `GEMINI_API_KEY` |
| Cerebras (optional) | extra free capacity | `CEREBRAS_API_KEY` |
| GitHub (existing repo) | Pages hosting for Mini App, CI | none new |
| Your Telegram user id | owner reports/admin | `OWNER_TELEGRAM_ID` |

No accounts needed for RSS feeds or the diagram renderer.

## 14. Left to the builder

Exact prompts; XP/level formula; badge list; Mini App styling (follow Telegram theme
variables so it matches light/dark); chart library; precise bank-fill cadence within the
budget; RSS seed list; how many concepts per lesson; test strategy.

## 15. Decisions settled after builder review

Marked *(builder call)* where the owner did not decide; owner may override.

1. **Custom-topic lessons are always reviewed** *(builder call)*. `/learn <topic>` enqueues a
   priority `ai_job`; the user immediately gets a bank lesson from the nearest topic plus
   "Your custom lesson on X is being prepared — I'll send it in a few minutes." The scheduler
   processes the job queue every minute (write → review → maybe revise → re-review, one
   provider call per invocation, state in `ai_job`). Approved custom lessons join the shared
   bank. Rejected after revision → user is told, topic marked `needs_attention` in the owner
   report. No unreviewed lesson is ever shown.
2. **Bank lessons are fixed; reviews are separate** *(builder call)*. `user_lesson` always
   points at one immutable `lesson` (edits create a new `version` row). Spaced-repetition
   reviews are a separate 1–2 step **"Quick recall"** card shown before the day's lesson when
   concepts are due, drawn from steps the user has already seen; answers go to `step_attempt`
   with `user_lesson_id = null` and update `review_item`. They count for XP, not for the streak.
3. **Difficulty is a lesson property** *(builder call)*. `lesson.level` ∈ beginner /
   intermediate / advanced. Bank target is per topic (≥ 14 unseen approved), with the level mix
   proportional to the levels of users following that topic (default all intermediate). User
   level per topic starts from the profile answer (or intermediate), moves up after 3 lessons
   ≥ 80% and down after 2 lessons < 50%.
4. **Catalog levels** *(builder call)*. Fields (~10) → topics (~30–40) → concepts. Onboarding
   picks fields (selects all their topics); Settings lets users refine to individual topics.
   Bank targets and `user_topic` are at the **topic** level; concepts are only prompt hints and
   SRS tags.
5. **Clean cutover** *(builder call)*. Existing `app_user` rows keep id, Telegram ids,
   timezone, XP, streaks and `daily_activity`. Old `question`, `attempt`, `completed_lesson`,
   `review_item` rows are renamed into an `legacy_` schema and not migrated. Existing users get
   a "DailyCommit got an upgrade" message that starts the new onboarding with their timezone
   prefilled.
6. **Language**: English only for v2 (owner decision, 2026-11-29). `language_code` is analytics only.
7. **Message limits** *(builder call)*. Bot-initiated messages per user per local day: at most
   one scheduled delivery (news + first lesson together) and one streak nudge. Snooze reminders
   are user-requested and don't count. Extra lessons from `lessons_per_day` are offered inside
   the finish card, never sent as new messages. `lessons_per_day` range is **1–5** (onboarding
   quick-picks 1/2/3; Settings allows up to 5).

## 16. Additions requested by owner during build (2026-11-29)

1. **Self-healing AI models.** A daily `model-discovery` job asks every provider for its current
   model list. Config models that disappear are marked retired; usable free chat models are stored
   in `ai_model` as fallbacks. The router tries: config models → discovered models, per provider,
   skipping retired models and models paused for the day. Retired model (404) → that model only;
   per-model daily cap (Groq, Gemini) → that model paused until 00:00 UTC; account-wide cap
   (OpenRouter free tier) or bad key → provider paused. Owner gets one alert per event.
2. **Content quality is the main asset.** Writer prompts carry an explicit quality bar (real-world
   hook, one takeaway, concrete example, misconception-based distractors, level guide); reviewers
   use a strict checklist (accuracy, outdated facts, ambiguity, weak distractors). News (Plan 4)
   gets the same treatment: pick + summarise by one provider, fact-check against the source text
   by another.
3. **Daily reminders.** Users get a reminder notification if today's lesson isn't done (respecting
   §15.7 limits and the user's `nudge_enabled`). (Plan 2)
4. **Motivating copy.** Warm, varied messages for welcome, daily greeting, correct answers, lesson
   complete, streak milestones, comeback after a break, and goodbye/pause. Short, never cheesy,
   rotated so they don't repeat. (Plan 2)

## 17. Owner decisions, 2026-11-29 (later)

1. **Isolation & hardening (must hold before launch).** Every Mini App request carries Telegram
   `initData`; `miniapp-api` verifies its HMAC with the bot token (≤ 24 h old) and derives the
   user from it — client-sent ids are ignored. Every query is scoped to that user. Admin endpoints
   check `OWNER_TELEGRAM_ID` server-side. Button callbacks use one-time tokens bound to the user
   (`callback_action.user_id` must equal the tapping user). Input length limits and per-user rate
   limits on all commands. An "attack" test suite covers: reading another user's history/settings
   by id, forged/expired initData, replayed or foreign callback tokens, oversized input, admin
   endpoints as non-owner. A security review runs before launch.
2. **Leaderboard — honest social proof.** No fake humans. Weekly league showing real users
   (display name or chosen nickname, opt-out supported) plus **clearly labelled AI rivals** ("🤖 Ada
   (AI) · QA track"). AI rivals are personas from different engineering fields whose weekly XP is
   simulated to stay near the median of real users so there is always someone to beat; they are
   always marked as AI in every view. Until there are ≥ 20 real active users, the board shows AI
   rivals + real users + honest platform totals ("lessons completed this week"). Friends leagues via
   invite link.
3. **Never repeat a lesson.** A user is only served lessons they have never completed, from their
   chosen topics and level; tests enforce it. Before approval, a new lesson is compared to existing
   lessons of the same topic using a free embedding model (Cloudflare `bge`), and near-duplicates are
   rejected and rewritten on a different concept. Within a topic, the next lesson targets the
   concept the user has seen least. Exception: wrongly answered items return once or twice as a
   clearly labelled "Quick recall" card.
4. **Results-driven quality loop.** History shows each past lesson with the user's answer, the
   correct answer and explanations. If a question's miss rate is abnormal (e.g. > 70% with ≥ 10
   answers) or it is reported, the lesson is re-reviewed by a different AI and fixed or hidden.
5. **Explain wrong answers.** Every choice-type option carries its own `option_whys` text; picking a
   wrong option shows why that option is wrong, then why the right one is right. `spot_bug` steps
   carry `line_whys` for tempting lines. Stored server-side (`lesson_step.option_whys`), revealed only
   after answering. "Explain differently" asks an AI on demand (on-demand budget, cached per step).
6. **Answer formats.** Chat: multiple choice, true/false, fill-the-blank, predict-the-output,
   **spot the bug (tap the line number)**, order-the-steps (tap in sequence). Mini App adds drag to
   reorder, drag-into-buckets (categorise), match pairs, slider/estimate a number, tap a region on a
   diagram, and step-through animations. Writers are told to mix formats per lesson.

## 18. In-app feedback (owner request, 2026-11-29)

- **Bot:** `/feedback` command, a "💬 Feedback" button in the main menu and on every lesson finish
  card. Flow: choose type (🐞 Bug / 💡 Idea / ❤️ Praise) → type a message → optional screenshot →
  "Thanks!" confirmation. A bug raised from a lesson auto-attaches `lesson_id` / `step_id`.
- **Data:** `feedback(id, user_id, type, message ≤ 2000 chars, photo_file_id, lesson_id, step_id,
  status new|in_progress|done|wont_fix, owner_reply, replied_at, created_at)`; RLS private; per-user
  rate limit (e.g. 5/day) to prevent spam.
- **Owner:** instant Telegram notice per new item (deduped bursts); admin panel "Feedback" inbox with
  filters (type, status), lesson link, status changes, and **Reply** which sends the owner's text to
  the user through the bot and stores it. Daily report includes counts of new feedback.
- Built in Plan 2 (bot flow + table + owner notice) and Plan 5 (admin inbox + reply).

## 19. Admin "Issues" page and AI test users (owner request, 2026-11-29)

- **Issues page (admin):** one list merging `app_error` (crashes users hit, with redacted stack),
  failed/errored `job_run`, `ai_call_log` errors grouped by provider/model/class, `alert_log`, and
  feedback of type bug. Filters: source, open/resolved, last 24h/7d. Each row has **"Copy for Claude"**
  (a redacted, self-contained text block: what happened, when, where, context) and **Resolve**.
- **AI rivals / AI test users:** personas from different engineering fields that (a) appear on the
  leaderboard **always labelled 🤖 AI**, with realistic imperfect results (wrong answers, off days,
  occasional streak breaks), and (b) periodically take real lessons through the same pipeline and
  file feedback (bugs, confusing questions, improvement ideas) stored with `feedback.source =
  'ai_tester'` and shown tagged in the admin inbox — never mixed with real user feedback or
  presented as human.
