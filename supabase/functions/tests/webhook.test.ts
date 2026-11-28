import { assertEquals } from "@std/assert";
import { handleWebhook } from "../telegram-webhook/handler.ts";
import { asDb, FakeDb } from "./fakes.ts";
import { FakeBot } from "./fake_bot.ts";

Deno.env.set("TELEGRAM_WEBHOOK_SECRET", "wh-secret-123456");
const upd = { update_id: 1, message: { message_id: 1, from: { id: 9, first_name: "A" }, chat: { id: 9, type: "private" }, text: "/help" } };
const req = (secret?: string, body: unknown = upd, method = "POST") =>
  new Request("http://x/telegram-webhook", {
    method, headers: secret ? { "x-telegram-bot-api-secret-token": secret } : {},
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });

Deno.test("webhook: missing secret header → 401 and nothing handled", async () => {
  let handled = 0;
  const res = await handleWebhook(req(), { db: asDb(new FakeDb()), bot: new FakeBot(), handle: () => (handled++, Promise.resolve()) });
  assertEquals(res.status, 401);
  assertEquals(handled, 0);
});
Deno.test("webhook: wrong secret → 401", async () => {
  const res = await handleWebhook(req("nope"), { db: asDb(new FakeDb()), bot: new FakeBot(), handle: () => Promise.resolve() });
  assertEquals(res.status, 401);
});
Deno.test("webhook: GET → 405", async () => {
  const res = await handleWebhook(req("wh-secret-123456", null, "GET"), { db: asDb(new FakeDb()), bot: new FakeBot(), handle: () => Promise.resolve() });
  assertEquals(res.status, 405);
});
Deno.test("webhook: correct secret → update handled, 200", async () => {
  let handled = 0;
  const res = await handleWebhook(req("wh-secret-123456"), { db: asDb(new FakeDb()), bot: new FakeBot(), handle: () => (handled++, Promise.resolve()) });
  assertEquals(res.status, 200);
  assertEquals(handled, 1);
});
Deno.test("webhook: malformed body → 200 (so Telegram doesn't retry) and ignored", async () => {
  let handled = 0;
  const res = await handleWebhook(req("wh-secret-123456", "{bad"), { db: asDb(new FakeDb()), bot: new FakeBot(), handle: () => (handled++, Promise.resolve()) });
  assertEquals(res.status, 200);
  assertEquals(handled, 0);
});
Deno.test("webhook: a crash inside handling still returns 200", async () => {
  const res = await handleWebhook(req("wh-secret-123456"), { db: asDb(new FakeDb()), bot: new FakeBot(), handle: () => Promise.reject(new Error("boom")) });
  assertEquals(res.status, 200);
});
