import type { Db } from "../db.ts";
import { log } from "../log.ts";
import { redactSecrets } from "../redact.ts";
import { line } from "./copy.ts";
import {
  customLesson, feedbackMenu, HELP, history, onDeleteConfirm, onFeedbackType, onSettings, onTzText, progress,
  resume, saveFeedback, settings, stop,
} from "./commands.ts";
import { industryCard, onFields, onIndustry, onPrefs, onRole, onRoutine, onTime, onTz, roleCard } from "./onboarding.ts";
import { newsFor, newsHtml } from "../news/serve.ts";
import { type Ctx, finish, onAnswer, onNext, onRate, startLesson } from "./session.ts";
import { type Bot, esc } from "./tg.ts";
import { cb, consumeToken, newToken, parseCb, readToken } from "./tokens.ts";
import { type AppUser, ensureUser, type TgFrom } from "./users.ts";

export interface Update {
  update_id: number;
  message?: {
    message_id: number;
    from?: TgFrom;
    chat: { id: number; type: string };
    text?: string;
    caption?: string;
    photo?: { file_id: string }[];
  };
  callback_query?: {
    id: string;
    from: TgFrom;
    data?: string;
    message?: { message_id: number; chat: { id: number; type: string } };
  };
}

export interface Limiter {
  hit(tgId: number): boolean;
}
export interface Deps {
  db: Db;
  bot: Bot;
  limiter?: Limiter;
}

const MAX_TEXT = 4000;
export const RATE_PER_MIN = 30;

/** Sliding one-minute window per Telegram user (per function instance). */
export function createLimiter(perMin = RATE_PER_MIN, now: () => number = Date.now): Limiter {
  const hits = new Map<number, number[]>();
  return {
    hit(tgId) {
      const t = now();
      const list = (hits.get(tgId) ?? []).filter((x) => t - x < 60_000);
      list.push(t);
      hits.set(tgId, list);
      return list.length > perMin;
    },
  };
}
const defaultLimiter = createLimiter();

/** Entry point for one Telegram update. Private chats only; every action is scoped to the sender. */
export async function handleUpdate(deps: Deps, u: Update): Promise<void> {
  const chat = u.message?.chat ?? u.callback_query?.message?.chat;
  const from = u.message?.from ?? u.callback_query?.from;
  if (!chat || !from || chat.type !== "private" || chat.id !== from.id) return;
  if ((deps.limiter ?? defaultLimiter).hit(from.id)) {
    if (u.callback_query) await deps.bot.answer(u.callback_query.id, "Slow down a little 🙂");
    return;
  }
  try {
    const { user, isNew } = await ensureUser(deps.db, from, chat.id);
    const ctx: Ctx = { db: deps.db, bot: deps.bot, chatId: chat.id };
    if (u.callback_query) await onCallback(ctx, user, u.callback_query);
    else if (u.message) await onMessage(ctx, user, isNew, u.message);
  } catch (e) {
    if ((e as { blocked?: boolean }).blocked) {
      await deps.db.from("app_user").update({ paused: true }).eq("telegram_user_id", from.id);
      return;
    }
    const message = redactSecrets(e instanceof Error ? `${e.message}` : String(e)).slice(0, 1000);
    log("error", "update failed", { error: message, update_id: u.update_id });
    const { data: who } = await deps.db.from("app_user").select("id").eq("telegram_user_id", from.id).maybeSingle();
    await deps.db.from("app_error").insert({
      source: "bot", message, user_id: (who as { id: string } | null)?.id ?? null,
      context: { kind: u.callback_query ? "button" : "message", text: u.message?.text?.slice(0, 50) ?? null,
        stack: redactSecrets(e instanceof Error ? (e.stack ?? "").slice(0, 1500) : "") },
    });
    await deps.bot.send(chat.id, "Sorry — something went wrong on my side. Please try again in a moment. 🙏").catch(() => {});
  }
}

async function onMessage(ctx: Ctx, user: AppUser, isNew: boolean, m: NonNullable<Update["message"]>): Promise<unknown> {
  const text = (m.text ?? m.caption ?? "").slice(0, MAX_TEXT).trim();
  const photo = m.photo?.at(-1)?.file_id;
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(" ").trim();

  if (cmd?.startsWith("/")) {
    await ctx.db.from("bot_state").delete().eq("user_id", user.id);
    switch (cmd.split("@")[0].toLowerCase()) {
      case "/start":
        if (isNew || !user.onboarded_at) return roleCard(ctx, user);
        return greet(ctx, user);
      case "/learn":
        return arg ? customLesson(ctx, user, arg) : startLesson(ctx, user);
      case "/progress":
        return progress(ctx, user);
      case "/history":
        return history(ctx, user);
      case "/settings":
        return settings(ctx, user);
      case "/feedback":
        return feedbackMenu(ctx, user);
      case "/stop":
        return stop(ctx, user);
      case "/resume":
        return resume(ctx, user);
      case "/news": {
        const n = await newsFor(ctx.db, user.id);
        return ctx.bot.send(ctx.chatId, n ? newsHtml(n) : "📰 No checked news for your topics yet today — it arrives with your daily lesson. (Turn it on/off in /settings.)");
      }
      default:
        return ctx.bot.send(ctx.chatId, HELP);
    }
  }

  const { data: st } = await ctx.db.from("bot_state").select("*").eq("user_id", user.id).maybeSingle();
  const state = st as { kind: string; payload: Record<string, unknown>; expires_at: string } | null;
  if (state && state.expires_at > new Date().toISOString()) {
    if (state.kind === "feedback") return saveFeedback(ctx, user, state.payload as { type: string; ul?: string }, text, photo);
    if (state.kind === "tz") return onTzText(ctx, user, state.payload, text);
  }
  if (!user.onboarded_at) return roleCard(ctx, user);
  if (text.length >= 3 && !photo) return askOffer(ctx, user, text);
  return ctx.bot.send(ctx.chatId, `I'm a lesson bot, so I work best with buttons. 🙂\n\n${HELP}`);
}

const RECENT_LESSON_MS = 3 * 3_600_000;

/**
 * A typed question (e.g. a follow-up after a lesson) becomes an offer of a short, two-AI-checked
 * lesson on it — we never answer with unchecked AI text. After a recent lesson we also offer to go
 * deeper on that lesson's topic, since "what is X here?" usually means that.
 */
async function askOffer(ctx: Ctx, user: AppUser, text: string) {
  const since = new Date(Date.now() - RECENT_LESSON_MS).toISOString();
  const { data: last } = await ctx.db.from("user_lesson").select("lesson_id")
    .eq("user_id", user.id).gte("started_at", since).order("started_at", { ascending: false }).limit(1).maybeSingle();
  const lessonId = (last as { lesson_id?: string } | null)?.lesson_id;
  const { data: l } = lessonId
    ? await ctx.db.from("lesson").select("title").eq("id", lessonId).maybeSingle()
    : { data: null };
  const title = ((l as { title?: string } | null)?.title ?? "").trim();
  const q = text.replace(/\s+/g, " ").trim().slice(0, 60);
  const t = await newToken(ctx.db, user.id, "ask_custom", { q, deeper: title ? `${title} — in depth`.slice(0, 60) : null });
  const rows = [[{ text: `📘 Lesson on: ${q.length > 34 ? q.slice(0, 33) + "…" : q}`, callback_data: cb(t, "q") }]];
  if (title) rows.push([{ text: `🔎 Go deeper on “${title.length > 30 ? title.slice(0, 29) + "…" : title}”`, callback_data: cb(t, "deeper") }]);
  await ctx.bot.send(ctx.chatId,
    "🙋 Good question! I don't chat freely (so I never hand you unchecked AI answers), but I can write you a short " +
      "lesson on it — checked by a second AI — usually ready in a few minutes.",
    { inline_keyboard: rows });
}

async function greet(ctx: Ctx, user: AppUser) {
  const t = await newToken(ctx.db, user.id, "lesson_start", {});
  const away = user.last_active_date && Date.now() - Date.parse(user.last_active_date) > 3 * 86_400_000;
  const hello = line(away ? "comeback" : "greeting", { name: esc(user.display_name ?? "there") });
  await ctx.bot.send(ctx.chatId, hello, { inline_keyboard: [[{ text: "▶ Start a lesson", callback_data: cb(t) }]] });
}

async function onCallback(ctx: Ctx, user: AppUser, q: NonNullable<Update["callback_query"]>): Promise<unknown> {
  const parsed = parseCb(q.data);
  const tok = parsed ? await readToken(ctx.db, parsed.token, user.id) : null;
  if (!parsed || !tok) {
    await ctx.bot.answer(q.id, "This button has expired — send /learn to continue.");
    return;
  }
  if (tok.used_at) {
    await ctx.bot.answer(q.id, "Already answered 👍");
    return;
  }
  // stop the button spinner in parallel with the real work (saves one Telegram round trip per tap)
  const answered = ctx.bot.answer(q.id);
  try {
    return await route(ctx, user, q, tok, parsed.arg);
  } finally {
    await answered;
  }
}

async function route(
  ctx: Ctx, user: AppUser, q: NonNullable<Update["callback_query"]>,
  tok: NonNullable<Awaited<ReturnType<typeof readToken>>>, a: string | undefined,
): Promise<unknown> {
  ctx.messageId = q.message?.message_id;
  switch (tok.action_type) {
    case "ob_fields": return onFields(ctx, user, tok, a);
    case "ob_role": return onRole(ctx, user, tok, a);
    case "ob_routine": return onRoutine(ctx, user, tok, a);
    case "ob_ind": return onIndustry(ctx, user, tok, a);
    case "ind_card": ctx.messageId = undefined; return industryCard(ctx, user);
    case "ob_time": return onTime(ctx, user, tok, a);
    case "ob_tz": return onTz(ctx, user, tok, a);
    case "ob_prefs": return onPrefs(ctx, user, tok, a);
    case "lesson_start": return startLesson(ctx, user, tok.payload.lesson ? { lessonId: String(tok.payload.lesson) } : {});
    case "redo": ctx.messageId = undefined; return startLesson(ctx, user, { lessonId: String(tok.payload.lesson), redo: true });
    case "step_next": return onNext(ctx, user, tok);
    case "answer":
    case "order": return onAnswer(ctx, user, tok, a);
    case "finish": return finish(ctx, user, String(tok.payload.ul));
    case "rate": return onRate(ctx, user, String(tok.payload.ul), a);
    case "progress": ctx.messageId = undefined; return progress(ctx, user);
    case "feedback_menu": ctx.messageId = undefined; return feedbackMenu(ctx, user, { ul: tok.payload.ul as string });
    case "fb_type": return onFeedbackType(ctx, user, tok, a);
    case "settings": ctx.messageId = undefined; return onSettings(ctx, user, tok, a);
    case "delete_confirm": return onDeleteConfirm(ctx, user, a);
    case "ask_custom": {
      const topic = a === "deeper" ? tok.payload.deeper : tok.payload.q;
      if (typeof topic !== "string" || !topic) return;
      if (!await consumeToken(ctx.db, tok.token)) return; // double tap: one request only
      ctx.messageId = undefined;
      return customLesson(ctx, user, topic);
    }
  }
}
