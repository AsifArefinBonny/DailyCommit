import type { Db } from "../db.ts";
import { log } from "../log.ts";
import { line } from "./copy.ts";
import { type Bot, esc } from "./tg.ts";
import { cb, newToken } from "./tokens.ts";
import { logEvent } from "./users.ts";
import { newsBriefing, newsHtml } from "../news/serve.ts";
import { MINIAPP_URL } from "./setup.ts";

export interface SendOpts {
  /** pause between messages to respect Telegram's ~30 msg/s global limit */
  pause?: () => Promise<void>;
  max?: number;
}
const defaultPause = () => new Promise<void>((r) => setTimeout(r, 50));

interface Due { user_id: string; chat_id: number; local_date: string; current_streak?: number }

async function claimDelivery(db: Db, userId: string, localDate: string, kind: "daily" | "nudge"): Promise<boolean> {
  const { data: existing } = await db.from("delivery").select("id").eq("user_id", userId)
    .eq("local_date", localDate).eq("kind", kind).maybeSingle();
  if (existing) return false;
  const { error } = await db.from("delivery").insert({ user_id: userId, local_date: localDate, kind });
  return !error; // unique (user, day, kind) makes this race-safe
}

async function sendOrPause(db: Db, bot: Bot, userId: string, chatId: number, text: string, kb: unknown): Promise<"sent" | "blocked" | "error"> {
  try {
    await bot.send(chatId, text, kb as never);
    return "sent";
  } catch (e) {
    if ((e as { blocked?: boolean }).blocked) {
      await db.from("app_user").update({ paused: true }).eq("id", userId);
      await logEvent(db, userId, "blocked_bot", {});
      return "blocked";
    }
    log("error", "delivery send failed", { user: userId, error: String(e) });
    return "error";
  }
}

/** Daily card at each user's chosen local time — at most once per local day. */
export async function runDispatch(db: Db, bot: Bot, opts: SendOpts = {}) {
  const pause = opts.pause ?? defaultPause;
  const { data, error } = await db.rpc("users_due_for_delivery", {});
  if (error) throw new Error(`users_due_for_delivery: ${error.message}`);
  const due = ((data ?? []) as Due[]).slice(0, opts.max ?? 200);
  const out = { due: due.length, sent: 0, blocked: 0, errors: 0 };
  for (const d of due) {
    if (!(await claimDelivery(db, d.user_id, d.local_date, "daily"))) continue;
    const { data: u } = await db.from("app_user").select("display_name, lessons_per_day").eq("id", d.user_id).single();
    const user = u as { display_name: string | null; lessons_per_day: number };
    const t = await newToken(db, d.user_id, "lesson_start", {});
    const extra = user.lessons_per_day > 1 ? `\nYou planned <b>${user.lessons_per_day}</b> lessons today — I'll offer the next one when you finish.` : "";
    const briefing = await newsBriefing(db, d.user_id).catch(() => []);
    const newsBlock = briefing.map((n) => `\n\n${newsHtml(n)}`).join("");
    const r = await sendOrPause(db, bot, d.user_id, d.chat_id,
      `${line("greeting", { name: esc(user.display_name ?? "there") })}${extra}${newsBlock}`,
      { inline_keyboard: [[{ text: "▶ Start today's lesson", callback_data: cb(t) }]] });
    out[r === "sent" ? "sent" : r === "blocked" ? "blocked" : "errors"]++;
    await pause();
  }
  return out;
}

/** One gentle reminder if today's lesson isn't done ~4h after delivery. */
export async function runNudge(db: Db, bot: Bot, opts: SendOpts = {}) {
  const pause = opts.pause ?? defaultPause;
  const { data, error } = await db.rpc("users_due_for_nudge", {});
  if (error) throw new Error(`users_due_for_nudge: ${error.message}`);
  const due = ((data ?? []) as Due[]).slice(0, opts.max ?? 200);
  const out = { due: due.length, sent: 0, blocked: 0, errors: 0 };
  for (const d of due) {
    if (!(await claimDelivery(db, d.user_id, d.local_date, "nudge"))) continue;
    const { data: u } = await db.from("app_user").select("display_name").eq("id", d.user_id).single();
    const name = (u as { display_name: string | null } | null)?.display_name ?? "there";
    const text = (d.current_streak ?? 0) > 0 ? line("nudgeStreak", { streak: d.current_streak! }) : line("nudge", { name: esc(name) });
    const t = await newToken(db, d.user_id, "lesson_start", {});
    const r = await sendOrPause(db, bot, d.user_id, d.chat_id, text,
      { inline_keyboard: [[{ text: "▶ Do it now (3 min)", callback_data: cb(t) }]] });
    out[r === "sent" ? "sent" : r === "blocked" ? "blocked" : "errors"]++;
    await pause();
  }
  return out;
}

/** A custom request gets this many drafts (first + retries) before we give up for the day. */
const CUSTOM_MAX_TRIES = 2;
async function customTries(db: Db, topicId: string): Promise<number> {
  const { data } = await db.from("ai_job").select("id").eq("kind", "custom_lesson").eq("topic_id", topicId);
  return (data ?? []).length;
}

/** Tell users when the custom lesson they asked for is ready (or couldn't be made). */
export async function runCustomReady(db: Db, bot: Bot) {
  const { data } = await db.from("ai_job").select("*").eq("kind", "custom_lesson")
    .in("state", ["done", "rejected", "failed"]).is("notified_at", null);
  const jobs = (data ?? []) as {
    id: string; state: string; requested_by: string | null; custom_topic_text: string; lesson_id: string | null;
    topic_id: string | null; level?: string | null;
  }[];
  let sent = 0;
  for (const j of jobs) {
    await db.from("ai_job").update({ notified_at: new Date().toISOString() }).eq("id", j.id);
    if (!j.requested_by) continue;
    const { data: u } = await db.from("app_user").select("chat_id, paused").eq("id", j.requested_by).maybeSingle();
    const user = u as { chat_id: number; paused: boolean } | null;
    if (!user?.chat_id) continue;
    if (j.state === "done" && j.lesson_id) {
      const t = await newToken(db, j.requested_by, "lesson_start", { lesson: j.lesson_id });
      await sendOrPause(db, bot, j.requested_by, user.chat_id,
        `✨ Your lesson on <b>${esc(j.custom_topic_text)}</b> is ready — checked by two AIs.`,
        { inline_keyboard: [[{ text: "▶ Start it here", callback_data: cb(t) }, { text: "📱 Open in app", web_app: { url: `${MINIAPP_URL}#/learn` } }]] });
    } else if (j.topic_id && await customTries(db, j.topic_id) < CUSTOM_MAX_TRIES) {
      // a draft failing review is our problem, not the learner's wording: quietly write a fresh one
      await db.from("ai_job").insert({
        kind: "custom_lesson", topic_id: j.topic_id, level: j.level ?? "intermediate", requested_by: j.requested_by,
        custom_topic_text: j.custom_topic_text, state: "write", priority: 10, attempts: 0,
      });
      await sendOrPause(db, bot, j.requested_by, user.chat_id,
        `⏳ Still working on <b>${esc(j.custom_topic_text)}</b> — my first draft didn't pass the two-AI quality check, ` +
          `so I'm writing a better one. I'll message you here when it's ready.`, undefined);
    } else {
      await sendOrPause(db, bot, j.requested_by, user.chat_id,
        `😕 I couldn't get a lesson on <b>${esc(j.custom_topic_text)}</b> past my quality check today, and I'd rather ` +
          `not send you a shaky one. Please ask again tomorrow (/learn ${esc(j.custom_topic_text)}) — ` +
          `meanwhile your daily lessons keep coming.`, undefined);
    }
    sent++;
  }
  return { sent };
}
