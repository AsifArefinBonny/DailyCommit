import type { Db } from "../db.ts";

// AI study rivals: always shown as "🤖 Name (AI)". They learn like people do — imperfectly:
// they miss questions (skill), skip some days (consistency), and study at different hours.
export const RIVALS = [
  { name: "Ada", field: "qa", emoji: "🧪", bio: "QA engineer who loves boundary cases", skill: 0.78, consistency: 0.82 },
  { name: "Ravi", field: "automation", emoji: "🤖", bio: "SDET building Playwright suites", skill: 0.74, consistency: 0.75 },
  { name: "Mei", field: "devops", emoji: "⚙️", bio: "Platform engineer, CI/CD tinkerer", skill: 0.7, consistency: 0.7 },
  { name: "Tom", field: "python", emoji: "🐍", bio: "Backend dev learning pytest deeply", skill: 0.66, consistency: 0.68 },
  { name: "Lina", field: "javascript", emoji: "🟨", bio: "Frontend dev moving into testing", skill: 0.62, consistency: 0.78 },
  { name: "Omar", field: "ai", emoji: "🧠", bio: "ML engineer curious about evals", skill: 0.8, consistency: 0.6 },
  { name: "Sara", field: "data", emoji: "🗄️", bio: "Data analyst sharpening SQL", skill: 0.72, consistency: 0.72 },
  { name: "Ken", field: "security", emoji: "🔐", bio: "AppSec engineer, OWASP fan", skill: 0.76, consistency: 0.65 },
];

export interface PlannedLesson { hour: number; correct: number; xp: number }

function rng(seed: string): () => number {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

/** Deterministic plan of one rival's lessons for a day: 0 on off days, else 1–3, 3 questions each. */
export function planRivalDay(r: { id: string; skill: number; consistency: number }, day: string): PlannedLesson[] {
  const rand = rng(`${r.id}|${day}`);
  if (rand() > r.consistency) return [];
  const n = 1 + (rand() < 0.35 ? 1 : 0) + (rand() < 0.1 ? 1 : 0);
  const out: PlannedLesson[] = [];
  for (let i = 0; i < n; i++) {
    let correct = 0;
    for (let q = 0; q < 3; q++) if (rand() < r.skill) correct++;
    out.push({ hour: Math.floor(6 + rand() * 16), correct, xp: correct * 10 + (correct === 3 ? 20 : 0) });
  }
  return out.sort((a, b) => a.hour - b.hour);
}

/** Records the part of today's plan whose hour has passed (UTC), for every active rival. */
export async function runRivals(db: Db, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const { data } = await db.from("ai_rival").select("id, skill, consistency").eq("active", true);
  let updated = 0;
  for (const r of (data ?? []) as { id: string; skill: number; consistency: number }[]) {
    const done = planRivalDay({ id: r.id, skill: Number(r.skill), consistency: Number(r.consistency) }, day)
      .filter((l) => l.hour <= now.getUTCHours());
    const row = {
      rival_id: r.id, day, lessons: done.length, xp: done.reduce((s, l) => s + l.xp, 0),
      correct: done.reduce((s, l) => s + l.correct, 0), total: done.length * 3,
    };
    await db.from("rival_activity").upsert(row, { onConflict: "rival_id,day" });
    updated++;
  }
  return { updated };
}
