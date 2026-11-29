import type { Db } from "./db.ts";
import { PROVIDERS } from "./config/providers.ts";
import { redactSecrets } from "./redact.ts";

interface CallRow { provider: string; status: string; error_class?: string | null; at: string }
interface BudgetRow { provider: string; day: string; bucket: string; limit_requests: number; used: number }
interface StateRow { provider: string; disabled_until: string | null }

/** Plain-text owner report: content stock, AI usage vs free quota, provider health, failures (last 24h). */
export async function buildHealthReport(db: Db, now: Date = new Date()): Promise<string> {
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const today = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);

  const [lessons, jobs, calls, budgets, states, users, runs, fb, errs, alerts] = await Promise.all([
    db.from("lesson").select("id, created_at").eq("status", "approved"),
    db.from("ai_job").select("state, updated_at"),
    db.from("ai_call_log").select("provider, status, error_class, at").gte("at", since),
    db.from("ai_budget_day").select("*").in("day", [today, yesterday]),
    db.from("ai_provider_state").select("provider, disabled_until"),
    db.from("app_user").select("id, created_at"),
    db.from("job_run").select("job, status, started_at").eq("status", "error").gte("started_at", since),
    db.from("feedback").select("source, created_at").gte("created_at", since),
    db.from("app_error").select("id").eq("resolved", false),
    db.from("alert_log").select("id").eq("resolved", false).gte("sent_at", since),
  ]);
  const userRows = (users.data ?? []) as { created_at?: string }[];
  const fbRows = (fb.data ?? []) as { source?: string }[];

  const approved = (lessons.data ?? []) as { created_at: string }[];
  const newApproved = approved.filter((l) => l.created_at >= since).length;
  const jobRows = (jobs.data ?? []) as { state: string; updated_at?: string }[];
  const open = jobRows.filter((j) => ["write", "review", "revise", "rereview"].includes(j.state)).length;
  const failed = jobRows.filter((j) => (j.state === "failed" || j.state === "rejected") && (j.updated_at ?? "") >= since).length;

  const lines = [
    `📊 DailyCommit daily report — ${today}`,
    ``,
    `Users: ${userRows.length} (+${userRows.filter((u) => (u.created_at ?? "") >= since).length} new in 24h)`,
    `Feedback (24h): ${fbRows.filter((f) => f.source !== "ai_tester").length} from users, ${fbRows.filter((f) => f.source === "ai_tester").length} from AI testers`,
    `Open issues: ${(errs.data ?? []).length} errors, ${(alerts.data ?? []).length} alerts in 24h (see Admin → Issues in the app)`,
    `Lessons approved: ${approved.length} total (+${newApproved} in 24h)`,
    `Lesson jobs in progress: ${open}`,
    `Failed lesson jobs (24h): ${failed}`,
    `Job run errors (24h): ${(runs.data ?? []).length}`,
    ``,
    `AI providers (24h · free quota used today):`,
  ];

  const callRows = (calls.data ?? []) as CallRow[];
  const budgetRows = (budgets.data ?? []) as BudgetRow[];
  const stateRows = (states.data ?? []) as StateRow[];
  const ids = new Set<string>([...PROVIDERS.map((p) => p.id), ...callRows.map((c) => c.provider)]);
  for (const id of ids) {
    const mine = callRows.filter((c) => c.provider === id);
    const errors = mine.filter((c) => c.status === "error");
    const top = Object.entries(errors.reduce<Record<string, number>>((acc, e) => {
      const k = e.error_class ?? "error";
      acc[k] = (acc[k] ?? 0) + 1;
      return acc;
    }, {})).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, n]) => `${k}×${n}`).join(", ");
    const b = budgetRows.filter((r) => r.provider === id && r.day === (budgetRows.some((x) => x.day === today) ? today : yesterday));
    const used = b.reduce((s, r) => s + r.used, 0);
    const limit = b.reduce((s, r) => s + r.limit_requests, 0);
    const st = stateRows.find((s) => s.provider === id);
    const paused = st?.disabled_until && st.disabled_until > now.toISOString() ? ` · ⏸ paused until ${st.disabled_until.slice(11, 16)} UTC` : "";
    lines.push(
      `• ${id}: ${mine.length} calls, ${errors.length} errors${top ? ` (${top})` : ""}` +
        (limit ? ` · quota ${used}/${limit}` : "") + paused,
    );
  }
  return redactSecrets(lines.join("\n"));
}
