import type { Db } from "./db.ts";
import { type Alert, type AlertOutcome, notifyOwner } from "./alert.ts";
import { log } from "./log.ts";
import { redactSecrets } from "./redact.ts";

export type JobStatus = "ok" | "skipped" | "error";
export interface JobResult {
  status: JobStatus;
  detail?: Record<string, unknown>;
}

/**
 * Records a job_run row around fn. Never throws. Alerts the owner only when this run
 * AND the previous run of the same job both errored (one blip is not worth a ping).
 */
export async function withJobRun(
  db: Db,
  job: string,
  fn: () => Promise<{ status: "ok" | "skipped"; detail?: Record<string, unknown> }>,
  deps: { notify?: (db: Db, a: Alert) => Promise<AlertOutcome> } = {},
): Promise<JobResult> {
  const notify = deps.notify ?? ((d, a) => notifyOwner(d, a));
  const { data: run } = await db.from("job_run")
    .insert({ job, status: "running", started_at: new Date().toISOString() })
    .select("id").single();
  const runId = (run as { id?: string } | null)?.id;
  let result: JobResult;
  try {
    const r = await fn();
    result = { status: r.status, detail: r.detail ? JSON.parse(redactSecrets(JSON.stringify(r.detail))) : undefined };
  } catch (e) {
    const message = redactSecrets(e instanceof Error ? e.message : String(e));
    result = { status: "error", detail: { error: message } };
    log("error", "job failed", { job, error: message });
  }
  if (runId) {
    await db.from("job_run")
      .update({ status: result.status, detail: result.detail ?? null, finished_at: new Date().toISOString() })
      .eq("id", runId);
  }
  if (result.status === "error") {
    const { data: prev } = await db.from("job_run").select("status")
      .eq("job", job).neq("id", runId ?? "").order("started_at", { ascending: false })
      .limit(1).maybeSingle();
    if ((prev as { status?: string } | null)?.status === "error") {
      await notify(db, {
        title: `Job ${job} failing`,
        service: "scheduler",
        status: "error ×2",
        reason: String(result.detail?.error ?? "unknown"),
        action: "will retry on next schedule",
        urgent: true,
      });
    }
  }
  return result;
}
