import { assert, assertEquals } from "@std/assert";
import { planBankJobs } from "../_shared/lesson/planner.ts";
import { handleScheduler } from "../scheduler/handler.ts";
import { asDb, FakeDb } from "./fakes.ts";

Deno.env.set("CRON_SECRET", "cron-secret-value-1");

const topic = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, slug: id, name: id, field: "qa", status: "active", weight: 1, concepts: [], ...extra });
const approved = (topicId: string, n: number, level = "intermediate") =>
  Array.from({ length: n }, (_, i) => ({ id: `${topicId}-l${i}`, topic_id: topicId, level, status: "approved", title: `t${i}` }));

// ---- planner -------------------------------------------------------------------
Deno.test("planner: topic with 14 approved lessons gets no job", async () => {
  const db = new FakeDb({ topic: [topic("a")], lesson: approved("a", 14) });
  const r = await planBankJobs(asDb(db));
  assertEquals(r.created.length, 0);
});
Deno.test("planner: empty topic gets a job", async () => {
  const db = new FakeDb({ topic: [topic("a")] });
  const r = await planBankJobs(asDb(db));
  assertEquals(r.created, [{ topicId: "a", level: "intermediate" }]);
  assertEquals(db.rows("ai_job")[0].kind, "bank_lesson");
  assertEquals(db.rows("ai_job")[0].state, "write");
});
Deno.test("planner: open job counts toward the target", async () => {
  const db = new FakeDb({
    topic: [topic("a")], lesson: approved("a", 13),
    ai_job: [{ id: "j", topic_id: "a", level: "intermediate", state: "review", kind: "bank_lesson" }],
  });
  assertEquals((await planBankJobs(asDb(db))).created.length, 0);
});
Deno.test("planner: respects maxNewJobs", async () => {
  const db = new FakeDb({ topic: [topic("a"), topic("b"), topic("c"), topic("d")] });
  assertEquals((await planBankJobs(asDb(db), { maxNewJobs: 2 })).created.length, 2);
});
Deno.test("planner: no new jobs when queue already has 6 open", async () => {
  const db = new FakeDb({
    topic: [topic("a")],
    ai_job: Array.from({ length: 6 }, (_, i) => ({ id: `j${i}`, topic_id: "z", level: "intermediate", state: "write", kind: "bank_lesson" })),
  });
  assertEquals((await planBankJobs(asDb(db))).created.length, 0);
});
Deno.test("planner: followed topics outrank unfollowed when users exist", async () => {
  const db = new FakeDb({
    topic: [topic("a"), topic("b")],
    app_user: [{ id: "u1", paused: false }],
    user_topic: [{ user_id: "u1", topic_id: "b", level: "intermediate" }],
  });
  const r = await planBankJobs(asDb(db), { maxNewJobs: 1 });
  assertEquals(r.created[0].topicId, "b");
});
Deno.test("planner: beginner followers produce beginner jobs", async () => {
  const db = new FakeDb({
    topic: [topic("a")],
    app_user: [{ id: "u1", paused: false }],
    user_topic: [{ user_id: "u1", topic_id: "a", level: "beginner" }],
  });
  const r = await planBankJobs(asDb(db));
  assertEquals(r.created, [{ topicId: "a", level: "beginner" }]);
});
Deno.test("planner: lessons completed by every follower don't count as stock", async () => {
  const db = new FakeDb({
    topic: [topic("a")], lesson: approved("a", 14),
    app_user: [{ id: "u1", paused: false }],
    user_topic: [{ user_id: "u1", topic_id: "a", level: "intermediate" }],
    user_lesson: [{ user_id: "u1", lesson_id: "a-l0", completed_at: "2026-11-28" }],
  });
  assertEquals((await planBankJobs(asDb(db))).created.length, 1);
});
Deno.test("planner: retired and pending topics ignored", async () => {
  const db = new FakeDb({ topic: [topic("a", { status: "retired" }), topic("b", { status: "pending" })] });
  assertEquals((await planBankJobs(asDb(db))).created.length, 0);
});
Deno.test("planner: higher weight topic chosen first", async () => {
  const db = new FakeDb({ topic: [topic("a", { weight: 1 }), topic("b", { weight: 2 })] });
  assertEquals((await planBankJobs(asDb(db), { maxNewJobs: 1 })).created[0].topicId, "b");
});
Deno.test("planner: hidden/rejected lessons don't count as stock", async () => {
  const db = new FakeDb({
    topic: [topic("a")],
    lesson: approved("a", 14).map((l, i) => (i < 2 ? { ...l, status: "hidden" } : l)),
  });
  assertEquals((await planBankJobs(asDb(db))).created.length, 1);
});

// ---- scheduler HTTP contract ----------------------------------------------------
const post = (body: unknown, secret?: string) =>
  new Request("http://x/scheduler", {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { "x-cron-secret": secret } : {}) },
    body: JSON.stringify(body),
  });

Deno.test("scheduler: missing secret → 401", async () => {
  const res = await handleScheduler(post({ job: "ai-jobs" }), { db: asDb(new FakeDb()) });
  assertEquals(res.status, 401);
});
Deno.test("scheduler: wrong secret → 401", async () => {
  const res = await handleScheduler(post({ job: "ai-jobs" }, "nope"), { db: asDb(new FakeDb()) });
  assertEquals(res.status, 401);
});
Deno.test("scheduler: GET → 405", async () => {
  const res = await handleScheduler(new Request("http://x/scheduler", { method: "GET" }), { db: asDb(new FakeDb()) });
  assertEquals(res.status, 405);
});
Deno.test("scheduler: unknown job → 400", async () => {
  const res = await handleScheduler(post({ job: "nope" }, "cron-secret-value-1"), { db: asDb(new FakeDb()) });
  assertEquals(res.status, 400);
});
Deno.test("scheduler: malformed body → 400", async () => {
  const req = new Request("http://x/scheduler", {
    method: "POST", headers: { "x-cron-secret": "cron-secret-value-1" }, body: "{not json",
  });
  assertEquals((await handleScheduler(req, { db: asDb(new FakeDb()) })).status, 400);
});
Deno.test("scheduler: ai-jobs with empty queue → 200 skipped", async () => {
  const db = new FakeDb();
  db.rpcHandlers.ai_job_claim = () => [];
  const res = await handleScheduler(post({ job: "ai-jobs" }, "cron-secret-value-1"), { db: asDb(db) });
  assertEquals(res.status, 200);
  assertEquals((await res.json()).status, "skipped");
  assertEquals(db.rows("job_run")[0].status, "skipped");
});
Deno.test("scheduler: ai-jobs advances at most 3 jobs per run", async () => {
  const db = new FakeDb();
  let claims = 0;
  db.rpcHandlers.ai_job_claim = () => (claims++, [{ id: `j${claims}`, state: "write" }]);
  let advanced = 0;
  const res = await handleScheduler(post({ job: "ai-jobs" }, "cron-secret-value-1"), {
    db: asDb(db), advance: () => (advanced++, Promise.resolve({ state: "review" as const, note: "written" })),
  });
  assertEquals(res.status, 200);
  assertEquals(advanced, 3);
});
Deno.test("scheduler: bank-plan runs planner", async () => {
  const db = new FakeDb({ topic: [topic("a")] });
  const res = await handleScheduler(post({ job: "bank-plan" }, "cron-secret-value-1"), { db: asDb(db) });
  assertEquals(res.status, 200);
  assertEquals(db.rows("ai_job").length, 1);
});
Deno.test("scheduler: cleanup removes expired rows and unlocks stale jobs", async () => {
  const old = "2020-01-01T00:00:00.000Z";
  const db = new FakeDb({
    callback_action: [{ token: "a", expires_at: old }, { token: "b", expires_at: "2099-01-01T00:00:00.000Z" }],
    ai_call_log: [{ id: "1", at: old }],
    event: [{ id: "1", at: old }],
    alert_log: [{ id: "1", sent_at: old }],
    job_run: [{ id: "1", started_at: old, job: "x", status: "ok" }],
    ai_job: [{ id: "j", state: "review", locked_until: old }],
  });
  const res = await handleScheduler(post({ job: "cleanup" }, "cron-secret-value-1"), { db: asDb(db) });
  assertEquals(res.status, 200);
  assertEquals(db.rows("callback_action").map((r) => r.token), ["b"]);
  assertEquals(db.rows("ai_call_log").length, 0);
  assertEquals(db.rows("event").length, 0);
  assertEquals(db.rows("alert_log").length, 0);
  assert(db.rows("job_run").every((r) => r.id !== "1"));
  assertEquals(db.rows("ai_job")[0].locked_until, null);
});
Deno.test("scheduler: a crashing job still returns 200 with status error (cron must not retry-storm)", async () => {
  const db = new FakeDb();
  db.rpcHandlers.ai_job_claim = () => {
    throw new Error("db down");
  };
  const res = await handleScheduler(post({ job: "ai-jobs" }, "cron-secret-value-1"), { db: asDb(db) });
  assertEquals(res.status, 200);
  assertEquals((await res.json()).status, "error");
});

Deno.test("scheduler: the same job is not advanced twice in one run", async () => {
  const db = new FakeDb();
  db.rpcHandlers.ai_job_claim = () => [{ id: "same", state: "write" }];
  let advanced = 0;
  await handleScheduler(post({ job: "ai-jobs" }, "cron-secret-value-1"), {
    db: asDb(db), advance: () => (advanced++, Promise.resolve({ state: "write" as const, note: "all_failed" })),
  });
  assertEquals(advanced, 1);
});

Deno.test("scheduler: model-discovery job is accepted and runs discovery", async () => {
  const db = new FakeDb();
  let ran = 0;
  const res = await handleScheduler(post({ job: "model-discovery" }, "cron-secret-value-1"), {
    db: asDb(db), discover: () => (ran++, Promise.resolve({})),
  });
  assertEquals(res.status, 200);
  assertEquals(ran, 1);
});

Deno.test("scheduler: ai-jobs passes a deadline under 60s to each step", async () => {
  const db = new FakeDb();
  let n = 0;
  db.rpcHandlers.ai_job_claim = () => [{ id: `j${++n}`, state: "write" }];
  let deadline = 0;
  const t0 = Date.now();
  await handleScheduler(post({ job: "ai-jobs" }, "cron-secret-value-1"), {
    db: asDb(db), advance: (_d, _j, dl) => ((deadline = dl ?? 0), Promise.resolve({ state: "review" as const, note: "x" })),
  });
  assert(deadline > t0 && deadline - t0 <= 60_000, String(deadline - t0));
});

Deno.test("scheduler: after a step, other jobs are claimed (already-seen ids are excluded)", async () => {
  const db = new FakeDb();
  const queue = ["a", "b", "c"];
  db.rpcHandlers.ai_job_claim = (args) => {
    const ex = (args.p_exclude as string[] | undefined) ?? [];
    const id = queue.find((q) => !ex.includes(q));
    return id ? [{ id, state: "write" }] : [];
  };
  const done: string[] = [];
  await handleScheduler(post({ job: "ai-jobs" }, "cron-secret-value-1"), {
    db: asDb(db), advance: (_d, j) => (done.push(j.id), Promise.resolve({ state: "review" as const, note: "x" })),
  });
  assertEquals(done, ["a", "b", "c"]);
});

Deno.test("scheduler: cleanup marks job runs stuck in 'running' as error", async () => {
  const db = new FakeDb({ job_run: [{ id: "r1", job: "ai-jobs", status: "running", started_at: new Date(Date.now() - 20 * 60_000).toISOString() }] });
  await handleScheduler(post({ job: "cleanup" }, "cron-secret-value-1"), { db: asDb(db) });
  assertEquals(db.rows("job_run").find((r) => r.id === "r1")!.status, "error");
});

Deno.test("scheduler: daily-report sends the report to the owner", async () => {
  Deno.env.set("OWNER_TELEGRAM_ID", "6676414504");
  const db = new FakeDb();
  const sent: { to: string; text: string }[] = [];
  const res = await handleScheduler(post({ job: "daily-report" }, "cron-secret-value-1"), {
    db: asDb(db), send: (to, text) => (sent.push({ to: String(to), text }), Promise.resolve({ ok: true, status: 200 })),
  });
  assertEquals(res.status, 200);
  assertEquals(sent.length, 1);
  assertEquals(sent[0].to, "6676414504");
  assert(sent[0].text.includes("daily report"));
});

import { FakeBot } from "./fake_bot.ts";
Deno.test("scheduler: dispatch, nudge and custom-ready jobs are accepted and use the bot", async () => {
  for (const job of ["dispatch", "nudge", "custom-ready"]) {
    const db = new FakeDb();
    db.rpcHandlers.users_due_for_delivery = () => [];
    db.rpcHandlers.users_due_for_nudge = () => [];
    const res = await handleScheduler(post({ job }, "cron-secret-value-1"), { db: asDb(db), bot: new FakeBot() });
    assertEquals(res.status, 200, job);
  }
});
Deno.test("scheduler: bot-setup registers the webhook with the secret and sets commands", async () => {
  Deno.env.set("TELEGRAM_BOT_TOKEN", "FAKE_TEST_BOT_TOKEN_NOT_REAL");
  Deno.env.set("TELEGRAM_WEBHOOK_SECRET", "wh-secret-123456");
  Deno.env.set("SUPABASE_URL", "https://proj.supabase.co");
  const calls: { method: string; body: string }[] = [];
  const fakeFetch = (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ method: u.split("/").pop()!, body: typeof init?.body === "string" ? init.body : "" });
    if (u.endsWith(".png")) return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    return Promise.resolve(new Response('{"ok":true,"result":true}', { status: 200 }));
  };
  const res = await handleScheduler(post({ job: "bot-setup" }, "cron-secret-value-1"), { db: asDb(new FakeDb()), bot: new FakeBot(), fetch: fakeFetch });
  assertEquals(res.status, 200);
  const hook = calls.find((c) => c.method === "setWebhook")!;
  assert(hook.body.includes("https://proj.supabase.co/functions/v1/telegram-webhook"));
  assert(hook.body.includes("wh-secret-123456"));
  assert(calls.some((c) => c.method === "setMyCommands"));
  const menu = calls.find((c) => c.method === "setChatMenuButton")!;
  assert(menu.body.includes("asifarefinbonny.github.io/DailyCommit/app/"), "menu button opens the Mini App");
  const detail = JSON.stringify(await res.json());
  assert(!detail.includes("FAKE_TEST_BOT_TOKEN"), "token never in the response");
});

Deno.test("scheduler: cleanup removes rate counters older than 2 days", async () => {
  const db = new FakeDb({ rate_counter: [
    { key: "old", created_at: "2020-01-01T00:00:00.000Z" }, { key: "new", created_at: new Date().toISOString() },
  ] });
  await handleScheduler(post({ job: "cleanup" }, "cron-secret-value-1"), { db: asDb(db) });
  assertEquals(db.rows("rate_counter").map((r) => r.key), ["new"]);
});
Deno.test("planner: What's-new (news) topics never get generic bank lessons", async () => {
  const db = new FakeDb({
    topic: [topic("wn", { source: "news" }), topic("b", { source: "config" })],
    app_user: [{ id: "u1", paused: false }],
    user_topic: [{ user_id: "u1", topic_id: "wn", level: "intermediate" }, { user_id: "u1", topic_id: "b", level: "intermediate" }],
  });
  const r = await planBankJobs(asDb(db), { maxNewJobs: 5 });
  assert(r.created.every((c) => c.topicId !== "wn"));
});
