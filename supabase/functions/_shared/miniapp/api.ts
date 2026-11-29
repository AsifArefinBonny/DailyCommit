import type { Db } from "../db.ts";
import { CATALOG } from "../config/catalog.ts";
import { log } from "../log.ts";
import { redactSecrets } from "../redact.ts";
import { verifyInitData, type WebAppUser } from "../webapp_auth.ts";
import { answersMatch } from "../lesson/grade.ts";
import type { StepRow } from "../bot/render.ts";
import { newsBriefing } from "../news/serve.ts";
import { INDUSTRIES, PROFESSIONS } from "../config/professions.ts";
import { requestCustomLesson } from "../lesson/custom.ts";
import { rateLesson } from "../lesson/rating.ts";
import { DAILY_LESSON_CAP, limitReachedText, pickLesson } from "../bot/serve.ts";
import { updateReview } from "../bot/session.ts";
import { validTimezone } from "../bot/onboarding.ts";
import { type AppUser, ensureUser, logEvent } from "../bot/users.ts";
import type { Bot } from "../bot/tg.ts";
import { getOptionalEnv } from "../env.ts";
import { adminOp, BadRequest } from "./admin.ts";

export interface MiniAppDeps {
  db: Db;
  botToken: string;
  allowedOrigin: string;
  bot?: Bot;
}

class HttpError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}

const MAX_BODY = 8_000;
const MINI_PER_MIN = 60;
const ADMIN_MAX_AGE_SEC = 6 * 3600;

export async function handleMiniApp(req: Request, deps: MiniAppDeps): Promise<Response> {
  const origin = req.headers.get("origin");
  const cors: Record<string, string> = origin === deps.allowedOrigin
    ? {
      "access-control-allow-origin": deps.allowedOrigin,
      "access-control-allow-headers": "content-type, x-telegram-init-data",
      "access-control-allow-methods": "POST, OPTIONS",
      "vary": "origin",
    }
    : {};
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors } });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json(405, { error: "method not allowed" });

  const who = await verifyInitData(req.headers.get("x-telegram-init-data") ?? "", deps.botToken);
  if (!who) return json(401, { error: "unauthorized" });

  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY) return json(413, { error: "too large" });
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "bad json" });
  }

  try {
    const minute = new Date().toISOString().slice(0, 16);
    // rate check and user lookup in parallel: one round trip instead of three
    const [{ data: allowed }, userP] = await Promise.all([
      deps.db.rpc("rate_hit", { p_key: `mini:${who.userId}:${minute}`, p_max: MINI_PER_MIN }),
      currentUser(deps.db, who).then((u) => ({ u }), (e) => ({ e })),
    ]);
    if (allowed === false) return json(429, { error: "slow down" });
    const isOwner = String(who.userId) === (getOptionalEnv("OWNER_TELEGRAM_ID") ?? "");
    if (String(body.op ?? "").startsWith("admin_")) {
      if (!isOwner) return json(403, { error: "forbidden" });
      const fresh = await verifyInitData(req.headers.get("x-telegram-init-data") ?? "", deps.botToken, undefined, ADMIN_MAX_AGE_SEC);
      if (!fresh) return json(401, { error: "please reopen the app" });
      return json(200, await adminOp(deps.db, deps.bot, String(body.op), body));
    }
    if ("e" in userP) throw userP.e;
    const user = userP.u;
    const out = await route(deps.db, user, body);
    if (body.op === "me") (out as Record<string, unknown>).isOwner = isOwner;
    return json(200, out);
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message });
    if (e instanceof BadRequest) return json(400, { error: e.message });
    const msg = redactSecrets(String(e)).slice(0, 500);
    log("error", "miniapp op failed", { op: String(body.op), error: msg });
    await deps.db.from("app_error").insert({ source: "miniapp", message: msg, context: { op: String(body.op).slice(0, 20) } });
    return json(500, { error: "server error" });
  }
}

async function currentUser(db: Db, who: WebAppUser): Promise<AppUser> {
  const { user } = await ensureUser(db, { id: who.userId, first_name: who.firstName ?? undefined, language_code: who.languageCode ?? undefined }, who.userId);
  return user; // ensureUser already read the full row
}

async function route(db: Db, user: AppUser, b: Record<string, unknown>): Promise<unknown> {
  switch (b.op) {
    case "me": return me(db, user);
    case "progress": return progress(db, user);
    case "history": return history(db, user);
    case "review": return review(db, user, String(b.ul ?? ""));
    case "next": return next(db, user);
    case "answer": return answer(db, user, String(b.ul ?? ""), Number(b.idx), b.answer);
    case "finish": return finish(db, user, String(b.ul ?? ""));
    case "settings": return settings(db, user, b.patch);
    case "topics": return topics(db, user, b.fields, b.timezone);
    case "leaderboard": return leaderboard(db, user);
    case "onboard": return onboard(db, user, b);
    case "rate": {
      if (typeof b.useful !== "boolean") throw new HttpError(400, "useful must be true or false");
      const ul = await ownLesson(db, user, String(b.ul ?? ""));
      const isOwner = String(user.telegram_user_id) === (getOptionalEnv("OWNER_TELEGRAM_ID") ?? "");
      return { ok: true, ...(await rateLesson(db, user.id, ul.lesson_id, b.useful, { isOwner })) };
    }
    case "custom": {
      const topic = typeof b.topic === "string" ? b.topic.replace(/\s+/g, " ").trim() : "";
      if (topic.length < 3) throw new HttpError(400, "Type a topic (at least 3 letters)");
      return requestCustomLesson(db, user, topic);
    }
    default: throw new HttpError(400, "unknown op");
  }
}

// ---- profile -------------------------------------------------------------------------------
async function me(db: Db, u: AppUser) {
  const today = localDate(u.timezone);
  // independent lookups in parallel
  const [{ data: follows }, { data: act }, briefing] = await Promise.all([
    db.from("user_topic").select("topic_id").eq("user_id", u.id),
    db.from("daily_activity").select("lessons_completed").eq("user_id", u.id).eq("activity_date", today).maybeSingle(),
    newsBriefing(db, u.id, u as AppUser & { profession?: string | null; industry?: string | null }).catch(() => []),
  ]);
  const ids = ((follows ?? []) as { topic_id: string }[]).map((f) => f.topic_id);
  const { data: tps } = ids.length ? await db.from("topic").select("id, field").in("id", ids) : { data: [] };
  const myFields = new Set(((tps ?? []) as { field: string }[]).map((t) => t.field));
  const x = u as AppUser & { nickname?: string; show_on_leaderboard?: boolean; streak_freezes?: number; profession?: string | null; industry?: string | null };
  return {
    news: briefing[0] ?? null,
    briefing,
    user: {
      name: u.display_name ?? "there", nickname: x.nickname ?? null, streak: u.current_streak ?? 0, longest: u.longest_streak ?? 0,
      xp: u.xp ?? 0, freezes: x.streak_freezes ?? 0, timezone: u.timezone, deliveryTime: String(u.delivery_time ?? "09:00").slice(0, 5),
      lessonsPerDay: u.lessons_per_day ?? 1, news: u.news_enabled !== false, nudge: u.nudge_enabled !== false,
      showOnLeaderboard: x.show_on_leaderboard !== false, paused: !!u.paused, onboarded: !!u.onboarded_at,
      profession: x.profession ?? null, industry: x.industry ?? null,
    },
    professions: PROFESSIONS.map(({ slug, name, field }) => ({ slug, name, field })),
    industries: INDUSTRIES,
    today: { done: ((act as { lessons_completed: number } | null)?.lessons_completed ?? 0) > 0 },
    fields: CATALOG.map((f) => ({ slug: f.slug, name: f.name, emoji: f.emoji, selected: myFields.has(f.slug) })),
  };
}

function localDate(tz: string, d = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

async function progress(db: Db, u: AppUser) {
  const since = new Date(Date.now() - 180 * 86_400_000).toISOString().slice(0, 10);
  const { data: days } = await db.from("daily_activity").select("activity_date, lessons_completed, xp_earned, correct_count, total_count")
    .eq("user_id", u.id).gte("activity_date", since).order("activity_date", { ascending: true });
  const rows = (days ?? []) as { activity_date: string; lessons_completed: number; xp_earned: number; correct_count: number; total_count: number }[];
  const correct = rows.reduce((s, r) => s + (r.correct_count ?? 0), 0);
  const total = rows.reduce((s, r) => s + (r.total_count ?? 0), 0);
  return {
    days: rows.map((r) => ({ date: r.activity_date, lessons: r.lessons_completed, xp: r.xp_earned })),
    totals: { lessons: rows.reduce((s, r) => s + (r.lessons_completed ?? 0), 0), accuracy: total ? Math.round((correct / total) * 100) : 0, xp: u.xp ?? 0 },
  };
}

async function history(db: Db, u: AppUser) {
  const { data } = await db.from("user_lesson").select("id, lesson_id, completed_at, correct, total, is_redo").eq("user_id", u.id)
    .order("completed_at", { ascending: false });
  const done = ((data ?? []) as { id: string; lesson_id: string; completed_at: string | null; correct: number; total: number; is_redo: boolean }[])
    .filter((r) => r.completed_at).slice(0, 100);
  if (!done.length) return { items: [] };
  const { data: ls } = await db.from("lesson").select("id, title, topic_id").in("id", done.map((d) => d.lesson_id));
  const lessons = new Map(((ls ?? []) as { id: string; title: string; topic_id: string }[]).map((l) => [l.id, l]));
  const { data: ts } = await db.from("topic").select("id, name").in("id", [...new Set([...lessons.values()].map((l) => l.topic_id))]);
  const topics = new Map(((ts ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]));
  return {
    items: done.map((d) => ({
      ul: d.id, lessonId: d.lesson_id, title: lessons.get(d.lesson_id)?.title ?? "Lesson",
      topic: topics.get(lessons.get(d.lesson_id)?.topic_id ?? "") ?? "", date: d.completed_at, correct: d.correct, total: d.total, redo: d.is_redo,
    })),
  };
}

// ---- lessons -----------------------------------------------------------------------------------
interface UL { id: string; user_id: string; lesson_id: string; current_idx: number; completed_at: string | null }

async function ownLesson(db: Db, u: AppUser, ulId: string): Promise<UL> {
  if (!/^[0-9a-zA-Z-]{1,64}$/.test(ulId)) throw new HttpError(404, "not found");
  const { data } = await db.from("user_lesson").select("*").eq("id", ulId).maybeSingle();
  const ul = data as UL | null;
  if (!ul || ul.user_id !== u.id) throw new HttpError(404, "not found");
  return ul;
}

async function steps(db: Db, lessonId: string): Promise<StepRow[]> {
  const { data } = await db.from("lesson_step").select("*").eq("lesson_id", lessonId).order("idx", { ascending: true });
  return (data ?? []) as StepRow[];
}

const publicStep = (s: StepRow) => ({ idx: s.idx, widget: s.widget, content: s.content, diagram: s.diagram_mermaid ?? null });

function feedback(s: StepRow, given: unknown, ok: boolean) {
  const ow = s.option_whys;
  const optionWhy = ok ? null : Array.isArray(ow) ? (ow[Number(given)] || null) : (ow?.[String(given)] ?? null);
  return { correct: ok, correctAnswer: s.answer, why: s.why, optionWhy };
}

async function next(db: Db, u: AppUser) {
  const p = await pickLesson(db, u.id);
  if (p.kind === "preparing") return { preparing: true };
  let ulId = p.kind === "resume" ? p.userLessonId : null;
  if (!ulId) {
    const day = new Date().toISOString().slice(0, 10);
    const { data: ok } = await db.rpc("rate_hit", { p_key: `lessons:${u.id}:${day}`, p_max: DAILY_LESSON_CAP });
    if (ok === false) return { limitReached: true, cap: DAILY_LESSON_CAP, message: limitReachedText() };
    const { data } = await db.from("user_lesson").insert({ user_id: u.id, lesson_id: p.lessonId, channel: "miniapp", current_idx: 0 })
      .select("*").single();
    ulId = (data as UL).id;
    await logEvent(db, u.id, "lesson_started", { lesson_id: p.lessonId, channel: "miniapp" });
  }
  return lessonPayload(db, await ownLesson(db, u, ulId));
}

async function lessonPayload(db: Db, ul: UL) {
  const [{ data: l }, all, { data: att }] = await Promise.all([
    db.from("lesson").select("id, title, topic_id").eq("id", ul.lesson_id).single(),
    steps(db, ul.lesson_id),
    db.from("step_attempt").select("step_id, answer, is_correct").eq("user_lesson_id", ul.id),
  ]);
  const attempts = new Map(((att ?? []) as { step_id: string; answer: unknown; is_correct: boolean }[]).map((a) => [a.step_id, a]));
  const { data: t } = await db.from("topic").select("name").eq("id", (l as { topic_id: string }).topic_id).maybeSingle();
  return {
    ul: ul.id, title: (l as { title: string }).title, topic: (t as { name: string } | null)?.name ?? "", currentIdx: ul.current_idx,
    steps: all.map((s) => {
      const a = attempts.get(s.id);
      return { ...publicStep(s), result: a ? { given: a.answer, ...feedback(s, a.answer, a.is_correct) } : null };
    }),
  };
}

async function answer(db: Db, u: AppUser, ulId: string, idx: number, given: unknown) {
  const ul = await ownLesson(db, u, ulId);
  if (ul.completed_at) throw new HttpError(409, "lesson already finished");
  const all = await steps(db, ul.lesson_id);
  const s = all[idx];
  if (!s || !Number.isInteger(idx)) throw new HttpError(400, "bad step");
  if (s.widget === "read") {
    if (ul.current_idx === idx) await db.from("user_lesson").update({ current_idx: idx + 1 }).eq("id", ul.id);
    return { next: idx + 1, done: idx + 1 >= all.length };
  }
  const { data: prev } = await db.from("step_attempt").select("answer, is_correct").eq("user_lesson_id", ul.id).eq("step_id", s.id).maybeSingle();
  if (prev) {
    const p = prev as { answer: unknown; is_correct: boolean };
    return { ...feedback(s, p.answer, p.is_correct), given: p.answer, next: idx + 1, done: idx + 1 >= all.length, repeated: true };
  }
  if (ul.current_idx !== idx) throw new HttpError(409, "answer the current step first");
  const value = normalizeGiven(s, given);
  // Claim the step atomically: only the request that moves current_idx from idx to idx+1 may record an answer.
  const { data: claimed } = await db.from("user_lesson").update({ current_idx: idx + 1 })
    .eq("id", ul.id).eq("current_idx", idx).select("id");
  if (!Array.isArray(claimed) || claimed.length === 0) throw new HttpError(409, "already answered");
  const ok = answersMatch(s.widget, s.answer, value);
  await db.from("step_attempt").insert({ user_id: u.id, step_id: s.id, user_lesson_id: ul.id, answer: value, is_correct: ok });
  if (s.concept_tag) await updateReview(db, u.id, s.concept_tag, s.id, ok);
  return { ...feedback(s, value, ok), given: value, next: idx + 1, done: idx + 1 >= all.length };
}

function normalizeGiven(s: StepRow, g: unknown): unknown {
  if (s.widget === "true_false") return g === true || g === "true";
  if (s.widget === "order_steps") {
    if (!Array.isArray(g) || g.length > 10) throw new HttpError(400, "bad answer");
    return g.map((x) => String(x).slice(0, 120));
  }
  const n = Number(g);
  if (!Number.isInteger(n) || n < 0 || n > 50) throw new HttpError(400, "bad answer");
  return n;
}

async function finish(db: Db, u: AppUser, ulId: string) {
  const ul = await ownLesson(db, u, ulId);
  const all = await steps(db, ul.lesson_id);
  if (ul.current_idx < all.length) throw new HttpError(400, "lesson not finished");
  const { data: att } = await db.from("step_attempt").select("is_correct").eq("user_lesson_id", ul.id);
  const list = (att ?? []) as { is_correct: boolean }[];
  const correct = list.filter((a) => a.is_correct).length;
  const { data } = await db.rpc("complete_user_lesson", { p_user_lesson: ul.id, p_correct: correct, p_total: list.length });
  const r = (Array.isArray(data) ? data[0] : data) as { xp: number; streak: number; longest: number; first_today: boolean };
  await logEvent(db, u.id, "lesson_completed", { user_lesson_id: ul.id, channel: "miniapp" });
  return { correct, total: list.length, xp: r?.xp ?? 0, streak: r?.streak ?? 0, longest: r?.longest ?? 0, firstToday: !!r?.first_today };
}

async function review(db: Db, u: AppUser, ulId: string) {
  const ul = await ownLesson(db, u, ulId);
  if (!ul.completed_at) throw new HttpError(404, "not found");
  const [{ data: l }, all, { data: att }] = await Promise.all([
    db.from("lesson").select("title").eq("id", ul.lesson_id).single(),
    steps(db, ul.lesson_id),
    db.from("step_attempt").select("step_id, answer, is_correct").eq("user_lesson_id", ul.id),
  ]);
  const attempts = new Map(((att ?? []) as { step_id: string; answer: unknown; is_correct: boolean }[]).map((a) => [a.step_id, a]));
  return {
    title: (l as { title: string }).title,
    steps: all.map((s) => ({
      ...publicStep(s), given: attempts.get(s.id)?.answer ?? null, correct: attempts.get(s.id)?.is_correct ?? null,
      correctAnswer: s.answer, why: s.why, optionWhys: s.option_whys,
    })),
  };
}

// ---- settings ---------------------------------------------------------------------------------
const SETTINGS: Record<string, (v: unknown) => boolean> = {
  delivery_time: (v) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
  profession: (v) => v === null || PROFESSIONS.some((p) => p.slug === v),
  industry: (v) => v === null || INDUSTRIES.some((i) => i.slug === v),
  timezone: (v) => typeof v === "string" && v.length <= 40 && validTimezone(v),
  lessons_per_day: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 5,
  news_enabled: (v) => typeof v === "boolean",
  nudge_enabled: (v) => typeof v === "boolean",
  show_on_leaderboard: (v) => typeof v === "boolean",
  paused: (v) => typeof v === "boolean",
  nickname: (v) => v === null || (typeof v === "string" && /^[\p{L}\p{N} ._-]{2,20}$/u.test(v)),
};

async function settings(db: Db, u: AppUser, patch: unknown) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new HttpError(400, "bad patch");
  const entries = Object.entries(patch as Record<string, unknown>);
  if (!entries.length) throw new HttpError(400, "empty patch");
  for (const [k, v] of entries) if (!SETTINGS[k] || !SETTINGS[k](v)) throw new HttpError(400, `invalid ${k}`);
  await db.from("app_user").update(Object.fromEntries(entries)).eq("id", u.id);
  return { ok: true };
}

/** The whole new-user setup in one call: role, topics, delivery time (1 lesson/day), device time zone. */
async function onboard(db: Db, u: AppUser, b: Record<string, unknown>) {
  if (!SETTINGS.profession(b.profession) || b.profession === null) throw new HttpError(400, "pick your role");
  if (!SETTINGS.delivery_time(b.delivery_time)) throw new HttpError(400, "pick a time");
  await topics(db, u, b.fields, b.timezone); // validates fields; completes onboarding + time zone
  await db.from("app_user").update({ profession: b.profession, delivery_time: b.delivery_time, lessons_per_day: 1 }).eq("id", u.id);
  return { ok: true };
}

async function topics(db: Db, u: AppUser, fields: unknown, timezone?: unknown) {
  const valid = new Set(CATALOG.map((f) => f.slug));
  if (!Array.isArray(fields) || fields.length === 0 || fields.length > 20 || !fields.every((f) => valid.has(String(f)))) {
    throw new HttpError(400, "invalid fields");
  }
  const { data } = await db.from("topic").select("id").eq("status", "active").in("field", fields as string[]);
  const ids = ((data ?? []) as { id: string }[]).map((t) => t.id);
  await db.from("user_topic").delete().eq("user_id", u.id);
  if (ids.length) await db.from("user_topic").insert(ids.map((topic_id) => ({ user_id: u.id, topic_id })));
  if (!u.onboarded_at) {
    // Picking topics in the app completes setup (otherwise the daily lesson + news are never delivered).
    const patch: Record<string, unknown> = { onboarded_at: new Date().toISOString() };
    if (SETTINGS.timezone(timezone)) patch.timezone = timezone;
    await db.from("app_user").update(patch).eq("id", u.id);
    await logEvent(db, u.id, "onboarded", { channel: "miniapp" });
  }
  return { ok: true, topics: ids.length };
}

// ---- leaderboard ------------------------------------------------------------------------------
export function weekStart(d = new Date()): string {
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

async function leaderboard(db: Db, u: AppUser) {
  const since = weekStart();
  const [{ data: acts }, { data: users }, { data: rivals }, { data: racts }] = await Promise.all([
    db.from("daily_activity").select("user_id, xp_earned, lessons_completed").gte("activity_date", since),
    db.from("app_user").select("id, display_name, nickname, show_on_leaderboard, paused"),
    db.from("ai_rival").select("id, name, emoji, field").eq("active", true),
    db.from("rival_activity").select("rival_id, xp").gte("day", since),
  ]);
  const xp = new Map<string, number>();
  let lessonsWeek = 0;
  for (const a of (acts ?? []) as { user_id: string; xp_earned: number; lessons_completed: number }[]) {
    xp.set(a.user_id, (xp.get(a.user_id) ?? 0) + (a.xp_earned ?? 0));
    lessonsWeek += a.lessons_completed ?? 0;
  }
  const entries: { name: string; xp: number; isAi: boolean; me: boolean }[] = [];
  let realUsers = 0;
  for (const x of (users ?? []) as { id: string; display_name: string | null; nickname: string | null; show_on_leaderboard: boolean; paused: boolean }[]) {
    if (x.paused || x.show_on_leaderboard === false) continue;
    const pts = xp.get(x.id) ?? 0;
    if (pts <= 0 && x.id !== u.id) continue;
    realUsers++;
    entries.push({ name: x.nickname || x.display_name || "Learner", xp: pts, isAi: false, me: x.id === u.id });
  }
  const rx = new Map<string, number>();
  for (const r of (racts ?? []) as { rival_id: string; xp: number }[]) rx.set(r.rival_id, (rx.get(r.rival_id) ?? 0) + r.xp);
  for (const r of (rivals ?? []) as { id: string; name: string; emoji: string }[]) {
    entries.push({ name: `🤖 ${r.name} (AI)`, xp: rx.get(r.id) ?? 0, isAi: true, me: false });
  }
  entries.sort((a, b) => b.xp - a.xp);
  return { since, realUsers, lessonsThisWeek: lessonsWeek, entries: entries.slice(0, 30).map((e, i) => ({ rank: i + 1, ...e })) };
}
