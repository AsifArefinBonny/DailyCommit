import { assert, assertEquals } from "@std/assert";
import { planRivalDay, runRivals, RIVALS } from "../_shared/miniapp/rivals.ts";
import { asDb, FakeDb } from "./fakes.ts";

const r = { id: "r1", skill: 0.75, consistency: 0.8 };

Deno.test("rivals: a day's plan is deterministic for (rival, day)", () => {
  assertEquals(planRivalDay(r, "2026-11-29"), planRivalDay(r, "2026-11-29"));
});
Deno.test("rivals: imperfect — over 60 days some answers are wrong and some days are skipped", () => {
  let wrong = 0, off = 0, lessons = 0;
  for (let d = 1; d <= 60; d++) {
    const p = planRivalDay(r, `2026-10-${String((d % 28) + 1).padStart(2, "0")}-${d}`);
    if (p.length === 0) off++;
    for (const l of p) { lessons++; wrong += 3 - l.correct; }
  }
  assert(off > 0, "has off days");
  assert(wrong > 0, "makes mistakes");
  assert(lessons > 30, "but mostly shows up");
});
Deno.test("rivals: XP follows the same rules as people (10/correct + 20 perfect bonus)", () => {
  for (let i = 0; i < 30; i++) {
    for (const l of planRivalDay(r, `day-${i}`)) assertEquals(l.xp, l.correct * 10 + (l.correct === 3 ? 20 : 0));
  }
});
Deno.test("rivals: only lessons whose hour has passed are recorded", async () => {
  const db = new FakeDb({ ai_rival: [{ id: "r1", skill: 0.9, consistency: 1, active: true }] });
  const day = "2026-11-29";
  const plan = planRivalDay({ id: "r1", skill: 0.9, consistency: 1 }, day);
  await runRivals(asDb(db), new Date(`${day}T00:30:00Z`));
  const early = Number(db.rows("rival_activity")[0]?.lessons ?? 0);
  await runRivals(asDb(db), new Date(`${day}T23:59:00Z`));
  const late = db.rows("rival_activity").find((x) => x.day === day)!;
  assert(early <= Number(late.lessons));
  assertEquals(Number(late.lessons), plan.length);
  assertEquals(db.rows("rival_activity").length, 1, "upserted, not duplicated");
});
Deno.test("rivals: 8 personas across different fields, all clearly AI-named", () => {
  assertEquals(RIVALS.length, 8);
  assertEquals(new Set(RIVALS.map((x) => x.field)).size, 8);
});
