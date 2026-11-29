import { z } from "zod";

export const LEVELS = ["beginner", "intermediate", "advanced"] as const;
export const MAX_READ_WORDS = 130;
/** The first read step must actually teach (owner: content quality first). */
export const MIN_READ_WORDS = 45;
export const MAX_DIAGRAM_NODES = 12;
const URL_RE = /https?:\/\//i;
const MERMAID_TYPES = /^\s*(graph|flowchart|sequenceDiagram)\b/;

export function wordCount(s: string): number {
  const t = s.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** Rough count of distinct node / participant ids in a Mermaid graph or sequence diagram. */
export function mermaidNodeCount(src: string): number {
  const ids = new Set<string>();
  for (const line of src.split("\n").slice(1)) {
    const l = line.trim();
    if (!l || l.startsWith("%%")) continue;
    const m = l.match(/\b([A-Za-z][A-Za-z0-9_]*)(?=\s*(\[|\(|\{|--|->|-\.|==|:|$))/g);
    m?.forEach((id) => {
      if (!["participant", "actor", "end", "subgraph", "note", "loop", "alt", "else", "opt"].includes(id)) ids.add(id);
    });
  }
  return ids.size;
}

const mermaid = z.string().max(1200)
  .refine((s) => MERMAID_TYPES.test(s), "diagram must be graph/flowchart/sequenceDiagram")
  .refine((s) => mermaidNodeCount(s) <= MAX_DIAGRAM_NODES, `diagram must have <= ${MAX_DIAGRAM_NODES} nodes`);

const prompt = z.string().min(3).max(200);
const why = z.string().min(3).max(240);
const concept = z.string().min(2).max(80);
/** One explanation per option: why that option is wrong (the entry for the correct option may be empty). */
const optionWhys = z.array(z.string().max(200)).min(2).max(4);
const options = z.array(z.string().min(1).max(120)).min(2).max(4)
  .refine((o) => new Set(o.map((x) => x.trim().toLowerCase())).size === o.length, "options must be unique");

const ReadStep = z.object({
  widget: z.literal("read"),
  text: z.string().min(1).refine((t) => wordCount(t) <= MAX_READ_WORDS, `read step must be <= ${MAX_READ_WORDS} words`),
  diagram_mermaid: mermaid.optional(),
});
const McqStep = z.object({
  widget: z.literal("mcq"), prompt, options, option_whys: optionWhys, answer: z.number().int().min(0), why, concept,
});
const TrueFalseStep = z.object({
  widget: z.literal("true_false"), prompt, answer: z.boolean(), why, concept,
});
const OrderStep = z.object({
  widget: z.literal("order_steps"), prompt,
  items: z.array(z.string().min(1).max(80)).min(3).max(5)
    .refine((o) => new Set(o.map((x) => x.trim().toLowerCase())).size === o.length, "items must be unique"),
  why, concept,
});
const FillStep = z.object({
  widget: z.literal("fill_blank"),
  prompt: prompt.refine((p) => p.split("___").length === 2, 'prompt must contain exactly one "___"'),
  options, option_whys: optionWhys, answer: z.number().int().min(0), why, concept,
});
const CodeStep = z.object({
  widget: z.literal("code_predict"), prompt,
  code: z.string().min(1).max(600).refine((c) => c.split("\n").length <= 12, "code must be <= 12 lines"),
  language: z.string().min(1).max(20), options, option_whys: optionWhys, answer: z.number().int().min(0), why, concept,
});
const SpotBugStep = z.object({
  widget: z.literal("spot_bug"), prompt,
  code: z.string().min(1).max(600).refine((c) => c.split("\n").length <= 12, "code must be <= 12 lines"),
  language: z.string().min(1).max(20),
  bug_line: z.number().int().min(1),
  /** optional: why a tempting non-buggy line is fine, keyed by line number */
  line_whys: z.record(z.string(), z.string().max(200)).default({}),
  why, concept,
});
const DiagramStep = z.object({
  widget: z.literal("diagram_label"), prompt, diagram_mermaid: mermaid, options, option_whys: optionWhys,
  answer: z.number().int().min(0), why, concept,
});

export const StepSchema = z.discriminatedUnion("widget", [
  ReadStep, McqStep, TrueFalseStep, OrderStep, FillStep, CodeStep, DiagramStep, SpotBugStep,
]);
export type Step = z.infer<typeof StepSchema>;
export type InteractiveStep = Exclude<Step, { widget: "read" }>;
export type Widget = Step["widget"];

export const LessonDraftSchema = z.object({
  title: z.string().min(3).max(60),
  level: z.enum(LEVELS),
  estimated_seconds: z.number().int().min(60).max(300),
  steps: z.array(StepSchema).min(3).max(5),
}).superRefine((l, ctx) => {
  if (l.steps[0]?.widget !== "read") {
    ctx.addIssue({ code: "custom", message: "first step must be a read step", path: ["steps", 0] });
  }
  const first = l.steps[0];
  if (first?.widget === "read" && wordCount(first.text) < MIN_READ_WORDS) {
    ctx.addIssue({ code: "custom", message: `first read step must be >= ${MIN_READ_WORDS} words (teach before testing)`, path: ["steps", 0, "text"] });
  }
  if (l.steps.filter((s) => s.widget !== "read").length < 2) {
    ctx.addIssue({ code: "custom", message: "need at least 2 interactive steps", path: ["steps"] });
  }
  l.steps.forEach((s, i) => {
    if ("options" in s && "answer" in s && typeof s.answer === "number" && s.answer >= s.options.length) {
      ctx.addIssue({ code: "custom", message: "answer index out of range", path: ["steps", i, "answer"] });
    }
    if ("options" in s && "option_whys" in s) {
      if (s.option_whys.length !== s.options.length) {
        ctx.addIssue({ code: "custom", message: "option_whys must have one entry per option", path: ["steps", i, "option_whys"] });
      } else if (s.option_whys.some((w, k) => k !== s.answer && w.trim().length < 3)) {
        ctx.addIssue({ code: "custom", message: "every wrong option needs an explanation in option_whys", path: ["steps", i, "option_whys"] });
      }
    }
    if (s.widget === "spot_bug" && s.bug_line > s.code.split("\n").length) {
      ctx.addIssue({ code: "custom", message: "bug_line is beyond the code", path: ["steps", i, "bug_line"] });
    }
  });
  if (URL_RE.test(JSON.stringify(l))) {
    ctx.addIssue({ code: "custom", message: "lessons must not contain URLs", path: [] });
  }
});
export type LessonDraft = z.infer<typeof LessonDraftSchema>;

export const ReviewResultSchema = z.object({
  answers: z.array(z.union([z.number(), z.boolean(), z.string(), z.array(z.string())])),
  factual_errors: z.array(z.string()),
  clarity: z.coerce.number().min(1).max(5).transform((n) => Math.round(n)),
  /** 5 = directly usable at work tomorrow, 1 = trivia */
  usefulness: z.coerce.number().min(1).max(5).transform((n) => Math.round(n)),
  /** 1-based numbers of questions whose answer needs facts the read step doesn't give */
  unsupported_questions: z.array(z.coerce.number()).default([]),
  /** deprecated APIs, old versions, superseded practices */
  outdated: z.array(z.string()).default([]),
  too_long: z.boolean(),
  notes: z.string(),
});
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

export function interactiveSteps(l: LessonDraft): InteractiveStep[] {
  return l.steps.filter((s): s is InteractiveStep => s.widget !== "read");
}
