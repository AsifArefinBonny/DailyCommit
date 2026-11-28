import type { Db } from "../db.ts";
import { type AiRequest, type AiResult, callAI } from "../ai/router.ts";
import { extractJson } from "../ai/json.ts";
import { log } from "../log.ts";
import { parseFeed } from "./feed.ts";

const MAX_AGE_MS = 48 * 3_600_000;
const CANDIDATES = 12;
const URL_RE = /https?:\/\//i;

/** Pulls every active feed; stores new items (≤ 48h old) once per URL. A broken feed never stops the others. */
export async function fetchNews(db: Db, deps: { fetch?: typeof fetch; now?: Date } = {}) {
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? new Date();
  const { data } = await db.from("news_source").select("*").eq("active", true);
  let added = 0, failed = 0;
  for (const s of (data ?? []) as { id: string; field: string; url: string }[]) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10_000);
      const res = await f(s.url, { signal: ctrl.signal, headers: { "user-agent": "DailyCommitBot/1.0 (+https://t.me/MyDailyCommitBot)" } });
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const items = parseFeed((await res.text()).slice(0, 2_000_000))
        .filter((i) => !i.publishedAt || now.getTime() - Date.parse(i.publishedAt) <= MAX_AGE_MS);
      for (const i of items) {
        const { data: exists } = await db.from("news_item").select("id").eq("url", i.url).maybeSingle();
        if (exists) continue;
        await db.from("news_item").insert({ field: s.field, source_id: s.id, url: i.url, title: i.title, text: i.text, published_at: i.publishedAt });
        added++;
      }
    } catch (e) {
      failed++;
      log("warn", "news source failed", { source: s.id, error: String(e).slice(0, 200) });
    }
  }
  return { added, failed };
}

interface Item { id: string; title: string; text: string; url: string; published_at: string | null }

function pickPrompt(field: string, items: Item[]) {
  return [
    {
      role: "system" as const,
      content: "You are the editor of a daily tech briefing for software engineers. From the numbered headlines, " +
        "choose the ONE story that matters most to a working professional in the field (real impact: releases, " +
        "security issues, major changes, notable research; not ads, listicles or rumours). Summarise it ONLY from " +
        "the text given — no outside facts, no speculation, no URLs. Write so a busy engineer wants to read it: " +
        "lead with the most interesting concrete fact, plain words, no hype or clickbait, short sentences. Output ONLY JSON: " +
        '{"index": number, "headline": string <= 90 chars, "summary": string <= 240 chars (2 short sentences), ' +
        '"why_it_matters": string <= 140 chars}',
    },
    {
      role: "user" as const,
      content: `Field: ${field}\n` + items.map((it, i) => `[${i}] ${it.title}\n${it.text.slice(0, 400)}`).join("\n\n"),
    },
  ];
}

function checkPrompt(source: Item, draft: { headline: string; summary: string; why_it_matters: string }) {
  return [
    {
      role: "system" as const,
      content: "You are a strict fact-checker. Decide if every claim in the briefing is directly supported by the " +
        'SOURCE text. Output ONLY JSON: {"supported": boolean, "problems": string[]}',
    },
    {
      role: "user" as const,
      content: `SOURCE title: ${source.title}\nSOURCE text: ${source.text.slice(0, 1500)}\n\nBRIEFING:\n` +
        `Headline: ${draft.headline}\nSummary: ${draft.summary}\nWhy it matters: ${draft.why_it_matters}`,
    },
  ];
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
  const { data: existing } = await db.from("daily_news").select("field").eq("field", field).eq("day", day).maybeSingle();
  if (existing) return "exists";
  const since = new Date(now.getTime() - 36 * 3_600_000).toISOString();
  const { data } = await db.from("news_item").select("*").eq("field", field).gte("published_at", since)
    .order("published_at", { ascending: false }).limit(CANDIDATES);
  const items = (data ?? []) as Item[];
  if (!items.length) return "no_items";

  const fallback = async (reason: string) => {
    await db.from("daily_news").insert({
      field, day, news_item_id: items[0].id, headline: items[0].title.slice(0, 120), summary: null, why_it_matters: null,
      status: "fallback", note: reason.slice(0, 300),
    });
    return "fallback" as const;
  };

  const w = await ai(db, { purpose: "news", bucket: "on_demand", role: "helper", json: true, messages: pickPrompt(field, items) });
  if (!w.ok) return fallback(`ai: ${w.reason}`);
  const j = extractJson(w.text) as { index?: number; headline?: string; summary?: string; why_it_matters?: string } | null;
  const idx = Number(j?.index);
  const ok = j && Number.isInteger(idx) && idx >= 0 && idx < items.length &&
    typeof j.headline === "string" && j.headline.length <= 120 && typeof j.summary === "string" && j.summary.length <= 400 &&
    typeof j.why_it_matters === "string" && j.why_it_matters.length <= 200 &&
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
  await db.from("daily_news").insert({
    field, day, news_item_id: item.id, headline: draft.headline, summary: draft.summary, why_it_matters: draft.why_it_matters,
    status: "approved", writer: `${w.provider}/${w.model}`, checker: c.ok ? `${c.provider}/${c.model}` : null,
  });
  return "approved";
}
