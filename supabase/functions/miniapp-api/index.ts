// Telegram Mini App backend. Trusts only Telegram-signed initData; CORS limited to our Pages origin.
import { createDb } from "../_shared/db.ts";
import { getEnv } from "../_shared/env.ts";
import { handleMiniApp } from "../_shared/miniapp/api.ts";

const db = createDb();
const botToken = getEnv("TELEGRAM_BOT_TOKEN");
const allowedOrigin = "https://asifarefinbonny.github.io";
Deno.serve((req) => handleMiniApp(req, { db, botToken, allowedOrigin }));
