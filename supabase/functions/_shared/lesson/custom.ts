import type { Db } from "../db.ts";
import { type AppUser, logEvent } from "../bot/users.ts";

export const CUSTOM_PER_DAY = 3;
export const CUSTOM_GLOBAL_PER_DAY = 50;

export async function sha(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`dailycommit:${s}`));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

export type CustomResult = { ok: true; topic: string } | { ok: false; message: string };

/**
 * Queues a reviewed lesson on any topic a person types (chat /learn <topic> or the Mini App box).
 * Limits: 3 per person per day (keyed by a hash of the Telegram id so it survives "delete my data")
 * and 50 per day overall, so the free AI quota lasts for everyone.
 */
export async function requestCustomLesson(db: Db, user: AppUser, text: string): Promise<CustomResult> {
  const topic = text.replace(/\s+/g, " ").trim().slice(0, 60);
  const day = new Date().toISOString().slice(0, 10);
  const { data: mine } = await db.rpc("rate_hit", { p_key: `custom:${await sha(String(user.telegram_user_id))}:${day}`, p_max: CUSTOM_PER_DAY });
  if (mine === false) {
    return { ok: false, message: `You've requested ${CUSTOM_PER_DAY} custom topics today — that's the daily limit so the free AI quota lasts for everyone. Try again tomorrow! 🙏` };
  }
  const { data: all } = await db.rpc("rate_hit", { p_key: `custom-global:${day}`, p_max: CUSTOM_GLOBAL_PER_DAY });
  if (all === false) {
    return { ok: false, message: "Lots of custom requests today — please try again tomorrow. Meanwhile there are fresh lessons from your topics. 🙏" };
  }
  const slug = `user-${crypto.randomUUID().slice(0, 8)}`;
  const { data: t } = await db.from("topic").insert({
    slug, name: topic, field: "custom", source: "user", status: "pending", concepts: [],
  }).select("id").single();
  const topicId = (t as { id: string }).id;
  await db.from("ai_job").insert({
    kind: "custom_lesson", topic_id: topicId, level: "intermediate", requested_by: user.id,
    custom_topic_text: topic, state: "write", priority: 10, attempts: 0,
  });
  await db.from("user_topic").upsert({ user_id: user.id, topic_id: topicId }, { onConflict: "user_id,topic_id" });
  await logEvent(db, user.id, "custom_topic", { topic });
  return { ok: true, topic };
}
