import type { Db } from "../db.ts";

// Button callback_data is "t:<token>" or "t:<token>:<arg>" (≤ 64 bytes). The token row holds the
// action, its payload and the ONLY user allowed to use it.
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomToken(len = 10): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export const cb = (token: string, arg?: string | number) => (arg === undefined ? `t:${token}` : `t:${token}:${arg}`);

export function parseCb(data: string | undefined): { token: string; arg?: string } | null {
  const m = (data ?? "").match(/^t:([A-Za-z0-9]{6,16})(?::([A-Za-z0-9_.-]{1,32}))?$/);
  return m ? { token: m[1], arg: m[2] } : null;
}

export async function newToken(db: Db, userId: string, action: string, payload: Record<string, unknown> = {}): Promise<string> {
  const token = randomToken();
  const { error } = await db.from("callback_action").insert({ token, action_type: action, user_id: userId, payload });
  if (error) throw new Error(`token insert failed: ${error.message}`);
  return token;
}

export interface TokenRow {
  token: string;
  action_type: string;
  user_id: string;
  payload: Record<string, unknown>;
  expires_at?: string;
  used_at?: string | null;
}

/** Returns the token only if it belongs to userId, isn't expired and (when consumed) wasn't used. */
export async function readToken(db: Db, token: string, userId: string): Promise<TokenRow | null> {
  const { data } = await db.from("callback_action").select("*").eq("token", token).maybeSingle();
  const row = data as TokenRow | null;
  if (!row || row.user_id !== userId) return null;
  if (row.expires_at && row.expires_at < new Date().toISOString()) return null;
  return row;
}

/** Atomically marks a token used; false if it was already used (double tap). */
export async function consumeToken(db: Db, token: string): Promise<boolean> {
  const { data } = await db.from("callback_action").update({ used_at: new Date().toISOString() })
    .eq("token", token).is("used_at", null).select("token");
  return Array.isArray(data) ? data.length > 0 : !!data;
}
