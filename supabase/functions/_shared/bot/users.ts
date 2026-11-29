import type { Db } from "../db.ts";

export interface AppUser {
  id: string;
  telegram_user_id: number;
  chat_id: number;
  display_name: string | null;
  timezone: string;
  lessons_per_day: number;
  delivery_time: string;
  news_enabled: boolean;
  nudge_enabled: boolean;
  paused: boolean;
  onboarded_at: string | null;
  current_streak: number;
  longest_streak: number;
  xp: number;
  last_active_date: string | null;
  language_code?: string | null;
  profession?: string | null;
  industry?: string | null;
}

export interface TgFrom {
  id: number;
  first_name?: string;
  language_code?: string;
}

const SEEN_REFRESH_MS = 10 * 60_000;

/** Finds or creates the user. Stores only id, chat id, first name and language (privacy rule §6.0). */
export async function ensureUser(db: Db, from: TgFrom, chatId: number): Promise<{ user: AppUser; isNew: boolean }> {
  const { data: existing } = await db.from("app_user").select("*").eq("telegram_user_id", from.id).maybeSingle();
  const name = (from.first_name ?? "").slice(0, 64) || null;
  const nowIso = new Date().toISOString();
  if (existing) {
    const u = existing as AppUser;
    const patch: Record<string, unknown> = {};
    const seen = Date.parse((u as AppUser & { last_seen_at?: string }).last_seen_at ?? "") || 0;
    if (Date.now() - seen > SEEN_REFRESH_MS) patch.last_seen_at = nowIso; // skip a write on every tap
    if (u.chat_id !== chatId) patch.chat_id = chatId;
    if (name && u.display_name !== name) patch.display_name = name;
    if (Object.keys(patch).length) await db.from("app_user").update(patch).eq("id", u.id);
    return { user: { ...u, ...patch } as AppUser, isNew: false };
  }
  const { data, error } = await db.from("app_user").insert({
    telegram_user_id: from.id,
    chat_id: chatId,
    display_name: name,
    language_code: from.language_code?.slice(0, 8) ?? null,
    last_seen_at: nowIso,
  }).select("*").single();
  if (error || !data) throw new Error(`user insert failed: ${error?.message}`);
  const u = data as AppUser;
  const defaults = {
    timezone: "UTC", lessons_per_day: 1, delivery_time: "09:00", news_enabled: true, nudge_enabled: true,
    paused: false, onboarded_at: null, current_streak: 0, longest_streak: 0, xp: 0, last_active_date: null,
  };
  return { user: Object.assign(defaults, u) as AppUser, isNew: true };
}

export async function logEvent(db: Db, userId: string | null, name: string, props: Record<string, unknown> = {}) {
  await db.from("event").insert({ user_id: userId, name, props });
}
