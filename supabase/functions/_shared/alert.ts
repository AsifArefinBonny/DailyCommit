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
  /** true = something users will notice is broken; also pings the owner on Telegram (max every 6h per service) */
  urgent?: boolean;
}

export type AlertOutcome = "logged" | "sent" | "deduped" | "failed";

export interface AlertDeps {
  send?: (chatId: string, text: string, opts?: { parseMode?: "HTML" }) => Promise<TgResult>;
  now?: () => Date;
}

const DEDUPE_MS = 60 * 60 * 1000;
const URGENT_PING_MS = 6 * 60 * 60 * 1000;

/**
 * Records an alert in the Admin panel inbox (alert_log), deduped per (service, reason) per hour,
 * secrets redacted. Only urgent alerts also ping the owner on Telegram — at most every 6h per service —
 * so the chat isn't flooded; everything else is read in the Mini App's Admin → Issues.
 */
export async function notifyOwner(db: Db, a: Alert, deps: AlertDeps = {}): Promise<AlertOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const send = deps.send ?? tgSend;
  const reason = redactSecrets(a.reason);
  const urgent = a.urgent === true;
  try {
    const since = new Date(now.getTime() - DEDUPE_MS).toISOString();
    const { data: recent } = await db.from("alert_log").select("id")
      .eq("service", a.service).eq("reason", reason).gte("sent_at", since).limit(1);
    if (Array.isArray(recent) && recent.length > 0) return "deduped";

    let ping = false;
    if (urgent) {
      const pingSince = new Date(now.getTime() - URGENT_PING_MS).toISOString();
      const { data: pinged } = await db.from("alert_log").select("id")
        .eq("service", a.service).eq("urgent", true).gte("sent_at", pingSince).limit(1);
      ping = !(Array.isArray(pinged) && pinged.length > 0);
    }
    await db.from("alert_log").insert({
      service: a.service, reason, sent_at: now.toISOString(), urgent: ping,
      title: a.title, status: a.status, action: a.action,
      context: a.context ? redactSecrets(a.context) : null,
    });
    if (!ping) return "logged";

    const owner = getOptionalEnv("OWNER_TELEGRAM_ID");
    if (!owner) {
      log("error", "OWNER_TELEGRAM_ID not set; urgent alert not sent", { alert: a.title });
      return "failed";
    }
    const lines = [
      `🔴 <b>${escapeHtml(a.title)}</b> · service: ${escapeHtml(a.service)} · ${escapeHtml(a.status)}`,
      `reason: ${escapeHtml(reason)}`,
      `action: ${escapeHtml(a.action)}`,
    ];
    if (a.context) lines.push(`context: ${escapeHtml(a.context)}`);
    lines.push("<i>Details and other issues: open the app → Admin → Issues.</i>");
    const r = await send(owner, redactSecrets(lines.join("\n")), { parseMode: "HTML" });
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
