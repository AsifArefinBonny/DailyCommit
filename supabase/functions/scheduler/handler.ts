import type { Db } from "../_shared/db.ts";
import { getOptionalEnv } from "../_shared/env.ts";
import { withJobRun } from "../_shared/jobs.ts";
import { syncCatalog } from "../_shared/catalog_sync.ts";
import { discoverModels, type DiscoveryReport } from "../_shared/ai/discovery.ts";
import { buildHealthReport } from "../_shared/report.ts";
import { tgSend, type TgResult } from "../_shared/telegram.ts";
import type { Bot } from "../_shared/bot/tg.ts";
import { runCustomReady, runDispatch, runNudge } from "../_shared/bot/dispatch.ts";
import { setupBot, webhookUrl } from "../_shared/bot/setup.ts";
import { runRivals } from "../_shared/miniapp/rivals.ts";
import { runAiTester, runQualityCheck } from "../_shared/miniapp/quality.ts";
import { fetchNews, newsFields, pickDailyNews } from "../_shared/news/pipeline.ts";
import { CATALOG } from "../_shared/config/catalog.ts";
import { getEnv } from "../_shared/env.ts";
import { planBankJobs } from "../_shared/lesson/planner.ts";
import { recheckLessons } from "../_shared/lesson/recheck.ts";
import { advanceJob, type AiJob, type JobState } from "../_shared/lesson/pipeline.ts";

export const JOBS = [
  "ai-jobs", "bank-plan", "catalog-sync", "cleanup", "model-discovery", "daily-report",
  "dispatch", "nudge", "custom-ready", "bot-setup", "rivals", "news-fetch", "news-pick", "ai-tester", "quality-check",
  "quality-recheck",
] as const;
export type JobName = typeof JOBS[number];

export interface SchedulerDeps {
  db: Db;
  advance?: (db: Db, job: AiJob, deadline?: number) => Promise<{ state: JobState; note: string }>;
  now?: () => number;
  discover?: (db: Db) => Promise<Record<string, DiscoveryReport>>;
  send?: (chatId: number | string, text: string) => Promise<TgResult>;
  bot?: Bot;
  fetch?: typeof fetch;
}

const MAX_JOBS_PER_RUN = 3;
/** Whole run must end well inside pg_net's 60s wait so the HTTP queue never backs up. */
const RUN_BUDGET_MS = 50_000;
/** Don't start another job with less time than this left. */
const MIN_STEP_MS = 15_000;
const DAY = 86_400_000;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

export async function handleScheduler(req: Request, deps: SchedulerDeps): Promise<Response> {
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  const expected = getOptionalEnv("CRON_SECRET");
  const given = req.headers.get("x-cron-secret") ?? "";
  if (!expected || !safeEqual(given, expected)) return json(401, { error: "unauthorized" });

  let job: string;
  try {
    job = (await req.json())?.job;
  } catch {
    return json(400, { error: "invalid JSON body" });
  }
  if (!JOBS.includes(job as JobName)) return json(400, { error: "unknown job" });

  const { db } = deps;
  const now = deps.now ?? Date.now;
  const advance = deps.advance ?? ((d, j, deadline) => advanceJob(d, j, { deadline }));

  const start0 = now();
  const deadlineLeft = (t0: number) => RUN_BUDGET_MS - (now() - t0);
  const result = await withJobRun(db, job, async () => {
    switch (job as JobName) {
      case "ai-jobs": {
        const start = now();
        const notes: string[] = [];
        const seen = new Set<string>();
        const deadline = start + RUN_BUDGET_MS;
        while (notes.length < MAX_JOBS_PER_RUN && deadline - now() >= MIN_STEP_MS) {
          const { data, error } = await db.rpc("ai_job_claim", { p_lock_seconds: 120, p_exclude: [...seen] });
          if (error) throw new Error(`ai_job_claim failed: ${error.message}`);
          const claimed = (data ?? []) as AiJob[];
          if (claimed.length === 0) break;
          if (seen.has(claimed[0].id)) {
            await db.from("ai_job").update({ locked_until: null }).eq("id", claimed[0].id);
            break;
          }
          seen.add(claimed[0].id);
          const r = await advance(db, claimed[0], deadline);
          notes.push(`${claimed[0].id}:${r.note}`);
        }
        return { status: notes.length ? "ok" : "skipped", detail: { steps: notes } };
      }
      case "bank-plan": {
        const r = await planBankJobs(db);
        return { status: r.created.length ? "ok" : "skipped", detail: { created: r.created.length } };
      }
      case "catalog-sync": {
        const r = await syncCatalog(db);
        return { status: "ok", detail: r };
      }
      case "model-discovery": {
        const r = await (deps.discover ?? ((d) => discoverModels(d)))(db);
        return { status: "ok", detail: r as Record<string, unknown> };
      }
      case "daily-report": {
        const owner = getOptionalEnv("OWNER_TELEGRAM_ID");
        if (!owner) throw new Error("OWNER_TELEGRAM_ID not set");
        const text = await buildHealthReport(db);
        const r = await (deps.send ?? ((c, t) => tgSend(c, t)))(owner, text);
        if (!r.ok) throw new Error(`report delivery failed: HTTP ${r.status} ${r.description ?? ""}`);
        return { status: "ok" };
      }
      case "dispatch": {
        const r = await runDispatch(db, needBot(deps));
        return { status: r.due ? "ok" : "skipped", detail: r };
      }
      case "nudge": {
        const r = await runNudge(db, needBot(deps));
        return { status: r.due ? "ok" : "skipped", detail: r };
      }
      case "custom-ready": {
        const r = await runCustomReady(db, needBot(deps));
        return { status: r.sent ? "ok" : "skipped", detail: r };
      }
      case "news-fetch": {
        const r = await fetchNews(db, { fetch: deps.fetch });
        return { status: r.added ? "ok" : "skipped", detail: r };
      }
      case "news-pick": {
        const day = new Date(now()).toISOString().slice(0, 10);
        const out: Record<string, string> = {};
        // only fields someone actually reads (keeps free AI calls proportional to users)
        for (const field of await newsFields(db)) {
          if (deadlineLeft(start0) < 15_000) break;
          out[field] = await pickDailyNews(db, field, day);
        }
        return { status: "ok", detail: out };
      }
      case "quality-recheck": {
        const r = await recheckLessons(db, { max: 2 });
        return { status: r.checked ? "ok" : "skipped", detail: r };
      }
      case "ai-tester": {
        const r = await runAiTester(db);
        return { status: r.filed ? "ok" : "skipped", detail: r };
      }
      case "quality-check": {
        const r = await runQualityCheck(db);
        return { status: r.hidden ? "ok" : "skipped", detail: r };
      }
      case "rivals": {
        const r = await runRivals(db);
        return { status: "ok", detail: r };
      }
      case "bot-setup": {
        const r = await setupBot(
          // the scheduler is invoked from the database, so SB_REGION here is the DB's region
          getEnv("TELEGRAM_BOT_TOKEN"), webhookUrl(getEnv("SUPABASE_URL"), Deno.env.get("SB_REGION")),
          getEnv("TELEGRAM_WEBHOOK_SECRET"), deps.fetch,
        );
        return { status: "ok", detail: r };
      }
      case "cleanup": {
        const iso = (msAgo: number) => new Date(now() - msAgo).toISOString();
        await db.from("callback_action").delete().lt("expires_at", iso(0));
        await db.from("ai_call_log").delete().lt("at", iso(90 * DAY));
        await db.from("event").delete().lt("at", iso(90 * DAY));
        await db.from("alert_log").delete().lt("sent_at", iso(7 * DAY));
        await db.from("rate_counter").delete().lt("created_at", iso(2 * DAY));
        await db.from("job_run").delete().lt("started_at", iso(30 * DAY));
        await db.from("ai_job").update({ locked_until: null }).lt("locked_until", iso(10 * 60_000));
        await db.from("job_run")
          .update({ status: "error", finished_at: iso(0), detail: { error: "run did not finish (killed or timed out)" } })
          .eq("status", "running").lt("started_at", iso(10 * 60_000));
        return { status: "ok" };
      }
    }
  });
  return json(200, { job, ...result });
}

function needBot(deps: SchedulerDeps): Bot {
  if (!deps.bot) throw new Error("bot not configured");
  return deps.bot;
}
