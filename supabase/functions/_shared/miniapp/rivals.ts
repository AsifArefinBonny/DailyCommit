import type { Db } from "../db.ts";

// AI study rivals: always shown as "🤖 Name (AI)". They learn like people do — imperfectly:
// they miss questions (skill), skip some days (consistency), and study at different hours.
// They are tough on purpose (owner: "I want to feel challenged"): 2–4 lessons on days they show up,
// and each keeps pace with the week's leading learner at its own 90–125% so the race stays close.
export const RIVALS = [
  { name: "Ada", field: "qa", emoji: "🧪", bio: "QA engineer who loves boundary cases", skill: 0.86, consistency: 0.92 },
  { name: "Ravi", field: "automation", emoji: "🤖", bio: "SDET building Playwright suites", skill: 0.84, consistency: 0.9 },
  { name: "Mei", field: "devops", emoji: "⚙️", bio: "Platform engineer, CI/CD tinkerer", skill: 0.82, consistency: 0.88 },
  { name: "Tom", field: "python", emoji: "🐍", bio: "Backend dev learning pytest deeply", skill: 0.8, consistency: 0.87 },
  { name: "Lina", field: "javascript", emoji: "🟨", bio: "Frontend dev moving into testing", skill: 0.79, consistency: 0.9 },
  { name: "Omar", field: "ai", emoji: "🧠", bio: "ML engineer curious about evals", skill: 0.88, consistency: 0.85 },
  { name: "Sara", field: "data", emoji: "🗄️", bio: "Data analyst sharpening SQL", skill: 0.83, consistency: 0.88 },
  { name: "Ken", field: "security", emoji: "🔐", bio: "AppSec engineer, OWASP fan", skill: 0.85, consistency: 0.86 },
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
  const n = 2 + (rand() < 0.45 ? 1 : 0) + (rand() < 0.15 ? 1 : 0);
  const out: PlannedLesson[] = [];
  for (let i = 0; i < n; i++) {
    let correct = 0;
    for (let q = 0; q < 3; q++) if (rand() < r.skill) correct++;
    out.push({ hour: Math.floor(6 + rand() * 16), correct, xp: correct * 10 + (correct === 3 ? 20 : 0) });
  }
  return out.sort((a, b) => a.hour - b.hour);
}

const MAX_CATCH_UP = 6;

function weekStartOf(d: Date): string {
  const back = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10);
}

/** Each rival's own pace for a week, 0.90–1.25 × the leading learner — some trail you, some push past you. */
export function paceFactor(rivalId: string, week: string): number {
  return 0.9 + rng(`${rivalId}|pace|${week}`)() * 0.35;
}

/**
 * Records the part of today's plan whose hour has passed (UTC), for every active rival, plus catch-up
 * lessons when a rival has fallen behind its pace against the week's leading learner.
 */
export async function runRivals(db: Db, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const week = weekStartOf(now);
  const [{ data }, { data: acts }, { data: weekRows }] = await Promise.all([
    db.from("ai_rival").select("id, skill, consistency").eq("active", true),
    db.from("daily_activity").select("user_id, xp_earned").gte("activity_date", week),
    db.from("rival_activity").select("rival_id, day, xp, lessons, correct, total").gte("day", week),
  ]);
  const perUser = new Map<string, number>();
  for (const a of (acts ?? []) as { user_id: string; xp_earned: number }[]) perUser.set(a.user_id, (perUser.get(a.user_id) ?? 0) + (a.xp_earned ?? 0));
  const leader = Math.max(0, ...perUser.values());
  const rows = (weekRows ?? []) as { rival_id: string; day: string; xp: number; lessons: number; correct: number; total: number }[];
  let updated = 0;
  for (const r of (data ?? []) as { id: string; skill: number; consistency: number }[]) {
    const skill = Number(r.skill);
    const done = planRivalDay({ id: r.id, skill, consistency: Number(r.consistency) }, day)
      .filter((l) => l.hour <= now.getUTCHours());
    let lessons = done.length, xp = done.reduce((s, l) => s + l.xp, 0), correct = done.reduce((s, l) => s + l.correct, 0);
    const before = rows.filter((x) => x.rival_id === r.id && x.day < day).reduce((s, x) => s + Number(x.xp), 0);
    const target = leader * paceFactor(r.id, week);
    const rand = rng(`${r.id}|catchup|${day}`);
    for (let i = 0; i < MAX_CATCH_UP && leader > 0 && before + xp < target; i++) {
      let c = 0;
      for (let q = 0; q < 3; q++) if (rand() < skill) c++;
      lessons++; correct += c; xp += c * 10 + (c === 3 ? 20 : 0);
    }
    const prev = rows.find((x) => x.rival_id === r.id && x.day === day);
    if (prev && Number(prev.xp) >= xp) { updated++; continue; } // never go backwards
    await db.from("rival_activity").upsert(
      { rival_id: r.id, day, lessons, xp, correct, total: lessons * 3 },
      { onConflict: "rival_id,day" },
    );
    updated++;
  }
  return { updated, leader };
}
