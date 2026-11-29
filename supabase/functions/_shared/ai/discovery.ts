import type { Db } from "../db.ts";
import { PROVIDERS, type ProviderDef, resolveBaseUrl, type Role } from "../config/providers.ts";
import { getOptionalEnv } from "../env.ts";
import { type Alert, type AlertOutcome, notifyOwner } from "../alert.ts";
import { log } from "../log.ts";

const NON_CHAT = /(tts|image|embed|whisper|guard|audio|imagen|veo|-live|aqa|transcri|speech|banana|robotics|computer-use|moderation|omni|orpheus|lyria|genie|antigravity|research)/i;
/** Gemini free tier: flash / flash-lite and gemma chat models only (pro and product models are not free). */
const GEMINI_ALLOW = /^(gemini-(\d+(\.\d+)?-)?flash(-lite)?(-latest|-preview(-[\w-]+)?)?|gemma-[\w.-]+)$/;
const SMALL_HINT = /(^|[-_/])(nano|lite|mini|tiny)([-_.:]|$)/i;
const MIN_WRITER_PARAMS_B = 20;
const MIN_CONTEXT = 32_000;

/** Family name used to keep writer and reviewer on different model families. */
export function familyFromId(id: string): string {
  const tail = id.split("/").pop()!.replace(/:free$/, "").toLowerCase();
  return tail.match(/^([a-z]+(?:-oss)?)/)?.[1] ?? tail;
}

/** null = not a chat model; small models only get the helper role. */
export function classifyModel(id: string): Role[] | null {
  if (NON_CHAT.test(id)) return null;
  const size = id.match(/(\d+(?:\.\d+)?)b\b/i);
  if ((size && Number(size[1]) < MIN_WRITER_PARAMS_B) || SMALL_HINT.test(id)) return ["helper"];
  return ["writer", "reviewer", "helper"];
}

interface ListedModel {
  id: string;
  pricing?: { prompt?: string | number; completion?: string | number };
  context_length?: number;
  architecture?: { output_modalities?: string[] };
}

function usable(p: ProviderDef, m: ListedModel): boolean {
  if (p.skipModels?.includes(m.id)) return false;
  if (p.id === "gemini") return GEMINI_ALLOW.test(m.id) && classifyModel(m.id) !== null;
  if (p.id !== "openrouter") return classifyModel(m.id) !== null;
  const free = m.id.endsWith(":free") && Number(m.pricing?.prompt ?? 1) === 0 && Number(m.pricing?.completion ?? 1) === 0;
  const text = !m.architecture?.output_modalities || m.architecture.output_modalities.includes("text");
  return free && text && (m.context_length ?? 0) >= MIN_CONTEXT && classifyModel(m.id) !== null;
}

export interface DiscoveryReport {
  skipped?: boolean;
  error?: string;
  added: string[];
  retired: string[];
  total: number;
}

/**
 * Asks each provider which models exist now. Config models missing from the list are retired;
 * new usable (free, chat) models are stored as fallbacks. A failed list call changes nothing.
 */
export async function discoverModels(
  db: Db,
  deps: {
    providers?: ProviderDef[];
    fetch?: typeof fetch;
    notify?: (db: Db, a: Alert) => Promise<AlertOutcome>;
  } = {},
): Promise<Record<string, DiscoveryReport>> {
  const providers = deps.providers ?? PROVIDERS;
  const f = deps.fetch ?? fetch;
  const notify = deps.notify ?? ((d, a) => notifyOwner(d, a));
  const out: Record<string, DiscoveryReport> = {};
  const nowIso = new Date().toISOString();

  for (const p of providers) {
    const key = getOptionalEnv(p.apiKeyEnv);
    const baseUrl = resolveBaseUrl(p, getOptionalEnv);
    if (!key || !baseUrl || p.discovery === false) {
      out[p.id] = { skipped: true, added: [], retired: [], total: 0 };
      continue;
    }
    let listed: ListedModel[];
    try {
      const res = await f(`${baseUrl}/models`, { headers: { Authorization: `Bearer ${key}`, ...p.extraHeaders } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      listed = ((j?.data ?? []) as ListedModel[]).map((m) => ({ ...m, id: String(m.id).replace(/^models\//, "") }));
    } catch (e) {
      out[p.id] = { error: String(e), added: [], retired: [], total: 0 };
      log("warn", "model discovery failed", { provider: p.id, error: String(e) });
      continue;
    }

    const available = new Set(listed.filter((m) => usable(p, m)).map((m) => m.id));
    const { data: existingRows } = await db.from("ai_model").select("*").eq("provider", p.id);
    const existing = new Map(((existingRows ?? []) as { model_id: string; status: string; source: string }[])
      .map((r) => [r.model_id, r]));
    const report: DiscoveryReport = { added: [], retired: [], total: available.size };
    const configIds = new Set(p.models.map((m) => m.id));

    for (const m of p.models) {
      const alive = available.has(m.id);
      if (!alive && existing.get(m.id)?.status !== "retired") report.retired.push(m.id);
      await db.from("ai_model").upsert({
        provider: p.id, model_id: m.id, family: m.family, roles: m.roles, source: "config",
        status: alive ? "active" : "retired", ...(alive ? { last_seen_at: nowIso } : {}),
      }, { onConflict: "provider,model_id" });
    }
    for (const id of available) {
      if (configIds.has(id)) continue;
      if (existing.get(id)?.status !== "active") report.added.push(id);
      await db.from("ai_model").upsert({
        provider: p.id, model_id: id, family: familyFromId(id), roles: classifyModel(id),
        source: "discovered", status: "active", last_seen_at: nowIso,
      }, { onConflict: "provider,model_id" });
    }
    for (const [id, row] of existing) {
      if (row.source === "discovered" && !available.has(id) && row.status !== "retired") {
        await db.from("ai_model").update({ status: "retired" }).eq("provider", p.id).eq("model_id", id);
      }
    }
    if (report.retired.length) {
      await notify(db, {
        title: "AI models retired by provider",
        service: p.id,
        status: "model list",
        reason: `no longer listed: ${report.retired.join(", ")}`,
        action: `using other ${p.id} models and ${available.size - [...available].filter((i) => configIds.has(i)).length} discovered fallbacks; update providers.ts when convenient`,
      });
    }
    out[p.id] = report;
  }
  return out;
}
