// Telegram Mini App backend. Trusts only Telegram-signed initData; CORS limited to our Pages origin.
import { createDb } from "../_shared/db.ts";
import { getEnv } from "../_shared/env.ts";
import { handleMiniApp } from "../_shared/miniapp/api.ts";
import { createBot } from "../_shared/bot/tg.ts";

const db = createDb();
const botToken = getEnv("TELEGRAM_BOT_TOKEN");
const allowedOrigin = "https://asifarefinbonny.github.io";
const bot = createBot(botToken);
Deno.serve((req) => handleMiniApp(req, { db, botToken, allowedOrigin, bot }));
