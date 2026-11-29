import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { handleMiniApp } from "../_shared/miniapp/api.ts";
import { runQualityCheck } from "../_shared/miniapp/quality.ts";
import { esc } from "../_shared/bot/tg.ts";
import { verifyInitData } from "../_shared/webapp_auth.ts";
import { asDb, FakeDb } from "./fakes.ts";

const TOKEN = "FAKE_TEST_BOT_TOKEN_FOR_HMAC";
const ORIGIN = "https://asifarefinbonny.github.io";
async function hmac(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", (typeof key === "string" ? new TextEncoder().encode(key) : key) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
async function initData(id: number, ageSec = 10) {
  const fields: Record<string, string> = { auth_date: String(Math.floor(Date.now() / 1000) - ageSec), user: JSON.stringify({ id, first_name: "A" }) };
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  return new URLSearchParams({ ...fields, hash: hex(await hmac(await hmac("WebAppData", TOKEN), dcs)) }).toString();
}
function world() {
  const db = new FakeDb({
    app_user: [{ id: "u1", telegram_user_id: 5001, chat_id: 5001, display_name: "A", timezone: "UTC", lessons_per_day: 1 }],
    topic: [{ id: "t1", slug: "s", name: "S", field: "qa", status: "active" }],
    user_topic: [{ user_id: "u1", topic_id: "t1" }],
    lesson: [{ id: "L1", topic_id: "t1", title: "T", level: "intermediate", status: "approved", created_at: "2026-01-01" }],
    lesson_step: [{ id: "s1", lesson_id: "L1", idx: 0, widget: "mcq", content: { prompt: "?", options: ["a", "b", "c", "d"] }, answer: 0, why: "w", option_whys: ["", "x", "y", "z"] }],
  });
  const counters = new Map<string, number>();
  db.rpcHandlers.rate_hit = (a) => {
    const k = String(a.p_key);
    counters.set(k, (counters.get(k) ?? 0) + 1);
    return counters.get(k)! <= Number(a.p_max);
  };
  db.rpcHandlers.complete_user_lesson = () => [{ xp: 10, streak: 1, longest: 1, first_today: true }];
  return db;
}
async function call(db: FakeDb, body: unknown, init?: string) {
  const res = await handleMiniApp(new Request("http://x/miniapp-api", { method: "POST", headers: { origin: ORIGIN, "x-telegram-init-data": init ?? await initData(5001) }, body: JSON.stringify(body) }), { db: asDb(db), botToken: TOKEN, allowedOrigin: ORIGIN });
  return { status: res.status, json: await res.json().catch(() => null) };
}

Deno.test("I1: a burst of parallel answers to one step records exactly one attempt", async () => {
  const db = world();
  const ul = (await call(db, { op: "next" })).json.ul;
  await Promise.all([0, 1, 2, 3, 0, 1, 2, 3].map((a) => call(db, { op: "answer", ul, idx: 0, answer: a })));
  assertEquals(db.rows("step_attempt").filter((x) => x.user_lesson_id === ul).length, 1);
});
Deno.test("I3: the Mini App API rate-limits a single user (60/min)", async () => {
  const db = world();
  const init = await initData(5001);
  let limited = 0;
  for (let i = 0; i < 65; i++) if ((await call(db, { op: "me" }, init)).status === 429) limited++;
  assertEquals(limited, 5);
});
Deno.test("I3: lessons per user per day are capped generously (50) with a friendly 'come back later'", async () => {
  const db = world();
  const key = `lessons:u1:${new Date().toISOString().slice(0, 10)}`;
  for (let i = 0; i < 49; i++) db.rpcHandlers.rate_hit({ p_key: key, p_max: 50 });
  assert((await call(db, { op: "next" })).json.ul, "50th lesson still allowed");
  db.rows("user_lesson").forEach((r) => (r.completed_at = new Date().toISOString()));
  db.rows("lesson").push({ id: "L2", topic_id: "t1", title: "T2", level: "intermediate", status: "approved", created_at: "2026-01-02" });
  db.rows("lesson_step").push({ id: "s2", lesson_id: "L2", idx: 0, widget: "mcq", content: { prompt: "?", options: ["a", "b"] }, answer: 0, why: "w", option_whys: ["", "x"] });
  const r = await call(db, { op: "next" });
  assertEquals(r.status, 200);
  assertEquals(r.json.limitReached, true);
  assertStringIncludes(r.json.message, "out of questions");
});
Deno.test("admin ops need a fresh sign-in (<= 6h)", async () => {
  Deno.env.set("OWNER_TELEGRAM_ID", "5001");
  const db = world();
  assertEquals((await call(db, { op: "admin_overview" }, await initData(5001, 7 * 3600))).status, 401);
  assertEquals((await call(db, { op: "admin_overview" }, await initData(5001, 60))).status, 200);
  Deno.env.delete("OWNER_TELEGRAM_ID");
});
Deno.test("initData max age is configurable", async () => {
  const raw = await initData(5001, 3 * 3600);
  assertEquals(await verifyInitData(raw, TOKEN, undefined, 3600), null);
  assert(await verifyInitData(raw, TOKEN));
});

Deno.test("I2: one user's wrong answers (incl. redo) can't hide a lesson; 10 distinct users can", async () => {
  const db = world();
  db.tables.user_lesson = Array.from({ length: 12 }, (_, i) => ({ id: `ul${i}`, user_id: "u1", is_redo: i > 0 }));
  db.tables.step_attempt = Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, step_id: "s1", user_id: "u1", user_lesson_id: `ul${i}`, is_correct: false }));
  assertEquals((await runQualityCheck(asDb(db))).hidden, 0);
  db.tables.user_lesson = Array.from({ length: 12 }, (_, i) => ({ id: `ul${i}`, user_id: `u${i}`, is_redo: false }));
  db.tables.step_attempt = Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, step_id: "s1", user_id: `u${i}`, user_lesson_id: `ul${i}`, is_correct: i < 1 }));
  assertEquals((await runQualityCheck(asDb(db))).hidden, 1);
});
Deno.test("I2: bug reports must come from 3+ distinct users", async () => {
  const db = world();
  db.tables.feedback = [1, 2, 3].map((i) => ({ id: `b${i}`, type: "bug", source: "user", lesson_id: "L1", user_id: "u1" }));
  assertEquals((await runQualityCheck(asDb(db))).hidden, 0);
  db.tables.feedback = [1, 2, 3].map((i) => ({ id: `b${i}`, type: "bug", source: "user", lesson_id: "L1", user_id: `u${i}` }));
  assertEquals((await runQualityCheck(asDb(db))).hidden, 1);
});

Deno.test("minor: esc escapes double quotes for attribute safety", () => {
  assertEquals(esc('a"b<c>&'), "a&quot;b&lt;c&gt;&amp;");
});
