import type { Db } from "./db.ts";
import { CATALOG } from "./config/catalog.ts";

/** Upsert catalog topics by slug; retire config topics that left the catalog. */
export async function syncCatalog(db: Db): Promise<{ upserted: number; retired: number }> {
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
  return { upserted: rows.length, retired: stale.length };
}
