import { assert, assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { createLimiter, handleUpdate as realHandle, type Deps, type Update } from "../_shared/bot/router.ts";

// fresh limiter per call site so test volume never trips the rate limit
const handleUpdate = (d: Deps, u: Update) => realHandle({ limiter: { hit: () => false }, ...d }, u);
import { parseCb } from "../_shared/bot/tokens.ts";
import { asDb, FakeDb } from "./fakes.ts";
import { FakeBot } from "./fake_bot.ts";

Deno.env.set("OWNER_TELEGRAM_ID", "6676414504");

const ME = { id: 5001, first_name: "Asif", language_code: "en" };
const OTHER = { id: 5002, first_name: "Eve" };

function world() {
  const db = new FakeDb({
    topic: [
      { id: "t-api", slug: "api-testing", name: "API Testing", field: "qa", status: "active", weight: 1, concepts: [] },
      { id: "t-py", slug: "python-basics", name: "Python Fundamentals", field: "python", status: "active", weight: 1, concepts: [] },
    ],
    lesson: [
      { id: "L1", topic_id: "t-api", title: "Idempotency", level: "intermediate", status: "approved", estimated_seconds: 180, created_at: "2026-11-28T01:00:00Z" },
      { id: "L2", topic_id: "t-api", title: "Status codes", level: "intermediate", status: "approved", estimated_seconds: 120, created_at: "2026-11-28T02:00:00Z" },
    ],
    lesson_step: [
      { id: "s1", lesson_id: "L1", idx: 0, widget: "read", content: { text: "POST is not idempotent." }, answer: null, why: null },
      { id: "s2", lesson_id: "L1", idx: 1, widget: "mcq", content: { prompt: "Retrying POST can…", options: ["Duplicate an order", "Do nothing"] }, answer: 0, why: "POST repeats side effects.", option_whys: ["", "A retried POST runs again."], concept_tag: "api-testing:idempotency" },
      { id: "s3", lesson_id: "L1", idx: 2, widget: "true_false", content: { prompt: "PUT twice = PUT once." }, answer: true, why: "PUT replaces the resource.", option_whys: null, concept_tag: "api-testing:put" },
      { id: "s4", lesson_id: "L2", idx: 0, widget: "read", content: { text: "4xx means client error." }, answer: null, why: null },
      { id: "s5", lesson_id: "L2", idx: 1, widget: "spot_bug", content: { prompt: "Tap the buggy line", code: "a = 1\nif a = 1:\n  print(a)", language: "python" }, answer: 2, why: "Use == to compare.", option_whys: { "1": "Assignment here is fine." }, concept_tag: "python:compare" },
      { id: "s6", lesson_id: "L2", idx: 2, widget: "order_steps", content: { prompt: "Order the lifecycle", items: ["Request", "Process", "Respond"] }, answer: ["Request", "Process", "Respond"], why: "Request comes first.", option_whys: null, concept_tag: "api-testing:lifecycle" },
    ],
  });
  db.rpcHandlers.complete_user_lesson = (a) => {
    const ul = db.rows("user_lesson").find((r) => r.id === a.p_user_lesson)!;
    ul.completed_at = new Date().toISOString();
    ul.correct = a.p_correct;
    ul.total = a.p_total;
    const u = db.rows("app_user").find((r) => r.id === ul.user_id)!;
    u.current_streak = (Number(u.current_streak) || 0) + 1;
    return [{ xp: Number(a.p_correct) * 10, streak: u.current_streak, longest: u.current_streak, first_today: true, freezes_used: 0 }];
  };
  return { db, bot: new FakeBot() };
}

let uid = 1;
const msg = (from: { id: number; first_name?: string; language_code?: string }, text: string, chatType = "private"): Update =>
  ({ update_id: uid++, message: { message_id: uid, from, chat: { id: from.id, type: chatType }, text } });
const tap = (from: { id: number; first_name?: string; language_code?: string }, data: string, messageId = 100): Update =>
  ({ update_id: uid++, callback_query: { id: `cb${uid}`, from, data, message: { message_id: messageId, chat: { id: from.id, type: "private" } } } });

async function onboard(w: ReturnType<typeof world>, who: { id: number; first_name?: string } = ME) {
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(who, "/start"));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(who, w.bot.button("Skip")));
}

// ---- onboarding & privacy ------------------------------------------------------------
Deno.test("bot: /start creates a user with only minimal data and asks one question: your role", async () => {
  const w = world();
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/start"));
  const u = w.db.rows("app_user")[0];
  assertEquals(u.telegram_user_id, 5001);
  assertEquals(u.display_name, "Asif");
  assertFalse("username" in u);
  assertStringIncludes(w.bot.last().text!.toLowerCase(), "welcome");
  assertStringIncludes(w.bot.last().text!, "What do you do");
  assert(w.bot.buttons().some((b) => b.text.includes("QA / Test Engineer")));
});
Deno.test("bot: skipping onboarding applies defaults and offers the first lesson", async () => {
  const w = world();
  await onboard(w);
  const u = w.db.rows("app_user")[0];
  assert(u.onboarded_at);
  assert(w.db.rows("user_topic").length > 0, "default topics assigned");
  assert(w.bot.buttons().some((b) => b.text.includes("Start")));
});
Deno.test("bot: 3 taps — role → topics (pre-picked from role) → time — then the first lesson", async () => {
  const w = world();
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/start"));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Python Developer")));
  assertEquals(w.db.rows("app_user")[0].profession, "python-dev");
  assert(w.bot.buttons().some((b) => b.text.startsWith("✅") && b.text.includes("Python")), "role's field pre-selected");
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Looks good")));
  assertStringIncludes(w.bot.last().text!, "When should your daily lesson arrive");
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Morning")));
  const u = w.db.rows("app_user")[0];
  assertEquals(w.db.rows("user_topic").map((r) => r.topic_id), ["t-py"]);
  assertEquals(u.delivery_time, "08:00");
  assertEquals(u.lessons_per_day, 1);
  assert(u.onboarded_at);
  assert(w.bot.buttons().some((b) => b.text.includes("Start my first lesson")));
});
Deno.test("bot: onboarding guesses the time zone from the Telegram language (and says how to change it)", async () => {
  const w = world();
  const BN = { id: 5009, first_name: "Rafi", language_code: "bn" };
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(BN, "/start"));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(BN, w.bot.button("QA / Test Engineer")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(BN, w.bot.button("Looks good")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(BN, w.bot.button("Evening")));
  const u = w.db.rows("app_user").find((x) => x.telegram_user_id === 5009)!;
  assertEquals(u.timezone, "Asia/Dhaka");
  assertEquals(u.delivery_time, "20:00");
  assertStringIncludes(w.bot.last().text!, "Asia/Dhaka");
});
Deno.test("bot: after the first lesson, industry is offered once (optional) for the news", async () => {
  const w = world();
  await startLesson(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Continue")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Duplicate")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Next")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("True")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Finish")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("industry")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Fintech")));
  assertEquals(w.db.rows("app_user")[0].industry, "fintech");
});
Deno.test("bot: group chats are ignored", async () => {
  const w = world();
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/start", "group"));
  assertEquals(w.bot.log.length, 0);
  assertEquals(w.db.rows("app_user").length, 0);
});

// ---- lessons ------------------------------------------------------------------------------
async function startLesson(w: ReturnType<typeof world>) {
  await onboard(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Start")));
}
Deno.test("bot: a lesson starts with the read step and a Continue button", async () => {
  const w = world();
  await startLesson(w);
  assertStringIncludes(w.bot.last().text!, "POST is not idempotent");
  assert(w.bot.buttons().some((b) => b.text.includes("Continue")));
});
Deno.test("bot: wrong answer shows why that option is wrong, the right answer and the why", async () => {
  const w = world();
  await startLesson(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Continue")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Do nothing")));
  const t = w.bot.last().text!;
  assertStringIncludes(t, "A retried POST runs again.");
  assertStringIncludes(t, "Duplicate an order");
  assertStringIncludes(t, "POST repeats side effects.");
  assertEquals(w.db.rows("step_attempt")[0].is_correct, false);
});
Deno.test("bot: a double tap is graded once", async () => {
  const w = world();
  await startLesson(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Continue")));
  const data = w.bot.button("Duplicate");
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, data));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, data));
  assertEquals(w.db.rows("step_attempt").length, 1);
});
Deno.test("bot: another user's button does nothing and leaks nothing", async () => {
  const w = world();
  await startLesson(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Continue")));
  const mine = w.bot.button("Duplicate");
  const before = w.bot.log.length;
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(OTHER, mine));
  assertEquals(w.db.rows("step_attempt").length, 0);
  const after = w.bot.log.slice(before);
  assert(after.every((l) => l.kind === "answer"), "only a toast, no message content");
  assert(!after.some((l) => (l.text ?? "").includes("Idempotency")));
});
Deno.test("bot: finishing a lesson shows score, XP, streak and feedback button; lesson not repeated", async () => {
  const w = world();
  await startLesson(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Continue")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Duplicate")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Next")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("True")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Finish")));
  const t = w.bot.last().text!;
  assertStringIncludes(t, "2/2");
  assertStringIncludes(t, "XP");
  assertStringIncludes(t, "🔥");
  assert(w.bot.buttons().some((b) => b.text.includes("Feedback")));
  // next lesson must be L2, never L1 again
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Next lesson")));
  assertStringIncludes(w.bot.last().text!, "4xx means client error");
});
Deno.test("bot: spot_bug offers line buttons and grades the line", async () => {
  const w = world();
  w.db.rows("user_topic"); // ensure table
  await onboard(w);
  w.db.rows("user_lesson").push({ id: "done1", user_id: w.db.rows("app_user")[0].id, lesson_id: "L1", completed_at: "2026-11-28T00:00:00Z" });
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Start")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Continue")));
  assert(w.bot.buttons().some((b) => b.text === "Line 2"));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Line 2")));
  assertStringIncludes(w.bot.last().text!, "✅");
});
Deno.test("bot: order_steps collects taps in sequence then grades", async () => {
  const w = world();
  await onboard(w);
  w.db.rows("user_lesson").push({ id: "done1", user_id: w.db.rows("app_user")[0].id, lesson_id: "L1", completed_at: "2026-11-28T00:00:00Z" });
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Start")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Continue")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Line 2")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Next")));
  for (const item of ["Request", "Process", "Respond"]) {
    await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button(item)));
  }
  assertStringIncludes(w.bot.last().text!, "✅");
  assertEquals(w.db.rows("step_attempt").filter((a) => a.step_id === "s6").length, 1);
});
Deno.test("bot: no unseen lesson → honest 'preparing' message and a priority job", async () => {
  const w = world();
  await onboard(w);
  const userId = w.db.rows("app_user")[0].id;
  for (const l of ["L1", "L2"]) w.db.rows("user_lesson").push({ id: `d${l}`, user_id: userId, lesson_id: l, completed_at: "2026-11-28T00:00:00Z" });
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Start")));
  assertStringIncludes(w.bot.last().text!, "out of questions");
  assert(w.db.rows("ai_job").length >= 1);
});

// ---- commands -------------------------------------------------------------------------------
Deno.test("bot: /feedback stores the message and notifies the owner", async () => {
  const w = world();
  await onboard(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/feedback"));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Bug")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "The Next button froze once"));
  const f = w.db.rows("feedback")[0];
  assertEquals(f.type, "bug");
  assertEquals(f.message, "The Next button froze once");
  assert(w.bot.log.some((l) => l.kind === "send" && l.chatId === 6676414504 && (l.text ?? "").includes("froze")));
  assertStringIncludes(w.bot.last().text!, "Thank");
});
Deno.test("bot: /learn <topic> queues a reviewed custom lesson", async () => {
  const w = world();
  await onboard(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/learn Kafka consumer groups"));
  const job = w.db.rows("ai_job").find((j) => j.kind === "custom_lesson")!;
  assertEquals(job.custom_topic_text, "Kafka consumer groups");
  assert(Number(job.priority) > 0);
  assert(w.bot.log.some((l) => (l.text ?? "").includes("preparing")));
});
Deno.test("bot: /stop pauses with a kind goodbye; /resume un-pauses", async () => {
  const w = world();
  await onboard(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/stop"));
  assertEquals(w.db.rows("app_user")[0].paused, true);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/resume"));
  assertEquals(w.db.rows("app_user")[0].paused, false);
});
Deno.test("bot: /progress shows streak and totals", async () => {
  const w = world();
  await onboard(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/progress"));
  assertStringIncludes(w.bot.last().text!, "Streak");
});
Deno.test("bot: very long text is cut, not crashed", async () => {
  const w = world();
  await onboard(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/feedback"));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Idea")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "x".repeat(5000)));
  assertEquals(String(w.db.rows("feedback")[0].message).length, 2000);
});
Deno.test("bot: HTML in user names is escaped", async () => {
  const w = world();
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg({ id: 7001, first_name: "<b>x</b>" }, "/start"));
  assertFalse(w.bot.last().text!.includes("<b>x</b>"));
});
Deno.test("tokens: callback data parser rejects junk", () => {
  assertEquals(parseCb("nope"), null);
  assertEquals(parseCb("t:abc123defg:2")?.arg, "2");
});

Deno.test("router: a user sending more than 30 updates a minute is throttled", async () => {
  const w = world();
  const limiter = createLimiter(30);
  for (let i = 0; i < 31; i++) await realHandle({ db: asDb(w.db), bot: w.bot, limiter }, msg(ME, "/help"));
  assertEquals(w.bot.log.filter((l) => l.kind === "send").length, 30);
});

Deno.test("router: a crash while handling is logged to app_error (admin Issues) without secrets", async () => {
  const w = world();
  Deno.env.set("GROQ_API_KEY", "gsk_topsecretvalue99");
  const broken = { ...w.bot, send: () => Promise.reject(new Error("telegram down gsk_topsecretvalue99")) } as unknown as FakeBot;
  await handleUpdate({ db: asDb(w.db), bot: broken }, msg(ME, "/help"));
  const e = w.db.rows("app_error")[0];
  assertEquals(e.source, "bot");
  assertStringIncludes(String(e.message), "telegram down");
  assertFalse(String(e.message).includes("gsk_topsecretvalue99"));
});

Deno.test("bot: finish card offers the Mini App", async () => {
  const w = world();
  await startLesson(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Continue")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Duplicate")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Next")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("True")));
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, tap(ME, w.bot.button("Finish")));
  const app = (w.bot.last().kb?.inline_keyboard ?? []).flat().find((b) => b.text.includes("Open the app"));
  assert(app?.web_app?.url.includes("/DailyCommit/app/"));
});

Deno.test("security: /help includes the privacy note", async () => {
  const w = world();
  await onboard(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "/help"));
  assertStringIncludes(w.bot.last().text!, "Privacy");
});
Deno.test("security: custom topics are limited per Telegram account even after deleting data", async () => {
  const w = world();
  const counts = new Map<string, number>();
  w.db.rpcHandlers.rate_hit = (a) => { const k = String(a.p_key); counts.set(k, (counts.get(k) ?? 0) + 1); return counts.get(k)! <= Number(a.p_max); };
  await onboard(w);
  for (const t of ["a1", "a2", "a3", "a4"]) await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, `/learn topic ${t}`));
  assertEquals(w.db.rows("ai_job").filter((j) => j.kind === "custom_lesson").length, 3);
  assert([...counts.keys()].some((k) => k.startsWith("custom:") && !k.includes("5001")), "keyed by a hash, not the raw id");
});

// ---- performance ------------------------------------------------------------------------------
import { webhookUrl } from "../_shared/bot/setup.ts";
import { ensureUser } from "../_shared/bot/users.ts";
Deno.test("perf: webhook is pinned to the database's region (no cross-continent round trips)", () => {
  assertEquals(webhookUrl("https://x.supabase.co", "ap-south-1"), "https://x.supabase.co/functions/v1/telegram-webhook?forceFunctionRegion=ap-south-1");
  assertEquals(webhookUrl("https://x.supabase.co", undefined), "https://x.supabase.co/functions/v1/telegram-webhook?forceFunctionRegion=ap-south-1");
});
Deno.test("perf: a returning user seen minutes ago costs one read, no write", async () => {
  const db = new FakeDb({ app_user: [{ id: "u1", telegram_user_id: 5001, chat_id: 5001, display_name: "Asif", last_seen_at: new Date(Date.now() - 60_000).toISOString() }] });
  let writes = 0;
  const orig = db.from.bind(db);
  (db as unknown as { from: (t: string) => unknown }).from = (t: string) => {
    const q = orig(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
    const up = q.update.bind(q);
    q.update = (...a: unknown[]) => (writes++, up(...a));
    return q;
  };
  await ensureUser(asDb(db), { id: 5001, first_name: "Asif" }, 5001);
  assertEquals(writes, 0);
});
Deno.test("perf: last_seen is still refreshed when it's stale, and name/chat changes are saved", async () => {
  const db = new FakeDb({ app_user: [{ id: "u1", telegram_user_id: 5001, chat_id: 5001, display_name: "Asif", last_seen_at: "2026-01-01T00:00:00Z" }] });
  await ensureUser(asDb(db), { id: 5001, first_name: "Asif" }, 5001);
  assert(String(db.rows("app_user")[0].last_seen_at) > "2026-01-01T00:00:00Z");
  await ensureUser(asDb(db), { id: 5001, first_name: "Asif B" }, 5001);
  assertEquals(db.rows("app_user")[0].display_name, "Asif B");
});

Deno.test("bot: a typed question offers a checked lesson on it (and 'go deeper' after a recent lesson); one tap queues one", async () => {
  const w = world();
  await onboard(w);
  const d = { db: asDb(w.db), bot: w.bot };
  await handleUpdate(d, tap(ME, w.bot.button("Start")));
  await handleUpdate(d, msg(ME, "So what is the temperature here? Is it a setting?"));
  const offer = w.bot.log.at(-1)!;
  assert(!offer.text!.includes("work best with buttons"));
  const labels = w.bot.buttons(offer).map((b) => b.text);
  assert(labels.some((t) => t.startsWith("📘 Lesson on: So what is the temperature")));
  assert(labels.some((t) => t.includes("Go deeper on")));
  const deeper = w.bot.buttons(offer).find((b) => b.text.includes("Go deeper"))!.data!;
  await handleUpdate(d, tap(ME, deeper));
  await handleUpdate(d, tap(ME, deeper)); // double tap
  const jobs = w.db.rows("ai_job").filter((j) => j.kind === "custom_lesson");
  assertEquals(jobs.length, 1);
  assert(String(jobs[0].custom_topic_text).includes("in depth"));
  assertStringIncludes(w.bot.log.filter((l) => l.kind === "send").at(-1)!.text!, "preparing your lesson");
});

Deno.test("bot: a typed question with no recent lesson offers just the lesson on it", async () => {
  const w = world();
  await onboard(w);
  await handleUpdate({ db: asDb(w.db), bot: w.bot }, msg(ME, "how do flaky tests happen"));
  const labels = w.bot.buttons(w.bot.log.at(-1)!).map((b) => b.text);
  assertEquals(labels.length, 1);
  assert(labels[0].includes("how do flaky tests happen"));
});
