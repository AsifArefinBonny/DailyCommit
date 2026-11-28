import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { body, choices, type StepRow } from "../_shared/bot/render.ts";
import { LessonDraftSchema } from "../_shared/lesson/schema.ts";

const long = "Use a contract test that pins the response schema between the two services";
const step = (options: string[]): StepRow => ({
  id: "s", lesson_id: "l", idx: 1, widget: "mcq", content: { prompt: "Best fix?", options }, answer: 0, why: null, option_whys: null,
});

Deno.test("render: short options are button labels", () => {
  assertEquals(choices(step(["Yes", "No"])).map(([l]) => l), ["Yes", "No"]);
});
Deno.test("render: long options are listed as A/B/C in the text with letter buttons", () => {
  const s = step([long, "Retry the request", "Ignore it"]);
  assertEquals(choices(s).map(([l]) => l), ["A", "B", "C"]);
  const b = body(s);
  assertStringIncludes(b, `A) ${long}`);
  assertStringIncludes(b, "C) Ignore it");
});
Deno.test("schema: options up to 120 chars and concepts up to 80 are allowed", () => {
  const l = JSON.parse(Deno.readTextFileSync(new URL("./fixtures/lesson_valid.json", import.meta.url)));
  l.steps[1].options[1] = "x".repeat(120);
  l.steps[1].concept = "c".repeat(80);
  assert(LessonDraftSchema.safeParse(l).success);
  l.steps[1].options[1] = "x".repeat(121);
  assert(!LessonDraftSchema.safeParse(l).success);
});
