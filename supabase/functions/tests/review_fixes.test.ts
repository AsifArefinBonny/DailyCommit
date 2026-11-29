import { assert, assertEquals, assertFalse } from "@std/assert";
import { callAI } from "../_shared/ai/router.ts";
import { advanceJob, type AiJob } from "../_shared/lesson/pipeline.ts";
import { planBankJobs } from "../_shared/lesson/planner.ts";
import { answersMatch } from "../_shared/lesson/grade.ts";
import { ReviewResultSchema } from "../_shared/lesson/schema.ts";
import { classifyHttpError } from "../_shared/errors.ts";
import type { CompletionResult } from "../_shared/ai/client.ts";
import type { ProviderDef } from "../_shared/config/providers.ts";
import { asDb, FakeDb } from "./fakes.ts";

Deno.env.set("OWNER_TELEGRAM_ID", "6676414504");
Deno.env.set("RF_KEY", "rf-secret-key-123");
Deno.env.set("RF2_KEY", "rf2-secret-key-456");

const P: ProviderDef = {
  id: "groq", baseUrl: "https://rf.test/v1", apiKeyEnv: "RF_KEY", dailyRequestLimit: 100, perMinuteLimit: 10,
  supportsJsonMode: true, quotaScope: "model",
  models: [{ id: "m1", roles: ["writer", "reviewer"], family: "f1" }, { id: "m2", roles: ["writer", "reviewer"], family: "f2" }],
};
const Q: ProviderDef = { ...P, id: "gemini", apiKeyEnv: "RF2_KEY", models: [{ id: "g1", roles: ["writer", "reviewer"], family: "g" }] };
const base = { purpose: "bank_write" as const, bucket: "bank" as const, role: "writer" as const, messages: [{ role: "user" as const, content: "x" }] };
const OK: CompletionResult = { ok: true, text: "{}", latencyMs: 1 };
const noSleep = () => Promise.resolve();
const okNotify = () => Promise.resolve("sent" as const);
function bdb(seed: Record<string, Record<string, unknown>[]> = {}, reserve = true) {
  const db = new FakeDb(seed);
  db.rpcHandlers.ai_budget_ensure = () => null;
  db.rpcHandlers.ai_budget_reserve = () => reserve;
  return db;
}

// I1 — deadline-shortened timeouts don't poison providers; stale failure counters reset
Deno.test("I1: a timeout on a deadline-shortened call is not a provider failure", async () => {
  const db = bdb({ ai_provider_state: [{ provider: "groq", disabled_until: null, consecutive_failures: 2 }] });
  await callAI(asDb(db), { ...base, deadline: Date.now() + 8_000 }, {
    providers: [P], sleep: noSleep, notify: okNotify,
    complete: () => Promise.resolve({ ok: false, cls: "timeout", reason: "no response", latencyMs: 8000 } as CompletionResult),
  });
  const st = db.rows("ai_provider_state").find((s) => s.provider === "groq")!;
  assertEquals(st.consecutive_failures, 2);
  assertEquals(st.disabled_until ?? null, null);
});
Deno.test("I1: failure counter starts fresh once a pause has expired", async () => {
  const db = bdb({ ai_provider_state: [{ provider: "groq", disabled_until: "2026-11-28T00:00:00.000Z", consecutive_failures: 3 }] });
  await callAI(asDb(db), base, {
    providers: [P], sleep: noSleep, notify: okNotify, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: (_p, m) => Promise.resolve(m === "m1"
      ? { ok: false, cls: "model_unavailable", reason: "503", httpStatus: 503, latencyMs: 1 } as CompletionResult : OK),
  });
  const st = db.rows("ai_provider_state").find((s) => s.provider === "groq")!;
  assert(!st.disabled_until || String(st.disabled_until) < "2026-11-29", "should not be re-paused by one blip");
});

// I2 — a stuck job doesn't block the queue
Deno.test("I2: no_budget / all_failed steps back off the job instead of unlocking it", async () => {
  const db = new FakeDb({
    topic: [{ id: "t1", slug: "s", name: "S", field: "qa", concepts: [], status: "active" }],
    lesson: [],
    ai_job: [{ id: "j1", kind: "custom_lesson", topic_id: "t1", level: "intermediate", state: "write", attempts: 0 }],
  });
  await advanceJob(asDb(db), db.rows("ai_job")[0] as unknown as AiJob, {
    callAI: () => Promise.resolve({ ok: false, reason: "no_budget", attempts: [] }),
  });
  const lu = db.rows("ai_job")[0].locked_until as string;
  assert(lu && new Date(lu).getTime() > Date.now() + 60_000, "backed off for a few minutes");
});

// I3 — exceptions after an AI step don't loop forever
Deno.test("I3: a crash inside a step is caught, counted, and eventually fails the job", async () => {
  const db = new FakeDb({
    topic: [], lesson: [],
    ai_job: [{ id: "j1", kind: "bank_lesson", topic_id: "missing", level: "intermediate", state: "write", attempts: 1 }],
  });
  const r = await advanceJob(asDb(db), db.rows("ai_job")[0] as unknown as AiJob, {
    callAI: () => Promise.resolve({ ok: true, text: "{}", provider: "groq", model: "m1", family: "f1" }),
  });
  assertEquals(r.note, "error");
  assertEquals(db.rows("ai_job")[0].state, "failed");
  assert(String(db.rows("ai_job")[0].last_error).length > 0);
});

// I4 — no budget is never silent
Deno.test("I4: no candidates / no budget alerts the owner", async () => {
  let alerts = 0;
  const r = await callAI(asDb(bdb({}, false)), base, {
    providers: [P], sleep: noSleep, notify: () => (alerts++, Promise.resolve("sent" as const)),
    complete: () => Promise.resolve(OK),
  });
  assert(!r.ok && r.reason === "no_budget");
  assertEquals(alerts, 1);
});

// I5 — planner stops feeding topics that keep failing
Deno.test("I5: planner skips (topic, level) with 3+ failed/rejected jobs in 24h", async () => {
  const recent = new Date().toISOString();
  const db = new FakeDb({
    topic: [{ id: "a", slug: "a", name: "a", field: "qa", status: "active", weight: 1, concepts: [] }],
    ai_job: [1, 2, 3].map((i) => ({ id: `f${i}`, topic_id: "a", level: "intermediate", state: i === 3 ? "rejected" : "failed", kind: "bank_lesson", updated_at: recent })),
  });
  assertEquals((await planBankJobs(asDb(db))).created.length, 0);
});

// Minors
Deno.test("minor: empty or [] reviewer answer never matches option 0", () => {
  assertFalse(answersMatch("mcq", 0, ""));
  assertFalse(answersMatch("mcq", 0, []));
});
Deno.test("minor: clarity 4.5 or '4' is accepted and rounded", () => {
  const r = ReviewResultSchema.parse({ answers: [], factual_errors: [], clarity: "4", usefulness: 4, too_long: false, notes: "" });
  assertEquals(r.clarity, 4);
  assertEquals(ReviewResultSchema.parse({ answers: [], factual_errors: [], clarity: 4.5, usefulness: 4, too_long: false, notes: "" }).clarity, 5);
});
Deno.test("cloudflare-style 403 'upgrade to paid' is a model problem, not an auth failure", () => {
  assertEquals(classifyHttpError(403, '{"errors":[{"message":"This model requires the Workers Paid plan. Upgrade"}]}').cls, "model_unavailable");
});
Deno.test("router: rate-limited model is backed off for a few minutes", async () => {
  const db = bdb();
  await callAI(asDb(db), base, {
    providers: [P], sleep: noSleep, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: (_p, m) => Promise.resolve(m === "m1" ? { ok: false, cls: "rate_limited", reason: "429", retryAfterSec: 60, latencyMs: 1 } as CompletionResult : OK),
  });
  const row = db.rows("ai_model").find((r) => r.model_id === "m1")!;
  assert(row && String(row.disabled_until) > "2026-11-29T10:01:00");
});

// Pacing — never burst a provider
Deno.test("pacing: a provider at 80% of its per-minute limit is skipped", async () => {
  const now = new Date();
  const recent = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, provider: "groq", at: new Date(now.getTime() - 5_000).toISOString() }));
  const called: string[] = [];
  await callAI(asDb(bdb({ ai_call_log: recent })), base, {
    providers: [P, Q], sleep: noSleep, complete: (p) => (called.push(p.id), Promise.resolve(OK)),
  });
  assertEquals(called, ["gemini"]);
});
Deno.test("pacing: among equally-good providers the least-used recently goes first", async () => {
  const now = Date.now();
  const recent = [1, 2, 3].map((i) => ({ id: `c${i}`, provider: "groq", at: new Date(now - 120_000).toISOString() }));
  const called: string[] = [];
  await callAI(asDb(bdb({ ai_call_log: recent })), base, {
    providers: [P, Q], sleep: noSleep, complete: (p) => (called.push(p.id), Promise.resolve(OK)),
  });
  assertEquals(called[0], "gemini");
});

Deno.test("busy model (503 high demand) is backed off briefly; provider is not paused", async () => {
  const db = bdb({ ai_provider_state: [{ provider: "groq", disabled_until: null, consecutive_failures: 2 }] });
  const r = await callAI(asDb(db), base, {
    providers: [P], sleep: noSleep, notify: okNotify, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: (_p, m) => Promise.resolve(m === "m1"
      ? { ok: false, cls: "model_unavailable", reason: "HTTP 503 high demand", httpStatus: 503, latencyMs: 1 } as CompletionResult : OK),
  });
  assert(r.ok);
  assertEquals(db.rows("ai_provider_state").find((s) => s.provider === "groq")?.disabled_until ?? null, null);
  const m1 = db.rows("ai_model").find((x) => x.model_id === "m1")!;
  assert(String(m1.disabled_until) > "2026-11-29T10:04:00" && String(m1.disabled_until) < "2026-11-29T11:00:00");
});
Deno.test("empty/invalid completion backs off that model, not the provider", async () => {
  const db = bdb();
  await callAI(asDb(db), base, {
    providers: [P], sleep: noSleep, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: (_p, m) => Promise.resolve(m === "m1" ? { ok: false, cls: "invalid_output", reason: "empty completion", latencyMs: 1 } as CompletionResult : OK),
  });
  assertEquals(db.rows("ai_provider_state").find((s) => s.provider === "groq")?.consecutive_failures ?? 0, 0);
  assert(db.rows("ai_model").find((x) => x.model_id === "m1")?.disabled_until);
});
Deno.test("writer retry is told exactly what was wrong last time", async () => {
  const db = new FakeDb({
    topic: [{ id: "t1", slug: "s", name: "S", field: "qa", concepts: ["c"], status: "active" }],
    lesson: [],
    ai_job: [{ id: "j1", kind: "bank_lesson", topic_id: "t1", level: "intermediate", state: "write", attempts: 1,
      last_error: "lesson invalid at steps.0.text: read step must be <= 60 words" }],
  });
  let prompt = "";
  await advanceJob(asDb(db), db.rows("ai_job")[0] as unknown as AiJob, {
    callAI: (_d, req) => ((prompt = req.messages.map((m) => m.content).join("\n")), Promise.resolve({ ok: false, reason: "no_budget", attempts: [] })),
  });
  assert(prompt.includes("read step must be <= 60 words"), "previous validation error fed back");
});

Deno.test("a slow model (timeout) is backed off; the provider is not paused", async () => {
  const db = bdb({ ai_provider_state: [{ provider: "groq", disabled_until: null, consecutive_failures: 2 }] });
  const r = await callAI(asDb(db), base, {
    providers: [P], sleep: noSleep, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: (_p, m) => Promise.resolve(m === "m1" ? { ok: false, cls: "timeout", reason: "no response in 35000 ms", latencyMs: 35000 } as CompletionResult : OK),
  });
  assert(r.ok);
  assertEquals(db.rows("ai_provider_state").find((s) => s.provider === "groq")?.disabled_until ?? null, null);
  assert(db.rows("ai_model").find((x) => x.model_id === "m1")?.disabled_until);
});
