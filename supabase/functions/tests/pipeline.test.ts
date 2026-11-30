import { assert, assertEquals, assertFalse } from "@std/assert";
import { advanceJob, type AiJob } from "../_shared/lesson/pipeline.ts";
import type { AiRequest, AiResult } from "../_shared/ai/router.ts";
import { asDb, FakeDb } from "./fakes.ts";

const lesson = JSON.parse(Deno.readTextFileSync(new URL("./fixtures/lesson_valid.json", import.meta.url)));
const correctAnswers = [0, true, lesson.steps[3].items, 0];
const goodReview = { answers: correctAnswers, factual_errors: [], clarity: 4, usefulness: 4, too_long: false, notes: "" };
const badReview = { ...goodReview, answers: [1, true, lesson.steps[3].items, 0], notes: "step 2 ambiguous" };

const W = (text: string): AiResult => ({ ok: true, text, provider: "groq", model: "openai/gpt-oss-120b", family: "gpt-oss" });
const R = (obj: unknown): AiResult => ({ ok: true, text: JSON.stringify(obj), provider: "gemini", model: "gemini-flash-latest", family: "gemini" });
const NO_BUDGET: AiResult = { ok: false, reason: "no_budget", attempts: [] };
const ALL_FAILED: AiResult = { ok: false, reason: "all_failed", attempts: [{ provider: "groq", model: "x", cls: "model_unavailable" }] };

function setup(kind: "bank_lesson" | "custom_lesson" = "bank_lesson") {
  const db = new FakeDb({
    topic: [{ id: "t1", slug: "api-testing", name: "API Testing", field: "qa", concepts: ["idempotency"], status: kind === "custom_lesson" ? "pending" : "active" }],
    lesson: [{ id: "old", topic_id: "t1", title: "Old lesson", status: "approved", created_at: "2026-11-01" }],
    ai_job: [{ id: "j1", kind, topic_id: "t1", level: "intermediate", state: "write", attempts: 0, custom_topic_text: kind === "custom_lesson" ? "Idempotency keys" : null }],
  });
  return db;
}
const job = (db: FakeDb) => db.rows("ai_job")[0] as unknown as AiJob;

function scripted(results: AiResult[], seen: AiRequest[] = []) {
  return (_db: unknown, req: AiRequest) => {
    seen.push(req);
    const r = results.shift();
    if (!r) throw new Error("no scripted result left");
    return Promise.resolve(r);
  };
}

async function runAll(db: FakeDb, results: AiResult[], seen: AiRequest[] = [], max = 8) {
  const ai = scripted(results, seen);
  for (let i = 0; i < max && ["write", "review", "revise", "rereview"].includes(job(db).state as string); i++) {
    await advanceJob(asDb(db), job(db), { callAI: ai });
    if (results.length === 0) break;
  }
}

Deno.test("pipeline: happy path write → review → done with approved lesson", async () => {
  const db = setup();
  const seen: AiRequest[] = [];
  await runAll(db, [W(JSON.stringify(lesson)), R(goodReview)], seen);
  assertEquals(job(db).state, "done");
  const l = db.rows("lesson").find((x) => x.id !== "old")!;
  assertEquals(l.status, "approved");
  assertEquals(l.writer_provider, "groq");
  assertEquals(l.reviewer_provider, "gemini");
  assertEquals(l.review_score, 4);
  assertEquals(db.rows("lesson_step").length, lesson.steps.length);
  assertEquals(job(db).lesson_id, l.id);
  assertEquals(seen.map((s) => s.purpose), ["bank_write", "bank_review"]);
  assertEquals(seen[1].excludeProviders, ["groq"]);
  assertEquals(seen[1].preferDifferentFamilyFrom, "gpt-oss");
});

Deno.test("pipeline: reviewer disagrees → revise → rereview passes → done", async () => {
  const db = setup();
  const seen: AiRequest[] = [];
  await runAll(db, [W(JSON.stringify(lesson)), R(badReview), W(JSON.stringify(lesson)), R(goodReview)], seen);
  assertEquals(job(db).state, "done");
  assertEquals(seen.map((s) => s.purpose), ["bank_write", "bank_review", "bank_revise", "bank_review"]);
  assertEquals(seen[2].preferProvider, "groq");
});

Deno.test("pipeline: rereview still disagrees → rejected, no lesson", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R(badReview), W(JSON.stringify(lesson)), R(badReview)]);
  assertEquals(job(db).state, "rejected");
  assertEquals(db.rows("lesson").length, 1);
});

Deno.test("pipeline: factual error alone fails review", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R({ ...goodReview, factual_errors: ["PUT is not idempotent"] })]);
  assertEquals(job(db).state, "revise");
});

Deno.test("pipeline: clarity 3 ('just acceptable') no longer passes — 4+ required", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R({ ...goodReview, clarity: 3 })]);
  assertEquals(job(db).state, "revise");
});
Deno.test("pipeline: low usefulness fails review", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R({ ...goodReview, usefulness: 3 })]);
  assertEquals(job(db).state, "revise");
});
Deno.test("pipeline: a question not answerable from the read step fails review", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R({ ...goodReview, unsupported_questions: [2] })]);
  assertEquals(job(db).state, "revise");
});
Deno.test("pipeline: outdated content fails review", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R({ ...goodReview, outdated: ["uses Selenium 3 API"] })]);
  assertEquals(job(db).state, "revise");
});
Deno.test("pipeline: approved lessons store usefulness and quality version 2", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R({ ...goodReview, usefulness: 5 })]);
  const l = db.rows("lesson").find((x) => x.id !== "old")!;
  assertEquals(l.usefulness, 5);
  assertEquals(l.quality_version, 2);
});

Deno.test("pipeline: reviewer answer count mismatch fails review", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R({ ...goodReview, answers: [0, true] })]);
  assertEquals(job(db).state, "revise");
});

Deno.test("pipeline: writer invalid JSON twice → failed", async () => {
  const db = setup();
  await runAll(db, [W("not json"), W('{"title":"x"}')]);
  assertEquals(job(db).state, "failed");
  assert(String(job(db).last_error).length > 0);
});

Deno.test("pipeline: one invalid then valid write recovers", async () => {
  const db = setup();
  await runAll(db, [W("oops"), W(JSON.stringify(lesson)), R(goodReview)]);
  assertEquals(job(db).state, "done");
});

Deno.test("pipeline: writer output with URL is rejected as invalid", async () => {
  const db = setup();
  const withUrl = structuredClone(lesson);
  withUrl.steps[1].why = "read https://x.io";
  await advanceJob(asDb(db), job(db), { callAI: scripted([W(JSON.stringify(withUrl))]) });
  assertEquals(job(db).state, "write");
  assertEquals(job(db).attempts, 1);
});

Deno.test("pipeline: no_budget leaves job untouched", async () => {
  const db = setup();
  const r = await advanceJob(asDb(db), job(db), { callAI: scripted([NO_BUDGET]) });
  assertEquals(r.note, "no_budget");
  assertEquals(job(db).state, "write");
  assertEquals(job(db).attempts, 0);
});

Deno.test("pipeline: all providers failing does not burn attempts", async () => {
  const db = setup();
  await advanceJob(asDb(db), job(db), { callAI: scripted([ALL_FAILED]) });
  assertEquals(job(db).state, "write");
  assertEquals(job(db).attempts, 0);
  assert(String(job(db).last_error).includes("all_failed"));
});

Deno.test("pipeline: lock released after every step", async () => {
  const db = setup();
  db.rows("ai_job")[0].locked_until = "2099-01-01T00:00:00Z";
  await advanceJob(asDb(db), job(db), { callAI: scripted([W(JSON.stringify(lesson))]) });
  assertEquals(job(db).locked_until, null);
});

Deno.test("pipeline: custom job uses on_demand bucket and custom purposes", async () => {
  const db = setup("custom_lesson");
  const seen: AiRequest[] = [];
  await runAll(db, [W(JSON.stringify(lesson)), R(goodReview)], seen);
  assertEquals(seen.map((s) => [s.purpose, s.bucket]), [["custom_write", "on_demand"], ["custom_review", "on_demand"]]);
  assert(seen[0].messages.map((m) => m.content).join().includes("Idempotency keys"));
});

Deno.test("pipeline: approved custom lesson activates its pending topic", async () => {
  const db = setup("custom_lesson");
  await runAll(db, [W(JSON.stringify(lesson)), R(goodReview)]);
  assertEquals(db.rows("topic")[0].status, "active");
});

Deno.test("pipeline: rejected custom lesson marks topic needs_attention", async () => {
  const db = setup("custom_lesson");
  await runAll(db, [W(JSON.stringify(lesson)), R(badReview), W(JSON.stringify(lesson)), R(badReview)]);
  assertEquals(db.rows("topic")[0].status, "needs_attention");
});

Deno.test("pipeline: stored steps hide answers from content", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R(goodReview)]);
  const steps = db.rows("lesson_step").sort((a, b) => Number(a.idx) - Number(b.idx));
  const mcq = steps[1];
  assertFalse("answer" in (mcq.content as object));
  assertFalse("why" in (mcq.content as object));
  assertEquals(mcq.answer, 0);
  assertEquals(mcq.why, lesson.steps[1].why);
  assertEquals(mcq.concept_tag, "api-testing:idempotency");
  assertEquals(steps[0].diagram_mermaid, lesson.steps[0].diagram_mermaid);
  assertEquals(steps[3].answer, lesson.steps[3].items);
});

Deno.test("pipeline: writer prompt avoids existing titles of the topic", async () => {
  const db = setup();
  const seen: AiRequest[] = [];
  await advanceJob(asDb(db), job(db), { callAI: scripted([W(JSON.stringify(lesson))], seen) });
  assert(seen[0].messages.map((m) => m.content).join().includes("Old lesson"));
});

Deno.test("pipeline: terminal states are no-ops", async () => {
  const db = setup();
  db.rows("ai_job")[0].state = "done";
  const r = await advanceJob(asDb(db), job(db), { callAI: scripted([]) });
  assertEquals(r.state, "done");
});

Deno.test("pipeline: reviewer invalid JSON twice → failed", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R({ nope: 1 }), R({ nope: 2 })]);
  assertEquals(job(db).state, "failed");
});

Deno.test("pipeline: attempts reset when moving to the next state", async () => {
  const db = setup();
  await runAll(db, [W("bad"), W(JSON.stringify(lesson))]);
  assertEquals(job(db).state, "review");
  assertEquals(job(db).attempts, 0);
});

Deno.test("pipeline: option explanations are stored server-side, not in client content", async () => {
  const db = setup();
  await runAll(db, [W(JSON.stringify(lesson)), R(goodReview)]);
  const mcq = db.rows("lesson_step").find((s) => Number(s.idx) === 1)!;
  assertEquals((mcq.option_whys as string[]).length, 3);
  assertFalse("option_whys" in (mcq.content as object));
});

Deno.test("pipeline: a news lesson is written and reviewed strictly from the fact-checked source", async () => {
  const db = new FakeDb({
    topic: [{ id: "tn", slug: "whats-new-qa", name: "What's New in Testing & QA", field: "qa", concepts: [], status: "active", source: "news" }],
    daily_news: [{ id: "dn1", field: "qa", headline: "Playwright 2.0 ships", summary: "Adds AI test generation.", news_item_id: "ni1", status: "approved" }],
    news_item: [{ id: "ni1", title: "Playwright 2.0", text: "Playwright 2.0 adds an AI-assisted test generator and faster tracing.", url: "https://x.example" }],
    ai_job: [{ id: "j1", kind: "news_lesson", topic_id: "tn", level: "intermediate", state: "write", attempts: 0, custom_topic_text: "Playwright 2.0 ships", news_id: "dn1" }],
  });
  const seen: AiRequest[] = [];
  await runAll(db, [W(JSON.stringify(lesson)), R(goodReview)], seen);
  assert(seen[0].messages[1].content.includes("SOURCE text: Playwright 2.0 adds an AI-assisted"), "writer sees the source");
  assert(seen[1].messages[0].content.includes("SOURCE: Playwright 2.0 ships"), "reviewer checks against the source");
  assertEquals(seen[0].bucket, "bank");
  assertEquals(job(db).state, "done");
});

Deno.test("mismatchesOf: a reviewer answering with the option's text (not its index) still matches", async () => {
  const { mismatchesOf } = await import("../_shared/lesson/pipeline.ts");
  const lesson = {
    steps: [
      { widget: "read", text: "x" },
      { widget: "mcq", prompt: "p", options: ["a", "b"], answer: 0 },
      { widget: "fill_blank", prompt: "use ___", options: ["myapp:1.4.2", "myapp:stable"], answer: 0 },
    ],
  };
  // deno-lint-ignore no-explicit-any
  const r = (answers: unknown[]) => mismatchesOf(lesson as any, { answers } as any);
  assertEquals(r([0, "myapp:1.4.2"]), []);
  assertEquals(r([0, " MyApp:1.4.2 "]), []);
  assertEquals(r([0, "myapp:stable"]), [2]);
  assertEquals(r(["1", 0]), [1]);
});
