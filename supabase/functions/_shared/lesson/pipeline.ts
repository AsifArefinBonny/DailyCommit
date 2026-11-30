import type { Db } from "../db.ts";
import { type AiPurpose, type AiRequest, type AiResult, callAI } from "../ai/router.ts";
import { extractJson } from "../ai/json.ts";
import { familyOf } from "../config/providers.ts";
import { log } from "../log.ts";
import { interactiveSteps, type LessonDraft, LessonDraftSchema, type ReviewResult, ReviewResultSchema, type Step } from "./schema.ts";
import { answersMatch, keyOf, normalizeAnswer } from "./grade.ts";
import { reviewerPrompt, revisePrompt, writerPrompt } from "./prompts.ts";

export type JobState = "write" | "review" | "revise" | "rereview" | "done" | "rejected" | "failed";
export interface AiJob {
  id: string;
  kind: "bank_lesson" | "custom_lesson" | "news_lesson";
  news_id?: string | null;
  topic_id: string;
  level: "beginner" | "intermediate" | "advanced";
  custom_topic_text: string | null;
  state: JobState;
  draft: LessonDraft | null;
  review: ReviewResult | null;
  writer_provider: string | null;
  writer_model: string | null;
  attempts: number;
  last_error: string | null;
  locked_until: string | null;
  lesson_id: string | null;
}
interface TopicRow {
  id: string;
  slug: string;
  name: string;
  field: string;
  concepts: string[];
  status: string;
}

export interface PipelineDeps {
  callAI?: (db: Db, req: AiRequest) => Promise<AiResult>;
  /** epoch ms; forwarded to every AI request */
  deadline?: number;
}

const MAX_INVALID = 2;
/** A job that couldn't run (no budget / providers down) waits this long before being claimed again. */
const BACKOFF_MS = 5 * 60_000;
const MAX_CRASHES = 2;
/** Quality gate (owner: content quality first) — only lessons a strict reviewer rates 4+/5 ship. */
export const MIN_CLARITY = 4;
export const MIN_USEFULNESS = 4;
export const QUALITY_VERSION = 2;

export function passesGate(review: ReviewResult, mismatches: number[]): boolean {
  return mismatches.length === 0 && review.factual_errors.length === 0 && (review.outdated ?? []).length === 0 &&
    (review.unsupported_questions ?? []).length === 0 && review.clarity >= MIN_CLARITY && review.usefulness >= MIN_USEFULNESS;
}
const ACTIVE: JobState[] = ["write", "review", "revise", "rereview"];

/** Performs exactly one AI step for the job and persists the new state. Never throws on AI failure. */
export async function advanceJob(
  db: Db,
  job: AiJob,
  deps: PipelineDeps = {},
): Promise<{ state: JobState; note: string }> {
  if (!ACTIVE.includes(job.state)) return { state: job.state, note: "terminal" };
  try {
    return await step(db, job, deps);
  } catch (e) {
    // Never leave a job locked in a crash loop that re-spends AI calls.
    const attempts = job.attempts + 1;
    const msg = `crash: ${e instanceof Error ? e.message : String(e)}`.slice(0, 400);
    const patch = attempts >= MAX_CRASHES
      ? { attempts, last_error: msg, state: "failed" as JobState, locked_until: null }
      : { attempts, last_error: msg, locked_until: new Date(Date.now() + BACKOFF_MS).toISOString() };
    await db.from("ai_job").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", job.id);
    Object.assign(job, patch);
    log("error", "ai_job step crashed", { job: job.id, error: msg });
    return { state: job.state, note: "error" };
  }
}

async function step(db: Db, job: AiJob, deps: PipelineDeps): Promise<{ state: JobState; note: string }> {
  const rawAi = deps.callAI ?? ((d, r) => callAI(d, r));
  const ai = (d: Db, r: AiRequest) => rawAi(d, deps.deadline === undefined ? r : { ...r, deadline: deps.deadline });
  const custom = job.kind === "custom_lesson";
  const bucket = custom ? "on_demand" : "bank";
  const p = (stage: "write" | "review" | "revise") => `${custom ? "custom" : "bank"}_${stage}` as AiPurpose;

  const { data: topic } = await db.from("topic").select("*").eq("id", job.topic_id).maybeSingle();
  if (!topic) throw new Error(`topic ${job.topic_id} not found`);
  const t = topic as TopicRow;
  const source = job.kind === "news_lesson" ? await newsSource(db, job.news_id ?? null) : undefined;
  if (job.kind === "news_lesson" && !source) throw new Error(`news source ${job.news_id} missing`);

  const save = async (patch: Partial<AiJob>, note: string, backoff = false) => {
    const lockedUntil = backoff ? new Date(Date.now() + BACKOFF_MS).toISOString() : null;
    const merged = { ...patch, locked_until: lockedUntil, updated_at: new Date().toISOString() };
    const { error } = await db.from("ai_job").update(merged).eq("id", job.id);
    if (error) throw new Error(`ai_job update failed: ${error.message}`);
    Object.assign(job, merged);
    log("info", "ai_job step", { job: job.id, state: job.state, note });
    return { state: job.state, note };
  };
  const aiFailed = (r: Extract<AiResult, { ok: false }>) =>
    r.reason === "no_budget"
      ? save({}, "no_budget", true)
      : save({ last_error: `all_failed: ${r.attempts.map((a) => `${a.provider}/${a.cls}`).join(", ")}` }, "all_failed", true);
  const invalid = (why: string, failState: JobState = "failed") => {
    const attempts = job.attempts + 1;
    return attempts >= MAX_INVALID
      ? save({ attempts, last_error: why, state: failState }, "invalid_output_final")
      : save({ attempts, last_error: why }, "invalid_output");
  };

  switch (job.state) {
    case "write": {
      const { data: recent } = await db.from("lesson").select("title").eq("topic_id", job.topic_id)
        .eq("status", "approved").order("created_at", { ascending: false }).limit(20);
      const r = await ai(db, {
        purpose: p("write"), bucket, role: "writer", json: true, jobId: job.id,
        messages: writerPrompt({
          topicName: t.name, field: t.field, concepts: t.concepts ?? [], level: job.level,
          avoidTitles: ((recent ?? []) as { title: string }[]).map((x) => x.title),
          customRequest: source ? undefined : job.custom_topic_text ?? undefined,
          source,
          previousError: job.attempts > 0 && job.last_error?.startsWith("lesson invalid") ? job.last_error : undefined,
        }),
      });
      if (!r.ok) return aiFailed(r);
      const draft = parseLesson(r.text);
      if (!draft.ok) return invalid(draft.error);
      return save({
        draft: draft.value, writer_provider: r.provider, writer_model: r.model,
        state: "review", attempts: 0, last_error: null,
      }, "written");
    }

    case "revise": {
      const r = await ai(db, {
        purpose: p("revise"), bucket, role: "writer", json: true, jobId: job.id,
        preferProvider: job.writer_provider ?? undefined,
        messages: revisePrompt(job.draft!, job.review!, mismatchesOf(job.draft!, job.review!)),
      });
      if (!r.ok) return aiFailed(r);
      const draft = parseLesson(r.text);
      if (!draft.ok) return invalid(draft.error);
      return save({ draft: draft.value, state: "rereview", attempts: 0, last_error: null }, "revised");
    }

    case "review":
    case "rereview": {
      const writerFamily = job.writer_model ? familyOf(job.writer_model) : undefined;
      const r = await ai(db, {
        purpose: p("review"), bucket, role: "reviewer", json: true, jobId: job.id,
        excludeProviders: job.writer_provider ? [job.writer_provider] : [],
        preferDifferentFamilyFrom: writerFamily,
        messages: reviewerPrompt(job.draft!, undefined, source),
      });
      if (!r.ok) return aiFailed(r);
      const parsed = ReviewResultSchema.safeParse(extractJson(r.text));
      if (!parsed.success) return invalid(`review invalid: ${parsed.error.issues[0]?.message ?? "bad json"}`);
      const review = parsed.data;
      const mismatches = mismatchesOf(job.draft!, review);
      const pass = passesGate(review, mismatches);
      if (pass) {
        const lessonId = await insertApprovedLesson(db, job, t, job.draft!, review, { provider: r.provider, model: r.model });
        if (custom && t.status === "pending") await db.from("topic").update({ status: "active" }).eq("id", t.id);
        return save({ review, state: "done", lesson_id: lessonId, attempts: 0, last_error: null }, "approved");
      }
      if (job.state === "review") return save({ review, state: "revise", attempts: 0 }, "needs_revision");
      if (custom) await db.from("topic").update({ status: "needs_attention" }).eq("id", t.id);
      return save({ review, state: "rejected", last_error: `rejected: ${summary(review, mismatches)}` }, "rejected");
    }
  }
  return { state: job.state, note: "noop" };
}

async function newsSource(db: Db, newsId: string | null) {
  if (!newsId) return undefined;
  const { data: n } = await db.from("daily_news").select("headline, summary, news_item_id").eq("id", newsId).maybeSingle();
  const dn = n as { headline: string; summary: string | null; news_item_id: string } | null;
  if (!dn) return undefined;
  const { data: it } = await db.from("news_item").select("title, text").eq("id", dn.news_item_id).maybeSingle();
  const item = it as { title: string; text: string | null } | null;
  return { headline: dn.headline, summary: dn.summary, text: item?.text || item?.title || dn.headline };
}

function parseLesson(text: string): { ok: true; value: LessonDraft } | { ok: false; error: string } {
  const json = extractJson(text);
  if (!json) return { ok: false, error: "writer returned no JSON object" };
  const r = LessonDraftSchema.safeParse(json);
  if (!r.success) {
    const i = r.error.issues[0];
    return { ok: false, error: `lesson invalid at ${i?.path.join(".") || "root"}: ${i?.message}` };
  }
  return { ok: true, value: r.data };
}

/** Reviewers sometimes answer with the option's text instead of its index; map it back so a correct lesson isn't rejected. */
function optionIndexOf(step: unknown, given: unknown): unknown {
  const opts = (step as { options?: unknown }).options;
  if (typeof given !== "string" || !Array.isArray(opts) || /^\s*\d+\s*$/.test(given)) return given;
  const want = normalizeAnswer(given);
  const i = opts.findIndex((o) => normalizeAnswer(o) === want);
  return i >= 0 ? i : given;
}

/** Zero-based indices into the lesson's steps where the reviewer's answer differs from the key. */
export function mismatchesOf(l: LessonDraft, review: ReviewResult): number[] {
  const interactive = l.steps.map((s, idx) => ({ s, idx })).filter(({ s }) => s.widget !== "read");
  // Wrong answer count: the reviewer misread the lesson, so treat every question as disputed.
  if (review.answers.length !== interactiveSteps(l).length) return interactive.map(({ idx }) => idx);
  return interactive
    .filter(({ s }, k) => !answersMatch(s.widget, keyOf(s as never), optionIndexOf(s, review.answers[k])))
    .map(({ idx }) => idx);
}

export function summary(r: ReviewResult, mismatches: number[]): string {
  return [
    mismatches.length ? `answer mismatch at ${mismatches.map((i) => i + 1).join(",")}` : "",
    r.factual_errors.length ? `factual: ${r.factual_errors.join("; ")}` : "",
    (r.outdated ?? []).length ? `outdated: ${r.outdated.join("; ")}` : "",
    (r.unsupported_questions ?? []).length ? `not answerable from read: q${r.unsupported_questions.join(",q")}` : "",
    r.clarity < MIN_CLARITY ? `clarity ${r.clarity}` : "",
    r.usefulness < MIN_USEFULNESS ? `usefulness ${r.usefulness}` : "",
  ].filter(Boolean).join(" | ").slice(0, 400);
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function stepRow(lessonId: string, topicSlug: string, s: Step, idx: number) {
  if (s.widget === "read") {
    return {
      lesson_id: lessonId, idx, widget: s.widget, content: { text: s.text },
      answer: null, why: null, concept_tag: null, diagram_mermaid: s.diagram_mermaid ?? null, option_whys: null,
    };
  }
  const {
    answer: _a, bug_line: _b, option_whys, line_whys, why, concept, ...content
  } = s as Step & { answer?: unknown; bug_line?: number; option_whys?: string[]; line_whys?: Record<string, string>; why: string; concept: string };
  return {
    lesson_id: lessonId, idx, widget: s.widget, content,
    answer: keyOf(s), why, concept_tag: `${topicSlug}:${slugify(concept)}`,
    option_whys: option_whys ?? (line_whys && Object.keys(line_whys).length ? line_whys : null),
    diagram_mermaid: s.widget === "diagram_label" ? s.diagram_mermaid : null,
  };
}

export async function insertApprovedLesson(
  db: Db,
  job: AiJob,
  topic: TopicRow,
  draft: LessonDraft,
  review: ReviewResult,
  reviewer: { provider: string; model: string },
): Promise<string> {
  const { data, error } = await db.from("lesson").insert({
    topic_id: job.topic_id, title: draft.title, level: draft.level, status: "approved",
    estimated_seconds: draft.estimated_seconds, writer_provider: job.writer_provider,
    writer_model: job.writer_model, reviewer_provider: reviewer.provider, reviewer_model: reviewer.model,
    review_score: review.clarity, usefulness: review.usefulness, quality_version: QUALITY_VERSION,
  }).select("id").single();
  if (error || !data) throw new Error(`lesson insert failed: ${error?.message}`);
  const id = (data as { id: string }).id;
  const { error: e2 } = await db.from("lesson_step").insert(draft.steps.map((s, i) => stepRow(id, topic.slug, s, i)));
  if (e2) {
    await db.from("lesson").delete().eq("id", id);
    throw new Error(`lesson_step insert failed: ${e2.message}`);
  }
  return id;
}
