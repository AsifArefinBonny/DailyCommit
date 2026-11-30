import type { Db } from "../db.ts";
import { type AiRequest, type AiResult, callAI } from "../ai/router.ts";
import { extractJson } from "../ai/json.ts";
import { log } from "../log.ts";
import { parseFeed } from "./feed.ts";
import { queueNewsLesson } from "./lesson.ts";
import { industryField, newsLabel, professionField } from "../config/professions.ts";

const MAX_AGE_MS = 48 * 3_600_000;
const CANDIDATES = 12;
const URL_RE = /https?:\/\//i;

/** Pulls every active feed; stores new items (≤ 48h old) once per URL. A broken feed never stops the others. */
const RETRY_503_MS = 2_000;

/** Postgres rejects NUL and lone surrogates in text/json; some feeds contain them. */
const clean = (v: string | null | undefined) =>
  v == null ? v : v.replace(/\u0000/g, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
/** Stop starting feeds after this long, so the run ends well inside the function's time limit. */
const FETCH_BUDGET_MS = 100_000;
/** A host that fails this many times in a row (throttling us) is skipped for the rest of the run. */
const HOST_MAX_FAILS = 2;

export async function fetchNews(db: Db, deps: { fetch?: typeof fetch; now?: Date; retryMs?: number; budgetMs?: number; clock?: () => number } = {}) {
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? new Date();
  const { data } = await db.from("news_source").select("*").eq("active", true);
  // shuffled, so a run cut short by the budget still covers different feeds each time
  const sources = ((data ?? []) as { id: string; field: string; url: string }[])
    .map((x) => ({ x, k: Math.random() })).sort((a, b) => a.k - b.k).map(({ x }) => x);
  const clock = deps.clock ?? Date.now;
  const stopAt = clock() + (deps.budgetMs ?? FETCH_BUDGET_MS);
  let added = 0, failed = 0, skipped = 0;
  const one = async (s: { id: string; field: string; url: string }): Promise<boolean> => {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10_000);
      let body: string;
      try {
        const get = () => f(s.url, { signal: ctrl.signal, headers: { "user-agent": "DailyCommitBot/1.0 (+https://t.me/MyDailyCommitBot)" } });
        let res = await get();
        if (res.status === 503 || res.status === 429) {
          await res.body?.cancel();
          await new Promise((r) => setTimeout(r, deps.retryMs ?? RETRY_503_MS));
          res = await get();
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        body = (await res.text()).slice(0, 2_000_000);
      } finally {
        clearTimeout(t);
      }
      const seen = new Set<string>();
      const rows = parseFeed(body)
        .filter((i) => !i.publishedAt || now.getTime() - Date.parse(i.publishedAt) <= MAX_AGE_MS)
        .filter((i) => !seen.has(i.url) && seen.add(i.url))
        .map((i) => ({ field: s.field, source_id: s.id, url: clean(i.url), title: clean(i.title), text: clean(i.text), published_at: i.publishedAt }));
      if (!rows.length) return true;
      // one round trip per feed; URLs already stored are skipped by the unique index
      const { data: ins, error } = await db.from("news_item")
        .upsert(rows, { onConflict: "url", ignoreDuplicates: true }).select("id");
      if (error) throw new Error(error.message);
      added += (ins ?? []).length;
      return true;
    } catch (e) {
      failed++;
      log("warn", "news source failed", { source: s.id, error: String(e).slice(0, 200) });
      return false;
    }
  };
  // one feed at a time per host (Google News answers parallel requests with 503), hosts in parallel
  const byHost = new Map<string, typeof sources>();
  for (const s of sources) {
    let host = "";
    try { host = new URL(s.url).host; } catch { /* bad url: own queue */ }
    byHost.set(host, [...(byHost.get(host) ?? []), s]);
  }
  await Promise.all([...byHost.values()].map(async (list) => {
    let fails = 0;
    for (const s of list) {
      if (clock() >= stopAt || fails >= HOST_MAX_FAILS) { skipped++; continue; }
      fails = (await one(s)) ? 0 : fails + 1;
    }
  }));
  return { added, failed, skipped };
}

interface Item { id: string; title: string; text: string; url: string; published_at: string | null }

function pickPrompt(field: string, items: Item[]) {
  return [
    {
      role: "system" as const,
      content: "You are the editor of a 20-second daily career briefing for tech professionals. From the numbered " +
        "headlines, choose the ONE story a working professional in this field most needs to know for their career and " +
        "day-to-day work: a tool/framework release they will use, a security issue they must act on, a skill or practice " +
        "becoming expected, or a real hiring/industry shift. Skip ads, listicles, opinion pieces, funding gossip and rumours. " +
        "Summarise it ONLY from the text given — no outside facts, no speculation, no URLs. Use plain words, no hype or clickbait. " +
        "Output ONLY JSON: " +
        '{"index": number, "headline": string <= 70 chars, "summary": ONE sentence <= 160 chars with the key concrete fact, ' +
        '"why_it_matters": string <= 110 chars — what it means for the reader\'s career or work (a skill to learn, a tool to try, a risk to check)}',
    },
    {
      role: "user" as const,
      content: `Audience: ${newsLabel(field)}\n` + items.map((it, i) => `[${i}] ${it.title}\n${it.text.slice(0, 400)}`).join("\n\n"),
    },
  ];
}

function checkPrompt(source: Item, draft: { headline: string; summary: string; why_it_matters: string }) {
  return [
    {
      role: "system" as const,
      content: "You are a strict fact-checker. Every factual claim in the Headline and Summary must be directly " +
        "supported by the SOURCE text (numbers, names, what was released/changed). 'Why it matters' is a reasonable " +
        "inference for engineers — accept it unless it contradicts the source or invents facts. " +
        'Output ONLY JSON: {"supported": boolean, "problems": string[]}',
    },
    {
      role: "user" as const,
      content: `SOURCE title: ${source.title}\nSOURCE text: ${source.text.slice(0, 1500)}\n\nBRIEFING:\n` +
        `Headline: ${draft.headline}\nSummary: ${draft.summary}\nWhy it matters: ${draft.why_it_matters}`,
    },
  ];
}

/** Fields worth a briefing today: followed by at least one active user who has news switched on. */
export async function newsFields(db: Db): Promise<string[]> {
  const { data: users } = await db.from("app_user").select("id, paused, news_enabled, profession, industry");
  const active = ((users ?? []) as { id: string; paused: boolean; news_enabled: boolean | null; profession?: string | null; industry?: string | null }[])
    .filter((u) => !u.paused && u.news_enabled !== false);
  const out = new Set<string>();
  const noRole: string[] = [];
  for (const u of active) {
    const role = professionField(u.profession);
    if (role) out.add(role);
    else noRole.push(u.id);
    if (u.industry) out.add(industryField(u.industry));
  }
  if (noRole.length) {
    // people who haven't told us their role yet: brief the fields they study
    const { data: follows } = await db.from("user_topic").select("topic_id").in("user_id", noRole);
    const topicIds = [...new Set(((follows ?? []) as { topic_id: string }[]).map((f) => f.topic_id))];
    if (topicIds.length) {
      const { data: tps } = await db.from("topic").select("field").in("id", topicIds);
      for (const t of (tps ?? []) as { field: string }[]) if (t.field !== "custom") out.add(t.field);
    }
  }
  return [...out].sort();
}

/**
 * Once per field per day: one AI picks and summarises, a different provider fact-checks against the
 * source text. Any failure falls back to the item's own title (no AI text). Links always come from the feed.
 */
export async function pickDailyNews(
  db: Db, field: string, day: string,
  deps: { callAI?: (db: Db, r: AiRequest) => Promise<AiResult>; now?: Date } = {},
): Promise<"exists" | "no_items" | "approved" | "fallback"> {
  const ai = deps.callAI ?? ((d, r) => callAI(d, r));
  const now = deps.now ?? new Date();
  const { data: existing } = await db.from("daily_news").select("id, status, note").eq("field", field).eq("day", day).maybeSingle();
  if (existing) {
    const e = existing as { id: string; status: string; note: string | null };
    // capacity problems are retried on a later run; a failed fact-check is final for the day
    const retryable = e.status === "fallback" && /^(ai: |check: )?(no_budget|all_failed)\b|^ai: /.test(e.note ?? "");
    if (!retryable) return "exists";
    await db.from("daily_news").delete().eq("id", e.id);
  }
  const since = new Date(now.getTime() - 36 * 3_600_000).toISOString();
  const { data } = await db.from("news_item").select("*").eq("field", field).gte("published_at", since)
    .order("published_at", { ascending: false }).limit(CANDIDATES);
  const items = (data ?? []) as Item[];
  if (!items.length) return "no_items";

  const fallback = async (reason: string) => {
    await db.from("daily_news").insert({
      field, day, news_item_id: items[0].id, headline: cleanTitle(items[0].title).slice(0, 120), summary: null, why_it_matters: null,
      status: "fallback", note: reason.slice(0, 300),
    });
    return "fallback" as const;
  };

  const w = await ai(db, { purpose: "news", bucket: "on_demand", role: "helper", json: true, messages: pickPrompt(field, items) });
  if (!w.ok) return fallback(`ai: ${w.reason}`);
  const j = extractJson(w.text) as { index?: number; headline?: string; summary?: string; why_it_matters?: string } | null;
  const idx = Number(j?.index);
  const ok = j && Number.isInteger(idx) && idx >= 0 && idx < items.length &&
    typeof j.headline === "string" && j.headline.length <= 90 && typeof j.summary === "string" && j.summary.length <= 220 &&
    typeof j.why_it_matters === "string" && j.why_it_matters.length <= 150 &&
    !URL_RE.test(`${j.headline} ${j.summary} ${j.why_it_matters}`);
  if (!ok) return fallback("invalid pick");
  const draft = { headline: j!.headline!, summary: j!.summary!, why_it_matters: j!.why_it_matters! };
  const item = items[idx];

  const c = await ai(db, {
    purpose: "news", bucket: "on_demand", role: "reviewer", json: true, excludeProviders: [w.provider],
    messages: checkPrompt(item, draft),
  });
  const verdict = c.ok ? extractJson(c.text) as { supported?: boolean; problems?: string[] } | null : null;
  if (!verdict || verdict.supported !== true) {
    items.unshift(item); // fall back to the chosen story, title only
    return fallback(`check: ${c.ok ? (verdict?.problems ?? []).join("; ") : c.reason}`);
  }
  const { data: saved } = await db.from("daily_news").insert({
    field, day, news_item_id: item.id, headline: draft.headline, summary: draft.summary, why_it_matters: draft.why_it_matters,
    status: "approved", writer: `${w.provider}/${w.model}`, checker: c.ok ? `${c.provider}/${c.model}` : null,
  }).select("id").single();
  const newsId = (saved as { id?: string } | null)?.id;
  // Only fact-checked stories become "What's new" lessons (never fallbacks).
  if (newsId && !field.startsWith("ind-")) await queueNewsLesson(db, field, newsId, draft.headline).catch((e) => log("error", "news lesson queue failed", { field, error: String(e) }));
  return "approved";
}

/** Google News titles end with " - Publisher"; drop it for a cleaner headline. */
export function cleanTitle(t: string): string {
  const m = t.match(/^(.{20,}?)\s[-–|]\s[^-–|]{2,40}$/);
  return (m ? m[1] : t).trim();
}
