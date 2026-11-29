import type { Db } from "../db.ts";
import { type ModelDef, PROVIDERS, type ProviderDef, type Role } from "../config/providers.ts";
import { getOptionalEnv } from "../env.ts";
import type { ErrorClass } from "../errors.ts";
import { type Alert, type AlertOutcome, notifyOwner } from "../alert.ts";
import { log } from "../log.ts";
import { envSecrets, redactSecrets } from "../redact.ts";
import { type ChatMessage, chatCompletion, type CompletionOpts, type CompletionResult } from "./client.ts";

export type AiPurpose =
  | "bank_write" | "bank_review" | "bank_revise"
  | "custom_write" | "custom_review" | "custom_revise"
  | "on_demand" | "news" | "profile";

export interface AiRequest {
  purpose: AiPurpose;
  bucket: "bank" | "on_demand";
  role: Role;
  messages: ChatMessage[];
  json?: boolean;
  excludeProviders?: string[];
  preferDifferentFamilyFrom?: string;
  preferProvider?: string;
  jobId?: string;
  opts?: CompletionOpts;
  /** epoch ms; no call starts after it and per-call timeouts shrink to fit */
  deadline?: number;
}

export type AiResult =
  | { ok: true; text: string; provider: string; model: string; family: string }
  | { ok: false; reason: "no_budget" | "all_failed"; attempts: { provider: string; model: string; cls: ErrorClass }[] };

export interface RouterDeps {
  complete?: (p: ProviderDef, model: string, messages: ChatMessage[], opts: CompletionOpts) => Promise<CompletionResult>;
  providers?: ProviderDef[];
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  notify?: (db: Db, a: Alert) => Promise<AlertOutcome>;
}

const MAX_ATTEMPTS = 4;
const DEFAULT_CALL_TIMEOUT_MS = 35_000;
const MIN_CALL_MS = 5_000;
/** Stay below this fraction of a provider's per-minute limit. */
const PACE_FRACTION = 0.8;
const RATE_LIMIT_BACKOFF_MS = 3 * 60_000;
const MODEL_TROUBLE_BACKOFF_MS = 10 * 60_000;
const MAX_INLINE_WAIT_SEC = 10;
const DISABLE_AFTER_FAILURES = 3;
/** A model that fails this many calls in a row rests until 00:00 UTC instead of retrying every few minutes. */
const MODEL_REST_AFTER_FAILURES = 3;

interface ModelRow {
  provider: string;
  model_id: string;
  family: string | null;
  roles: string[] | null;
  source: "config" | "discovered";
  status: "active" | "retired";
  disabled_until: string | null;
  fail_streak?: number | null;
}
interface Candidate {
  p: ProviderDef;
  m: ModelDef;
  discovered: boolean;
}

interface ProviderState {
  provider: string;
  disabled_until: string | null;
  consecutive_failures: number;
}

function endOfUtcDay(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return d.toISOString();
}

/**
 * Budgeted, logged, multi-provider call. Picks candidates (key set, not disabled, role match),
 * prefers a different model family when asked, reserves budget per provider, falls back on
 * failure, and disables a provider for the rest of the UTC day on auth/quota/3 failures.
 */
export async function callAI(db: Db, req: AiRequest, deps: RouterDeps = {}): Promise<AiResult> {
  const providers = deps.providers ?? PROVIDERS;
  const complete = deps.complete ?? ((p, m, msgs, o) => chatCompletion(p, m, msgs, o));
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const notify = deps.notify ?? ((d, a) => notifyOwner(d, a));

  const { data: stateRows } = await db.from("ai_provider_state").select("*");
  const states = new Map<string, ProviderState>(
    ((stateRows ?? []) as ProviderState[]).map((s) => [s.provider, s]),
  );
  const nowIso = now().toISOString();
  const secrets = providerSecrets(providers);
  for (const st of states.values()) {
    // a pause that has ended starts a fresh failure count
    if (st.disabled_until && st.disabled_until <= nowIso) {
      st.consecutive_failures = 0;
      st.disabled_until = null;
    }
  }

  // Pacing: recent calls per provider (last 10 min) — skip near-limit providers, prefer least-used.
  const tenMinAgo = new Date(now().getTime() - 10 * 60_000).toISOString();
  const oneMinAgo = new Date(now().getTime() - 60_000).toISOString();
  const { data: recentRows } = await db.from("ai_call_log").select("provider, at").gte("at", tenMinAgo);
  const recent10 = new Map<string, number>();
  const recent1 = new Map<string, number>();
  for (const r of (recentRows ?? []) as { provider: string; at: string }[]) {
    recent10.set(r.provider, (recent10.get(r.provider) ?? 0) + 1);
    if (r.at >= oneMinAgo) recent1.set(r.provider, (recent1.get(r.provider) ?? 0) + 1);
  }
  const nearMinuteLimit = (p: ProviderDef) => (recent1.get(p.id) ?? 0) >= Math.floor(p.perMinuteLimit * PACE_FRACTION);

  const { data: modelRows } = await db.from("ai_model").select("*");
  const models = new Map<string, ModelRow>(
    ((modelRows ?? []) as ModelRow[]).map((r) => [`${r.provider}|${r.model_id}`, r]),
  );
  const modelOk = (pid: string, mid: string) => {
    const r = models.get(`${pid}|${mid}`);
    return !(r?.status === "retired" || (r?.disabled_until && r.disabled_until > nowIso));
  };

  const candidates: Candidate[] = [];
  for (const p of providers) {
    if (!getOptionalEnv(p.apiKeyEnv)) continue;
    const skip = new Set(p.skipModels ?? []);
    if (req.excludeProviders?.includes(p.id)) continue;
    const st = states.get(p.id);
    if (st?.disabled_until && st.disabled_until > nowIso) continue;
    if (nearMinuteLimit(p)) continue;
    const configIds = new Set(p.models.map((m) => m.id));
    for (const m of p.models) {
      if (!skip.has(m.id) && m.roles.includes(req.role) && modelOk(p.id, m.id)) candidates.push({ p, m, discovered: false });
    }
    for (const r of models.values()) {
      if (r.provider !== p.id || r.source !== "discovered" || configIds.has(r.model_id) || skip.has(r.model_id)) continue;
      if (!(r.roles ?? []).includes(req.role) || !modelOk(p.id, r.model_id)) continue;
      candidates.push({ p, m: { id: r.model_id, roles: r.roles as Role[], family: r.family ?? "unknown" }, discovered: true });
    }
  }
  const score = (c: Candidate) =>
    (c.discovered ? 4 : 0) +
    (req.preferDifferentFamilyFrom && c.m.family !== req.preferDifferentFamilyFrom ? 0 : 2) +
    (req.preferProvider && c.p.id === req.preferProvider ? 0 : 1);
  // stable sort: score, then least recently used provider, then config order
  candidates.sort((a, b) => score(a) - score(b) || (recent10.get(a.p.id) ?? 0) - (recent10.get(b.p.id) ?? 0));

  const attempts: { provider: string; model: string; cls: ErrorClass }[] = [];
  const noBudget = new Set<string>();
  const failedProviders = new Set<string>();
  let reservedAny = false;

  const callOpts = (c: Candidate): CompletionOpts | null => {
    const left = req.deadline === undefined ? DEFAULT_CALL_TIMEOUT_MS : req.deadline - Date.now();
    if (left < MIN_CALL_MS) return null;
    return {
      ...req.opts, json: req.json, extraBody: { ...c.m.extraBody, ...req.opts?.extraBody },
      timeoutMs: Math.min(req.opts?.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, left),
    };
  };
  let outOfTime = false;

  for (const c of candidates) {
    if (attempts.length >= MAX_ATTEMPTS) break;
    const opts = callOpts(c);
    if (opts === null) {
      outOfTime = true;
      break;
    }
    if (noBudget.has(c.p.id) || failedProviders.has(c.p.id)) continue;

    await db.rpc("ai_budget_ensure", { p_provider: c.p.id, p_daily_limit: c.p.dailyRequestLimit });
    const { data: reserved } = await db.rpc("ai_budget_reserve", { p_provider: c.p.id, p_bucket: req.bucket });
    if (reserved !== true) {
      noBudget.add(c.p.id);
      continue;
    }
    reservedAny = true;

    const shortened = (opts.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS) < DEFAULT_CALL_TIMEOUT_MS;
    let r = await complete(c.p, c.m.id, req.messages, opts);
    await logCall(db, req, c, r, secrets);
    if (!r.ok && r.cls === "rate_limited" && (r.retryAfterSec ?? 99) <= MAX_INLINE_WAIT_SEC && callOpts(c)) {
      await sleep((r.retryAfterSec ?? 1) * 1000);
      const o = callOpts(c);
      const { data: again } = await db.rpc("ai_budget_reserve", { p_provider: c.p.id, p_bucket: req.bucket });
      if (o && again === true) {
        r = await complete(c.p, c.m.id, req.messages, o);
        await logCall(db, req, c, r, secrets);
      }
    }

    if (r.ok) {
      if ((models.get(`${c.p.id}|${c.m.id}`)?.fail_streak ?? 0) > 0) {
        await db.from("ai_model").update({ fail_streak: 0 }).eq("provider", c.p.id).eq("model_id", c.m.id);
      }
      await db.from("ai_provider_state").upsert(
        { provider: c.p.id, consecutive_failures: 0, last_error_class: null },
        { onConflict: "provider" },
      );
      return { ok: true, text: r.text, provider: c.p.id, model: c.m.id, family: c.m.family };
    }

    attempts.push({ provider: c.p.id, model: c.m.id, cls: r.cls });
    if (r.cls === "timeout" && shortened) continue; // our own run deadline, not the provider's fault
    if (r.cls === "model_unavailable" && (r.httpStatus === 404 || r.httpStatus === 403)) {
      // A retired/unknown model id is a config problem, not a provider outage: retire just this model.
      await db.from("ai_model").upsert(
        { provider: c.p.id, model_id: c.m.id, status: "retired", last_error_class: r.cls,
          ...(models.has(`${c.p.id}|${c.m.id}`) ? {} : { family: c.m.family, roles: c.m.roles, source: "config" }) },
        { onConflict: "provider,model_id" },
      );
      await notify(db, {
        title: "AI model id is stale",
        service: c.p.id,
        status: `HTTP ${r.httpStatus}`,
        reason: `model ${c.m.id} unavailable: ${redactSecrets(r.reason, secrets).slice(0, 200)}`,
        action: "retired this model; other models and discovered fallbacks continue",
      });
      continue;
    }
    if (r.cls === "rate_limited" || r.cls === "model_unavailable" || r.cls === "invalid_output" || r.cls === "timeout") {
      // model-level trouble (busy, overloaded, empty reply): back this model off and try the next one
      // ...and if it keeps failing, rest it for the day so it stops burning budget.
      const streak = (models.get(`${c.p.id}|${c.m.id}`)?.fail_streak ?? 0) + 1;
      const backoff = r.cls === "rate_limited" ? RATE_LIMIT_BACKOFF_MS : MODEL_TROUBLE_BACKOFF_MS;
      const until = streak >= MODEL_REST_AFTER_FAILURES ? endOfUtcDay(now()) : new Date(now().getTime() + backoff).toISOString();
      await db.from("ai_model").upsert(
        { provider: c.p.id, model_id: c.m.id, disabled_until: until, fail_streak: streak,
          last_error_class: r.cls,
          ...(models.has(`${c.p.id}|${c.m.id}`) ? {} : { family: c.m.family, roles: c.m.roles, source: c.discovered ? "discovered" : "config", status: "active" }) },
        { onConflict: "provider,model_id" },
      );
      continue;
    }
    if (r.cls === "quota_exhausted" && (c.p.quotaScope ?? "account") === "model") {
      await db.from("ai_model").upsert(
        { provider: c.p.id, model_id: c.m.id, disabled_until: endOfUtcDay(now()), last_error_class: r.cls,
          ...(models.has(`${c.p.id}|${c.m.id}`) ? {} : { family: c.m.family, roles: c.m.roles, source: c.discovered ? "discovered" : "config", status: "active" }) },
        { onConflict: "provider,model_id" },
      );
      await notify(db, {
        title: "AI model daily cap reached",
        service: c.p.id,
        status: r.httpStatus ? `HTTP ${r.httpStatus}` : r.cls,
        reason: `model ${c.m.id}: ${redactSecrets(r.reason, secrets).slice(0, 200)}`,
        action: "paused this model until 00:00 UTC; other models continue",
      });
      continue;
    }
    const prev = states.get(c.p.id)?.consecutive_failures ?? 0; // already reset if a pause expired
    const failures = prev + 1;
    const st: ProviderState = {
      provider: c.p.id,
      consecutive_failures: failures,
      disabled_until: states.get(c.p.id)?.disabled_until ?? null,
    };
    states.set(c.p.id, st);
    const disable = r.cls === "auth" || r.cls === "quota_exhausted" || failures >= DISABLE_AFTER_FAILURES;
    if (disable) {
      st.disabled_until = endOfUtcDay(now());
      failedProviders.add(c.p.id);
    }
    await db.from("ai_provider_state").upsert(
      { provider: c.p.id, consecutive_failures: failures, last_error_class: r.cls, disabled_until: st.disabled_until },
      { onConflict: "provider" },
    );
    if (disable) {
      await notify(db, {
        title: "AI provider paused for today",
        service: c.p.id,
        status: r.httpStatus ? `HTTP ${r.httpStatus}` : r.cls,
        reason: `${r.cls}: ${redactSecrets(r.reason, secrets)}`,
        action: `skipping ${c.p.id} until 00:00 UTC; other providers continue`,
      });
    }
  }

  if (outOfTime && attempts.length === 0 && !reservedAny) {
    return { ok: false, reason: "all_failed", attempts };
  }
  if (!reservedAny) {
    log("warn", "callAI: no budget", { purpose: req.purpose, bucket: req.bucket });
    await notify(db, {
      title: "No free AI capacity right now",
      service: "ai-router",
      status: candidates.length ? "budget used" : "no usable provider",
      reason: candidates.length
        ? `daily ${req.bucket} budget used on every available provider`
        : "no provider has a key, a usable model, or headroom this minute",
      action: "work waits and resumes automatically when budget resets (00:00 UTC) or a provider frees up",
    });
    return { ok: false, reason: "no_budget", attempts };
  }
  return { ok: false, reason: "all_failed", attempts };
}

function providerSecrets(providers: ProviderDef[]): string[] {
  const keys = providers.map((p) => getOptionalEnv(p.apiKeyEnv)).filter((k): k is string => !!k);
  return [...envSecrets(), ...keys];
}

async function logCall(
  db: Db, req: AiRequest, c: { p: ProviderDef; m: ModelDef }, r: CompletionResult, secrets: string[],
) {
  await db.from("ai_call_log").insert({
    provider: c.p.id,
    model: c.m.id,
    purpose: req.purpose,
    bucket: req.bucket,
    latency_ms: r.latencyMs,
    prompt_tokens: r.ok ? r.promptTokens ?? null : null,
    completion_tokens: r.ok ? r.completionTokens ?? null : null,
    status: r.ok ? "ok" : "error",
    error_class: r.ok ? null : r.cls,
    error_message: r.ok ? null : redactSecrets(r.reason, secrets).slice(0, 500),
    http_status: r.ok ? 200 : r.httpStatus ?? null,
    job_id: req.jobId ?? null,
  });
}
