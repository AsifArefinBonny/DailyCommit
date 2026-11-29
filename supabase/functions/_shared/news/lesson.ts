import type { Db } from "../db.ts";
import { CATALOG } from "../config/catalog.ts";

/**
 * "What's New in <field>": a per-field topic whose lessons are written only from fact-checked daily news,
 * so learners get genuinely current content (the free models' own knowledge can be out of date).
 * Everyone who follows the field follows it automatically.
 */
export async function ensureWhatsNewTopic(db: Db, field: string): Promise<string> {
  const slug = `whats-new-${field}`;
  const { data: found } = await db.from("topic").select("id").eq("slug", slug).maybeSingle();
  let id = (found as { id: string } | null)?.id;
  if (!id) {
    const name = CATALOG.find((f) => f.slug === field)?.name ?? field;
    const { data } = await db.from("topic").insert({
      slug, name: `What's New in ${name}`, field, source: "news", status: "active", concepts: [], weight: 1,
    }).select("id").single();
    id = (data as { id: string }).id;
  }
  const { data: tps } = await db.from("topic").select("id").eq("field", field).eq("source", "config");
  const fieldTopics = ((tps ?? []) as { id: string }[]).map((t) => t.id);
  if (fieldTopics.length) {
    const { data: fol } = await db.from("user_topic").select("user_id, topic_id").in("topic_id", [...fieldTopics, id]);
    const rows = (fol ?? []) as { user_id: string; topic_id: string }[];
    const has = new Set(rows.filter((r) => r.topic_id === id).map((r) => r.user_id));
    const followers = [...new Set(rows.filter((r) => r.topic_id !== id).map((r) => r.user_id))].filter((u) => !has.has(u));
    if (followers.length) {
      await db.from("user_topic").upsert(followers.map((user_id) => ({ user_id, topic_id: id })), { onConflict: "user_id,topic_id" });
    }
  }
  return id;
}

/** Queues one lesson about today's fact-checked briefing for a field. */
export async function queueNewsLesson(db: Db, field: string, dailyNewsId: string, headline: string) {
  const topicId = await ensureWhatsNewTopic(db, field);
  await db.from("ai_job").insert({
    kind: "news_lesson", topic_id: topicId, level: "intermediate", news_id: dailyNewsId,
    custom_topic_text: headline.slice(0, 120), state: "write", priority: 3, attempts: 0,
  });
}
