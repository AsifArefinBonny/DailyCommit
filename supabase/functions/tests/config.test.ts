import { assert, assertEquals } from "@std/assert";
import { CATALOG } from "../_shared/config/catalog.ts";
import { PROVIDERS } from "../_shared/config/providers.ts";
import { syncCatalog } from "../_shared/catalog_sync.ts";
import { asDb, FakeDb } from "./fakes.ts";

const allTopics = CATALOG.flatMap((f) => f.topics);

Deno.test("catalog: topic slugs unique", () => {
  assertEquals(new Set(allTopics.map((t) => t.slug)).size, allTopics.length);
});
Deno.test("catalog: the 18 fields, each with >= 3 topics", () => {
  assertEquals(
    CATALOG.map((f) => f.slug).sort(),
    ["ai", "automation", "backend", "career", "cloud", "cs", "data", "design", "devops", "frontend", "java",
      "javascript", "mobile", "product", "python", "qa", "security", "system-design"],
  );
  for (const f of CATALOG) assert(f.topics.length >= 3, `${f.slug} has ${f.topics.length} topics`);
});
Deno.test("catalog: every topic has 5-10 concepts", () => {
  for (const t of allTopics) {
    assert(t.concepts.length >= 5 && t.concepts.length <= 10, `${t.slug}: ${t.concepts.length}`);
  }
});
Deno.test("providers: openrouter, groq, gemini, cloudflare", () => {
  assertEquals(PROVIDERS.map((p) => p.id).sort(), ["cloudflare", "gemini", "groq", "openrouter"]);
});
Deno.test("providers: cloudflare stays far below its 10k-neuron free day (<= 40 requests)", () => {
  const cf = PROVIDERS.find((p) => p.id === "cloudflare")!;
  assert(cf.dailyRequestLimit <= 40);
  assertEquals(cf.discovery, false);
  for (const m of cf.models) assert(m.id.startsWith("@cf/"), m.id);
});
Deno.test("providers: every openrouter model is :free", () => {
  const or = PROVIDERS.find((p) => p.id === "openrouter")!;
  for (const m of or.models) assert(m.id.endsWith(":free"), m.id);
});
Deno.test("providers: positive limits and at least one role per model", () => {
  for (const p of PROVIDERS) {
    assert(p.dailyRequestLimit > 0 && p.perMinuteLimit > 0, p.id);
    for (const m of p.models) assert(m.roles.length >= 1, m.id);
  }
});
Deno.test("providers: >= 2 model families can write and >= 2 can review", () => {
  const fam = (role: string) =>
    new Set(PROVIDERS.flatMap((p) => p.models.filter((m) => m.roles.includes(role as never)).map((m) => m.family)));
  assert(fam("writer").size >= 2);
  assert(fam("reviewer").size >= 2);
});

Deno.test("syncCatalog: upserts all topics and retires stale config topics", async () => {
  const db = new FakeDb({
    topic: [
      { id: "old", slug: "gone-topic", name: "Gone", source: "config", status: "active" },
      { id: "usr", slug: "user-made", name: "Mine", source: "user", status: "active" },
    ],
  });
  const r = await syncCatalog(asDb(db));
  assertEquals(r.upserted, allTopics.length);
  assertEquals(db.rows("topic").find((t) => t.slug === "gone-topic")!.status, "retired");
  assertEquals(db.rows("topic").find((t) => t.slug === "user-made")!.status, "active");
  const any = db.rows("topic").find((t) => t.slug === allTopics[0].slug)!;
  assertEquals(any.field, CATALOG[0].slug);
  assertEquals(any.status, "active");
});

Deno.test("syncCatalog: people following a field automatically get the field's new topics", async () => {
  const db = new FakeDb({
    topic: [
      { id: "td", slug: "test-design", name: "Test Design", field: "qa", source: "config", status: "active" },
      { id: "cu", slug: "user-x", name: "Kafka", field: "custom", source: "user", status: "active" },
    ],
    user_topic: [{ user_id: "u1", topic_id: "td" }, { user_id: "u2", topic_id: "cu" }],
  });
  const r = await syncCatalog(asDb(db));
  const qaSlugs = CATALOG.find((f) => f.slug === "qa")!.topics.map((t) => t.slug);
  const u1 = db.rows("user_topic").filter((x) => x.user_id === "u1")
    .map((x) => db.rows("topic").find((t) => t.id === x.topic_id)!.slug).sort();
  assertEquals(u1, [...qaSlugs].sort(), "u1 follows every QA topic, nothing from other fields");
  assertEquals(db.rows("user_topic").filter((x) => x.user_id === "u2").length, 1, "custom-topic followers get nothing extra");
  assertEquals(r.followed, qaSlugs.length - 1);
  // idempotent
  assertEquals((await syncCatalog(asDb(db))).followed, 0);
});

// ---- extra maintenance guards ----------------------------------------------
import { familyOf } from "../_shared/config/providers.ts";
import { SECRET_ENV_NAMES } from "../_shared/env.ts";

Deno.test("catalog: names, emoji and concepts are non-empty and unique per topic", () => {
  for (const f of CATALOG) {
    assert(f.name.trim() && f.emoji.trim(), f.slug);
    for (const t of f.topics) {
      assert(t.name.trim(), t.slug);
      assertEquals(new Set(t.concepts).size, t.concepts.length, `duplicate concept in ${t.slug}`);
      for (const c of t.concepts) assert(c.trim().length > 2, `${t.slug}: '${c}'`);
    }
  }
});
Deno.test("catalog: slugs are kebab-case", () => {
  for (const f of CATALOG) {
    assert(/^[a-z]+(-[a-z]+)*$/.test(f.slug), f.slug);
    for (const t of f.topics) assert(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(t.slug), t.slug);
  }
});
// The bank planner only writes lessons for topics someone follows, so catalog size doesn't drive AI spend.
Deno.test("catalog: 50-80 topics total", () => {
  assert(allTopics.length >= 50 && allTopics.length <= 80, String(allTopics.length));
});
Deno.test("providers: https base URLs and key env names are known secrets", () => {
  for (const p of PROVIDERS) {
    assert(p.baseUrl.startsWith("https://"), p.id);
    assert(!/[a-f0-9]{32}/.test(p.baseUrl), "account ids come from env, not code");
    assert((SECRET_ENV_NAMES as readonly string[]).includes(p.apiKeyEnv), p.apiKeyEnv);
  }
});
Deno.test("providers: model ids unique across providers", () => {
  const ids = PROVIDERS.flatMap((p) => p.models.map((m) => `${p.id}/${m.id}`));
  assertEquals(new Set(ids).size, ids.length);
});
Deno.test("providers: familyOf resolves known and unknown models", () => {
  assertEquals(familyOf("openai/gpt-oss-120b"), "gpt-oss");
  assertEquals(familyOf("nope"), undefined);
});
Deno.test("syncCatalog: idempotent — second run creates no duplicates", async () => {
  const db = new FakeDb();
  await syncCatalog(asDb(db));
  await syncCatalog(asDb(db));
  assertEquals(db.rows("topic").length, allTopics.length);
});
Deno.test("syncCatalog: re-activates a retired topic that is back in the catalog", async () => {
  const db = new FakeDb({
    topic: [{ id: "x", slug: allTopics[0].slug, name: "old", source: "config", status: "retired" }],
  });
  await syncCatalog(asDb(db));
  assertEquals(db.rows("topic").find((t) => t.slug === allTopics[0].slug)!.status, "active");
});
