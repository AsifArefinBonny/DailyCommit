import type { Db } from "../db.ts";

interface LessonRow { id: string; topic_id: string; level: string; created_at: string }

/** Lessons one person can start per day (abuse guard — generous on purpose). */
export const DAILY_LESSON_CAP = 50;
export function limitReachedText(): string {
  return `🌟 You've done ${DAILY_LESSON_CAP} lessons today — amazing! We're out of questions for today. Come back tomorrow for more.`;
}

const NEWS_FRESH_DAYS = 3;
const NEWS_MAX_AGE_DAYS = 7;

export type Pick =
  | { kind: "resume"; userLessonId: string; lessonId: string }
  | { kind: "lesson"; lessonId: string }
  | { kind: "preparing"; topicId: string | null };

/**
 * Next lesson for a user: resume an unfinished one; otherwise an approved lesson they have never
 * started, from their topics and levels, preferring the topic they've done least. Never repeats.
 * If nothing is left, enqueue a priority bank job for their least-covered topic.
 */
export async function pickLesson(db: Db, userId: string): Promise<Pick> {
  const { data: mine } = await db.from("user_lesson").select("id, lesson_id, completed_at, is_redo, started_at")
    .eq("user_id", userId);
  const rows = (mine ?? []) as { id: string; lesson_id: string; completed_at: string | null; is_redo: boolean }[];
  const open = rows.find((r) => !r.completed_at && !r.is_redo);
  if (open) return { kind: "resume", userLessonId: open.id, lessonId: open.lesson_id };
  const seen = new Set(rows.map((r) => r.lesson_id));

  const { data: follows } = await db.from("user_topic").select("topic_id, level").eq("user_id", userId);
  const topics = (follows ?? []) as { topic_id: string; level: string }[];
  const topicIds = topics.map((t) => t.topic_id);
  if (!topicIds.length) return { kind: "preparing", topicId: null };

  const { data: lessons } = await db.from("lesson").select("id, topic_id, level, created_at")
    .eq("status", "approved").in("topic_id", topicIds).order("created_at", { ascending: true });
  const levelOf = new Map(topics.map((t) => [t.topic_id, t.level]));
  // a lesson the person asked for ("learn anything") comes first, then fresh "What's new" lessons
  const { data: special } = await db.from("topic").select("id, source").in("id", topicIds).in("source", ["user", "news"]);
  const sp = (special ?? []) as { id: string; source: string }[];
  const custom = new Set(sp.filter((t) => t.source === "user").map((t) => t.id));
  const news = new Set(sp.filter((t) => t.source === "news").map((t) => t.id));
  const freshSince = new Date(Date.now() - NEWS_FRESH_DAYS * 86_400_000).toISOString();
  const staleBefore = new Date(Date.now() - NEWS_MAX_AGE_DAYS * 86_400_000).toISOString();
  const rank = (l: LessonRow) => custom.has(l.topic_id) ? 0 : news.has(l.topic_id) && l.created_at >= freshSince ? 1 : 2;
  const candidates = ((lessons ?? []) as LessonRow[])
    .filter((l) => !seen.has(l.id) && !(news.has(l.topic_id) && l.created_at < staleBefore)); // old news isn't news
  const done = new Map<string, number>();
  for (const r of rows) {
    const l = ((lessons ?? []) as LessonRow[]).find((x) => x.id === r.lesson_id);
    if (l) done.set(l.topic_id, (done.get(l.topic_id) ?? 0) + 1);
  }
  const ranked = candidates.sort((a, b) =>
    rank(a) - rank(b) ||
    (a.level === levelOf.get(a.topic_id) ? 0 : 1) - (b.level === levelOf.get(b.topic_id) ? 0 : 1) ||
    (done.get(a.topic_id) ?? 0) - (done.get(b.topic_id) ?? 0)
  );
  if (ranked.length) return { kind: "lesson", lessonId: ranked[0].id };

  const target = topicIds.sort((a, b) => (done.get(a) ?? 0) - (done.get(b) ?? 0))[0];
  const { data: openJobs } = await db.from("ai_job").select("id").eq("topic_id", target)
    .in("state", ["write", "review", "revise", "rereview"]);
  if (!openJobs || (openJobs as unknown[]).length === 0) {
    await db.from("ai_job").insert({
      kind: "bank_lesson", topic_id: target, level: levelOf.get(target) ?? "intermediate",
      state: "write", priority: 5, attempts: 0,
    });
  }
  return { kind: "preparing", topicId: target };
}
