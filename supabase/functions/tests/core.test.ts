import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { redactSecrets } from "../_shared/redact.ts";
import { classifyHttpError } from "../_shared/errors.ts";
import { notifyOwner } from "../_shared/alert.ts";
import { withJobRun } from "../_shared/jobs.ts";
import { asDb, FakeDb } from "./fakes.ts";

Deno.env.set("OWNER_TELEGRAM_ID", "6676414504");
Deno.env.set("GROQ_API_KEY", "SECRETVALUE1");

// ---- redact ---------------------------------------------------------------
Deno.test("redact: explicit secret replaced", () => {
  assertEquals(redactSecrets("key=abcd1234efgh", ["abcd1234efgh"]), "key=[REDACTED]");
});
Deno.test("redact: bearer tokens replaced", () => {
  assertStringIncludes(redactSecrets("Authorization: Bearer xyz.123", []), "Bearer [REDACTED]");
});
Deno.test("redact: short secrets ignored", () => {
  assertEquals(redactSecrets("abc short", ["abc"]), "abc short");
});
Deno.test("redact: env secrets redacted by default", () => {
  assertEquals(redactSecrets("token SECRETVALUE1 leaked"), "token [REDACTED] leaked");
});
Deno.test("redact: supabase secret key pattern", () => {
  assertEquals(redactSecrets("sb_secret_abcDEF123_x", []), "[REDACTED]");
});

// ---- errors ---------------------------------------------------------------
Deno.test("errors: 429 rate limit", () => {
  assertEquals(classifyHttpError(429, '{"error":{"message":"Rate limit"}}').cls, "rate_limited");
});
Deno.test("errors: 429 daily free cap is quota_exhausted", () => {
  assertEquals(classifyHttpError(429, "free-models-per-day limit").cls, "quota_exhausted");
});
Deno.test("errors: 401/403 auth", () => {
  assertEquals(classifyHttpError(401, "").cls, "auth");
  assertEquals(classifyHttpError(403, "").cls, "auth");
});
Deno.test("errors: 402 quota_exhausted", () => {
  assertEquals(classifyHttpError(402, "").cls, "quota_exhausted");
});
Deno.test("errors: 503 and no-endpoints 404 are model_unavailable", () => {
  assertEquals(classifyHttpError(503, "").cls, "model_unavailable");
  assertEquals(
    classifyHttpError(404, '{"error":{"message":"No endpoints found"}}').cls,
    "model_unavailable",
  );
});
Deno.test("errors: retry_after parsed", () => {
  assertEquals(
    classifyHttpError(429, '{"error":{"metadata":{"retry_after":30}}}').retryAfterSec,
    30,
  );
});

// ---- alert ----------------------------------------------------------------
const now = new Date("2026-11-29T12:00:00Z");
const alertInput = {
  title: "Daily lesson failed",
  service: "OpenRouter",
  status: "HTTP 429",
  reason: "rate limited",
  action: "switched provider",
};

Deno.test("alert: deduped within 60 minutes", async () => {
  const db = new FakeDb({
    alert_log: [{ service: "OpenRouter", reason: "rate limited", sent_at: "2026-11-29T11:50:00.000Z" }],
  });
  let sent = 0;
  const r = await notifyOwner(asDb(db), alertInput, {
    now: () => now,
    send: () => (sent++, Promise.resolve({ ok: true, status: 200 })),
  });
  assertEquals(r, "deduped");
  assertEquals(sent, 0);
});

Deno.test("alert: normal alert goes to the admin inbox only — never to Telegram", async () => {
  const db = new FakeDb();
  let sent = 0;
  const r = await notifyOwner(asDb(db), alertInput, {
    now: () => now,
    send: () => (sent++, Promise.resolve({ ok: true, status: 200 })),
  });
  assertEquals(r, "logged");
  assertEquals(sent, 0);
  const row = db.rows("alert_log")[0];
  assertEquals(row.title, "Daily lesson failed");
  assertEquals(row.action, "switched provider");
  assertEquals(row.urgent, false);
});

Deno.test("alert: urgent alert also pings Telegram, formatted", async () => {
  const db = new FakeDb({
    alert_log: [{ service: "OpenRouter", reason: "rate limited", sent_at: "2026-11-29T05:59:00.000Z" }],
  });
  let text = "";
  const r = await notifyOwner(asDb(db), { ...alertInput, urgent: true }, {
    now: () => now,
    send: (_c, t) => ((text = t), Promise.resolve({ ok: true, status: 200 })),
  });
  assertEquals(r, "sent");
  assert(text.startsWith("🔴 "));
  assertStringIncludes(text, "service: OpenRouter");
  assertStringIncludes(text, "Admin → Issues");
  assertEquals(db.rows("alert_log").length, 2);
});

Deno.test("alert: urgent pings for one service at most every 6 hours (still logged)", async () => {
  const db = new FakeDb({
    alert_log: [{ service: "OpenRouter", reason: "other", urgent: true, sent_at: "2026-11-29T08:00:00.000Z" }],
  });
  let sent = 0;
  const r = await notifyOwner(asDb(db), { ...alertInput, urgent: true }, {
    now: () => now,
    send: () => (sent++, Promise.resolve({ ok: true, status: 200 })),
  });
  assertEquals(r, "logged");
  assertEquals(sent, 0);
  assertEquals(db.rows("alert_log").length, 2);
});

Deno.test("alert: secrets redacted in reason", async () => {
  const db = new FakeDb();
  let text = "";
  await notifyOwner(asDb(db), { ...alertInput, urgent: true, reason: "bad key SECRETVALUE1" }, {
    now: () => now,
    send: (_c, t) => ((text = t), Promise.resolve({ ok: true, status: 200 })),
  });
  assert(!text.includes("SECRETVALUE1"));
  assertStringIncludes(text, "[REDACTED]");
  assert(!String(db.rows("alert_log")[0].reason).includes("SECRETVALUE1"));
});

// ---- jobs -----------------------------------------------------------------
Deno.test("jobs: error recorded redacted, no alert on first failure", async () => {
  const db = new FakeDb();
  let alerts = 0;
  const r = await withJobRun(asDb(db), "bank-plan", () => {
    throw new Error("boom key=SECRETVALUE1");
  }, { notify: () => (alerts++, Promise.resolve("sent" as const)) });
  assertEquals(r.status, "error");
  const run = db.rows("job_run")[0];
  assertEquals(run.status, "error");
  assert(!JSON.stringify(run.detail).includes("SECRETVALUE1"));
  assertEquals(alerts, 0);
});

Deno.test("jobs: alert when previous run also errored", async () => {
  const db = new FakeDb({
    job_run: [{ id: "prev", job: "bank-plan", status: "error", started_at: "2026-11-29T11:00:00Z" }],
  });
  let alerts = 0;
  await withJobRun(asDb(db), "bank-plan", () => {
    throw new Error("boom");
  }, { notify: (_d, a) => (alerts++, assertEquals(a.urgent, true), Promise.resolve("sent" as const)) });
  assertEquals(alerts, 1);
});

Deno.test("jobs: ok result recorded", async () => {
  const db = new FakeDb();
  const r = await withJobRun(asDb(db), "cleanup", () =>
    Promise.resolve({ status: "ok" as const, detail: { n: 1 } }));
  assertEquals(r.status, "ok");
  assertEquals(db.rows("job_run")[0].status, "ok");
  assert(db.rows("job_run")[0].finished_at);
});

// ---- db key resolution ------------------------------------------------------------
import { resolveSecretKey } from "../_shared/db.ts";
Deno.test("db: explicit DB_SECRET_KEY wins", () => {
  assertEquals(resolveSecretKey({ DB_SECRET_KEY: "explicit-key-1", SUPABASE_SECRET_KEYS: '{"edge_functions_v2":"x"}' }), "explicit-key-1");
});
Deno.test("db: falls back to named key in SUPABASE_SECRET_KEYS", () => {
  assertEquals(resolveSecretKey({ SUPABASE_SECRET_KEYS: '{"default":"d","edge_functions_v2":"e2"}' }), "e2");
});
Deno.test("db: falls back to any key in SUPABASE_SECRET_KEYS", () => {
  assertEquals(resolveSecretKey({ SUPABASE_SECRET_KEYS: '{"other":"o"}' }), "o");
});
Deno.test("db: malformed SUPABASE_SECRET_KEYS → throws clear error", () => {
  let msg = "";
  try {
    resolveSecretKey({ SUPABASE_SECRET_KEYS: "not json" });
  } catch (e) {
    msg = String(e);
  }
  assertStringIncludes(msg, "no Supabase secret key");
});

Deno.test("errors: any 404 is model_unavailable (retired / unknown model)", () => {
  assertEquals(
    classifyHttpError(404, '{"error":{"message":"This model models/x is no longer available to new users"}}').cls,
    "model_unavailable",
  );
  assertEquals(classifyHttpError(404, "").cls, "model_unavailable");
});
