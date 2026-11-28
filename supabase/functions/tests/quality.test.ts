import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { runAiTester, runQualityCheck } from "../_shared/miniapp/quality.ts";
import type { AiRequest, AiResult } from "../_shared/ai/router.ts";
import { asDb, FakeDb } from "./fakes.ts";

function lessons() {
  return new FakeDb({
    ai_rival: [{ id: "r1", name: "Ada", field: "qa", bio: "QA engineer", active: true }],
    lesson: [{ id: "L1", title: "Idempotency", status: "approved", topic_id: "t1" }],
    lesson_step: [
      { id: "s1", lesson_id: "L1", idx: 0, widget: "read", content: { text: "POST is not idempotent." }, answer: null },
      { id: "s2", lesson_id: "L1", idx: 1, widget: "mcq", content: { prompt: "Retrying POST…", options: ["Dup", "Nothing"] }, answer: 0, why: "secret why" },
    ],
  });
}
const AI = (o: unknown): AiResult => ({ ok: true, text: JSON.stringify(o), provider: "groq", model: "m", family: "a" });

Deno.test("ai-tester: takes a lesson blind and files tagged bug/idea feedback", async () => {
  const db = lessons();
  const seen: AiRequest[] = [];
  const r = await runAiTester(asDb(db), { callAI: (_d, req) => (seen.push(req), Promise.resolve(AI({ answers: [1], confusing_steps: [1], bug: "Option 'Nothing' is ambiguous", idea: "Add a diagram of retries" }))), random: () => 0 });
  assertEquals(r.filed, 2);
  const fb = db.rows("feedback");
  assert(fb.every((f) => f.source === "ai_tester" && f.user_id === null && f.lesson_id === "L1"));
  assertEquals(fb.map((f) => f.type).sort(), ["bug", "idea"]);
  const prompt = seen[0].messages.map((m) => m.content).join("\n");
  assert(!prompt.includes("secret why"), "tester never sees answers/explanations");
  assertStringIncludes(prompt, "Ada");
});
Deno.test("ai-tester: no feedback when the AI has nothing to say; no budget → nothing filed", async () => {
  const db = lessons();
  await runAiTester(asDb(db), { callAI: () => Promise.resolve(AI({ answers: [0], confusing_steps: [], bug: null, idea: null })), random: () => 0 });
  assertEquals(db.rows("feedback").length, 0);
  await runAiTester(asDb(db), { callAI: () => Promise.resolve({ ok: false, reason: "no_budget", attempts: [] }), random: () => 0 });
  assertEquals(db.rows("feedback").length, 0);
});

Deno.test("quality: a question most learners miss hides the lesson and opens an issue", async () => {
  const db = lessons();
  for (let i = 0; i < 12; i++) db.rows("step_attempt").push({ id: `a${i}`, step_id: "s2", user_id: `u${i}`, user_lesson_id: null, is_correct: i < 2 });
  const r = await runQualityCheck(asDb(db));
  assertEquals(r.hidden, 1);
  assertEquals(db.rows("lesson")[0].status, "hidden");
  assertStringIncludes(String(db.rows("app_error")[0].message), "Idempotency");
});
Deno.test("quality: fewer than 10 answers is not enough evidence", async () => {
  const db = lessons();
  for (let i = 0; i < 5; i++) db.rows("step_attempt").push({ id: `a${i}`, step_id: "s2", user_id: `u${i}`, is_correct: false });
  assertEquals((await runQualityCheck(asDb(db))).hidden, 0);
});
Deno.test("quality: bug reports from 3 different learners hide it; AI-tester reports alone don't", async () => {
  const db = lessons();
  db.rows("feedback").push({ id: "b1", type: "bug", source: "ai_tester", lesson_id: "L1", status: "new" }, { id: "b2", type: "bug", source: "ai_tester", lesson_id: "L1", status: "new" });
  assertEquals((await runQualityCheck(asDb(db))).hidden, 0);
  db.rows("feedback").push({ id: "b3", type: "bug", source: "user", lesson_id: "L1", status: "new", user_id: "u1" }, { id: "b4", type: "bug", source: "user", lesson_id: "L1", status: "new", user_id: "u2" });
  assertEquals((await runQualityCheck(asDb(db))).hidden, 0, "two people are not enough");
  db.rows("feedback").push({ id: "b5", type: "bug", source: "user", lesson_id: "L1", status: "new", user_id: "u3" });
  assertEquals((await runQualityCheck(asDb(db))).hidden, 1);
});
