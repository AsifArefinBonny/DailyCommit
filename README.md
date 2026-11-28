<p align="center">
  <picture>
    <source srcset="assets/brand/logo-horizontal-dark.svg" media="(prefers-color-scheme: dark)">
    <img src="assets/brand/logo-horizontal.svg" alt="DailyCommit" width="520">
  </picture>
</p>

**DailyCommit** is a free, Brilliant-style micro-learning bot that lives inside Telegram.
Every day it sends one short, interactive lesson (under 5 minutes) on your chosen topics —
QA and test automation, DevOps, Python/JS, AI, data, security, CS fundamentals and career skills —
plus an optional piece of hot news from your field. Finish one lesson to keep your streak;
take as many extra lessons as you like.

## How it works

- **Lessons that teach, not just quiz** — a short read with a real-world hook, then 2–4 tap-to-answer
  questions (multiple choice, true/false, order-the-steps, predict-the-output, diagrams), each
  with an instant "why".
- **Several free AI models work together** — one model writes a lesson, a *different* model
  answers every question blind and checks facts; only lessons that pass go live.
- **Self-healing AI layer** — models are discovered daily; if one is retired or hits its free
  limit, the next takes over automatically. Usage is paced to stay well inside every free tier.
- **Private by design** — no sign-up, no email or phone; only what the bot needs to deliver lessons.

## Stack

Supabase (Postgres, Edge Functions in Deno/TypeScript, pg_cron, Vault) · Telegram Bot API +
Mini App · free tiers of Groq, Google Gemini and OpenRouter · GitHub Actions for CI.

## Development

```bash
cd supabase/functions
deno task test     # unit tests
deno task check    # type-check
```

Database tests live in `supabase/tests/` (pgTAP). Design and plans are in `docs/superpowers/`.

## License

All rights reserved.
