import type { Db } from "./db.ts";
import { CATALOG } from "./config/catalog.ts";

/**
 * Upsert catalog topics by slug; retire config topics that left the catalog; and give everyone who
 * follows a field any topics newly added to it (people choose fields, not single topics).
 */
export async function syncCatalog(db: Db): Promise<{ upserted: number; retired: number; followed: number }> {
  const rows = CATALOG.flatMap((f) =>
    f.topics.map((t) => ({
      slug: t.slug,
      name: t.name,
      field: f.slug,
      concepts: t.concepts,
      weight: t.weight ?? 1,
      source: "config",
      status: "active",
    }))
  );
  const { error } = await db.from("topic").upsert(rows, { onConflict: "slug" });
  if (error) throw new Error(`catalog upsert failed: ${error.message}`);

  const keep = new Set(rows.map((r) => r.slug));
  const { data: existing, error: e2 } = await db.from("topic").select("id, slug")
    .eq("source", "config").neq("status", "retired");
  if (e2) throw new Error(`catalog read failed: ${e2.message}`);
  const stale = ((existing ?? []) as { id: string; slug: string }[]).filter((t) => !keep.has(t.slug));
  for (const t of stale) await db.from("topic").update({ status: "retired" }).eq("id", t.id);
  return { upserted: rows.length, retired: stale.length, followed: await followNewTopics(db) };
}

async function followNewTopics(db: Db): Promise<number> {
  const { data: tps } = await db.from("topic").select("id, field").in("source", ["config", "news"]).eq("status", "active");
  const topics = (tps ?? []) as { id: string; field: string }[];
  const fieldOf = new Map(topics.map((t) => [t.id, t.field]));
  const { data: fol } = await db.from("user_topic").select("user_id, topic_id");
  const follows = (fol ?? []) as { user_id: string; topic_id: string }[];
  const have = new Set(follows.map((f) => `${f.user_id}|${f.topic_id}`));
  const fieldsByUser = new Map<string, Set<string>>();
  for (const f of follows) {
    const field = fieldOf.get(f.topic_id);
    if (!field) continue; // custom / retired topics don't imply a field
    if (!fieldsByUser.has(f.user_id)) fieldsByUser.set(f.user_id, new Set());
    fieldsByUser.get(f.user_id)!.add(field);
  }
  const add: { user_id: string; topic_id: string }[] = [];
  for (const [userId, fields] of fieldsByUser) {
    for (const t of topics) if (fields.has(t.field) && !have.has(`${userId}|${t.id}`)) add.push({ user_id: userId, topic_id: t.id });
  }
  if (add.length) {
    const { error } = await db.from("user_topic").upsert(add, { onConflict: "user_id,topic_id" });
    if (error) throw new Error(`auto-follow failed: ${error.message}`);
  }
  return add.length;
}
