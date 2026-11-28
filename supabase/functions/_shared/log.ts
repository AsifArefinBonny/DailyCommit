import { redactSecrets } from "./redact.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";

/** One structured JSON line per call; every value is redacted. */
export function log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}): void {
  const line = redactSecrets(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields }));
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
