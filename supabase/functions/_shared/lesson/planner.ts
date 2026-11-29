import type { Db } from "../db.ts";

const OPEN_STATES = ["write", "review", "revise", "rereview"];
const MAX_RECENT_FAILURES = 3;
type Level = "beginner" | "intermediate" | "advanced";

export interface PlanOpts {
  /** approved lessons per topic not yet completed by all followers */
  target?: number;
  maxNewJobs?: number;
  /** stop creating jobs while this many are already open */
  maxOpenJobs?: number;
}

interface TopicRow { id: string; weight: number; source?: string }
interface UserTopicRow { user_id: string; topic_id: string; level: Level }
interface LessonRow { id: string; topic_id: string; level: Level }
interface JobRow { topic_id: string; level: Level }
interface UserLessonRow { user_id: string; lesson_id: string; completed_at: string | null }

/**
 * Creates bank_lesson jobs where stock is lowest relative to demand.
 * Demand = followers (active users) × topic weight; with no users yet every active topic counts once.
 */
export async function planBankJobs(
  db: Db,
  opts: PlanOpts = {},
): Promise<{ created: { topicId: string; level: Level }[] }> {
  const target = opts.target ?? 14;
  const maxNew = opts.maxNewJobs ?? 3;
  const maxOpen = opts.maxOpenJobs ?? 6;

  const { data: openJobs } = await db.from("ai_job").select("topic_id, level").in("state", OPEN_STATES);
  const open = (openJobs ?? []) as JobRow[];
  if (open.length >= maxOpen) return { created: [] };

  // Stop feeding (topic, level) pairs that keep failing — they only burn free quota.
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const { data: badJobs } = await db.from("ai_job").select("topic_id, level, updated_at")
    .in("state", ["failed", "rejected"]).gte("updated_at", dayAgo);
  const failCount = new Map<string, number>();
  for (const j of (badJobs ?? []) as JobRow[]) failCount.set(`${j.topic_id}|${j.level}`, (failCount.get(`${j.topic_id}|${j.level}`) ?? 0) + 1);
  const struggling = (topicId: string, level: Level) => (failCount.get(`${topicId}|${level}`) ?? 0) >= MAX_RECENT_FAILURES;

  const [{ data: topics }, { data: users }, { data: follows }, { data: lessons }, { data: done }] = await Promise.all([
    db.from("topic").select("id, weight, source").eq("status", "active"),
    db.from("app_user").select("id").eq("paused", false),
    db.from("user_topic").select("user_id, topic_id, level"),
    db.from("lesson").select("id, topic_id, level").eq("status", "approved"),
    db.from("user_lesson").select("user_id, lesson_id, completed_at"),
  ]);
  const activeUsers = new Set(((users ?? []) as { id: string }[]).map((u) => u.id));
  const follow = ((follows ?? []) as UserTopicRow[]).filter((f) => activeUsers.has(f.user_id));
  const completedBy = new Map<string, Set<string>>();
  for (const ul of (done ?? []) as UserLessonRow[]) {
    if (!ul.completed_at) continue;
    if (!completedBy.has(ul.lesson_id)) completedBy.set(ul.lesson_id, new Set());
    completedBy.get(ul.lesson_id)!.add(ul.user_id);
  }

  const candidates: { topicId: string; level: Level; score: number }[] = [];
  // "What's new" topics are written only from fact-checked news, never as generic bank lessons
  for (const t of ((topics ?? []) as TopicRow[]).filter((x) => x.source !== "news")) {
    const followers = follow.filter((f) => f.topic_id === t.id);
    const levelShare = new Map<Level, number>();
    if (followers.length === 0) levelShare.set("intermediate", 1);
    else for (const f of followers) levelShare.set(f.level, (levelShare.get(f.level) ?? 0) + 1 / followers.length);
    const demand = (activeUsers.size === 0 ? 1 : followers.length) * Number(t.weight ?? 1);
    if (demand <= 0) continue;

    for (const [level, share] of levelShare) {
      const levelTarget = Math.max(1, Math.round(target * share));
      const stock = ((lessons ?? []) as LessonRow[]).filter((l) => {
        if (l.topic_id !== t.id || l.level !== level) return false;
        if (followers.length === 0) return true;
        const by = completedBy.get(l.id);
        return !by || !followers.every((f) => by.has(f.user_id));
      }).length;
      const queued = open.filter((j) => j.topic_id === t.id && j.level === level).length;
      const deficit = levelTarget - stock - queued;
      if (deficit > 0 && !struggling(t.id, level)) candidates.push({ topicId: t.id, level, score: (deficit / levelTarget) * demand });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const pick = candidates.slice(0, Math.min(maxNew, maxOpen - open.length));
  if (pick.length) {
    await db.from("ai_job").insert(pick.map((c) => ({
      kind: "bank_lesson", topic_id: c.topicId, level: c.level, state: "write", priority: 0, attempts: 0,
    })));
  }
  return { created: pick.map(({ topicId, level }) => ({ topicId, level })) };
}
