// Free AI providers. ONLY free tiers / `:free` models — never add a paid model id.
// Limits are deliberately BELOW each provider's published free-tier caps; the router uses
// 90% of `dailyRequestLimit`, split 70% bank / 30% on-demand.
// Model ids and limits are verified against each provider's live model list at deploy time.

export type Role = "writer" | "reviewer" | "helper";
export interface ModelDef {
  id: string;
  roles: Role[];
  family: string;
  /** extra request fields for this model only */
  extraBody?: Record<string, unknown>;
}
export interface ProviderDef {
  id: "openrouter" | "groq" | "gemini";
  baseUrl: string;
  apiKeyEnv: string;
  dailyRequestLimit: number;
  perMinuteLimit: number;
  models: ModelDef[];
  extraHeaders?: Record<string, string>;
  /** false when the endpoint rejects response_format=json_object */
  supportsJsonMode: boolean;
  /** "account": a daily-cap error means the whole provider is out (OpenRouter free tier).
   *  "model": caps are per model (Groq, Gemini) — try the provider's other models. Default account. */
  quotaScope?: "account" | "model";
  /** extra request fields for every call to this provider (e.g. low reasoning effort) */
  extraBody?: Record<string, unknown>;
}

export const PROVIDERS: ProviderDef[] = [
  {
    id: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKeyEnv: "GROQ_API_KEY",
    quotaScope: "model",
    dailyRequestLimit: 900,
    perMinuteLimit: 25,
    supportsJsonMode: true,
    models: [
      { id: "openai/gpt-oss-120b", roles: ["writer", "reviewer", "helper"], family: "gpt-oss", extraBody: { reasoning_effort: "low" } },
    ],
  },
  {
    id: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKeyEnv: "GEMINI_API_KEY",
    quotaScope: "model",
    extraBody: { reasoning_effort: "low" },
    dailyRequestLimit: 200,
    perMinuteLimit: 8,
    supportsJsonMode: true,
    models: [
      { id: "gemini-flash-latest", roles: ["writer", "reviewer", "helper"], family: "gemini" },
      { id: "gemini-3.5-flash", roles: ["writer", "reviewer"], family: "gemini" },
    ],
  },
  {
    id: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
    quotaScope: "account",
    extraBody: { reasoning: { effort: "low", exclude: true } },
    dailyRequestLimit: 45,
    perMinuteLimit: 15,
    supportsJsonMode: false,
    extraHeaders: { "HTTP-Referer": "https://github.com/AsifArefinBonny/DailyCommit", "X-Title": "DailyCommit" },
    models: [
      { id: "nvidia/nemotron-3-ultra-550b-a55b:free", roles: ["writer", "reviewer"], family: "nemotron" },
      { id: "google/gemma-4-31b-it:free", roles: ["reviewer", "helper"], family: "gemma" },
    ],
  },
];

export function familyOf(modelId: string): string | undefined {
  for (const p of PROVIDERS) for (const m of p.models) if (m.id === modelId) return m.family;
  return undefined;
}
