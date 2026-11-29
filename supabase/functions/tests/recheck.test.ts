import { assert, assertEquals } from "@std/assert";
import { recheckLessons } from "../_shared/lesson/recheck.ts";
import type { AiRequest, AiResult } from "../_shared/ai/router.ts";
import { asDb, FakeDb } from "./fakes.ts";

function world() {
  const steps = (lid: string) => [
    { id: `${lid}-0`, lesson_id: lid, idx: 0, widget: "read", content: { text: "POST retries can create duplicates; idempotency keys make retries safe." }, answer: null, why: null },
    { id: `${lid}-1`, lesson_id: lid, idx: 1, widget: "mcq", content: { prompt: "Retrying POST…", options: ["Duplicates", "Nothing"] }, answer: 0, why: "Side effects repeat.", concept_tag: "api:idem" },
    { id: `${lid}-2`, lesson_id: lid, idx: 2, widget: "true_false", content: { prompt: "Keys make retries safe." }, answer: true, why: "Server dedupes.", concept_tag: "api:idem" },
  ];
  return new FakeDb({
    lesson: [
      { id: "A", title: "Idempotency A", level: "intermediate", status: "approved", quality_version: 1, writer_provider: "groq", topic_id: "t" },
      { id: "B", title: "Idempotency B", level: "intermediate", status: "approved", quality_version: 1, writer_provider: "groq", topic_id: "t" },
      { id: "C", title: "Already checked", level: "intermediate", status: "approved", quality_version: 2, topic_id: "t" },
    ],
    lesson_step: [...steps("A"), ...steps("B"), ...steps("C")],
  });
}
const R = (o: unknown): AiResult => ({ ok: true, text: JSON.stringify(o), provider: "gemini", model: "g", family: "gemini" });
const good = { answers: [0, true], factual_errors: [], outdated: [], unsupported_questions: [], clarity: 5, usefulness: 4, too_long: false, notes: "" };

Deno.test("recheck: old lessons go through the strict reviewer; passes are upgraded, failures hidden", async () => {
  const db = world();
  const seen: AiRequest[] = [];
  const out = [R(good), R({ ...good, usefulness: 3 })];
  const r = await recheckLessons(asDb(db), { callAI: (_d, req) => (seen.push(req), Promise.resolve(out.shift()!)), max: 5 });
  assertEquals(r.checked, 2);
  const [a, b, c] = db.rows("lesson");
  assertEquals(a.quality_version, 2);
  assertEquals(a.usefulness, 4);
  assertEquals(b.status, "hidden");
  assertEquals(c.status, "approved");
  assertEquals(seen.length, 2, "already-checked lesson skipped");
  assertEquals(seen[0].excludeProviders, ["groq"], "never reviewed by the provider that wrote it");
  assert(seen[0].messages[1].content.includes("Retrying POST"));
});
Deno.test("recheck: reviewer answering differently from the key hides the lesson", async () => {
  const db = world();
  const out = [R({ ...good, answers: [1, true] })];
  await recheckLessons(asDb(db), { callAI: () => Promise.resolve(out.shift()!), max: 1 });
  assertEquals(db.rows("lesson")[0].status, "hidden");
});
Deno.test("recheck: no AI capacity → nothing changes, try again later", async () => {
  const db = world();
  const r = await recheckLessons(asDb(db), { callAI: () => Promise.resolve({ ok: false, reason: "no_budget", attempts: [] }), max: 5 });
  assertEquals(r.checked, 0);
  assert(db.rows("lesson").every((l) => l.status === "approved"));
});
