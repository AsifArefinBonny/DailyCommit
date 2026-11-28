import { assert, assertEquals } from "@std/assert";
import { classifyModel, discoverModels, familyFromId } from "../_shared/ai/discovery.ts";
import { callAI } from "../_shared/ai/router.ts";
import type { CompletionResult } from "../_shared/ai/client.ts";
import type { ProviderDef } from "../_shared/config/providers.ts";
import { asDb, FakeDb } from "./fakes.ts";

Deno.env.set("OWNER_TELEGRAM_ID", "6676414504");
Deno.env.set("D_OR_KEY", "or-secret-key-123");
Deno.env.set("D_GQ_KEY", "gq-secret-key-456");
Deno.env.set("D_GM_KEY", "gm-secret-key-789");

const OR: ProviderDef = {
  id: "openrouter", baseUrl: "https://or.test/v1", apiKeyEnv: "D_OR_KEY", dailyRequestLimit: 45,
  perMinuteLimit: 10, supportsJsonMode: false, quotaScope: "account",
  models: [{ id: "nvidia/nemotron-3-ultra-550b-a55b:free", roles: ["writer", "reviewer"], family: "nemotron" }],
};
const GQ: ProviderDef = {
  id: "groq", baseUrl: "https://gq.test/v1", apiKeyEnv: "D_GQ_KEY", dailyRequestLimit: 900,
  perMinuteLimit: 25, supportsJsonMode: true, quotaScope: "model",
  models: [
    { id: "retired-model", roles: ["writer", "reviewer"], family: "llama" },
    { id: "openai/gpt-oss-120b", roles: ["writer", "reviewer", "helper"], family: "gpt-oss" },
  ],
};
const GM: ProviderDef = {
  id: "gemini", baseUrl: "https://gm.test/v1", apiKeyEnv: "D_GM_KEY", dailyRequestLimit: 200,
  perMinuteLimit: 8, supportsJsonMode: true, quotaScope: "model",
  models: [{ id: "gemini-flash-latest", roles: ["writer", "reviewer", "helper"], family: "gemini" }],
};

const lists: Record<string, unknown> = {
  "https://or.test/v1/models": { data: [
    { id: "nvidia/nemotron-3-ultra-550b-a55b:free", pricing: { prompt: "0", completion: "0" }, context_length: 1000000, architecture: { output_modalities: ["text"] } },
    { id: "google/gemma-4-31b-it:free", pricing: { prompt: "0", completion: "0" }, context_length: 262144, architecture: { output_modalities: ["text"] } },
    { id: "liquid/lfm-3-1.7b:free", pricing: { prompt: "0", completion: "0" }, context_length: 262144, architecture: { output_modalities: ["text"] } },
    { id: "openai/gpt-5:paid", pricing: { prompt: "0.00001", completion: "0.00003" }, context_length: 400000, architecture: { output_modalities: ["text"] } },
    { id: "some/image-gen:free", pricing: { prompt: "0", completion: "0" }, context_length: 32000, architecture: { output_modalities: ["image"] } },
    { id: "cheap/short-ctx:free", pricing: { prompt: "0", completion: "0" }, context_length: 4096, architecture: { output_modalities: ["text"] } },
  ] },
  "https://gq.test/v1/models": { data: [
    { id: "openai/gpt-oss-120b" }, { id: "qwen/qwen3-32b" }, { id: "whisper-large-v3" },
    { id: "meta-llama/llama-guard-4-12b" }, { id: "playai-tts" },
  ] },
  "https://gm.test/v1/models": { data: [
    { id: "models/gemini-flash-latest" }, { id: "models/gemini-3.5-flash" },
    { id: "models/gemini-3-pro-image" }, { id: "models/gemini-embedding-001" },
    { id: "models/gemini-2.5-flash-preview-tts" },
  ] },
};
const fakeFetch = (fail: string[] = []) => (url: string | URL | Request) => {
  const u = String(url);
  if (fail.some((f) => u.startsWith(f))) return Promise.resolve(new Response("boom", { status: 503 }));
  const body = lists[u];
  return Promise.resolve(body ? new Response(JSON.stringify(body), { status: 200 }) : new Response("nf", { status: 404 }));
};

// ---- helpers --------------------------------------------------------------------
Deno.test("discovery: familyFromId", () => {
  assertEquals(familyFromId("nvidia/nemotron-3-ultra-550b-a55b:free"), "nemotron");
  assertEquals(familyFromId("openai/gpt-oss-120b"), "gpt-oss");
  assertEquals(familyFromId("gemini-3.5-flash"), "gemini");
  assertEquals(familyFromId("google/gemma-4-31b-it:free"), "gemma");
  assertEquals(familyFromId("qwen/qwen3-32b"), "qwen");
});
Deno.test("discovery: classifyModel excludes non-chat and gives small models helper-only", () => {
  assertEquals(classifyModel("whisper-large-v3"), null);
  assertEquals(classifyModel("meta-llama/llama-guard-4-12b"), null);
  assertEquals(classifyModel("gemini-embedding-001"), null);
  assertEquals(classifyModel("gemini-3-pro-image"), null);
  assertEquals(classifyModel("playai-tts"), null);
  assertEquals(classifyModel("liquid/lfm-3-1.7b:free"), ["helper"]);
  assertEquals(classifyModel("qwen/qwen3-32b"), ["writer", "reviewer", "helper"]);
});

// ---- discoverModels -----------------------------------------------------------------
Deno.test("discovery: openrouter keeps only free, text, long-context models", async () => {
  const db = new FakeDb();
  await discoverModels(asDb(db), { providers: [OR], fetch: fakeFetch() });
  const ids = db.rows("ai_model").filter((r) => r.status === "active").map((r) => r.model_id).sort();
  assertEquals(ids, ["google/gemma-4-31b-it:free", "liquid/lfm-3-1.7b:free", "nvidia/nemotron-3-ultra-550b-a55b:free"]);
});
Deno.test("discovery: config model missing from provider list is retired and owner alerted once", async () => {
  const db = new FakeDb();
  let alerts = 0;
  const r = await discoverModels(asDb(db), {
    providers: [GQ], fetch: fakeFetch(), notify: () => (alerts++, Promise.resolve("sent" as const)),
  });
  const row = db.rows("ai_model").find((x) => x.model_id === "retired-model")!;
  assertEquals(row.status, "retired");
  assertEquals(r.groq.retired, ["retired-model"]);
  assertEquals(alerts, 1);
});
Deno.test("discovery: groq/gemini drop non-chat models and strip models/ prefix", async () => {
  const db = new FakeDb();
  await discoverModels(asDb(db), { providers: [GQ, GM], fetch: fakeFetch() });
  const active = db.rows("ai_model").filter((r) => r.status === "active").map((r) => `${r.provider}:${r.model_id}`).sort();
  assertEquals(active, ["gemini:gemini-3.5-flash", "gemini:gemini-flash-latest", "groq:openai/gpt-oss-120b", "groq:qwen/qwen3-32b"]);
});
Deno.test("discovery: config models keep config roles/source; new ones are source=discovered", async () => {
  const db = new FakeDb();
  await discoverModels(asDb(db), { providers: [GQ], fetch: fakeFetch() });
  const cfg = db.rows("ai_model").find((x) => x.model_id === "openai/gpt-oss-120b")!;
  const disc = db.rows("ai_model").find((x) => x.model_id === "qwen/qwen3-32b")!;
  assertEquals(cfg.source, "config");
  assertEquals(disc.source, "discovered");
  assertEquals(disc.family, "qwen");
});
Deno.test("discovery: provider list failure retires nothing", async () => {
  const db = new FakeDb();
  const r = await discoverModels(asDb(db), { providers: [GQ], fetch: fakeFetch(["https://gq.test"]) });
  assertEquals(db.rows("ai_model").length, 0);
  assertEquals(r.groq.error !== undefined, true);
});
Deno.test("discovery: a retired model that reappears becomes active again", async () => {
  const db = new FakeDb({ ai_model: [{ provider: "groq", model_id: "qwen/qwen3-32b", status: "retired", source: "discovered" }] });
  await discoverModels(asDb(db), { providers: [GQ], fetch: fakeFetch() });
  assertEquals(db.rows("ai_model").find((x) => x.model_id === "qwen/qwen3-32b")!.status, "active");
});
Deno.test("discovery: provider without key is skipped", async () => {
  const db = new FakeDb();
  const r = await discoverModels(asDb(db), { providers: [{ ...GQ, apiKeyEnv: "NOPE" }], fetch: fakeFetch() });
  assertEquals(r.groq.skipped, true);
});

// ---- router + ai_model fallbacks ------------------------------------------------------
function budgetDb(seed: Record<string, Record<string, unknown>[]> = {}) {
  const db = new FakeDb(seed);
  db.rpcHandlers.ai_budget_ensure = () => null;
  db.rpcHandlers.ai_budget_reserve = () => true;
  return db;
}
const base = {
  purpose: "bank_write" as const, bucket: "bank" as const, role: "writer" as const,
  messages: [{ role: "user" as const, content: "x" }],
};
const OK: CompletionResult = { ok: true, text: "{}", latencyMs: 1 };
const noSleep = () => Promise.resolve();
const okNotify = () => Promise.resolve("sent" as const);

Deno.test("router: retired config model is not called", async () => {
  const db = budgetDb({ ai_model: [{ provider: "groq", model_id: "retired-model", status: "retired", source: "config" }] });
  const called: string[] = [];
  await callAI(asDb(db), base, { providers: [GQ], sleep: noSleep, complete: (_p, m) => (called.push(m), Promise.resolve(OK)) });
  assertEquals(called, ["openai/gpt-oss-120b"]);
});
Deno.test("router: discovered model used as fallback after config models fail", async () => {
  const db = budgetDb({ ai_model: [{ provider: "groq", model_id: "qwen/qwen3-32b", status: "active", source: "discovered", family: "qwen", roles: ["writer", "reviewer", "helper"] }] });
  const called: string[] = [];
  const r = await callAI(asDb(db), base, {
    providers: [GQ], sleep: noSleep, notify: okNotify,
    complete: (_p, m) => (called.push(m), Promise.resolve(m === "qwen/qwen3-32b" ? OK
      : { ok: false, cls: "model_unavailable", reason: "HTTP 404", httpStatus: 404, latencyMs: 1 } as CompletionResult)),
  });
  assert(r.ok && r.model === "qwen/qwen3-32b");
  assertEquals(called, ["retired-model", "openai/gpt-oss-120b", "qwen/qwen3-32b"]);
});
Deno.test("router: 404 marks the model retired in ai_model", async () => {
  const db = budgetDb();
  await callAI(asDb(db), base, {
    providers: [GQ], sleep: noSleep, notify: okNotify,
    complete: (_p, m) => Promise.resolve(m === "retired-model"
      ? { ok: false, cls: "model_unavailable", reason: "HTTP 404", httpStatus: 404, latencyMs: 1 } as CompletionResult : OK),
  });
  assertEquals(db.rows("ai_model").find((x) => x.model_id === "retired-model")!.status, "retired");
});
Deno.test("router: rate-limited model → same provider's next model is tried", async () => {
  const db = budgetDb();
  const called: string[] = [];
  const r = await callAI(asDb(db), base, {
    providers: [GQ], sleep: noSleep,
    complete: (_p, m) => (called.push(m), Promise.resolve(m === "retired-model"
      ? { ok: false, cls: "rate_limited", reason: "429", retryAfterSec: 60, latencyMs: 1 } as CompletionResult : OK)),
  });
  assert(r.ok && r.model === "openai/gpt-oss-120b");
});
Deno.test("router: per-model quota (groq/gemini) disables only that model for the day", async () => {
  const db = budgetDb();
  const r = await callAI(asDb(db), base, {
    providers: [GQ], sleep: noSleep, notify: okNotify, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: (_p, m) => Promise.resolve(m === "retired-model"
      ? { ok: false, cls: "quota_exhausted", reason: "429 per day", latencyMs: 1 } as CompletionResult : OK),
  });
  assert(r.ok);
  assertEquals(db.rows("ai_model").find((x) => x.model_id === "retired-model")!.disabled_until, "2026-11-30T00:00:00.000Z");
  assertEquals(db.rows("ai_provider_state").find((s) => s.provider === "groq")?.disabled_until ?? null, null);
});
Deno.test("router: account-wide quota (openrouter) disables the provider", async () => {
  const db = budgetDb();
  await callAI(asDb(db), base, {
    providers: [OR, GQ], sleep: noSleep, notify: okNotify, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: (p) => Promise.resolve(p.id === "openrouter"
      ? { ok: false, cls: "quota_exhausted", reason: "free-models-per-day", latencyMs: 1 } as CompletionResult : OK),
  });
  assertEquals(db.rows("ai_provider_state").find((s) => s.provider === "openrouter")!.disabled_until, "2026-11-30T00:00:00.000Z");
});
Deno.test("router: model disabled for today is skipped", async () => {
  const db = budgetDb({ ai_model: [{ provider: "groq", model_id: "retired-model", status: "active", source: "config", disabled_until: "2026-11-30T00:00:00.000Z" }] });
  const called: string[] = [];
  await callAI(asDb(db), base, {
    providers: [GQ], sleep: noSleep, now: () => new Date("2026-11-29T10:00:00Z"),
    complete: (_p, m) => (called.push(m), Promise.resolve(OK)),
  });
  assertEquals(called, ["openai/gpt-oss-120b"]);
});
Deno.test("router: discovered models never outrank config models", async () => {
  const db = budgetDb({ ai_model: [{ provider: "gemini", model_id: "gemini-3.5-flash", status: "active", source: "discovered", family: "gemini", roles: ["writer"] }] });
  const called: string[] = [];
  await callAI(asDb(db), base, { providers: [GM], sleep: noSleep, complete: (_p, m) => (called.push(m), Promise.resolve(OK)) });
  assertEquals(called, ["gemini-flash-latest"]);
});

Deno.test("discovery: gemini allowlist keeps only flash/gemma chat models", async () => {
  const db = new FakeDb();
  const gm2: ProviderDef = { ...GM, baseUrl: "https://gm2.test/v1" };
  lists["https://gm2.test/v1/models"] = { data: [
    "gemini-flash-latest", "gemini-3.5-flash", "gemini-3.1-flash-lite-preview", "gemma-4-31b-it",
    "gemini-2.5-pro", "gemini-3.1-pro-preview-customtools", "lyria-3.5", "genie-4",
    "antigravity-preview-latest", "deep-research-preview-04-2026", "gemini-4-neon",
  ].map((id) => ({ id: `models/${id}` })) };
  await discoverModels(asDb(db), { providers: [gm2], fetch: fakeFetch() });
  const active = db.rows("ai_model").filter((r) => r.status === "active").map((r) => r.model_id).sort();
  assertEquals(active, ["gemini-3.1-flash-lite-preview", "gemini-3.5-flash", "gemini-flash-latest", "gemma-4-31b-it"]);
});
Deno.test("discovery: text-to-speech models (orpheus) excluded", () => {
  assertEquals(classifyModel("canopylabs/orpheus-v1-english"), null);
});
Deno.test("discovery: 'gemini' is not mistaken for a small 'mini' model", () => {
  assertEquals(classifyModel("gemini-3.6-flash"), ["writer", "reviewer", "helper"]);
  assertEquals(classifyModel("gemini-flash-lite-latest"), ["helper"]);
  assertEquals(classifyModel("gpt-4o-mini"), ["helper"]);
});
Deno.test("discovery: providers with discovery=false are left alone", async () => {
  const db = new FakeDb();
  const r = await discoverModels(asDb(db), { providers: [{ ...GQ, discovery: false }], fetch: fakeFetch() });
  assertEquals(r.groq.skipped, true);
  assertEquals(db.rows("ai_model").length, 0);
});
