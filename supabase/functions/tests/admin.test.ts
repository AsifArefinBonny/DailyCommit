import { assert, assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { handleMiniApp } from "../_shared/miniapp/api.ts";
import { asDb, FakeDb } from "./fakes.ts";
import { FakeBot } from "./fake_bot.ts";

const TOKEN = "FAKE_TEST_BOT_TOKEN_FOR_HMAC";
const ORIGIN = "https://asifarefinbonny.github.io";
const OWNER = 6676414504;
Deno.env.set("OWNER_TELEGRAM_ID", String(OWNER));

async function hmac(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", (typeof key === "string" ? new TextEncoder().encode(key) : key) as BufferSource,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
async function initData(id: number) {
  const fields: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000) - 10), user: JSON.stringify({ id, first_name: "X" }) };
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  return new URLSearchParams({ ...fields, hash: hex(await hmac(await hmac("WebAppData", TOKEN), dcs)) }).toString();
}

function world() {
  const now = new Date().toISOString();
  const db = new FakeDb({
    app_user: [
      { id: "owner", telegram_user_id: OWNER, chat_id: OWNER, display_name: "Asif", timezone: "Asia/Dhaka", created_at: now, last_seen_at: now, current_streak: 2, xp: 50, paused: false },
      { id: "u2", telegram_user_id: 5002, chat_id: 5002, display_name: "Eve", timezone: "UTC", created_at: now, last_seen_at: now, current_streak: 1, xp: 20, paused: false },
    ],
    app_error: [{ id: "e1", at: now, source: "bot", message: "telegram down", context: { kind: "button" }, user_id: "u2", resolved: false }],
    job_run: [{ id: "j1", job: "news-fetch", status: "error", started_at: now, detail: { error: "feed 500" } }],
    ai_call_log: [{ id: "c1", at: now, provider: "gemini", model: "g", status: "error", error_class: "timeout", error_message: "no response" }],
    alert_log: [{ id: "a1", service: "openrouter", reason: "quota", sent_at: now, resolved: false, title: "AI provider paused for today", status: "HTTP 429", action: "skipping openrouter until 00:00 UTC" }],
    feedback: [
      { id: "f1", user_id: "u2", type: "bug", message: "Next button froze", status: "new", source: "user", created_at: now },
      { id: "f2", user_id: null, type: "idea", message: "Add dark diagrams", status: "new", source: "ai_tester", created_at: now },
    ],
    user_lesson: [{ id: "ul1", user_id: "u2", lesson_id: "L1", completed_at: now, correct: 1, total: 2 }],
    lesson: [{ id: "L1", title: "Idempotency", status: "approved", topic_id: "t1" }],
    topic: [{ id: "t1", name: "API Testing", field: "qa", status: "active" }],
    ai_budget_day: [{ provider: "groq", day: now.slice(0, 10), bucket: "bank", limit_requests: 567, used: 80 }],
    ai_provider_state: [{ provider: "gemini", disabled_until: null }],
    daily_activity: [{ user_id: "u2", activity_date: now.slice(0, 10), lessons_completed: 1, xp_earned: 20 }],
  });
  return db;
}
async function call(db: FakeDb, body: unknown, id = OWNER, bot = new FakeBot()) {
  const res = await handleMiniApp(new Request("http://x/miniapp-api", {
    method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, "x-telegram-init-data": await initData(id) },
    body: JSON.stringify(body),
  }), { db: asDb(db), botToken: TOKEN, allowedOrigin: ORIGIN, bot });
  return { status: res.status, json: await res.json().catch(() => null), bot };
}

Deno.test("admin: every admin op is forbidden to non-owners", async () => {
  for (const op of ["admin_overview", "admin_issues", "admin_feedback", "admin_users", "admin_user", "admin_reply", "admin_resolve", "admin_resolve_all"]) {
    assertEquals((await call(world(), { op }, 5002)).status, 403, op);
  }
});
Deno.test("admin: me tells the owner they are admin (and others not)", async () => {
  assertEquals((await call(world(), { op: "me" })).json.isOwner, true);
  assertEquals((await call(world(), { op: "me" }, 5002)).json.isOwner, false);
});
Deno.test("admin: overview has users, activity, AI budget and provider status", async () => {
  const r = await call(world(), { op: "admin_overview" });
  assertEquals(r.status, 200);
  assertEquals(r.json.users.total, 2);
  assert(r.json.ai.some((p: { provider: string; used: number }) => p.provider === "groq" && p.used === 80));
});
Deno.test("admin: issues merge bot errors, failed jobs, AI errors, alerts and bug reports, each with copyable text", async () => {
  const r = await call(world(), { op: "admin_issues" });
  const kinds = new Set(r.json.items.map((i: { kind: string }) => i.kind));
  for (const k of ["app_error", "job", "ai", "alert", "bug"]) assert(kinds.has(k), k);
  const e = r.json.items.find((i: { kind: string }) => i.kind === "app_error");
  assertStringIncludes(e.copy, "telegram down");
  assertStringIncludes(e.copy, "DailyCommit issue");
});
Deno.test("admin: resolving an app_error hides it from open issues", async () => {
  const db = world();
  await call(db, { op: "admin_resolve", kind: "app_error", id: "e1" });
  const r = await call(db, { op: "admin_issues" });
  assertFalse(r.json.items.some((i: { kind: string; id: string }) => i.kind === "app_error" && i.id === "e1"));
});
Deno.test("admin: alerts show title, reason and action, and can be resolved", async () => {
  const db = world();
  const a = (await call(db, { op: "admin_issues" })).json.items.find((i: { kind: string }) => i.kind === "alert");
  assertStringIncludes(a.title, "AI provider paused for today");
  assertStringIncludes(a.detail, "skipping openrouter");
  await call(db, { op: "admin_resolve", kind: "alert", id: "a1" });
  const r = await call(db, { op: "admin_issues" });
  assertFalse(r.json.items.some((i: { kind: string }) => i.kind === "alert"));
});
Deno.test("admin: resolve all clears alerts and app errors but keeps people's bug reports", async () => {
  const db = world();
  assertEquals((await call(db, { op: "admin_resolve_all" })).status, 200);
  const kinds = new Set((await call(db, { op: "admin_issues" })).json.items.map((i: { kind: string }) => i.kind));
  assertFalse(kinds.has("alert"));
  assertFalse(kinds.has("app_error"));
  assert(kinds.has("bug"));
});
Deno.test("admin: feedback inbox tags AI-tester feedback separately", async () => {
  const r = await call(world(), { op: "admin_feedback" });
  const ai = r.json.items.find((i: { id: string }) => i.id === "f2");
  assertEquals(ai.source, "ai_tester");
  assertEquals(r.json.items.find((i: { id: string }) => i.id === "f1").user, "Eve");
});
Deno.test("admin: reply sends the owner's text to the user via the bot and marks it", async () => {
  const db = world();
  const r = await call(db, { op: "admin_reply", id: "f1", text: "Thanks — fixed in today's update!" });
  assertEquals(r.status, 200);
  const sent = r.bot.log.find((l) => l.chatId === 5002)!;
  assertStringIncludes(sent.text!, "fixed in today");
  const f = db.rows("feedback").find((x) => x.id === "f1")!;
  assertEquals(f.status, "done");
  assertEquals(f.owner_reply, "Thanks — fixed in today's update!");
});
Deno.test("admin: replying to AI-tester feedback is refused (no real user)", async () => {
  assertEquals((await call(world(), { op: "admin_reply", id: "f2", text: "hi" })).status, 400);
});
Deno.test("admin: users list and a user's detail with history", async () => {
  const db = world();
  const list = await call(db, { op: "admin_users" });
  assert(list.json.items.some((u: { name: string }) => u.name === "Eve"));
  const one = await call(db, { op: "admin_user", id: "u2" });
  assertEquals(one.json.history[0].title, "Idempotency");
});
Deno.test("admin: 👎-rated lessons show up in Issues and ratings in the overview", async () => {
  const db = world();
  const now = new Date().toISOString();
  db.rows("lesson_rating").push({ id: "r1", user_id: "u2", lesson_id: "L1", useful: false, created_at: now });
  db.rows("lesson_rating").push({ id: "r2", user_id: "owner", lesson_id: "L1", useful: true, created_at: now });
  const o = (await call(db, { op: "admin_overview" })).json;
  assertEquals(o.ratings.up, 1);
  assertEquals(o.ratings.down, 1);
  const it = (await call(db, { op: "admin_issues" })).json.items.find((i: { kind: string }) => i.kind === "rating");
  assertStringIncludes(it.title, "Idempotency");
});
