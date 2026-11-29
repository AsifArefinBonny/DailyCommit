import { assert, assertEquals } from "@std/assert";
import { extractJson } from "../_shared/ai/json.ts";
import { chatCompletion, type CompletionResult } from "../_shared/ai/client.ts";
import { callAI } from "../_shared/ai/router.ts";
import type { ProviderDef } from "../_shared/config/providers.ts";
import type { ErrorClass } from "../_shared/errors.ts";
import { asDb, FakeDb } from "./fakes.ts";

Deno.env.set("OWNER_TELEGRAM_ID", "6676414504");
Deno.env.set("P1_KEY", "p1-secret-key-123");
Deno.env.set("P2_KEY", "p2-secret-key-456");
Deno.env.set("P3_KEY", "p3-secret-key-789");

// ---- extractJson ------------------------------------------------------------
Deno.test("json: fenced block", () => {
  assertEquals(extractJson('```json\n{"a":1}\n```'), { a: 1 });
});
Deno.test("json: prose around object", () => {
  assertEquals(extractJson('Sure! {"a":{"b":2}} hope this helps'), { a: { b: 2 } });
});
Deno.test("json: no json → null", () => {
  assertEquals(extractJson("no json"), null);
});
Deno.test("json: braces inside strings don't break matching", () => {
  assertEquals(extractJson('x {"code":"if (a) { b }"} y'), { code: "if (a) { b }" });
});
Deno.test("json: plain object", () => {
  assertEquals(extractJson('{"ok":true}'), { ok: true });
});
Deno.test("json: unbalanced → null", () => {
  assertEquals(extractJson('{"a": 1'), null);
});
Deno.test("json: top-level array is not accepted (we always want an object)", () => {
  assertEquals(extractJson("[1,2]"), null);
});

// ---- chatCompletion ---------------------------------------------------------------
const P1: ProviderDef = {
  id: "groq", baseUrl: "https://p1.test/v1", apiKeyEnv: "P1_KEY", dailyRequestLimit: 100,
  perMinuteLimit: 10, supportsJsonMode: true,
  models: [{ id: "m-llama", roles: ["writer", "reviewer", "helper"], family: "llama" }],
};
const P2: ProviderDef = {
  id: "gemini", baseUrl: "https://p2.test/v1", apiKeyEnv: "P2_KEY", dailyRequestLimit: 100,
  perMinuteLimit: 10, supportsJsonMode: true,
  models: [{ id: "m-gemini", roles: ["writer", "reviewer"], family: "gemini" }],
};
const P3: ProviderDef = {
  id: "openrouter", baseUrl: "https://p3.test/v1", apiKeyEnv: "P3_KEY", dailyRequestLimit: 100,
  perMinuteLimit: 10, supportsJsonMode: false,
  models: [{ id: "m-ds:free", roles: ["writer", "reviewer"], family: "deepseek" }],
};

const okBody = (text: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 5, completion_tokens: 7 } }), { status: 200 });

Deno.test("client: ok response parsed with usage", async () => {
  let auth = "";
  let body: Record<string, unknown> = {};
  const r = await chatCompletion(P1, "m-llama", [{ role: "user", content: "hi" }], { json: true }, (_u, init) => {
    auth = new Headers(init?.headers).get("Authorization") ?? "";
    body = JSON.parse(String(init?.body));
    return Promise.resolve(okBody("hello"));
  });
  assert(r.ok);
  if (r.ok) {
    assertEquals(r.text, "hello");
    assertEquals(r.promptTokens, 5);
    assertEquals(r.completionTokens, 7);
  }
  assertEquals(auth, "Bearer p1-secret-key-123");
  assertEquals((body.response_format as { type: string }).type, "json_object");
  assertEquals(body.model, "m-llama");
});
Deno.test("client: json mode omitted when provider doesn't support it", async () => {
  let body: Record<string, unknown> = {};
  await chatCompletion(P3, "m-ds:free", [{ role: "user", content: "x" }], { json: true }, (_u, init) => {
    body = JSON.parse(String(init?.body));
    return Promise.resolve(okBody("{}"));
  });
  assertEquals(body.response_format, undefined);
});
Deno.test("client: 400 about response_format retries once without it", async () => {
  let calls = 0;
  const r = await chatCompletion(P1, "m-llama", [{ role: "user", content: "x" }], { json: true }, (_u, init) => {
    calls++;
    const b = JSON.parse(String(init?.body));
    return Promise.resolve(
      b.response_format
        ? new Response('{"error":{"message":"response_format not supported"}}', { status: 400 })
        : okBody("{}"),
    );
  });
  assert(r.ok);
  assertEquals(calls, 2);
});
Deno.test("client: 400 'thinking not supported' retries once without reasoning fields", async () => {
  const P: ProviderDef = { ...P1, extraBody: { reasoning_effort: "low" } };
  const bodies: Record<string, unknown>[] = [];
  const r = await chatCompletion(P, "gemma-4-31b-it", [{ role: "user", content: "x" }],
    { extraBody: { reasoning: { effort: "low" } } }, (_u, init) => {
      const b = JSON.parse(String(init?.body));
      bodies.push(b);
      return Promise.resolve(
        b.reasoning_effort || b.reasoning
          ? new Response('[{"error":{"code":400,"message":"Thinking level is not supported for this model."}}]', { status: 400 })
          : okBody("{}"),
      );
    });
  assert(r.ok);
  assertEquals(bodies.length, 2);
  assertEquals(bodies[1].reasoning_effort, undefined);
  assertEquals(bodies[1].reasoning, undefined);
});
Deno.test("client: unrelated 400 does not retry", async () => {
  let calls = 0;
  const P: ProviderDef = { ...P1, extraBody: { reasoning_effort: "low" } };
  const r = await chatCompletion(P, "m", [], {}, () => {
    calls++;
    return Promise.resolve(new Response('{"error":{"message":"bad request: messages empty"}}', { status: 400 }));
  });
  assert(!r.ok);
  assertEquals(calls, 1);
});
Deno.test("client: 429 classified with retry-after", async () => {
  const r = await chatCompletion(P1, "m-llama", [], {}, () =>
    Promise.resolve(new Response('{"error":{"message":"slow down","metadata":{"retry_after":3}}}', { status: 429 })));
  assert(!r.ok);
  if (!r.ok) {
    assertEquals(r.cls, "rate_limited");
    assertEquals(r.retryAfterSec, 3);
    assertEquals(r.httpStatus, 429);
  }
});
Deno.test("client: fetch throw → network", async () => {
  const r = await chatCompletion(P1, "m-llama", [], {}, () => Promise.reject(new TypeError("dns fail")));
  assert(!r.ok && r.cls === "network");
});
Deno.test("client: slow response → timeout", async () => {
  const r = await chatCompletion(P1, "m-llama", [], { timeoutMs: 20 }, (_u, init) =>
    new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))));
  assert(!r.ok && r.cls === "timeout");
});
Deno.test("client: 200 with empty content → invalid_output", async () => {
  const r = await chatCompletion(P1, "m-llama", [], {}, () =>
    Promise.resolve(new Response('{"choices":[]}', { status: 200 })));
  assert(!r.ok && r.cls === "invalid_output");
});
Deno.test("client: missing API key → auth without calling fetch", async () => {
  let called = false;
  const r = await chatCompletion({ ...P1, apiKeyEnv: "NOPE_KEY" }, "m", [], {}, () => {
    called = true;
    return Promise.resolve(okBody("x"));
  });
  assert(!r.ok && r.cls === "auth");
  assertEquals(called, false);
});

// ---- router -----------------------------------------------------------------------
function budgetDb(seed: Record<string, Record<string, unknown>[]> = {}, deny: string[] = []) {
  const db = new FakeDb(seed);
  db.rpcHandlers.ai_budget_ensure = () => null;
  db.rpcHandlers.ai_budget_reserve = (a) => !deny.includes(String(a.p_provider));
  return db;
}
type Fake = (p: ProviderDef, model: string) => CompletionResult;
const complete = (f: Fake) => (p: ProviderDef, model: string) => Promise.resolve(f(p, model));
const OK = (text = "{}"): CompletionResult => ({ ok: true, text, latencyMs: 5 });
const ERR = (cls: ErrorClass, reason = "x"): CompletionResult => ({ ok: false, cls, reason, latencyMs: 5 });
const base = {
  purpose: "bank_write" as const, bucket: "bank" as const, role: "writer" as const,
  messages: [{ role: "user" as const, content: "x" }],
};
const noSleep = () => Promise.resolve();

Deno.test("router: falls back to next provider and logs both calls", async () => {
  const db = budgetDb();
  const r = await callAI(asDb(db), base, {
    providers: [P1, P2], sleep: noSleep,
    complete: complete((p) => (p.id === "groq" ? ERR("model_unavailable") : OK("done"))),
  });
  assert(r.ok);
  if (r.ok) assertEquals(r.provider, "gemini");
  assertEquals(db.rows("ai_call_log").map((l) => l.status), ["error", "ok"]);
  assertEquals(db.rows("ai_call_log")[0].error_class, "model_unavailable");
});
Deno.test("router: excludeProviders respected", async () => {
  const called: string[] = [];
  await callAI(asDb(budgetDb()), { ...base, excludeProviders: ["groq"] }, {
    providers: [P1, P2], sleep: noSleep,
    complete: complete((p) => (called.push(p.id), OK())),
  });
  assertEquals(called, ["gemini"]);
});
Deno.test("router: different family preferred", async () => {
  const called: string[] = [];
  await callAI(asDb(budgetDb()), { ...base, preferDifferentFamilyFrom: "llama" }, {
    providers: [P1, P2], sleep: noSleep,
    complete: complete((_p, m) => (called.push(m), OK())),
  });
  assertEquals(called[0], "m-gemini");
});
Deno.test("router: no budget anywhere → no_budget and no calls", async () => {
  let calls = 0;
  const r = await callAI(asDb(budgetDb({}, ["groq", "gemini"])), base, {
    providers: [P1, P2], sleep: noSleep, complete: complete(() => (calls++, OK())),
  });
  assert(!r.ok && r.reason === "no_budget");
  assertEquals(calls, 0);
});
Deno.test("router: auth error disables provider for the day and alerts once", async () => {
  const db = budgetDb();
  let alerts = 0;
  await callAI(asDb(db), base, {
    providers: [P1, P2], sleep: noSleep, now: () => new Date("2026-11-29T10:00:00Z"),
    notify: () => (alerts++, Promise.resolve("sent" as const)),
    complete: complete((p) => (p.id === "groq" ? ERR("auth") : OK())),
  });
  const st = db.rows("ai_provider_state").find((s) => s.provider === "groq")!;
  assertEquals(st.disabled_until, "2026-11-30T00:00:00.000Z");
  assertEquals(alerts, 1);
});
Deno.test("router: disabled provider is skipped", async () => {
  const db = budgetDb({
    ai_provider_state: [{ provider: "groq", disabled_until: "2026-11-30T00:00:00.000Z", consecutive_failures: 0 }],
  });
  const called: string[] = [];
  await callAI(asDb(db), base, {
    providers: [P1, P2], sleep: noSleep, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: complete((p) => (called.push(p.id), OK())),
  });
  assertEquals(called, ["gemini"]);
});
Deno.test("router: third consecutive failure disables provider", async () => {
  const db = budgetDb({
    ai_provider_state: [{ provider: "groq", disabled_until: null, consecutive_failures: 2 }],
  });
  let alerts = 0;
  await callAI(asDb(db), base, {
    providers: [P1, P2], sleep: noSleep, now: () => new Date("2026-11-29T10:00:00Z"),
    notify: () => (alerts++, Promise.resolve("sent" as const)),
    complete: complete((p) => (p.id === "groq" ? ERR("network") : OK())),
  });
  const st = db.rows("ai_provider_state").find((s) => s.provider === "groq")!;
  assertEquals(st.consecutive_failures, 3);
  assert(st.disabled_until);
  assertEquals(alerts, 1);
});
Deno.test("router: success resets consecutive failures", async () => {
  const db = budgetDb({ ai_provider_state: [{ provider: "groq", disabled_until: null, consecutive_failures: 2 }] });
  await callAI(asDb(db), base, { providers: [P1], sleep: noSleep, complete: complete(() => OK()) });
  assertEquals(db.rows("ai_provider_state")[0].consecutive_failures, 0);
});
Deno.test("router: short rate limit retried once on same model", async () => {
  let n = 0;
  let slept = 0;
  const r = await callAI(asDb(budgetDb()), base, {
    providers: [P1], sleep: (ms) => ((slept = ms), Promise.resolve()),
    complete: complete(() => (++n === 1 ? { ok: false, cls: "rate_limited", reason: "x", retryAfterSec: 2, latencyMs: 1 } : OK())),
  });
  assert(r.ok);
  assertEquals(n, 2);
  assertEquals(slept, 2000);
});
Deno.test("router: long rate limit moves to next provider instead of waiting", async () => {
  let slept = false;
  const r = await callAI(asDb(budgetDb()), base, {
    providers: [P1, P2], sleep: () => ((slept = true), Promise.resolve()),
    complete: complete((p) => p.id === "groq"
      ? { ok: false, cls: "rate_limited", reason: "x", retryAfterSec: 60, latencyMs: 1 }
      : OK()),
  });
  assert(r.ok && r.provider === "gemini");
  assertEquals(slept, false);
});
Deno.test("router: all fail → all_failed with attempts", async () => {
  const r = await callAI(asDb(budgetDb()), base, {
    providers: [P1, P2, P3], sleep: noSleep, complete: complete(() => ERR("model_unavailable")),
  });
  assert(!r.ok && r.reason === "all_failed");
  if (!r.ok) assertEquals(r.attempts.length, 3);
});
Deno.test("router: at most 4 attempts", async () => {
  const many: ProviderDef[] = [1, 2, 3, 4, 5].map((i) => ({ ...P1, id: `p${i}` as never, models: [{ id: `m${i}`, roles: ["writer"], family: `f${i}` }] }));
  let n = 0;
  await callAI(asDb(budgetDb()), base, {
    providers: many, sleep: noSleep, complete: complete(() => (n++, ERR("model_unavailable"))),
  });
  assertEquals(n, 4);
});
Deno.test("router: provider without key is skipped", async () => {
  const called: string[] = [];
  await callAI(asDb(budgetDb()), base, {
    providers: [{ ...P1, apiKeyEnv: "MISSING_KEY" }, P2], sleep: noSleep,
    complete: complete((p) => (called.push(p.id), OK())),
  });
  assertEquals(called, ["gemini"]);
});
Deno.test("router: role filter — helper-only request never uses writer-only model", async () => {
  const called: string[] = [];
  await callAI(asDb(budgetDb()), { ...base, role: "helper" }, {
    providers: [P2, P1], sleep: noSleep, complete: complete((_p, m) => (called.push(m), OK())),
  });
  assertEquals(called, ["m-llama"]);
});
Deno.test("router: error message stored redacted", async () => {
  const db = budgetDb();
  await callAI(asDb(db), base, {
    providers: [P1, P2], sleep: noSleep,
    complete: complete((p) => (p.id === "groq" ? ERR("auth", "bad key p1-secret-key-123") : OK())),
    notify: () => Promise.resolve("sent" as const),
  });
  const msg = String(db.rows("ai_call_log")[0].error_message);
  assert(!msg.includes("p1-secret-key-123"), msg);
});
Deno.test("router: quota_exhausted disables provider for the day", async () => {
  const db = budgetDb();
  await callAI(asDb(db), base, {
    providers: [P1, P2], sleep: noSleep, now: () => new Date("2026-11-29T10:00:00Z"),
    notify: () => Promise.resolve("sent" as const),
    complete: complete((p) => (p.id === "groq" ? ERR("quota_exhausted") : OK())),
  });
  assertEquals(db.rows("ai_provider_state").find((s) => s.provider === "groq")!.disabled_until, "2026-11-30T00:00:00.000Z");
});
Deno.test("router: log rows carry purpose, bucket, job id", async () => {
  const db = budgetDb();
  await callAI(asDb(db), { ...base, jobId: "job-1" }, { providers: [P1], sleep: noSleep, complete: complete(() => OK()) });
  const row = db.rows("ai_call_log")[0];
  assertEquals([row.purpose, row.bucket, row.job_id, row.provider, row.model], ["bank_write", "bank", "job-1", "groq", "m-llama"]);
});

Deno.test("router: a 404 retired model doesn't count against the provider; next model of same provider tried", async () => {
  const two: ProviderDef = { ...P1, models: [
    { id: "gone", roles: ["writer"], family: "llama" },
    { id: "alive", roles: ["writer"], family: "gpt-oss" },
  ] };
  const db = budgetDb({ ai_provider_state: [{ provider: "groq", disabled_until: null, consecutive_failures: 2 }] });
  let alerts = 0;
  const r = await callAI(asDb(db), base, {
    providers: [two], sleep: noSleep, notify: () => (alerts++, Promise.resolve("sent" as const)),
    complete: complete((_p, m) => m === "gone"
      ? { ok: false, cls: "model_unavailable", reason: "HTTP 404: no longer available", httpStatus: 404, latencyMs: 1 }
      : OK()),
  });
  assert(r.ok && r.model === "alive");
  const st = db.rows("ai_provider_state")[0];
  assertEquals(st.disabled_until ?? null, null);
  assertEquals(alerts, 1, "owner told the model id is stale");
});

Deno.test("router: a model failing 3 times in a row rests until 00:00 UTC", async () => {
  const two: ProviderDef = { ...P1, models: [
    { id: "flaky", roles: ["writer"], family: "llama" },
    { id: "alive", roles: ["writer"], family: "gpt-oss" },
  ] };
  const db = budgetDb({ ai_model: [{ provider: "groq", model_id: "flaky", status: "active", source: "config", disabled_until: null, fail_streak: 2 }] });
  const now = new Date("2026-11-29T10:00:00Z");
  const r = await callAI(asDb(db), base, {
    providers: [two], sleep: noSleep, now: () => now,
    complete: complete((_p, m) => m === "flaky" ? ERR("invalid_output") : OK()),
  });
  assert(r.ok && r.model === "alive");
  const row = db.rows("ai_model").find((x) => x.model_id === "flaky")!;
  assertEquals(row.fail_streak, 3);
  assertEquals(row.disabled_until, "2026-11-30T00:00:00.000Z");
});
Deno.test("router: first model failure is a short backoff and counts the streak", async () => {
  const two: ProviderDef = { ...P1, models: [
    { id: "flaky", roles: ["writer"], family: "llama" },
    { id: "alive", roles: ["writer"], family: "gpt-oss" },
  ] };
  const db = budgetDb();
  const now = new Date("2026-11-29T10:00:00Z");
  await callAI(asDb(db), base, {
    providers: [two], sleep: noSleep, now: () => now,
    complete: complete((_p, m) => m === "flaky" ? ERR("invalid_output") : OK()),
  });
  const row = db.rows("ai_model").find((x) => x.model_id === "flaky")!;
  assertEquals(row.fail_streak, 1);
  assertEquals(row.disabled_until, "2026-11-29T10:10:00.000Z");
});
Deno.test("router: success resets a model's failure streak", async () => {
  const db = budgetDb({ ai_model: [{ provider: "groq", model_id: P1.models[0].id, status: "active", source: "config", disabled_until: null, fail_streak: 2 }] });
  const r = await callAI(asDb(db), base, { providers: [P1], sleep: noSleep, complete: complete(() => OK()) });
  assert(r.ok);
  assertEquals(db.rows("ai_model")[0].fail_streak, 0);
});
Deno.test("router: skipModels are never used, even if discovered", async () => {
  const p: ProviderDef = { ...P1, skipModels: ["bad:free"], models: [{ id: "good", roles: ["writer"], family: "llama" }] };
  const db = budgetDb({ ai_model: [{ provider: "groq", model_id: "bad:free", status: "active", source: "discovered", roles: ["writer"], family: "gemma", disabled_until: null }] });
  const used: string[] = [];
  await callAI(asDb(db), base, { providers: [p], sleep: noSleep, complete: complete((_p, m) => (used.push(m), ERR("timeout"))) });
  assert(!used.includes("bad:free"));
});

// ---- deadlines and per-provider request extras ------------------------------------
Deno.test("client: provider and model extraBody are merged into the request", async () => {
  let body: Record<string, unknown> = {};
  const p = { ...P1, extraBody: { reasoning_effort: "low" } };
  await chatCompletion(p, "m-llama", [], { extraBody: { top_p: 0.9 } }, (_u, init) => {
    body = JSON.parse(String(init?.body));
    return Promise.resolve(okBody("x"));
  });
  assertEquals(body.reasoning_effort, "low");
  assertEquals(body.top_p, 0.9);
  assertEquals(body.max_tokens, 4000);
});
Deno.test("router: no call is started once the deadline has passed", async () => {
  let calls = 0;
  const r = await callAI(asDb(budgetDb()), { ...base, deadline: Date.now() - 1 }, {
    providers: [P1, P2], sleep: noSleep, complete: complete(() => (calls++, OK())),
  });
  assertEquals(calls, 0);
  assert(!r.ok && r.reason === "all_failed");
});
Deno.test("router: per-call timeout shrinks to fit the remaining deadline", async () => {
  let timeout = 0;
  await callAI(asDb(budgetDb()), { ...base, deadline: Date.now() + 20_000 }, {
    providers: [P1], sleep: noSleep,
    complete: (_p, _m, _msgs, o) => ((timeout = o.timeoutMs ?? 0), Promise.resolve(OK())),
  });
  assert(timeout > 0 && timeout <= 20_000, String(timeout));
});

Deno.test("client: {ENV} placeholders in baseUrl are filled from env", async () => {
  Deno.env.set("TEST_ACCOUNT_ID", "acct123");
  let url = "";
  await chatCompletion({ ...P1, baseUrl: "https://api.test/accounts/{TEST_ACCOUNT_ID}/ai/v1" }, "m", [], {}, (u) => {
    url = String(u);
    return Promise.resolve(okBody("x"));
  });
  assertEquals(url, "https://api.test/accounts/acct123/ai/v1/chat/completions");
});
Deno.test("client: missing placeholder env → auth error without a call", async () => {
  let called = false;
  const r = await chatCompletion({ ...P1, baseUrl: "https://api.test/{NOPE_ACCOUNT}/v1" }, "m", [], {}, () => {
    called = true;
    return Promise.resolve(okBody("x"));
  });
  assert(!r.ok && r.cls === "auth");
  assertEquals(called, false);
});
