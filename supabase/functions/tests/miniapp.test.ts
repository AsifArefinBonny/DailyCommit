import { assert, assertEquals, assertStringIncludes, assertFalse } from "@std/assert";
import { handleMiniApp } from "../_shared/miniapp/api.ts";
import { asDb, FakeDb } from "./fakes.ts";

const TOKEN = "FAKE_TEST_BOT_TOKEN_FOR_HMAC";
const ORIGIN = "https://asifarefinbonny.github.io";

async function hmac(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", (typeof key === "string" ? new TextEncoder().encode(key) : key) as BufferSource,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
async function initData(id: number, name = "Asif") {
  const fields: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000) - 10), user: JSON.stringify({ id, first_name: name }) };
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const hash = hex(await hmac(await hmac("WebAppData", TOKEN), dcs));
  return new URLSearchParams({ ...fields, hash }).toString();
}

function world() {
  const db = new FakeDb({
    app_user: [
      { id: "u1", telegram_user_id: 5001, chat_id: 5001, display_name: "Asif", timezone: "Asia/Dhaka", current_streak: 3, longest_streak: 5, xp: 120, onboarded_at: "2026-11-28", paused: false, show_on_leaderboard: true, lessons_per_day: 1, delivery_time: "09:00", news_enabled: true, nudge_enabled: true },
      { id: "u2", telegram_user_id: 5002, chat_id: 5002, display_name: "Eve", timezone: "UTC", current_streak: 1, xp: 40, onboarded_at: "2026-11-28", paused: false, show_on_leaderboard: true },
    ],
    topic: [{ id: "t-api", slug: "api-testing", name: "API Testing", field: "qa", status: "active", weight: 1, concepts: [] }],
    user_topic: [{ user_id: "u1", topic_id: "t-api" }, { user_id: "u2", topic_id: "t-api" }],
    lesson: [{ id: "L1", topic_id: "t-api", title: "Idempotency", level: "intermediate", status: "approved", created_at: "2026-11-28" }],
    lesson_step: [
      { id: "s1", lesson_id: "L1", idx: 0, widget: "read", content: { text: "POST is not idempotent." }, answer: null, why: null, diagram_mermaid: "graph TD\n A-->B" },
      { id: "s2", lesson_id: "L1", idx: 1, widget: "mcq", content: { prompt: "Retrying POST…", options: ["Duplicates", "Nothing"] }, answer: 0, why: "Side effects repeat.", option_whys: ["", "It runs again."], concept_tag: "api:idem" },
    ],
    user_lesson: [{ id: "ul-eve", user_id: "u2", lesson_id: "L1", completed_at: "2026-11-28T10:00:00Z", correct: 1, total: 1, current_idx: 2, is_redo: false }],
    step_attempt: [{ id: "a-eve", user_id: "u2", step_id: "s2", user_lesson_id: "ul-eve", answer: 1, is_correct: false }],
    daily_activity: [{ user_id: "u1", activity_date: new Date().toISOString().slice(0, 10), lessons_completed: 1, xp_earned: 50, correct_count: 2, total_count: 3 }],
    ai_rival: [{ id: "r1", name: "Ada", field: "qa", emoji: "🧪", active: true }],
    rival_activity: [{ rival_id: "r1", day: new Date().toISOString().slice(0, 10), xp: 70, lessons: 2 }],
  });
  db.rpcHandlers.complete_user_lesson = () => [{ xp: 30, streak: 4, longest: 5, first_today: true, freezes_used: 0 }];
  return db;
}

async function call(db: FakeDb, body: unknown, opts: { id?: number; init?: string; origin?: string; method?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", origin: opts.origin ?? ORIGIN };
  const init = opts.init ?? await initData(opts.id ?? 5001);
  if (init) headers["x-telegram-init-data"] = init;
  const res = await handleMiniApp(new Request("http://x/miniapp-api", {
    method: opts.method ?? "POST", headers, body: opts.method === "OPTIONS" ? undefined : JSON.stringify(body),
  }), { db: asDb(db), botToken: TOKEN, allowedOrigin: ORIGIN });
  return { status: res.status, json: res.status !== 204 ? await res.json().catch(() => null) : null, headers: res.headers };
}

// ---- auth & CORS --------------------------------------------------------------------------
Deno.test("miniapp: no initData → 401", async () => {
  assertEquals((await call(world(), { op: "me" }, { init: "" })).status, 401);
});
Deno.test("miniapp: forged initData → 401", async () => {
  const good = await initData(5001);
  assertEquals((await call(world(), { op: "me" }, { init: good.replace("5001", "5002") })).status, 401);
});
Deno.test("miniapp: CORS preflight only for our origin", async () => {
  const ok = await call(world(), null, { method: "OPTIONS" });
  assertEquals(ok.status, 204);
  assertEquals(ok.headers.get("access-control-allow-origin"), ORIGIN);
  const bad = await call(world(), null, { method: "OPTIONS", origin: "https://evil.example" });
  assertEquals(bad.headers.get("access-control-allow-origin"), null);
});
Deno.test("miniapp: unknown op → 400", async () => {
  assertEquals((await call(world(), { op: "drop_tables" })).status, 400);
});

// ---- me / progress -------------------------------------------------------------------------
Deno.test("miniapp: me returns only my profile", async () => {
  const r = await call(world(), { op: "me" });
  assertEquals(r.status, 200);
  assertEquals(r.json.user.name, "Asif");
  assertEquals(r.json.user.streak, 3);
  assertFalse(JSON.stringify(r.json).includes("Eve"));
  assertFalse("telegram_user_id" in r.json.user);
});
Deno.test("miniapp: progress returns heatmap days and totals", async () => {
  const r = await call(world(), { op: "progress" });
  assertEquals(r.status, 200);
  assert(Array.isArray(r.json.days));
  assertEquals(r.json.days[0].xp, 50);
});

// ---- lessons ---------------------------------------------------------------------------------
Deno.test("miniapp: next gives a lesson without answers/whys", async () => {
  const r = await call(world(), { op: "next" });
  assertEquals(r.status, 200);
  assertEquals(r.json.title, "Idempotency");
  const s = JSON.stringify(r.json.steps);
  assertFalse(s.includes("Side effects repeat"));
  assertFalse(s.includes("It runs again"));
  assertFalse(s.includes('"answer"'));
  assertEquals(r.json.steps[0].diagram, "graph TD\n A-->B");
});
Deno.test("miniapp: answering returns verdict + explanations; second answer returns the same result", async () => {
  const db = world();
  const n = await call(db, { op: "next" });
  const ul = n.json.ul;
  await call(db, { op: "answer", ul, idx: 0, answer: null });
  const a = await call(db, { op: "answer", ul, idx: 1, answer: 1 });
  assertEquals(a.json.correct, false);
  assertEquals(a.json.optionWhy, "It runs again.");
  assertEquals(a.json.why, "Side effects repeat.");
  assertEquals(a.json.correctAnswer, 0);
  const again = await call(db, { op: "answer", ul, idx: 1, answer: 0 });
  assertEquals(again.json.correct, false, "first answer stands");
  assertEquals(db.rows("step_attempt").filter((x) => x.user_lesson_id === ul).length, 1);
});
Deno.test("miniapp: finish only after all steps; returns XP and streak", async () => {
  const db = world();
  const ul = (await call(db, { op: "next" })).json.ul;
  assertEquals((await call(db, { op: "finish", ul })).status, 400);
  await call(db, { op: "answer", ul, idx: 0, answer: null });
  await call(db, { op: "answer", ul, idx: 1, answer: 0 });
  const f = await call(db, { op: "finish", ul });
  assertEquals(f.status, 200);
  assertEquals(f.json.streak, 4);
});
Deno.test("miniapp: I cannot answer, finish or review someone else's lesson", async () => {
  const db = world();
  assertEquals((await call(db, { op: "review", ul: "ul-eve" })).status, 404);
  assertEquals((await call(db, { op: "answer", ul: "ul-eve", idx: 1, answer: 0 })).status, 404);
  assertEquals((await call(db, { op: "finish", ul: "ul-eve" })).status, 404);
});
Deno.test("miniapp: review of my completed lesson shows my answers and the explanations", async () => {
  const db = world();
  const r = await call(db, { op: "review", ul: "ul-eve" }, { id: 5002 });
  assertEquals(r.status, 200);
  const q = r.json.steps.find((s: { idx: number }) => s.idx === 1);
  assertEquals(q.given, 1);
  assertEquals(q.correctAnswer, 0);
  assertEquals(q.optionWhys[1], "It runs again.");
});
Deno.test("miniapp: history lists only my completed lessons", async () => {
  const mine = await call(world(), { op: "history" });
  assertEquals(mine.json.items.length, 0);
  const eve = await call(world(), { op: "history" }, { id: 5002 });
  assertEquals(eve.json.items[0].title, "Idempotency");
});

// ---- settings ----------------------------------------------------------------------------------
Deno.test("miniapp: valid settings patch is saved", async () => {
  const db = world();
  const r = await call(db, { op: "settings", patch: { delivery_time: "20:00", lessons_per_day: 2, news_enabled: false, nickname: "QA Ninja" } });
  assertEquals(r.status, 200);
  const u = db.rows("app_user").find((x) => x.id === "u1")!;
  assertEquals([u.delivery_time, u.lessons_per_day, u.news_enabled, u.nickname], ["20:00", 2, false, "QA Ninja"]);
});
Deno.test("miniapp: unknown or invalid settings are rejected and nothing is written", async () => {
  const db = world();
  for (const patch of [{ xp: 999999 }, { lessons_per_day: 9 }, { delivery_time: "25:00" }, { timezone: "Mars/Base" }, { nickname: "<script>" }]) {
    assertEquals((await call(db, { op: "settings", patch })).status, 400, JSON.stringify(patch));
  }
  assertEquals(db.rows("app_user").find((x) => x.id === "u1")!.xp, 120);
});
Deno.test("miniapp: topics accepts only catalog fields", async () => {
  const db = world();
  assertEquals((await call(db, { op: "topics", fields: ["qa"] })).status, 200);
  assertEquals((await call(db, { op: "topics", fields: ["not-a-field"] })).status, 400);
});

// ---- leaderboard ------------------------------------------------------------------------------------
Deno.test("miniapp: leaderboard mixes real users and labelled AI rivals; marks me; hides paused/opted-out", async () => {
  const db = world();
  db.rows("app_user").push({ id: "u3", telegram_user_id: 5003, display_name: "Hidden", show_on_leaderboard: false, paused: false });
  db.rows("daily_activity").push({ user_id: "u3", activity_date: new Date().toISOString().slice(0, 10), xp_earned: 999 });
  const r = await call(db, { op: "leaderboard" });
  const names = r.json.entries.map((e: { name: string }) => e.name);
  assert(names.includes("🤖 Ada (AI)"));
  assertFalse(names.includes("Hidden"));
  const me = r.json.entries.find((e: { me: boolean }) => e.me);
  assertEquals(me.xp, 50);
  assert(r.json.entries.filter((e: { isAi: boolean }) => e.isAi).every((e: { name: string }) => e.name.includes("(AI)")));
});

// ---- onboarding via the Mini App & news on Home ---------------------------------------------
Deno.test("miniapp: saving topics completes setup for a new user and sets their time zone", async () => {
  const db = world();
  const eve = db.rows("app_user").find((u) => u.id === "u2")!;
  eve.onboarded_at = null;
  const r = await call(db, { op: "topics", fields: ["qa"], timezone: "Asia/Dhaka" }, { id: 5002 });
  assertEquals(r.status, 200);
  assert(eve.onboarded_at, "onboarded so the daily lesson + news get delivered");
  assertEquals(eve.timezone, "Asia/Dhaka");
});
Deno.test("miniapp: saving topics later never changes an onboarded user's time zone", async () => {
  const db = world();
  await call(db, { op: "topics", fields: ["qa"], timezone: "Europe/Paris" });
  assertEquals(db.rows("app_user").find((u) => u.id === "u1")!.timezone, "Asia/Dhaka");
});
Deno.test("miniapp: a bogus time zone is ignored, setup still completes", async () => {
  const db = world();
  const eve = db.rows("app_user").find((u) => u.id === "u2")!;
  eve.onboarded_at = null;
  await call(db, { op: "topics", fields: ["qa"], timezone: "Mars/Olympus" }, { id: 5002 });
  assert(eve.onboarded_at);
  assertEquals(eve.timezone, "UTC");
});
Deno.test("miniapp: me includes today's news for my fields", async () => {
  const db = world();
  const day = new Date().toISOString().slice(0, 10);
  db.rows("daily_news").push({ id: "n1", field: "qa", day, news_item_id: "i1", headline: "Playwright 2.0 ships", summary: "S", why_it_matters: "W", status: "approved" });
  db.rows("news_item").push({ id: "i1", url: "https://example.org/a" });
  const r = await call(db, { op: "me" });
  assertEquals(r.json.news.headline, "Playwright 2.0 ships");
  assertEquals(r.json.news.url, "https://example.org/a");
});
Deno.test("miniapp: me has no news when the user switched it off", async () => {
  const db = world();
  db.rows("app_user").find((u) => u.id === "u1")!.news_enabled = false;
  const day = new Date().toISOString().slice(0, 10);
  db.rows("daily_news").push({ id: "n1", field: "qa", day, news_item_id: "i1", headline: "H", status: "approved" });
  db.rows("news_item").push({ id: "i1", url: "https://example.org/a" });
  assertEquals((await call(db, { op: "me" })).json.news, null);
});

// ---- "learn anything" custom topics from the Mini App --------------------------------------
function withRate(db: FakeDb) {
  const counts = new Map<string, number>();
  db.rpcHandlers.rate_hit = (a) => { const k = String(a.p_key); counts.set(k, (counts.get(k) ?? 0) + 1); return counts.get(k)! <= Number(a.p_max); };
  return db;
}
Deno.test("miniapp: custom queues a reviewed lesson on any topic the user types", async () => {
  const db = withRate(world());
  const r = await call(db, { op: "custom", topic: "  Kafka   consumer groups " });
  assertEquals(r.status, 200);
  assertEquals(r.json.ok, true);
  assertEquals(r.json.topic, "Kafka consumer groups");
  const job = db.rows("ai_job").find((j) => j.kind === "custom_lesson")!;
  assertEquals(job.custom_topic_text, "Kafka consumer groups");
  assertEquals(job.requested_by, "u1");
});
Deno.test("miniapp: custom shares the chat's 3-a-day limit and explains it kindly", async () => {
  const db = withRate(world());
  for (const t of ["a1", "a2", "a3"]) assertEquals((await call(db, { op: "custom", topic: `topic ${t}` })).json.ok, true);
  const r = await call(db, { op: "custom", topic: "topic a4" });
  assertEquals(r.json.ok, false);
  assertStringIncludes(r.json.message, "daily limit");
  assertEquals(db.rows("ai_job").filter((j) => j.kind === "custom_lesson").length, 3);
});
Deno.test("miniapp: custom rejects an empty or too-short topic", async () => {
  const db = withRate(world());
  assertEquals((await call(db, { op: "custom", topic: " " })).status, 400);
  assertEquals((await call(db, { op: "custom", topic: 42 })).status, 400);
});
Deno.test("miniapp: a ready custom lesson is served before regular topic lessons", async () => {
  const db = world();
  db.rows("topic").push({ id: "t-cu", slug: "user-1", name: "Kafka", field: "custom", source: "user", status: "active" });
  db.rows("user_topic").push({ user_id: "u1", topic_id: "t-cu" });
  db.rows("lesson").push({ id: "LC", topic_id: "t-cu", title: "Kafka groups", level: "intermediate", status: "approved", created_at: "2026-11-29" });
  db.rows("lesson_step").push({ id: "sc", lesson_id: "LC", idx: 0, widget: "read", content: { text: "Groups share partitions." }, answer: null, why: null });
  const r = await call(db, { op: "next" });
  assertEquals(r.json.title, "Kafka groups");
});

// ---- 👍/👎 lesson ratings ----------------------------------------------------------------------
Deno.test("miniapp: rate records my vote for a lesson I took (by user-lesson id)", async () => {
  const db = world();
  const ul = (await call(db, { op: "next" })).json.ul;
  const r = await call(db, { op: "rate", ul, useful: true });
  assertEquals(r.status, 200);
  const row = db.rows("lesson_rating")[0];
  assertEquals(row.lesson_id, "L1");
  assertEquals(row.useful, true);
});
Deno.test("miniapp: I can't rate someone else's lesson session", async () => {
  const db = world();
  const r = await call(db, { op: "rate", ul: "ul-eve", useful: false });
  assert(r.status >= 400);
  assertEquals(db.rows("lesson_rating").length, 0);
});
Deno.test("miniapp: rate needs a true/false vote", async () => {
  const db = world();
  const ul = (await call(db, { op: "next" })).json.ul;
  assertEquals((await call(db, { op: "rate", ul, useful: "yes" })).status, 400);
});
Deno.test("miniapp: fresh What's-new lessons come before regular ones; stale (> 7 days) ones are never served", async () => {
  const db = world();
  db.rows("topic").push({ id: "t-wn", slug: "whats-new-qa", name: "What's New in QA", field: "qa", source: "news", status: "active" });
  db.rows("user_topic").push({ user_id: "u1", topic_id: "t-wn" });
  const old = new Date(Date.now() - 9 * 86_400_000).toISOString();
  db.rows("lesson").push({ id: "LS", topic_id: "t-wn", title: "Old news", level: "intermediate", status: "approved", created_at: old });
  db.rows("lesson_step").push({ id: "ss", lesson_id: "LS", idx: 0, widget: "read", content: { text: "old" }, answer: null, why: null });
  db.rows("lesson").push({ id: "LF", topic_id: "t-wn", title: "Fresh news", level: "intermediate", status: "approved", created_at: new Date().toISOString() });
  db.rows("lesson_step").push({ id: "sf", lesson_id: "LF", idx: 0, widget: "read", content: { text: "fresh" }, answer: null, why: null });
  assertEquals((await call(db, { op: "next" })).json.title, "Fresh news");
  db.rows("user_lesson").forEach((r) => (r.completed_at = new Date().toISOString()));
  assertEquals((await call(db, { op: "next" })).json.title, "Idempotency", "then regular lessons; stale news skipped");
});
Deno.test("miniapp: role and industry can be saved and are returned with the choices", async () => {
  const db = world();
  assertEquals((await call(db, { op: "settings", patch: { profession: "qa-engineer", industry: "fintech" } })).status, 200);
  const me = (await call(db, { op: "me" })).json;
  assertEquals(me.user.profession, "qa-engineer");
  assertEquals(me.user.industry, "fintech");
  assert(me.professions.some((p: { slug: string }) => p.slug === "sdet"));
  assert(me.industries.some((i: { slug: string }) => i.slug === "healthcare"));
  assertEquals((await call(db, { op: "settings", patch: { profession: "astronaut" } })).status, 400);
});

// ---- 3-step onboarding in the app ------------------------------------------------------------
Deno.test("miniapp: onboard sets role, topics, time, 1 lesson/day, device time zone — in one call", async () => {
  const db = world();
  const eve = db.rows("app_user").find((u) => u.id === "u2")!;
  eve.onboarded_at = null;
  db.rows("user_topic").splice(0); // fresh user
  const r = await call(db, { op: "onboard", profession: "qa-engineer", fields: ["qa"], delivery_time: "08:00", timezone: "Asia/Dhaka" }, { id: 5002 });
  assertEquals(r.status, 200);
  assertEquals(eve.profession, "qa-engineer");
  assertEquals(eve.delivery_time, "08:00");
  assertEquals(eve.lessons_per_day, 1);
  assertEquals(eve.timezone, "Asia/Dhaka");
  assert(eve.onboarded_at);
  assert(db.rows("user_topic").some((f) => f.user_id === "u2" && f.topic_id === "t-api"));
});
Deno.test("miniapp: onboard validates every value", async () => {
  const db = world();
  assertEquals((await call(db, { op: "onboard", profession: "astronaut", fields: ["qa"], delivery_time: "08:00" })).status, 400);
  assertEquals((await call(db, { op: "onboard", profession: "qa-engineer", fields: [], delivery_time: "08:00" })).status, 400);
  assertEquals((await call(db, { op: "onboard", profession: "qa-engineer", fields: ["qa"], delivery_time: "25:99" })).status, 400);
});
