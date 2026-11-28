// Telegram webhook: Telegram POSTs updates here with our secret header.
import { createDb } from "../_shared/db.ts";
import { getEnv } from "../_shared/env.ts";
import { createBot } from "../_shared/bot/tg.ts";
import { handleWebhook } from "./handler.ts";

const db = createDb();
const bot = createBot(getEnv("TELEGRAM_BOT_TOKEN"));
Deno.serve((req) => handleWebhook(req, { db, bot }));
