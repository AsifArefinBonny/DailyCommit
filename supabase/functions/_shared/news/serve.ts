import type { Db } from "../db.ts";
import { esc } from "../bot/tg.ts";
import { industryField, professionField } from "../config/professions.ts";

export interface NewsCard { headline: string; summary: string | null; why: string | null; url: string; field: string }

interface NewsRow { field: string; news_item_id: string; headline: string; summary: string | null; why_it_matters: string | null; status: string }

async function latestFor(db: Db, fields: string[]): Promise<NewsRow[]> {
  if (!fields.length) return [];
  const since = new Date(Date.now() - 36 * 3_600_000).toISOString().slice(0, 10);
  const { data } = await db.from("daily_news").select("*").in("field", fields).gte("day", since)
    .in("status", ["approved", "fallback"]).order("day", { ascending: false });
  const rows = (data ?? []) as NewsRow[];
  // checked stories first
  return rows.sort((a, b) => (a.status === "approved" ? 0 : 1) - (b.status === "approved" ? 0 : 1));
}

async function card(db: Db, r: NewsRow | undefined): Promise<NewsCard | null> {
  if (!r) return null;
  const { data: item } = await db.from("news_item").select("url").eq("id", r.news_item_id).maybeSingle();
  const url = (item as { url?: string } | null)?.url;
  if (!url || !/^https?:\/\//.test(url)) return null;
  return { headline: r.headline, summary: r.summary, why: r.why_it_matters, url, field: r.field };
}

/**
 * Today's briefing for one person (news on): one story for their role and one from their industry.
 * People who haven't told us their role yet get one story from the fields they study.
 */
export async function newsBriefing(
  db: Db, userId: string, known?: { news_enabled?: boolean; profession?: string | null; industry?: string | null },
): Promise<NewsCard[]> {
  let user = known ?? null;
  if (!user) {
    const { data: u } = await db.from("app_user").select("news_enabled, profession, industry").eq("id", userId).maybeSingle();
    user = u as typeof known ?? null;
  }
  if (user?.news_enabled === false) return [];
  const role = professionField(user?.profession);
  const roleCard = async (): Promise<NewsCard | null> => {
    if (role) return card(db, (await latestFor(db, [role]))[0]);
    const { data: follows } = await db.from("user_topic").select("topic_id").eq("user_id", userId);
    const topicIds = ((follows ?? []) as { topic_id: string }[]).map((f) => f.topic_id);
    if (!topicIds.length) return null;
    const { data: tps } = await db.from("topic").select("field").in("id", topicIds);
    const fields = [...new Set(((tps ?? []) as { field: string }[]).map((t) => t.field))];
    const rows = await latestFor(db, fields);
    const best = rows.filter((r) => r.status === rows[0]?.status);
    return card(db, best[new Date().getUTCDate() % Math.max(1, best.length)]);
  };
  const industryCard = async () => user?.industry ? card(db, (await latestFor(db, [industryField(user.industry)]))[0]) : null;
  const out = await Promise.all([roleCard(), industryCard()]); // both stories at once
  return out.filter((c): c is NewsCard => !!c);
}

/** First story of the briefing (kept for callers that show a single item). */
export async function newsFor(db: Db, userId: string): Promise<NewsCard | null> {
  return (await newsBriefing(db, userId))[0] ?? null;
}

export function newsHtml(n: NewsCard): string {
  const lines = [`📰 <b>${esc(n.headline)}</b>`];
  if (n.summary) lines.push(esc(n.summary));
  if (n.why) lines.push(`<i>Why it matters:</i> ${esc(n.why)}`);
  lines.push(`<a href="${esc(n.url)}">Read the source →</a>`);
  return lines.join("\n");
}
