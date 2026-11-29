import { assert, assertEquals, assertFalse, assertStringIncludes } from "@std/assert";
import { interactiveSteps, LessonDraftSchema, ReviewResultSchema } from "../_shared/lesson/schema.ts";
import { answersMatch, keyOf, normalizeAnswer } from "../_shared/lesson/grade.ts";
import { reviewerPrompt, revisePrompt, writerPrompt } from "../_shared/lesson/prompts.ts";

const valid = JSON.parse(Deno.readTextFileSync(new URL("./fixtures/lesson_valid.json", import.meta.url)));
const clone = () => structuredClone(valid);
const bad = (mut: (l: typeof valid) => void) => {
  const l = clone();
  mut(l);
  return LessonDraftSchema.safeParse(l).success;
};

// ---- schema: accepts ---------------------------------------------------------
Deno.test("schema: valid fixture parses", () => {
  const r = LessonDraftSchema.safeParse(valid);
  assert(r.success, JSON.stringify(!r.success && r.error.issues));
});
Deno.test("schema: code_predict and diagram_label accepted", () => {
  const l = clone();
  l.steps[4] = {
    widget: "code_predict", prompt: "What prints?", code: "print(len([1,2,3]))", language: "python",
    options: ["3", "2"], option_whys: ["", "len counts all three items."], answer: 0, why: "len counts items.", concept: "len",
  };
  l.steps[3] = ({
    widget: "diagram_label", prompt: "Which box retries?", diagram_mermaid: "graph TD\n A[Client] --> B[API]",
    options: ["Client", "API"], option_whys: ["", "The API only responds; it never retries."], answer: 0, why: "The client retries.", concept: "retries",
  });
  assertEquals(l.steps.length, 5);
  assert(LessonDraftSchema.safeParse(l).success);
});
Deno.test("schema: minimum 3 steps (read + 2 interactive) accepted", () => {
  const l = clone();
  l.steps = l.steps.slice(0, 3);
  assert(LessonDraftSchema.safeParse(l).success);
});

// ---- schema: rejects -----------------------------------------------------------
Deno.test("schema: first step must be read", () => assertFalse(bad((l) => l.steps.reverse())));
Deno.test("schema: 6 steps rejected", () => assertFalse(bad((l) => l.steps.push(l.steps[1]))));
Deno.test("schema: 2 steps rejected", () => assertFalse(bad((l) => (l.steps = l.steps.slice(0, 2)))));
Deno.test("schema: read over 130 words rejected", () =>
  assertFalse(bad((l) => (l.steps[0].text = Array(131).fill("word").join(" ")))));
Deno.test("schema: read of exactly 130 words accepted", () =>
  assert(bad((l) => (l.steps[0].text = Array(130).fill("word").join(" ")))));
Deno.test("schema: a thin first read step (< 45 words) is rejected — teach before testing", () =>
  assertFalse(bad((l) => (l.steps[0].text = Array(30).fill("word").join(" ")))));
Deno.test("review schema: usefulness required; unsupported/outdated default to empty", () => {
  assertFalse(ReviewResultSchema.safeParse({ answers: [], factual_errors: [], clarity: 4, too_long: false, notes: "" }).success);
  const r = ReviewResultSchema.parse({ answers: [], factual_errors: [], clarity: 4, usefulness: "5", too_long: false, notes: "" });
  assertEquals(r.usefulness, 5);
  assertEquals(r.unsupported_questions, []);
  assertEquals(r.outdated, []);
});
Deno.test("prompts: writer requires a rich read step and states today's date for freshness", () => {
  const sys = writerPrompt({ ...wIn, today: "2026-11-29" }).map((m) => m.content).join("\n");
  for (const s of ["60-120 words", "every fact a question needs", "Today is 2026-11-29", "deprecated", "version"]) assertStringIncludes(sys, s);
});
Deno.test("prompts: reviewer checks unsupported questions, outdated content and usefulness", () => {
  const sys = reviewerPrompt(LessonDraftSchema.parse(valid), "2026-11-29")[0].content;
  for (const s of ["unsupported_questions", "outdated", "usefulness", "Today is 2026-11-29"]) assertStringIncludes(sys, s);
});
Deno.test("schema: URL anywhere rejected", () =>
  assertFalse(bad((l) => (l.steps[1].why = "see https://example.com"))));
Deno.test("schema: http URL in title rejected", () =>
  assertFalse(bad((l) => (l.title = "http://x.io lesson"))));
Deno.test("schema: duplicate options rejected", () =>
  assertFalse(bad((l) => (l.steps[1].options = ["A", "A", "B"]))));
Deno.test("schema: duplicate options case-insensitive", () =>
  assertFalse(bad((l) => (l.steps[1].options = ["Yes", "yes ", "No"]))));
Deno.test("schema: fill_blank without ___ rejected", () =>
  assertFalse(bad((l) => (l.steps[4].prompt = "no blank here"))));
Deno.test("schema: fill_blank with two blanks rejected", () =>
  assertFalse(bad((l) => (l.steps[4].prompt = "___ and ___"))));
Deno.test("schema: mcq answer index out of range rejected", () =>
  assertFalse(bad((l) => (l.steps[1].answer = 3))));
Deno.test("schema: mcq with 1 option rejected", () =>
  assertFalse(bad((l) => (l.steps[1].options = ["only"]))));
Deno.test("schema: mcq with 5 options rejected", () =>
  assertFalse(bad((l) => (l.steps[1].options = ["a", "b", "c", "d", "e"]))));
Deno.test("schema: unknown widget rejected", () =>
  assertFalse(bad((l) => (l.steps[1].widget = "essay"))));
Deno.test("schema: only one interactive step rejected", () =>
  assertFalse(bad((l) => (l.steps = [l.steps[0], l.steps[1], { widget: "read", text: "more" }]))));
Deno.test("schema: level must be known", () => assertFalse(bad((l) => (l.level = "expert"))));
Deno.test("schema: estimated_seconds over 300 rejected", () =>
  assertFalse(bad((l) => (l.estimated_seconds = 301))));
Deno.test("schema: title over 60 chars rejected", () =>
  assertFalse(bad((l) => (l.title = "x".repeat(61)))));
Deno.test("schema: code_predict over 12 lines rejected", () =>
  assertFalse(bad((l) => (l.steps[4] = {
    widget: "code_predict", prompt: "?", code: Array(13).fill("x=1").join("\n"), language: "python",
    options: ["a", "b"], answer: 0, why: "w", concept: "c",
  }))));
Deno.test("schema: mermaid diagram over 12 nodes rejected", () =>
  assertFalse(bad((l) => (l.steps[0].diagram_mermaid =
    "graph TD\n" + Array.from({ length: 13 }, (_, i) => `N${i}[n${i}] --> N${i + 1}[n${i + 1}]`).join("\n")))));
Deno.test("schema: unsupported mermaid type rejected", () =>
  assertFalse(bad((l) => (l.steps[0].diagram_mermaid = "pie title X\n \"a\" : 1"))));
Deno.test("schema: order_steps needs 3-5 items", () => {
  assertFalse(bad((l) => (l.steps[3].items = ["a", "b"])));
  assertFalse(bad((l) => (l.steps[3].items = ["a", "b", "c", "d", "e", "f"])));
});
Deno.test("schema: why over 240 chars rejected", () =>
  assertFalse(bad((l) => (l.steps[1].why = "w".repeat(241)))));
Deno.test("schema: interactiveSteps excludes read steps", () => {
  const l = LessonDraftSchema.parse(valid);
  assertEquals(interactiveSteps(l).length, 4);
});

// ---- review schema -----------------------------------------------------------------
Deno.test("review schema: valid review parses", () => {
  assert(ReviewResultSchema.safeParse({
    answers: [0, true, ["a", "b"], 0], factual_errors: [], clarity: 4, usefulness: 4, too_long: false, notes: "",
  }).success);
});
Deno.test("review schema: clarity out of range rejected", () => {
  assertFalse(ReviewResultSchema.safeParse({
    answers: [], factual_errors: [], clarity: 6, usefulness: 4, too_long: false, notes: "",
  }).success);
});

// ---- grading -----------------------------------------------------------------------
Deno.test("grade: normalizeAnswer", () => {
  assertEquals(normalizeAnswer("  Hello   World "), "hello world");
  assertEquals(normalizeAnswer([" A ", "b"]), "a|b");
  assertEquals(normalizeAnswer(2), "2");
});
Deno.test("grade: mcq index match", () => {
  assert(answersMatch("mcq", 1, 1));
  assertFalse(answersMatch("mcq", 1, 2));
  assert(answersMatch("mcq", 1, "1"));
});
Deno.test("grade: true_false accepts strings", () => {
  assert(answersMatch("true_false", true, "True"));
  assert(answersMatch("true_false", false, " false"));
  assertFalse(answersMatch("true_false", true, "yes"));
});
Deno.test("grade: order_steps exact normalized sequence", () => {
  assert(answersMatch("order_steps", ["A", "B"], [" a ", "b"]));
  assertFalse(answersMatch("order_steps", ["A", "B"], ["B", "A"]));
  assertFalse(answersMatch("order_steps", ["A", "B"], ["A"]));
});
Deno.test("grade: null/undefined never match", () => {
  assertFalse(answersMatch("mcq", 0, undefined));
  assertFalse(answersMatch("true_false", true, null));
});
Deno.test("grade: keyOf returns the answer key per widget", () => {
  const l = LessonDraftSchema.parse(valid);
  const [mcq, tf, ord, fill] = interactiveSteps(l);
  assertEquals(keyOf(mcq), 0);
  assertEquals(keyOf(tf), true);
  assertEquals(keyOf(ord), valid.steps[3].items);
  assertEquals(keyOf(fill), 0);
});

// ---- prompts ------------------------------------------------------------------------
const wIn = {
  topicName: "API Testing", field: "qa", concepts: ["idempotency", "status codes"],
  level: "intermediate", avoidTitles: ["Old title A"],
};
Deno.test("prompts: writer prompt includes topic, level, concepts, avoid list, rules", () => {
  const msgs = writerPrompt(wIn);
  const all = msgs.map((m) => m.content).join("\n");
  assertEquals(msgs[0].role, "system");
  for (const s of ["API Testing", "intermediate", "idempotency", "Old title A", "No URLs", "JSON"]) {
    assertStringIncludes(all, s);
  }
});
Deno.test("prompts: writer prompt includes custom request when given", () => {
  const all = writerPrompt({ ...wIn, customRequest: "Kafka consumer groups" }).map((m) => m.content).join("\n");
  assertStringIncludes(all, "Kafka consumer groups");
});
Deno.test("prompts: reviewer never sees answers or explanations", () => {
  const msgs = reviewerPrompt(LessonDraftSchema.parse(valid));
  const user = msgs.find((m) => m.role === "user")!.content;
  assertFalse(user.includes('"answer"'));
  assertFalse(user.includes('"why"'));
  assertFalse(user.includes(valid.steps[1].why));
});
Deno.test("prompts: reviewer sees order_steps items shuffled, not in answer order", () => {
  const msgs = reviewerPrompt(LessonDraftSchema.parse(valid));
  const user = msgs.find((m) => m.role === "user")!.content;
  const items: string[] = valid.steps[3].items;
  assertFalse(user.includes(JSON.stringify(items)), "items leaked in correct order");
  for (const it of items) assertStringIncludes(user, it);
});
Deno.test("prompts: revise prompt names mismatched steps and reviewer notes", () => {
  const all = revisePrompt(LessonDraftSchema.parse(valid), {
    answers: [1, true, [], 0], factual_errors: ["PUT claim is wrong"], clarity: 3, usefulness: 4, unsupported_questions: [], outdated: [], too_long: false, notes: "tighten",
  }, [1]).map((m) => m.content).join("\n");
  assertStringIncludes(all, "PUT claim is wrong");
  assertStringIncludes(all, "tighten");
  assertStringIncludes(all, "step 2");
});

// ---- prompt quality bar (owner: lessons are the main asset) ---------------------------
Deno.test("prompts: writer sets a concrete quality bar", () => {
  const sys = writerPrompt(wIn)[0].content;
  for (const s of ["real-world", "misconception", "one takeaway", "concrete example", "senior engineer"]) {
    assertStringIncludes(sys, s);
  }
});
Deno.test("prompts: writer adapts tone to level", () => {
  const b = writerPrompt({ ...wIn, level: "beginner" }).map((m) => m.content).join("\n");
  const a = writerPrompt({ ...wIn, level: "advanced" }).map((m) => m.content).join("\n");
  assertStringIncludes(b, "no jargon without a definition");
  assertStringIncludes(a, "edge cases");
});
Deno.test("prompts: reviewer checklist covers ambiguity, outdated facts, weak distractors", () => {
  const sys = reviewerPrompt(LessonDraftSchema.parse(valid))[0].content;
  for (const s of ["ambiguous", "outdated", "distractor", "more than one correct"]) assertStringIncludes(sys, s);
});

// ---- per-option explanations + spot_bug (owner: show why a wrong answer is wrong) -----------
Deno.test("schema: choice steps need one explanation per wrong option", () => {
  assertFalse(bad((l) => delete l.steps[1].option_whys));
  assertFalse(bad((l) => (l.steps[1].option_whys = ["", "only one"])));
  assertFalse(bad((l) => (l.steps[1].option_whys = ["", "", "x"])), "every wrong option needs text");
});
Deno.test("schema: spot_bug step accepted; bug line must exist", () => {
  const code = "def total(xs):\n    s = 0\n    for x in xs:\n        s = x\n    return s";
  const step = { widget: "spot_bug", prompt: "Tap the buggy line", code, language: "python", bug_line: 4,
    why: "It overwrites the sum instead of adding.", concept: "accumulators",
    line_whys: { "2": "Initialising to 0 is correct.", "5": "Returning s is fine; s is just wrong." } };
  assert(bad((l) => (l.steps[3] = step)));
  assertFalse(bad((l) => (l.steps[3] = { ...step, bug_line: 9 })));
});
Deno.test("grade: spot_bug compares line numbers", () => {
  assert(answersMatch("spot_bug", 4, 4));
  assert(answersMatch("spot_bug", 4, "4"));
  assertFalse(answersMatch("spot_bug", 4, 3));
});
Deno.test("prompts: writer asks for per-option explanations and documents spot_bug", () => {
  const sys = writerPrompt(wIn)[0].content;
  assertStringIncludes(sys, "option_whys");
  assertStringIncludes(sys, "spot_bug");
});
Deno.test("prompts: reviewer sees numbered code lines for spot_bug but not the answer", () => {
  const l = clone();
  l.steps[3] = { widget: "spot_bug", prompt: "Tap the buggy line", code: "a = 1\nb = a +\nprint(b)", language: "python",
    bug_line: 2, why: "Incomplete expression.", concept: "syntax", line_whys: {} };
  const user = reviewerPrompt(LessonDraftSchema.parse(l)).find((m) => m.role === "user")!.content;
  assertStringIncludes(user, "2: b = a +");
  assertFalse(user.includes("bug_line"));
  assertFalse(user.includes("line_whys"));
});
