// Cron entry point: pg_cron POSTs {"job": "..."} with header x-cron-secret.
import { createDb } from "../_shared/db.ts";
import { handleScheduler } from "./handler.ts";
import { createBot } from "../_shared/bot/tg.ts";
import { getOptionalEnv } from "../_shared/env.ts";

const db = createDb();
const token = getOptionalEnv("TELEGRAM_BOT_TOKEN");
const bot = token ? createBot(token) : undefined;
Deno.serve((req) => handleScheduler(req, { db, bot }));
