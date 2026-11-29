import { type ProviderDef, resolveBaseUrl } from "../config/providers.ts";
import { getOptionalEnv } from "../env.ts";
import { classifyHttpError, type ErrorClass } from "../errors.ts";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type CompletionResult =
  | { ok: true; text: string; promptTokens?: number; completionTokens?: number; latencyMs: number }
  | { ok: false; cls: ErrorClass; reason: string; httpStatus?: number; retryAfterSec?: number; latencyMs: number };

export interface CompletionOpts {
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  timeoutMs?: number;
  extraBody?: Record<string, unknown>;
}

const REASONING_KEYS = ["reasoning_effort", "reasoning", "thinking", "thinking_config"];

function isReasoningRejected(r: CompletionResult): boolean {
  return !r.ok && r.httpStatus === 400 && /thinking|reasoning/i.test(r.reason);
}

/** One OpenAI-compatible /chat/completions call. Never throws. */
export async function chatCompletion(
  p: ProviderDef,
  model: string,
  messages: ChatMessage[],
  opts: CompletionOpts = {},
  f: typeof fetch = fetch,
): Promise<CompletionResult> {
  const t0 = Date.now();
  const key = getOptionalEnv(p.apiKeyEnv);
  if (!key) return { ok: false, cls: "auth", reason: `${p.apiKeyEnv} not set`, latencyMs: 0 };
  const baseUrl = resolveBaseUrl(p, getOptionalEnv);
  if (!baseUrl) return { ok: false, cls: "auth", reason: `base URL env missing for ${p.id}`, latencyMs: 0 };

  const attempt = async (withJson: boolean, withReasoning = true): Promise<CompletionResult> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 35_000);
    try {
      const res = await f(`${baseUrl}/chat/completions`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...p.extraHeaders },
        body: JSON.stringify(buildBody(withJson, withReasoning)),
      });
      const body = await res.text();
      if (!res.ok) {
        const c = classifyHttpError(res.status, body);
        return { ok: false, ...c, httpStatus: res.status, latencyMs: Date.now() - t0 };
      }
      let j: { choices?: { message?: { content?: string } }[]; usage?: Record<string, number> };
      try {
        j = JSON.parse(body);
      } catch {
        return { ok: false, cls: "invalid_output", reason: "non-JSON HTTP body", httpStatus: res.status, latencyMs: Date.now() - t0 };
      }
      const text = j.choices?.[0]?.message?.content;
      if (!text || !text.trim()) {
        return { ok: false, cls: "invalid_output", reason: "empty completion", httpStatus: res.status, latencyMs: Date.now() - t0 };
      }
      return {
        ok: true,
        text,
        promptTokens: j.usage?.prompt_tokens,
        completionTokens: j.usage?.completion_tokens,
        latencyMs: Date.now() - t0,
      };
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === "AbortError";
      return {
        ok: false,
        cls: aborted ? "timeout" : "network",
        reason: aborted ? `no response in ${opts.timeoutMs ?? 35_000} ms` : String(e),
        latencyMs: Date.now() - t0,
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const buildBody = (withJson: boolean, withReasoning: boolean): Record<string, unknown> => {
    const b: Record<string, unknown> = {
      model,
      messages,
      temperature: opts.temperature ?? 0.4,
      max_tokens: opts.maxTokens ?? 4000,
      ...p.extraBody,
      ...opts.extraBody,
      ...(withJson ? { response_format: { type: "json_object" } } : {}),
    };
    if (!withReasoning) for (const k of REASONING_KEYS) delete b[k];
    return b;
  };

  const useJson = !!opts.json && p.supportsJsonMode;
  let r = await attempt(useJson);
  if (!r.ok && useJson && r.httpStatus === 400 && /response_format/i.test(r.reason)) {
    r = await attempt(false);
    if (r.ok || !isReasoningRejected(r)) return r;
    return attempt(false, false);
  }
  // Some models behind a provider (e.g. Gemma on Gemini) reject the provider-wide reasoning setting.
  if (isReasoningRejected(r)) return attempt(useJson, false);
  return r;
}
