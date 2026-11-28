// Cron entry point: pg_cron POSTs {"job": "..."} with header x-cron-secret.
import { createDb } from "../_shared/db.ts";
import { handleScheduler } from "./handler.ts";

const db = createDb();
Deno.serve((req) => handleScheduler(req, { db }));
