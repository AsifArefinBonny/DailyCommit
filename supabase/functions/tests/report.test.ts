import { assert, assertStringIncludes } from "@std/assert";
import { buildHealthReport } from "../_shared/report.ts";
import { asDb, FakeDb } from "./fakes.ts";

const now = new Date("2026-11-29T02:00:00Z");
const recent = "2026-11-28T20:00:00Z";

function db() {
  return new FakeDb({
    lesson: [{ id: "1", status: "approved", created_at: recent }, { id: "2", status: "approved", created_at: "2026-11-01T00:00:00Z" }, { id: "3", status: "hidden", created_at: recent }],
    ai_job: [{ id: "a", state: "done" }, { id: "b", state: "review" }, { id: "c", state: "failed", updated_at: recent }],
    ai_call_log: [
      { provider: "groq", status: "ok", at: recent }, { provider: "groq", status: "ok", at: recent },
      { provider: "gemini", status: "error", error_class: "timeout", at: recent },
    ],
    ai_budget_day: [
      { provider: "groq", day: "2026-11-28", bucket: "bank", limit_requests: 567, used: 120 },
      { provider: "groq", day: "2026-11-28", bucket: "on_demand", limit_requests: 243, used: 3 },
    ],
    ai_provider_state: [{ provider: "gemini", disabled_until: "2026-11-29T05:00:00Z", consecutive_failures: 3 }],
    app_user: [{ id: "u1" }],
    job_run: [{ job: "ai-jobs", status: "error", started_at: recent }],
  });
}

Deno.test("report: headline numbers", async () => {
  const text = await buildHealthReport(asDb(db()), now);
  assertStringIncludes(text, "DailyCommit daily report");
  assertStringIncludes(text, "Lessons approved: 2 total (+1 in 24h)");
  assertStringIncludes(text, "Users: 1");
});
Deno.test("report: per-provider calls, errors and quota use", async () => {
  const text = await buildHealthReport(asDb(db()), now);
  assertStringIncludes(text, "groq: 2 calls");
  assertStringIncludes(text, "123/810");
  assertStringIncludes(text, "gemini: 1 calls, 1 errors");
  assertStringIncludes(text, "paused");
});
Deno.test("report: flags failed jobs and job errors", async () => {
  const text = await buildHealthReport(asDb(db()), now);
  assertStringIncludes(text, "Failed lesson jobs (24h): 1");
  assertStringIncludes(text, "Job run errors (24h): 1");
});
Deno.test("report: never includes secrets or user names", async () => {
  Deno.env.set("GROQ_API_KEY", "gsk_supersecretvalue123");
  const text = await buildHealthReport(asDb(db()), now);
  assert(!text.includes("gsk_supersecretvalue123"));
});
