import type { Db } from "./db.ts";
import { getOptionalEnv } from "./env.ts";
import { log } from "./log.ts";
import { redactSecrets } from "./redact.ts";
import { escapeHtml, tgSend, type TgResult } from "./telegram.ts";

export interface Alert {
  title: string;
  service: string;
  status: string;
  reason: string;
  action: string;
  context?: string;
}

export interface AlertDeps {
  send?: (chatId: string, text: string, opts?: { parseMode?: "HTML" }) => Promise<TgResult>;
  now?: () => Date;
}

const DEDUPE_MS = 60 * 60 * 1000;

/** Telegram alert to the owner, deduped per (service, reason) per hour, secrets redacted. */
export async function notifyOwner(
  db: Db,
  a: Alert,
  deps: AlertDeps = {},
): Promise<"sent" | "deduped" | "failed"> {
  const now = (deps.now ?? (() => new Date()))();
  const send = deps.send ?? tgSend;
  const owner = getOptionalEnv("OWNER_TELEGRAM_ID");
  const reason = redactSecrets(a.reason);
  try {
    const since = new Date(now.getTime() - DEDUPE_MS).toISOString();
    const { data: recent } = await db.from("alert_log").select("id")
      .eq("service", a.service).eq("reason", reason).gte("sent_at", since).limit(1);
    if (Array.isArray(recent) && recent.length > 0) return "deduped";
    if (!owner) {
      log("error", "OWNER_TELEGRAM_ID not set; alert not sent", { alert: a.title });
      return "failed";
    }
    const lines = [
      `⚠️ <b>${escapeHtml(a.title)}</b> · service: ${escapeHtml(a.service)} · ${escapeHtml(a.status)}`,
      `reason: ${escapeHtml(reason)}`,
      `action: ${escapeHtml(a.action)}`,
    ];
    if (a.context) lines.push(`context: ${escapeHtml(a.context)}`);
    const r = await send(owner, redactSecrets(lines.join("\n")), { parseMode: "HTML" });
    await db.from("alert_log").insert({ service: a.service, reason, sent_at: now.toISOString() });
    if (!r.ok) {
      log("error", "owner alert delivery failed", { status: r.status, description: r.description });
      return "failed";
    }
    return "sent";
  } catch (e) {
    log("error", "notifyOwner crashed", { error: String(e) });
    return "failed";
  }
}
