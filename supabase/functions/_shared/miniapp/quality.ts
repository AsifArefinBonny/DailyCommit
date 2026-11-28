import type { Db } from "../db.ts";
import { type AiRequest, type AiResult, callAI } from "../ai/router.ts";
import { extractJson } from "../ai/json.ts";
import type { StepRow } from "../bot/render.ts";

const MIN_ANSWERS = 10;
const MISS_RATE = 0.7;
const BUG_REPORTS = 3;

/**
 * An AI tester (one of the labelled rival personas) takes a random approved lesson blind and files
 * honest feedback — bugs, confusing questions, ideas — tagged source='ai_tester' (never as a user).
 */
export async function runAiTester(
  db: Db,
  deps: { callAI?: (db: Db, r: AiRequest) => Promise<AiResult>; random?: () => number } = {},
) {
  const ai = deps.callAI ?? ((d, r) => callAI(d, r));
  const rnd = deps.random ?? Math.random;
  const { data: rivals } = await db.from("ai_rival").select("name, field, bio").eq("active", true);
  const { data: lessons } = await db.from("lesson").select("id, title").eq("status", "approved").limit(500);
  const rv = (rivals ?? []) as { name: string; field: string; bio: string }[];
  const ls = (lessons ?? []) as { id: string; title: string }[];
  if (!rv.length || !ls.length) return { filed: 0 };
  const persona = rv[Math.floor(rnd() * rv.length)];
  const lesson = ls[Math.floor(rnd() * ls.length)];
  const { data: st } = await db.from("lesson_step").select("*").eq("lesson_id", lesson.id).order("idx", { ascending: true });
  const steps = (st ?? []) as StepRow[];
  const blind = steps.map((s) => ({ idx: s.idx, widget: s.widget, ...s.content })); // no answers, whys or option_whys

  const r = await ai(db, {
    purpose: "on_demand", bucket: "on_demand", role: "helper", json: true,
    messages: [
      {
        role: "system",
        content: `You are ${persona.name}, an AI test learner (${persona.bio}). Take this micro-lesson like a real ` +
          "learner would — you may get things wrong. Then report honestly as a product tester: any bug (wrong " +
          "answer, broken formatting, typo, ambiguity), steps that confused you, and one concrete improvement idea. " +
          'Output ONLY JSON: {"answers": [...], "confusing_steps": [idx...], "bug": string|null, "idea": string|null}. ' +
          "Use null when you have nothing real to report — do not invent problems.",
      },
      { role: "user", content: `Lesson: ${lesson.title}\n${JSON.stringify(blind)}` },
    ],
  });
  if (!r.ok) return { filed: 0 };
  const j = extractJson(r.text) as { bug?: string | null; idea?: string | null; confusing_steps?: number[] } | null;
  if (!j) return { filed: 0 };
  let filed = 0;
  const add = async (type: "bug" | "idea", text: string) => {
    await db.from("feedback").insert({
      user_id: null, type, source: "ai_tester", lesson_id: lesson.id, status: "new",
      message: `[${persona.name}, AI tester] ${text}`.slice(0, 2000),
    });
    filed++;
  };
  const confusing = (j.confusing_steps ?? []).filter((n) => Number.isInteger(n)).slice(0, 5);
  if (typeof j.bug === "string" && j.bug.trim()) {
    await add("bug", j.bug.trim() + (confusing.length ? ` (confusing steps: ${confusing.join(", ")})` : ""));
  }
  if (typeof j.idea === "string" && j.idea.trim()) await add("idea", j.idea.trim());
  return { filed, lesson: lesson.id, persona: persona.name };
}

/** Hides lessons real learners show are broken; each becomes an Issue for the owner. */
export async function runQualityCheck(db: Db) {
  const { data: lessons } = await db.from("lesson").select("id, title").eq("status", "approved");
  let hidden = 0;
  for (const l of (lessons ?? []) as { id: string; title: string }[]) {
    const { data: steps } = await db.from("lesson_step").select("id, idx").eq("lesson_id", l.id);
    let reason: string | null = null;
    for (const s of (steps ?? []) as { id: string; idx: number }[]) {
      const { data: att } = await db.from("step_attempt").select("user_id, user_lesson_id, is_correct").eq("step_id", s.id);
      const rows = (att ?? []) as { user_id: string; user_lesson_id: string | null; is_correct: boolean }[];
      const ulIds = [...new Set(rows.map((r) => r.user_lesson_id).filter(Boolean))] as string[];
      const { data: uls } = ulIds.length ? await db.from("user_lesson").select("id, is_redo").in("id", ulIds) : { data: [] };
      const redo = new Set(((uls ?? []) as { id: string; is_redo: boolean }[]).filter((x) => x.is_redo).map((x) => x.id));
      const firstByUser = new Map<string, boolean>(); // one first-try answer per distinct learner
      for (const r of rows) if (!redo.has(r.user_lesson_id ?? "") && !firstByUser.has(r.user_id)) firstByUser.set(r.user_id, r.is_correct);
      const a = [...firstByUser.values()].map((is_correct) => ({ is_correct }));
      if (a.length >= MIN_ANSWERS) {
        const miss = a.filter((x) => !x.is_correct).length / a.length;
        if (miss > MISS_RATE) {
          reason = `step ${s.idx + 1} missed by ${Math.round(miss * 100)}% of ${a.length} learners`;
          break;
        }
      }
    }
    if (!reason) {
      const { data: bugs } = await db.from("feedback").select("user_id").eq("lesson_id", l.id).eq("type", "bug").eq("source", "user");
      const n = new Set(((bugs ?? []) as { user_id: string }[]).map((b) => b.user_id)).size;
      if (n >= BUG_REPORTS) reason = `${n} learners reported bugs`;
    }
    if (!reason) continue;
    await db.from("lesson").update({ status: "hidden" }).eq("id", l.id);
    await db.from("app_error").insert({
      source: "quality", message: `Lesson hidden: “${l.title}” — ${reason}`, context: { lesson_id: l.id, reason },
    });
    hidden++;
  }
  return { hidden };
}
