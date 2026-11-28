export const SECRET_ENV_NAMES = [
  "DB_SECRET_KEY",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
  "CRON_SECRET",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "GEMINI_API_KEY",
  "CLOUDFLARE_API_TOKEN",
] as const;

export function getOptionalEnv(name: string): string | undefined {
  const v = Deno.env.get(name);
  return v === undefined || v === "" ? undefined : v;
}

export function getEnv(name: string): string {
  const v = getOptionalEnv(name);
  if (v === undefined) throw new Error(`missing env ${name}`);
  return v;
}
