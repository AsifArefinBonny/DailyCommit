import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { runCustomReady, runDispatch, runNudge } from "../_shared/bot/dispatch.ts";
import { asDb, FakeDb } from "./fakes.ts";
import { FakeBot } from "./fake_bot.ts";

function world() {
  const db = new FakeDb({
    app_user: [
      { id: "u1", telegram_user_id: 11, chat_id: 11, display_name: "Asif", current_streak: 5, lessons_per_day: 1, paused: false },
      { id: "u2", telegram_user_id: 12, chat_id: 12, display_name: "Bo", current_streak: 0, lessons_per_day: 2, paused: false },
    ],
  });
  db.rpcHandlers.users_due_for_delivery = () => [
    { user_id: "u1", chat_id: 11, local_date: "2026-11-29" },
    { user_id: "u2", chat_id: 12, local_date: "2026-11-29" },
  ];
  db.rpcHandlers.users_due_for_nudge = () => [{ user_id: "u1", chat_id: 11, local_date: "2026-11-29", current_streak: 5 }];
  return { db, bot: new FakeBot() };
}

Deno.test("dispatch: each due user gets one daily card with a Start button, recorded in delivery", async () => {
  const w = world();
  const r = await runDispatch(asDb(w.db), w.bot, { pause: () => Promise.resolve() });
  assertEquals(r.sent, 2);
  assertEquals(w.db.rows("delivery").filter((d) => d.kind === "daily").length, 2);
  assert(w.bot.buttons(w.bot.log[0]).some((b) => b.text.includes("Start")));
});
Deno.test("dispatch: an already-recorded delivery is not sent again", async () => {
  const w = world();
  w.db.rows("delivery").push({ id: "d", user_id: "u1", local_date: "2026-11-29", kind: "daily" });
  const r = await runDispatch(asDb(w.db), w.bot, { pause: () => Promise.resolve() });
  assertEquals(r.sent, 1);
  assertEquals(w.bot.log.filter((l) => l.kind === "send" && l.chatId === 11).length, 0);
});
Deno.test("dispatch: a user who blocked the bot is paused, others still get theirs", async () => {
  const w = world();
  w.bot.blocked.add(11);
  const r = await runDispatch(asDb(w.db), w.bot, { pause: () => Promise.resolve() });
  assertEquals(r.blocked, 1);
  assertEquals(w.db.rows("app_user").find((u) => u.id === "u1")!.paused, true);
  assertEquals(r.sent, 1);
});
Deno.test("nudge: streak-at-risk wording and recorded once", async () => {
  const w = world();
  await runNudge(asDb(w.db), w.bot, { pause: () => Promise.resolve() });
  assertStringIncludes(w.bot.log[0].text!, "5");
  assertEquals(w.db.rows("delivery").filter((d) => d.kind === "nudge").length, 1);
});
Deno.test("custom-ready: requester is told once when their custom lesson is approved", async () => {
  const w = world();
  w.db.tables.ai_job = [
    { id: "j1", kind: "custom_lesson", state: "done", requested_by: "u1", custom_topic_text: "Kafka", lesson_id: "L9", notified_at: null },
    { id: "j2", kind: "custom_lesson", state: "rejected", requested_by: "u2", custom_topic_text: "Nonsense", lesson_id: null, notified_at: null },
  ];
  await runCustomReady(asDb(w.db), w.bot);
  await runCustomReady(asDb(w.db), w.bot);
  const sends = w.bot.log.filter((l) => l.kind === "send");
  assertEquals(sends.length, 2);
  assertStringIncludes(sends.find((s) => s.chatId === 11)!.text!, "Kafka");
  assert(w.bot.buttons(sends.find((s) => s.chatId === 11)).some((b) => b.text.includes("Start")));
  assertStringIncludes(sends.find((s) => s.chatId === 12)!.text!, "couldn't");
});

Deno.test("custom-ready: a rejected first draft is retried once with a 'still working' note, then a kind final message", async () => {
  const w = world();
  w.db.tables.ai_job = [
    { id: "j1", kind: "custom_lesson", state: "rejected", requested_by: "u1", custom_topic_text: "Docker", topic_id: "T1", lesson_id: null, notified_at: null },
  ];
  await runCustomReady(asDb(w.db), w.bot);
  const retry = w.db.rows("ai_job").find((j) => j.id !== "j1")!;
  assertEquals(retry.state, "write");
  assertEquals(retry.topic_id, "T1");
  assertEquals(retry.requested_by, "u1");
  assertStringIncludes(w.bot.log.at(-1)!.text!, "Still working");
  assert(!w.bot.log.at(-1)!.text!.includes("rephras"));
  // the retry fails too → final message, no third job
  retry.state = "failed";
  retry.notified_at = null;
  await runCustomReady(asDb(w.db), w.bot);
  assertEquals(w.db.rows("ai_job").length, 2);
  assertStringIncludes(w.bot.log.at(-1)!.text!, "ask again tomorrow");
});

Deno.test("dispatch: news is added to the daily card for users with news on, with the feed's real link", async () => {
  const w = world();
  const today = new Date().toISOString().slice(0, 10);
  w.db.tables.topic = [{ id: "t1", field: "automation" }];
  w.db.tables.user_topic = [{ user_id: "u1", topic_id: "t1" }, { user_id: "u2", topic_id: "t1" }];
  w.db.rows("app_user")[0].news_enabled = true;
  w.db.rows("app_user")[1].news_enabled = false;
  w.db.tables.news_item = [{ id: "n1", url: "https://example.com/pw2", title: "PW2" }];
  w.db.tables.daily_news = [{ field: "automation", day: today, news_item_id: "n1", headline: "Playwright 2.0 brings AI test generation", summary: "It adds an AI test generator.", why_it_matters: "Less boilerplate.", status: "approved" }];
  await runDispatch(asDb(w.db), w.bot, { pause: () => Promise.resolve() });
  const toU1 = w.bot.log.find((l) => l.chatId === 11)!.text!;
  const toU2 = w.bot.log.find((l) => l.chatId === 12)!.text!;
  assertStringIncludes(toU1, "Playwright 2.0 brings AI test generation");
  assertStringIncludes(toU1, 'href="https://example.com/pw2"');
  assert(!toU2.includes("Playwright"), "news off → no news");
});
