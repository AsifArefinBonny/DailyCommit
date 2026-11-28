import { getOptionalEnv, SECRET_ENV_NAMES } from "./env.ts";

const MIN_SECRET_LEN = 8;

export function envSecrets(): string[] {
  return SECRET_ENV_NAMES.map(getOptionalEnv).filter((v): v is string => !!v);
}

/** Replace secret values, bearer tokens and Supabase/Telegram key shapes with [REDACTED]. */
export function redactSecrets(text: string, secrets: string[] = envSecrets()): string {
  let out = text;
  for (const s of secrets) {
    if (s.length >= MIN_SECRET_LEN) out = out.split(s).join("[REDACTED]");
  }
  return out
    .replace(/Bearer\s+\S+/g, "Bearer [REDACTED]")
    .replace(/sb_secret_\S+/g, "[REDACTED]")
    .replace(/\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/g, "[REDACTED]");
}
