import type { Db } from "../db.ts";
import { redactSecrets } from "../redact.ts";
import { type Bot, esc } from "../bot/tg.ts";

export class Forbidden extends Error {}
export class BadRequest extends Error {}

const DAY = 86_400_000;
const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();

export async function adminOp(db: Db, bot: Bot | undefined, op: string, b: Record<string, unknown>): Promise<unknown> {
  switch (op) {
    case "admin_overview": return overview(db);
    case "admin_issues": return issues(db);
    case "admin_resolve": return resolve(db, String(b.kind ?? ""), String(b.id ?? ""));
    case "admin_resolve_all": return resolveAll(db);
    case "admin_feedback": return feedback(db);
    case "admin_reply": return reply(db, bot, String(b.id ?? ""), String(b.text ?? ""));
    case "admin_users": return users(db);
    case "admin_user": return user(db, String(b.id ?? ""));
    default: throw new BadRequest("unknown admin op");
  }
}

async function overview(db: Db) {
  const today = new Date().toISOString().slice(0, 10);
  const [u, act, budget, states, lessons, jobs, rates] = await Promise.all([
    db.from("app_user").select("id, created_at, last_seen_at, paused"),
    db.from("daily_activity").select("user_id, activity_date, lessons_completed").gte("activity_date", isoAgo(7 * DAY).slice(0, 10)),
    db.from("ai_budget_day").select("*").eq("day", today),
    db.from("ai_provider_state").select("provider, disabled_until"),
    db.from("lesson").select("id, status"),
    db.from("ai_job").select("state"),
    db.from("lesson_rating").select("useful").gte("created_at", isoAgo(7 * DAY)),
  ]);
  const rateRows = (rates.data ?? []) as { useful: boolean }[];
  const all = (u.data ?? []) as { id: string; created_at: string; last_seen_at: string | null; paused: boolean }[];
  const acts = (act.data ?? []) as { user_id: string; activity_date: string; lessons_completed: number }[];
  const per = new Map<string, { provider: string; used: number; limit: number; paused: boolean }>();
  for (const r of (budget.data ?? []) as { provider: string; used: number; limit_requests: number }[]) {
    const p = per.get(r.provider) ?? { provider: r.provider, used: 0, limit: 0, paused: false };
    p.used += r.used; p.limit += r.limit_requests; per.set(r.provider, p);
  }
  for (const s of (states.data ?? []) as { provider: string; disabled_until: string | null }[]) {
    const p = per.get(s.provider) ?? { provider: s.provider, used: 0, limit: 0, paused: false };
    p.paused = !!s.disabled_until && s.disabled_until > new Date().toISOString(); per.set(s.provider, p);
  }
  const lessonRows = (lessons.data ?? []) as { status: string }[];
  return {
    ratings: { up: rateRows.filter((r) => r.useful).length, down: rateRows.filter((r) => !r.useful).length },
    users: {
      total: all.length,
      newToday: all.filter((x) => (x.created_at ?? "").startsWith(today)).length,
      paused: all.filter((x) => x.paused).length,
      dau: new Set(acts.filter((a) => a.activity_date === today).map((a) => a.user_id)).size,
      wau: new Set(acts.map((a) => a.user_id)).size,
    },
    lessons: {
      completedToday: acts.filter((a) => a.activity_date === today).reduce((s, a) => s + (a.lessons_completed ?? 0), 0),
      bankApproved: lessonRows.filter((l) => l.status === "approved").length,
      hidden: lessonRows.filter((l) => l.status === "hidden").length,
      jobsOpen: ((jobs.data ?? []) as { state: string }[]).filter((j) => ["write", "review", "revise", "rereview"].includes(j.state)).length,
    },
    ai: [...per.values()].sort((a, b) => a.provider.localeCompare(b.provider)),
  };
}

interface Issue { kind: string; id: string; at: string; title: string; detail: string; copy: string }

function copyText(kind: string, at: string, title: string, detail: unknown): string {
  return redactSecrets([
    "DailyCommit issue — please investigate and fix",
    `Kind: ${kind}`, `When (UTC): ${at}`, `Summary: ${title}`,
    `Details: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`,
    "Where to look: app_error / job_run / ai_call_log tables; supabase/functions/_shared/",
  ].join("\n")).slice(0, 3000);
}

async function issues(db: Db) {
  const since = isoAgo(7 * DAY);
  const [errs, jobs, ai, alerts, bugs, downs] = await Promise.all([
    db.from("app_error").select("*").eq("resolved", false).gte("at", since).order("at", { ascending: false }).limit(50),
    db.from("job_run").select("*").eq("status", "error").gte("started_at", since).order("started_at", { ascending: false }).limit(50),
    db.from("ai_call_log").select("provider, model, error_class, error_message, at").eq("status", "error").gte("at", isoAgo(DAY)),
    db.from("alert_log").select("*").eq("resolved", false).gte("sent_at", since).order("sent_at", { ascending: false }).limit(100),
    db.from("feedback").select("*").eq("type", "bug").in("status", ["new", "in_progress"]).order("created_at", { ascending: false }).limit(50),
    db.from("lesson_rating").select("lesson_id, created_at").eq("useful", false).gte("created_at", since),
  ]);
  const items: Issue[] = [];
  for (const e of (errs.data ?? []) as { id: string; at: string; source: string; message: string; context: unknown }[]) {
    items.push({ kind: "app_error", id: e.id, at: e.at, title: `${e.source}: ${e.message}`.slice(0, 160), detail: JSON.stringify(e.context ?? {}), copy: copyText("app_error", e.at, `${e.source}: ${e.message}`, e.context) });
  }
  for (const j of (jobs.data ?? []) as { id: string; job: string; started_at: string; detail: unknown }[]) {
    items.push({ kind: "job", id: j.id, at: j.started_at, title: `Job ${j.job} failed`, detail: JSON.stringify(j.detail ?? {}), copy: copyText("job", j.started_at, `Job ${j.job} failed`, j.detail) });
  }
  const groups = new Map<string, { n: number; at: string; msg: string }>();
  for (const c of (ai.data ?? []) as { provider: string; model: string; error_class: string; error_message: string; at: string }[]) {
    const k = `${c.provider}/${c.model}/${c.error_class}`;
    const g = groups.get(k) ?? { n: 0, at: c.at, msg: c.error_message };
    g.n++; if (c.at > g.at) g.at = c.at; groups.set(k, g);
  }
  for (const [k, g] of groups) {
    items.push({ kind: "ai", id: k, at: g.at, title: `AI ${k} ×${g.n} (24h)`, detail: g.msg ?? "", copy: copyText("ai", g.at, `AI errors ${k} ×${g.n} in 24h`, g.msg) });
  }
  for (const a of (alerts.data ?? []) as { id: string; service: string; reason: string; sent_at: string; title?: string | null; status?: string | null; action?: string | null; context?: string | null; urgent?: boolean }[]) {
    const title = `${a.urgent ? "🔴 " : ""}${a.title ?? "Alert"} · ${a.service}${a.status ? ` · ${a.status}` : ""}`;
    const detail = [a.reason, a.action ? `→ ${a.action}` : "", a.context ? `context: ${a.context}` : ""].filter(Boolean).join("\n");
    items.push({ kind: "alert", id: a.id, at: a.sent_at, title: title.slice(0, 160), detail, copy: copyText("alert", a.sent_at, title, detail) });
  }
  for (const f of (bugs.data ?? []) as { id: string; message: string; created_at: string; source: string; lesson_id: string | null }[]) {
    items.push({ kind: "bug", id: f.id, at: f.created_at, title: `${f.source === "ai_tester" ? "🤖 " : ""}Bug report: ${f.message}`.slice(0, 160), detail: f.lesson_id ? `lesson ${f.lesson_id}` : "", copy: copyText("bug report", f.created_at, f.message, { lesson_id: f.lesson_id, source: f.source }) });
  }
  const downRows = (downs.data ?? []) as { lesson_id: string; created_at: string }[];
  if (downRows.length) {
    const byLesson = new Map<string, { n: number; at: string }>();
    for (const d of downRows) {
      const g = byLesson.get(d.lesson_id) ?? { n: 0, at: d.created_at };
      g.n++; if (d.created_at > g.at) g.at = d.created_at; byLesson.set(d.lesson_id, g);
    }
    const { data: ls } = await db.from("lesson").select("id, title, status").in("id", [...byLesson.keys()]);
    for (const l of (ls ?? []) as { id: string; title: string; status: string }[]) {
      const g = byLesson.get(l.id)!;
      const title = `👎 “${l.title}” rated not useful ×${g.n}${l.status === "hidden" ? " (hidden)" : ""}`;
      items.push({ kind: "rating", id: l.id, at: g.at, title, detail: `lesson ${l.id} · status ${l.status}`, copy: copyText("rating", g.at, title, { lesson_id: l.id }) });
    }
  }
  items.sort((a, b) => b.at.localeCompare(a.at));
  return { items };
}

async function resolve(db: Db, kind: string, id: string) {
  if (kind === "app_error") await db.from("app_error").update({ resolved: true }).eq("id", id);
  else if (kind === "alert") await db.from("alert_log").update({ resolved: true }).eq("id", id);
  else if (kind === "bug") await db.from("feedback").update({ status: "done" }).eq("id", id);
  else throw new BadRequest("only alerts, app errors and bug reports can be resolved");
  return { ok: true };
}

/** Clears system noise (alerts + app errors). Bug reports from people stay until handled one by one. */
async function resolveAll(db: Db) {
  await db.from("alert_log").update({ resolved: true }).eq("resolved", false);
  await db.from("app_error").update({ resolved: true }).eq("resolved", false);
  return { ok: true };
}

async function feedback(db: Db) {
  const { data } = await db.from("feedback").select("*").order("created_at", { ascending: false }).limit(100);
  const rows = (data ?? []) as { id: string; user_id: string | null; type: string; message: string; status: string; source: string; created_at: string; owner_reply: string | null; lesson_id: string | null }[];
  const ids = [...new Set(rows.map((r) => r.user_id).filter(Boolean))] as string[];
  const { data: us } = ids.length ? await db.from("app_user").select("id, display_name").in("id", ids) : { data: [] };
  const names = new Map(((us ?? []) as { id: string; display_name: string | null }[]).map((u) => [u.id, u.display_name ?? "User"]));
  return {
    items: rows.map((r) => ({
      id: r.id, type: r.type, message: r.message, status: r.status, source: r.source ?? "user", at: r.created_at,
      user: r.user_id ? names.get(r.user_id) ?? "User" : "🤖 AI tester", reply: r.owner_reply, lessonId: r.lesson_id,
    })),
  };
}

async function reply(db: Db, bot: Bot | undefined, id: string, text: string) {
  const msg = text.trim();
  if (!msg || msg.length > 1000) throw new BadRequest("reply must be 1–1000 characters");
  const { data } = await db.from("feedback").select("*").eq("id", id).maybeSingle();
  const f = data as { id: string; user_id: string | null; message: string } | null;
  if (!f) throw new BadRequest("not found");
  if (!f.user_id) throw new BadRequest("AI-tester feedback has no user to reply to");
  const { data: u } = await db.from("app_user").select("chat_id").eq("id", f.user_id).maybeSingle();
  const chat = (u as { chat_id: number } | null)?.chat_id;
  if (!chat || !bot) throw new BadRequest("user not reachable");
  await bot.send(chat, `💬 <b>Reply from DailyCommit</b>\n\n${esc(msg)}\n\n<i>About your message:</i> “${esc(f.message.slice(0, 200))}”`);
  await db.from("feedback").update({ owner_reply: msg, replied_at: new Date().toISOString(), status: "done" }).eq("id", id);
  return { ok: true };
}

async function users(db: Db) {
  const { data } = await db.from("app_user").select("id, display_name, nickname, timezone, created_at, last_seen_at, current_streak, xp, paused")
    .order("last_seen_at", { ascending: false }).limit(200);
  return {
    items: ((data ?? []) as Record<string, unknown>[]).map((u) => ({
      id: u.id, name: u.display_name ?? "—", nickname: u.nickname ?? null, timezone: u.timezone, joined: u.created_at,
      lastSeen: u.last_seen_at, streak: u.current_streak, xp: u.xp, paused: u.paused,
    })),
  };
}

async function user(db: Db, id: string) {
  const { data: u } = await db.from("app_user").select("*").eq("id", id).maybeSingle();
  if (!u) throw new BadRequest("not found");
  const [{ data: uls }, { data: fb }, { data: ev }] = await Promise.all([
    db.from("user_lesson").select("lesson_id, completed_at, correct, total").eq("user_id", id).order("completed_at", { ascending: false }).limit(50),
    db.from("feedback").select("type, message, created_at").eq("user_id", id).limit(20),
    db.from("event").select("name, at").eq("user_id", id).order("at", { ascending: false }).limit(30),
  ]);
  const lessonIds = ((uls ?? []) as { lesson_id: string }[]).map((x) => x.lesson_id);
  const { data: ls } = lessonIds.length ? await db.from("lesson").select("id, title").in("id", lessonIds) : { data: [] };
  const titles = new Map(((ls ?? []) as { id: string; title: string }[]).map((l) => [l.id, l.title]));
  const x = u as Record<string, unknown>;
  return {
    profile: {
      name: x.display_name, nickname: x.nickname, timezone: x.timezone, deliveryTime: x.delivery_time, lessonsPerDay: x.lessons_per_day,
      news: x.news_enabled, nudge: x.nudge_enabled, paused: x.paused, streak: x.current_streak, longest: x.longest_streak, xp: x.xp,
      joined: x.created_at, lastSeen: x.last_seen_at,
    },
    history: ((uls ?? []) as { lesson_id: string; completed_at: string | null; correct: number; total: number }[])
      .map((h) => ({ title: titles.get(h.lesson_id) ?? "Lesson", date: h.completed_at, correct: h.correct, total: h.total })),
    feedback: fb ?? [],
    events: ev ?? [],
  };
}
