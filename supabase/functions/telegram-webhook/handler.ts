import type { Db } from "../_shared/db.ts";
import { getOptionalEnv } from "../_shared/env.ts";
import { log } from "../_shared/log.ts";
import { handleUpdate, type Update } from "../_shared/bot/router.ts";
import type { Bot } from "../_shared/bot/tg.ts";

export interface WebhookDeps {
  db: Db;
  bot: Bot;
  handle?: (deps: { db: Db; bot: Bot }, u: Update) => Promise<void>;
}

function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Only Telegram (which sends our secret header) may call this. Always 200 after auth so Telegram never retry-storms. */
export async function handleWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const expected = getOptionalEnv("TELEGRAM_WEBHOOK_SECRET");
  const given = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!expected || !safeEqual(given, expected)) return new Response("unauthorized", { status: 401 });
  let update: Update;
  try {
    update = await req.json();
  } catch {
    return new Response("ok");
  }
  try {
    await (deps.handle ?? handleUpdate)({ db: deps.db, bot: deps.bot }, update);
  } catch (e) {
    log("error", "webhook handling failed", { error: String(e) });
  }
  return new Response("ok");
}
