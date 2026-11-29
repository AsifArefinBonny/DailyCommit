import type { Db } from "../db.ts";

/** Hide when at least this many people found it not useful and they outnumber those who did. */
const HIDE_AFTER_DOWNS = 2;

/**
 * Records one person's "was this useful?" vote (one vote per person per lesson, re-voting replaces it).
 * Learners are the final judges of quality: the owner's 👎 hides a lesson at once (editor's call);
 * otherwise 2+ 👎 that outnumber 👍 hide it. The bank planner then writes a better replacement.
 */
export async function rateLesson(
  db: Db, userId: string, lessonId: string, useful: boolean, opts: { isOwner: boolean },
): Promise<{ hidden: boolean }> {
  const { data: l } = await db.from("lesson").select("id, status").eq("id", lessonId).maybeSingle();
  if (!l) return { hidden: false };
  await db.from("lesson_rating").upsert(
    { user_id: userId, lesson_id: lessonId, useful, created_at: new Date().toISOString() },
    { onConflict: "user_id,lesson_id" },
  );
  const { data: votes } = await db.from("lesson_rating").select("useful").eq("lesson_id", lessonId);
  const v = (votes ?? []) as { useful: boolean }[];
  const downs = v.filter((x) => !x.useful).length;
  const ups = v.length - downs;
  const hide = (opts.isOwner && !useful) || (downs >= HIDE_AFTER_DOWNS && downs > ups);
  if (hide && (l as { status: string }).status === "approved") {
    await db.from("lesson").update({ status: "hidden" }).eq("id", lessonId);
    return { hidden: true };
  }
  return { hidden: false };
}
