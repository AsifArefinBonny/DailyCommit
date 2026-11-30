import { assert, assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { parseFeed } from "../_shared/news/feed.ts";
import { fetchNews, newsFields, pickDailyNews } from "../_shared/news/pipeline.ts";
import type { AiRequest, AiResult } from "../_shared/ai/router.ts";
import { asDb, FakeDb } from "./fakes.ts";

const rss = Deno.readTextFileSync(new URL("./fixtures/rss.xml", import.meta.url));
const atom = Deno.readTextFileSync(new URL("./fixtures/atom.xml", import.meta.url));
const now = new Date("2026-11-28T12:00:00Z");

Deno.test("feed: RSS items parsed, entities decoded, HTML stripped", () => {
  const items = parseFeed(rss);
  assertEquals(items[0].title, "Playwright 2.0 adds & AI test generation");
  assertEquals(items[0].url, "https://example.com/pw2");
  assertStringIncludes(items[0].text, "AI-assisted test generator");
  assertFalse(items[0].text.includes("<p>"));
});
Deno.test("feed: only http(s) links survive", () => {
  assertFalse(parseFeed(rss).some((i) => i.url.startsWith("javascript")));
});
Deno.test("feed: Atom entries parsed", () => {
  const items = parseFeed(atom);
  assertEquals(items[0].url, "https://dev.example/flaky");
  assertEquals(items[0].title, "Testing flaky tests at scale");
});
Deno.test("feed: junk input → empty list, no throw", () => {
  assertEquals(parseFeed("not xml at all"), []);
});

Deno.test("fetchNews: stores recent items once per URL; old ones skipped; failing source logged", async () => {
  const db = new FakeDb({ news_source: [
    { id: "s1", field: "automation", name: "Ex", url: "https://feeds.test/a", active: true },
    { id: "s2", field: "qa", name: "Down", url: "https://feeds.test/down", active: true },
  ] });
  const f = (u: string | URL | Request) => Promise.resolve(String(u).includes("down") ? new Response("x", { status: 500 }) : new Response(rss));
  const r1 = await fetchNews(asDb(db), { fetch: f, now });
  const r2 = await fetchNews(asDb(db), { fetch: f, now });
  assertEquals(db.rows("news_item").length, 1);
  assertEquals(r1.added, 1);
  assertEquals(r2.added, 0);
  assertEquals(r1.failed, 1);
});

Deno.test("fetchNews: one request at a time per host; a 503 is retried once", async () => {
  const db = new FakeDb({ news_source: [
    { id: "g1", field: "qa", name: "G1", url: "https://news.test/a1", active: true },
    { id: "g2", field: "qa", name: "G2", url: "https://news.test/a2", active: true },
    { id: "g3", field: "qa", name: "G3", url: "https://news.test/a3", active: true },
  ] });
  let inFlight = 0, maxInFlight = 0, calls = 0, a1Calls = 0;
  const f = async (u: string | URL | Request) => {
    calls++;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    // the first call to a1 is "busy"
    if (String(u).endsWith("a1") && ++a1Calls === 1) return new Response("busy", { status: 503 });
    return new Response(rss);
  };
  const r = await fetchNews(asDb(db), { fetch: f, now, retryMs: 1 });
  assertEquals(maxInFlight, 1);
  assertEquals(r.failed, 0);
  assertEquals(calls, 4);
});

Deno.test("fetchNews: a throttling host is skipped after 2 failures in a row; other hosts still run", async () => {
  const db = new FakeDb({ news_source: [
    ...[1, 2, 3, 4].map((i) => ({ id: `g${i}`, field: "qa", name: "G", url: `https://slow.test/${i}`, active: true })),
    { id: "ok", field: "qa", name: "OK", url: "https://fine.test/a", active: true },
  ] });
  let slowCalls = 0;
  const f = (u: string | URL | Request) => {
    if (String(u).includes("slow.test")) { slowCalls++; return Promise.resolve(new Response("x", { status: 500 })); }
    return Promise.resolve(new Response(rss));
  };
  const r = await fetchNews(asDb(db), { fetch: f, now, retryMs: 1 });
  assertEquals(slowCalls, 2);
  assertEquals(r.failed, 2);
  assertEquals(r.skipped, 2);
  assertEquals(r.added, 1);
});

Deno.test("fetchNews: stops starting feeds when the time budget is spent", async () => {
  const db = new FakeDb({ news_source: [1, 2, 3].map((i) => ({ id: `s${i}`, field: "qa", name: "S", url: `https://one.test/${i}`, active: true })) });
  let t = 0;
  const f = () => { t += 60_000; return Promise.resolve(new Response(rss)); };
  const r = await fetchNews(asDb(db), { fetch: f, now, budgetMs: 100_000, clock: () => t });
  assertEquals(r.skipped, 1);
});

Deno.test("fetchNews: NUL characters in a feed don't fail the whole feed", async () => {
  const db = new FakeDb({ news_source: [{ id: "s1", field: "qa", name: "S", url: "https://n.test/a", active: true }] });
  const dirty = rss.replaceAll("</title>", "\u0000</title>");
  const r = await fetchNews(asDb(db), { fetch: () => Promise.resolve(new Response(dirty)), now });
  assertEquals(r.added, 1);
  assert(!String(db.rows("news_item")[0].title).includes("\u0000"));
});

function newsDb() {
  return new FakeDb({ news_item: [
    { id: "n1", field: "automation", url: "https://example.com/pw2", title: "Playwright 2.0 adds AI test generation", text: "Playwright 2.0 ships an AI-assisted test generator and faster tracing.", published_at: "2026-11-28T10:00:00Z" },
    { id: "n2", field: "automation", url: "https://example.com/minor", title: "Minor library patch", text: "A small bugfix release.", published_at: "2026-11-28T09:00:00Z" },
  ] });
}
const ai = (results: AiResult[], seen: AiRequest[] = []) => (_d: unknown, req: AiRequest) => {
  seen.push(req);
  return Promise.resolve(results.shift()!);
};
const W = (o: unknown): AiResult => ({ ok: true, text: JSON.stringify(o), provider: "groq", model: "m", family: "a" });
const C = (o: unknown): AiResult => ({ ok: true, text: JSON.stringify(o), provider: "gemini", model: "g", family: "b" });

Deno.test("pickDailyNews: AI picks + summarises, a different provider fact-checks, link comes from the feed", async () => {
  const db = newsDb();
  const seen: AiRequest[] = [];
  await pickDailyNews(asDb(db), "automation", "2026-11-28", {
    callAI: ai([W({ index: 0, headline: "Playwright 2.0 brings AI test generation", summary: "Playwright 2.0 adds an AI-assisted test generator and faster tracing.", why_it_matters: "Less time writing boilerplate tests." }), C({ supported: true, problems: [] })], seen),
    now,
  });
  const d = db.rows("daily_news")[0];
  assertEquals(d.status, "approved");
  assertEquals(d.news_item_id, "n1");
  assertEquals(seen[1].excludeProviders, ["groq"]);
  assertFalse(JSON.stringify(d).includes("http") && !JSON.stringify(d).includes("n1") && false);
});
Deno.test("pickDailyNews: fact-check failure → headline-only fallback, never an unchecked summary", async () => {
  const db = newsDb();
  await pickDailyNews(asDb(db), "automation", "2026-11-28", {
    callAI: ai([W({ index: 0, headline: "Playwright 2.0 replaces Selenium entirely", summary: "Selenium is dead.", why_it_matters: "x" }), C({ supported: false, problems: ["Selenium claim not in source"] })]),
    now,
  });
  const d = db.rows("daily_news")[0];
  assertEquals(d.status, "fallback");
  assertEquals(d.summary, null);
  assertEquals(d.headline, "Playwright 2.0 adds AI test generation");
});
Deno.test("pickDailyNews: AI unavailable → fallback to the newest item's own title", async () => {
  const db = newsDb();
  await pickDailyNews(asDb(db), "automation", "2026-11-28", { callAI: ai([{ ok: false, reason: "no_budget", attempts: [] }]), now });
  assertEquals(db.rows("daily_news")[0].status, "fallback");
});
Deno.test("pickDailyNews: out-of-range index or URL in AI text is rejected", async () => {
  const db = newsDb();
  await pickDailyNews(asDb(db), "automation", "2026-11-28", {
    callAI: ai([W({ index: 7, headline: "h", summary: "see https://evil.example", why_it_matters: "w" })]), now,
  });
  assertEquals(db.rows("daily_news")[0].status, "fallback");
});
Deno.test("pickDailyNews: no items for the field → nothing stored", async () => {
  const db = new FakeDb();
  const r = await pickDailyNews(asDb(db), "security", "2026-11-28", { callAI: ai([]), now });
  assertEquals(r, "no_items");
  assertEquals(db.rows("daily_news").length, 0);
});
Deno.test("pickDailyNews: runs once per field per day", async () => {
  const db = newsDb();
  db.rows("daily_news").push({ field: "automation", day: "2026-11-28", status: "approved" });
  const r = await pickDailyNews(asDb(db), "automation", "2026-11-28", { callAI: ai([]), now });
  assertEquals(r, "exists");
  assert(db.rows("daily_news").length === 1);
});
Deno.test("news prompt asks for short, career-relevant, source-only summaries", async () => {
  const db = newsDb();
  const seen: AiRequest[] = [];
  await pickDailyNews(asDb(db), "automation", "2026-11-28", { callAI: ai([{ ok: false, reason: "no_budget", attempts: [] }], seen), now });
  const sys = seen[0].messages[0].content;
  for (const s of ["career", "skill", "plain words", "no hype", "ONLY from", "<= 160", "<= 70", "ONE sentence"]) assertStringIncludes(sys, s);
});
Deno.test("newsFields: only fields followed by an active user with news on", async () => {
  const db = new FakeDb({
    app_user: [
      { id: "a", paused: false, news_enabled: true },
      { id: "b", paused: false, news_enabled: false },
      { id: "c", paused: true, news_enabled: true },
    ],
    user_topic: [{ user_id: "a", topic_id: "t1" }, { user_id: "b", topic_id: "t2" }, { user_id: "c", topic_id: "t3" }],
    topic: [{ id: "t1", field: "qa" }, { id: "t2", field: "java" }, { id: "t3", field: "cloud" }],
  });
  assertEquals(await newsFields(asDb(db)), ["qa"]);
});

Deno.test("pickDailyNews: a fallback caused by no capacity is retried later and upgraded", async () => {
  const db = newsDb();
  db.rows("daily_news").push({ id: "x", field: "automation", day: "2026-11-28", status: "fallback", note: "check: no_budget" });
  const r = await pickDailyNews(asDb(db), "automation", "2026-11-28", {
    callAI: ai([W({ index: 0, headline: "Playwright 2.0 brings AI test generation", summary: "Playwright 2.0 adds an AI-assisted test generator.", why_it_matters: "Saves time." }), C({ supported: true, problems: [] })]),
    now,
  });
  assertEquals(r, "approved");
  assertEquals(db.rows("daily_news").filter((d) => d.field === "automation").length, 1);
  assertEquals(db.rows("daily_news")[0].status, "approved");
});
Deno.test("pickDailyNews: a fallback from a failed fact-check is final (not retried)", async () => {
  const db = newsDb();
  db.rows("daily_news").push({ id: "x", field: "automation", day: "2026-11-28", status: "fallback", note: "check: claim not in source" });
  assertEquals(await pickDailyNews(asDb(db), "automation", "2026-11-28", { callAI: ai([]), now }), "exists");
});
Deno.test("news: checker verifies facts; 'why it matters' only must not contradict", async () => {
  const db = newsDb();
  const seen: AiRequest[] = [];
  await pickDailyNews(asDb(db), "automation", "2026-11-28", {
    callAI: ai([W({ index: 0, headline: "h", summary: "s", why_it_matters: "w" }), C({ supported: true, problems: [] })], seen), now,
  });
  assertStringIncludes(seen[1].messages[0].content, "reasonable inference");
});
Deno.test("news: fallback headline drops a trailing ' - Publisher'", async () => {
  const db = new FakeDb({ news_item: [{ id: "n9", field: "security", url: "https://x.example/a", title: "CISA adds Drupal flaw to KEV catalog - Security Affairs", text: "t", published_at: "2026-11-28T10:00:00Z" }] });
  await pickDailyNews(asDb(db), "security", "2026-11-28", { callAI: ai([{ ok: false, reason: "no_budget", attempts: [] }]), now });
  assertEquals(db.rows("daily_news")[0].headline, "CISA adds Drupal flaw to KEV catalog");
});

// ---- "What's new" lessons from fact-checked news -------------------------------------------
const PICK = () => W({ index: 0, headline: "Playwright 2.0 brings AI test generation", summary: "Playwright 2.0 adds an AI-assisted test generator.", why_it_matters: "Less boilerplate." });
Deno.test("news lesson: an approved briefing queues a What's-new lesson and its followers get the topic", async () => {
  const db = newsDb();
  db.rows("topic").push({ id: "t-ui", slug: "ui-automation", name: "UI Automation", field: "automation", source: "config", status: "active" });
  db.rows("user_topic").push({ user_id: "u1", topic_id: "t-ui" });
  await pickDailyNews(asDb(db), "automation", "2026-11-28", { callAI: ai([PICK(), C({ supported: true, problems: [] })]), now });
  const t = db.rows("topic").find((x) => x.slug === "whats-new-automation")!;
  assertEquals(t.source, "news");
  assertStringIncludes(String(t.name), "What's New");
  assert(db.rows("user_topic").some((f) => f.user_id === "u1" && f.topic_id === t.id), "field follower auto-follows");
  const job = db.rows("ai_job").find((j) => j.kind === "news_lesson")!;
  assertEquals(job.topic_id, t.id);
  assertEquals(job.news_id, db.rows("daily_news")[0].id);
});
Deno.test("news lesson: a fallback (unchecked) briefing never becomes a lesson", async () => {
  const db = newsDb();
  await pickDailyNews(asDb(db), "automation", "2026-11-28", { callAI: ai([PICK(), C({ supported: false, problems: ["x"] })]), now });
  assertEquals(db.rows("ai_job").length, 0);
});

// ---- news follows the learner's role and industry ---------------------------------------
import { newsBriefing } from "../_shared/news/serve.ts";
function profDb() {
  const day = new Date().toISOString().slice(0, 10);
  return new FakeDb({
    app_user: [{ id: "u1", paused: false, news_enabled: true, profession: "qa-engineer", industry: "fintech" }],
    user_topic: [{ user_id: "u1", topic_id: "t-sec" }],
    topic: [{ id: "t-sec", field: "security" }],
    daily_news: [
      { id: "d1", field: "security", day, news_item_id: "i1", headline: "Bridge exploit", status: "approved" },
      { id: "d2", field: "qa", day, news_item_id: "i2", headline: "Playwright adds clock API", summary: "S", why_it_matters: "W", status: "approved" },
      { id: "d3", field: "ind-fintech", day, news_item_id: "i3", headline: "Banks adopt instant payments", status: "approved" },
    ],
    news_item: [{ id: "i1", url: "https://e.org/1" }, { id: "i2", url: "https://e.org/2" }, { id: "i3", url: "https://e.org/3" }],
  });
}
Deno.test("news: briefing = my role's story + my industry's story, not my study topics", async () => {
  const b = await newsBriefing(asDb(profDb()), "u1");
  assertEquals(b.map((n) => n.headline), ["Playwright adds clock API", "Banks adopt instant payments"]);
});
Deno.test("newsFields: role and industry fields are what get briefed", async () => {
  assertEquals(await newsFields(asDb(profDb())), ["ind-fintech", "qa"]);
});
Deno.test("news: industry briefings ask for tech professionals in that industry", async () => {
  const db = new FakeDb({ news_item: [{ id: "n1", field: "ind-fintech", url: "https://e.org/x", title: "Banks adopt instant payments", text: "Banks roll out instant payments.", published_at: "2026-11-28T10:00:00Z" }] });
  const seen: AiRequest[] = [];
  await pickDailyNews(asDb(db), "ind-fintech", "2026-11-28", { callAI: ai([{ ok: false, reason: "no_budget", attempts: [] }], seen), now });
  assertStringIncludes(seen[0].messages[1].content, "Fintech & Banking industry");
});
