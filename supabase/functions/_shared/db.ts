// Only the query client (from/rpc): supabase-js would also load realtime, auth, storage and
// Node polyfills, which made every cold start ~0.5 s slower for features we never use.
import { PostgrestClient } from "@supabase/postgrest-js";
import { getEnv, getOptionalEnv } from "./env.ts";

// deno-lint-ignore no-explicit-any
export type Db = PostgrestClient<any, "public", any>;

/** Name of the secret API key created for these functions in the Supabase dashboard. */
export const FUNCTIONS_KEY_NAME = "edge_functions_v2";

/**
 * DB_SECRET_KEY if set; otherwise the auto-injected SUPABASE_SECRET_KEYS JSON
 * (prefer the key named edge_functions_v2, else any).
 */
export function resolveSecretKey(env: Record<string, string | undefined>): string {
  if (env.DB_SECRET_KEY) return env.DB_SECRET_KEY;
  try {
    const keys = JSON.parse(env.SUPABASE_SECRET_KEYS ?? "") as Record<string, string>;
    const k = keys[FUNCTIONS_KEY_NAME] ?? Object.values(keys)[0];
    if (k) return k;
  } catch { /* fall through */ }
  throw new Error("no Supabase secret key: set DB_SECRET_KEY or create a secret API key");
}

export function createDb(): Db {
  const key = resolveSecretKey({
    DB_SECRET_KEY: getOptionalEnv("DB_SECRET_KEY"),
    SUPABASE_SECRET_KEYS: getOptionalEnv("SUPABASE_SECRET_KEYS"),
  });
  return new PostgrestClient(`${getEnv("SUPABASE_URL")}/rest/v1`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    fetch: (...a) => fetch(...a),
  });
}
