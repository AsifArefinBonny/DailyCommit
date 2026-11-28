import type { Db } from "../db.ts";
import { esc } from "../bot/tg.ts";

export interface NewsCard { headline: string; summary: string | null; why: string | null; url: string; field: string }

/** Most recent checked news (≤ 36h) for one of the user's fields, if they have news switched on. */
export async function newsFor(db: Db, userId: string): Promise<NewsCard | null> {
  const { data: u } = await db.from("app_user").select("news_enabled").eq("id", userId).maybeSingle();
  if ((u as { news_enabled?: boolean } | null)?.news_enabled === false) return null;
  const { data: follows } = await db.from("user_topic").select("topic_id").eq("user_id", userId);
  const topicIds = ((follows ?? []) as { topic_id: string }[]).map((f) => f.topic_id);
  if (!topicIds.length) return null;
  const { data: tps } = await db.from("topic").select("field").in("id", topicIds);
  const fields = [...new Set(((tps ?? []) as { field: string }[]).map((t) => t.field))];
  if (!fields.length) return null;
  const since = new Date(Date.now() - 36 * 3_600_000).toISOString().slice(0, 10);
  const { data: news } = await db.from("daily_news").select("*").in("field", fields).gte("day", since)
    .in("status", ["approved", "fallback"]).order("day", { ascending: false });
  const rows = (news ?? []) as { field: string; news_item_id: string; headline: string; summary: string | null; why_it_matters: string | null; status: string }[];
  // prefer fully checked stories, rotate fields by day so users with many fields see variety
  rows.sort((a, b) => (a.status === "approved" ? 0 : 1) - (b.status === "approved" ? 0 : 1));
  const pick = rows[new Date().getUTCDate() % Math.max(1, rows.filter((r) => r.status === rows[0]?.status).length)] ?? rows[0];
  if (!pick) return null;
  const { data: item } = await db.from("news_item").select("url").eq("id", pick.news_item_id).maybeSingle();
  const url = (item as { url?: string } | null)?.url;
  if (!url || !/^https?:\/\//.test(url)) return null;
  return { headline: pick.headline, summary: pick.summary, why: pick.why_it_matters, url, field: pick.field };
}

export function newsHtml(n: NewsCard): string {
  const lines = [`📰 <b>${esc(n.headline)}</b>`];
  if (n.summary) lines.push(esc(n.summary));
  if (n.why) lines.push(`<i>Why it matters:</i> ${esc(n.why)}`);
  lines.push(`<a href="${esc(n.url)}">Read the source →</a>`);
  return lines.join("\n");
}
