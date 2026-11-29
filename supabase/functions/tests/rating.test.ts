import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rateLesson } from "../_shared/lesson/rating.ts";
import { asDb, FakeDb } from "./fakes.ts";

function world() {
  return new FakeDb({
    lesson: [{ id: "L1", title: "Idempotency", status: "approved", topic_id: "t1" }],
    lesson_rating: [],
  });
}

Deno.test("rating: a 👍 is stored and the lesson stays live", async () => {
  const db = world();
  const r = await rateLesson(asDb(db), "u1", "L1", true, { isOwner: false });
  assertEquals(r.hidden, false);
  assertEquals(db.rows("lesson_rating").length, 1);
  assertEquals(db.rows("lesson")[0].status, "approved");
});
Deno.test("rating: re-rating replaces the earlier vote (one vote per person)", async () => {
  const db = world();
  await rateLesson(asDb(db), "u1", "L1", true, { isOwner: false });
  await rateLesson(asDb(db), "u1", "L1", false, { isOwner: false });
  assertEquals(db.rows("lesson_rating").length, 1);
  assertEquals(db.rows("lesson_rating")[0].useful, false);
});
Deno.test("rating: the owner's 👎 hides a lesson right away (editor's call)", async () => {
  const db = world();
  const r = await rateLesson(asDb(db), "owner", "L1", false, { isOwner: true });
  assertEquals(r.hidden, true);
  assertEquals(db.rows("lesson")[0].status, "hidden");
});
Deno.test("rating: two learners' 👎 outweighing 👍 hides the lesson", async () => {
  const db = world();
  await rateLesson(asDb(db), "a", "L1", true, { isOwner: false });
  await rateLesson(asDb(db), "b", "L1", false, { isOwner: false });
  assertEquals(db.rows("lesson")[0].status, "approved", "1 down vs 1 up: keep");
  await rateLesson(asDb(db), "c", "L1", false, { isOwner: false });
  assertEquals(db.rows("lesson")[0].status, "hidden");
});
Deno.test("rating: unknown lesson is ignored", async () => {
  const db = world();
  const r = await rateLesson(asDb(db), "u1", "nope", false, { isOwner: true });
  assertEquals(r.hidden, false);
  assertEquals(db.rows("lesson_rating").length, 0);
});
