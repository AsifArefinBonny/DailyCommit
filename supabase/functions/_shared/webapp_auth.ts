// Verifies Telegram Mini App initData (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).
const MAX_AGE_SEC = 86_400;

async function hmac(key: Uint8Array, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export interface WebAppUser {
  userId: number;
  firstName: string | null;
  languageCode: string | null;
}

/** Returns the signed user, or null if the data is missing, forged, from another bot, or older than 24h. */
export async function verifyInitData(
  raw: string, botToken: string, nowSec = Math.floor(Date.now() / 1000), maxAgeSec = MAX_AGE_SEC,
): Promise<WebAppUser | null> {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw);
  } catch {
    return null;
  }
  const hash = params.get("hash");
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return null;
  const pairs: string[] = [];
  for (const [k, v] of params) if (k !== "hash") pairs.push(`${k}=${v}`);
  pairs.sort();
  const secret = await hmac(new TextEncoder().encode("WebAppData"), botToken);
  const expected = hex(await hmac(secret, pairs.join("\n")));
  if (!timingSafeEqual(expected, hash)) return null;

  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || nowSec - authDate > maxAgeSec || authDate - nowSec > 300) return null;
  try {
    const u = JSON.parse(params.get("user") ?? "");
    if (typeof u?.id !== "number") return null;
    return { userId: u.id, firstName: typeof u.first_name === "string" ? u.first_name.slice(0, 64) : null, languageCode: u.language_code ?? null };
  } catch {
    return null;
  }
}
