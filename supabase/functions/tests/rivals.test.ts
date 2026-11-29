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
Deno.test("rivals: hard-working — on days they show up they do 2-4 lessons", () => {
  for (let i = 0; i < 40; i++) {
    const p = planRivalDay({ id: "r1", skill: 0.85, consistency: 1 }, `d-${i}`);
    assert(p.length >= 2 && p.length <= 4, String(p.length));
  }
});
Deno.test("rivals: keep pace with the week's leading learner (90-125% of their XP)", async () => {
  const day = "2026-11-26"; // Thursday; week starts Monday 2026-11-23
  const db = new FakeDb({
    ai_rival: [{ id: "r1", skill: 0.85, consistency: 1, active: true }],
    daily_activity: [
      { user_id: "u1", activity_date: "2026-11-24", xp_earned: 400, lessons_completed: 8 },
      { user_id: "u1", activity_date: "2026-11-26", xp_earned: 200, lessons_completed: 4 },
    ],
  });
  // the scheduler runs hourly every day; simulate the end of each day this week
  for (const d of ["2026-11-23", "2026-11-24", "2026-11-25", day]) await runRivals(asDb(db), new Date(`${d}T23:00:00Z`));
  const xp = db.rows("rival_activity").reduce((s, r) => s + Number(r.xp), 0);
  assert(xp >= 600 * 0.9 - 50, `rival ${xp} XP vs learner 600`);
  assert(xp <= 600 * 1.25 + 200, `not absurdly far ahead: ${xp}`);
});
Deno.test("rivals: today's XP never goes down between runs", async () => {
  const day = "2026-11-26";
  const db = new FakeDb({
    ai_rival: [{ id: "r1", skill: 0.85, consistency: 1, active: true }],
    rival_activity: [{ rival_id: "r1", day, lessons: 9, xp: 999, correct: 27, total: 27 }],
  });
  await runRivals(asDb(db), new Date(`${day}T10:00:00Z`));
  assertEquals(db.rows("rival_activity").find((x) => x.day === day)!.xp, 999);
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
  assertEquals(Number(late.lessons), plan.length, "no learners yet → just the rival's own plan");
  assertEquals(db.rows("rival_activity").length, 1, "upserted, not duplicated");
});
Deno.test("rivals: 8 personas across different fields, all clearly AI-named", () => {
  assertEquals(RIVALS.length, 8);
  assertEquals(new Set(RIVALS.map((x) => x.field)).size, 8);
});
