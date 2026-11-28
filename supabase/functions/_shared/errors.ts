export type ErrorClass =
  | "rate_limited"
  | "quota_exhausted"
  | "model_unavailable"
  | "invalid_output"
  | "auth"
  | "network"
  | "timeout";

export interface ClassifiedError {
  cls: ErrorClass;
  retryAfterSec?: number;
  reason: string;
}

const QUOTA_HINTS = /per[- ]day|daily|quota|credits|insufficient|exceeded your|limit reached/i;
const UNAVAILABLE_HINTS = /no endpoints|not found|unavailable|overloaded|decommissioned|does not exist/i;

function messageOf(body: string): string {
  try {
    const j = JSON.parse(body);
    const m = j?.error?.message ?? j?.message ?? j?.error;
    if (typeof m === "string") return m;
  } catch { /* not JSON */ }
  return body.slice(0, 300);
}

function retryAfterOf(body: string): number | undefined {
  try {
    const j = JSON.parse(body);
    const v = j?.error?.metadata?.retry_after ?? j?.parameters?.retry_after ?? j?.retry_after;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

/** Map an HTTP failure from any provider (AI, Telegram) to a human-readable class. */
export function classifyHttpError(status: number, body: string): ClassifiedError {
  const msg = messageOf(body);
  const reason = `HTTP ${status}${msg ? `: ${msg}` : ""}`;
  const retryAfterSec = retryAfterOf(body);
  if (status === 403 && /upgrade|paid plan|workers paid|not available on your plan/i.test(body)) {
    return { cls: "model_unavailable", reason };
  }
  if (status === 401 || status === 403) return { cls: "auth", reason };
  if (status === 402) return { cls: "quota_exhausted", reason };
  if (status === 429) {
    return QUOTA_HINTS.test(body)
      ? { cls: "quota_exhausted", reason, retryAfterSec }
      : { cls: "rate_limited", reason, retryAfterSec };
  }
  if (status === 408 || status === 504) return { cls: "timeout", reason };
  if (status >= 500) return { cls: "model_unavailable", reason };
  if (status === 404) return { cls: "model_unavailable", reason };
  if (status === 400 && UNAVAILABLE_HINTS.test(body)) return { cls: "model_unavailable", reason };
  return { cls: "invalid_output", reason };
}
