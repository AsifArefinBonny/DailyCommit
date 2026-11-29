import type { Db } from "../db.ts";
import { type AiRequest, type AiResult, callAI } from "../ai/router.ts";
import { extractJson } from "../ai/json.ts";
import type { LessonDraft } from "./schema.ts";
import { ReviewResultSchema } from "./schema.ts";
import { reviewerPrompt } from "./prompts.ts";
import { mismatchesOf, passesGate, QUALITY_VERSION, summary } from "./pipeline.ts";

interface StepRow {
  idx: number; widget: string; content: Record<string, unknown>; answer: unknown; why: string | null;
  concept_tag?: string | null; diagram_mermaid?: string | null;
}

/** Rebuilds a draft (with answer keys) from stored rows so the reviewer can re-check it. */
function draftOf(l: { title: string; level: string }, rows: StepRow[]): LessonDraft {
  const steps = rows.sort((a, b) => a.idx - b.idx).map((r) => {
    if (r.widget === "read") return { widget: "read", text: String(r.content.text ?? ""), diagram_mermaid: r.diagram_mermaid ?? undefined };
    const base = { ...r.content, widget: r.widget, why: r.why ?? "", concept: r.concept_tag ?? "" };
    if (r.widget === "spot_bug") return { ...base, bug_line: r.answer };
    if (r.widget === "order_steps") return base; // items are stored in the correct order
    return { ...base, answer: r.answer };
  });
  return { title: l.title, level: l.level, estimated_seconds: 180, steps } as unknown as LessonDraft;
}

/**
 * Re-reviews lessons approved under an older, looser quality bar with today's strict reviewer.
 * Pass → upgraded to the current quality version; fail → hidden (the bank planner writes a better one).
 */
export async function recheckLessons(
  db: Db,
  deps: { callAI?: (db: Db, r: AiRequest) => Promise<AiResult>; max?: number } = {},
): Promise<{ checked: number; hidden: string[]; kept: number }> {
  const ai = deps.callAI ?? ((d, r) => callAI(d, r));
  const { data } = await db.from("lesson").select("id, title, level, writer_provider, quality_version")
    .eq("status", "approved").lt("quality_version", QUALITY_VERSION).limit(deps.max ?? 2);
  const lessons = (data ?? []) as { id: string; title: string; level: string; writer_provider: string | null }[];
  const out = { checked: 0, hidden: [] as string[], kept: 0 };
  for (const l of lessons) {
    const { data: st } = await db.from("lesson_step").select("*").eq("lesson_id", l.id);
    const draft = draftOf(l, (st ?? []) as StepRow[]);
    const r = await ai(db, {
      purpose: "bank_review", bucket: "bank", role: "reviewer", json: true,
      excludeProviders: l.writer_provider ? [l.writer_provider] : [], messages: reviewerPrompt(draft),
    });
    if (!r.ok) break; // no capacity now — the next run continues
    const parsed = ReviewResultSchema.safeParse(extractJson(r.text));
    if (!parsed.success) continue; // try this lesson again next run
    out.checked++;
    const review = parsed.data;
    const mism = mismatchesOf(draft, review);
    if (passesGate(review, mism)) {
      await db.from("lesson").update({ quality_version: QUALITY_VERSION, usefulness: review.usefulness, review_score: review.clarity }).eq("id", l.id);
      out.kept++;
    } else {
      await db.from("lesson").update({ status: "hidden", quality_version: QUALITY_VERSION, usefulness: review.usefulness }).eq("id", l.id);
      out.hidden.push(`${l.title}: ${summary(review, mism)}`.slice(0, 200));
    }
  }
  return out;
}
