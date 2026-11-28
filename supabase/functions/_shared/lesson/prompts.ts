import type { ChatMessage } from "../ai/client.ts";
import { interactiveSteps, type LessonDraft, MAX_DIAGRAM_NODES, MAX_READ_WORDS, type ReviewResult } from "./schema.ts";

export interface WriterInput {
  topicName: string;
  field: string;
  concepts: string[];
  level: string;
  avoidTitles: string[];
  customRequest?: string;
  /** validation error from the previous attempt, fed back so the writer can fix it */
  previousError?: string;
}

const SHAPE = `{
  "title": string (<= 60 chars),
  "level": "beginner" | "intermediate" | "advanced",
  "estimated_seconds": integer 60..300,
  "steps": [ 3 to 5 steps; the FIRST is "read"; at least 2 interactive ]
}
Step shapes (exact keys):
  {"widget":"read","text":string (<= ${MAX_READ_WORDS} words),"diagram_mermaid"?:string}
  {"widget":"mcq","prompt":string,"options":[2-4 unique strings, each <= 120 chars; prefer short],"option_whys":[same length as options],"answer":index,"why":string,"concept":string}
  {"widget":"true_false","prompt":string,"answer":true|false,"why":string,"concept":string}
  {"widget":"order_steps","prompt":string,"items":[3-5 strings IN THE CORRECT ORDER],"why":string,"concept":string}
  {"widget":"fill_blank","prompt":string with exactly one "___","options":[2-4],"option_whys":[...],"answer":index,"why":string,"concept":string}
  {"widget":"code_predict","prompt":string,"code":string (<= 12 lines),"language":string,"options":[2-4],"option_whys":[...],"answer":index,"why":string,"concept":string}
  {"widget":"diagram_label","prompt":string,"diagram_mermaid":string,"options":[2-4],"option_whys":[...],"answer":index,"why":string,"concept":string}
  {"widget":"spot_bug","prompt":string,"code":string (<= 12 lines, exactly ONE buggy line),"language":string,"bug_line":1-based line number,"line_whys":{"<line>":"why this tempting line is fine"},"why":string,"concept":string}
option_whys: for each option, one sentence a learner sees if they pick it — name the misconception and
why it fails. Use "" for the correct option. Mix widget types; use spot_bug for coding topics.`;

const QUALITY = `Quality bar (this lesson is the product — make it genuinely excellent):
- Open the read step with a real-world situation a working engineer recognises (a bug, an incident,
  a code review, an interview question), then state the idea plainly.
- Exactly one takeaway the learner can use at work tomorrow. Cut everything else.
- Use a concrete example: a short code line, a command, an HTTP exchange, a number — not abstractions.
- Write like a friendly senior engineer explaining at a whiteboard: precise terms, short sentences,
  active voice, no filler ("In today's world...", "It is important to note...").
- Every wrong option is a real misconception people actually hold, so choosing it teaches something.
- Questions test understanding or application, not recall of a phrase from the text.
- Exactly one option is defensibly correct; avoid "all of the above", trick wording and double negatives.
- The "why" names the misconception behind the most tempting wrong answer.
- Facts must be current and widely accepted; prefer stable fundamentals over version-specific trivia.`;

const LEVEL_GUIDE: Record<string, string> = {
  beginner: "Beginner: assume no prior knowledge of this topic; no jargon without a definition; one small example.",
  intermediate: "Intermediate: assume working knowledge; focus on the why and on common mistakes in real projects.",
  advanced: "Advanced: assume experience; focus on trade-offs, edge cases, failure modes and production gotchas.",
};

const RULES = `Rules:
- Output ONLY one JSON object. No prose, no markdown fences.
- English. Teach ONE idea well; the whole lesson takes under 5 minutes.
- Every question must be answerable from the read step(s) of this lesson.
- "why" explains the correct answer in one or two sentences (<= 240 chars).
- No URLs or links of any kind (No URLs).
- Mermaid only in "diagram_mermaid": graph TD / flowchart / sequenceDiagram, <= ${MAX_DIAGRAM_NODES} nodes.
  Add a diagram only when a flow or structure is easier to see than read.
- Be factually precise; if unsure about a fact, leave it out.`;

export function writerPrompt(i: WriterInput): ChatMessage[] {
  const subject = i.customRequest
    ? `The learner asked for: "${i.customRequest}". Stay within that request.`
    : `Topic: ${i.topicName} (field: ${i.field}). Pick ONE of these concepts: ${i.concepts.join(", ")}.`;
  return [
    {
      role: "system",
      content: `You write short, interactive micro-lessons for software engineers and QA engineers, ` +
        `in the style of Brilliant: read a little, then answer, then see why.\n${QUALITY}\n${RULES}\nJSON shape:\n${SHAPE}`,
    },
    {
      role: "user",
      content: `${subject}\nLevel: ${i.level}. ${LEVEL_GUIDE[i.level] ?? ""}\n` +
        (i.avoidTitles.length ? `Do not repeat these existing lessons: ${i.avoidTitles.join(" | ")}.\n` : "") +
        (i.previousError
          ? `Your previous attempt was rejected by the validator: "${i.previousError}". Fix exactly that and keep every other rule.\n`
          : "") +
        `Return the lesson JSON now.`,
    },
  ];
}

/** Lesson with answers and explanations removed; order_steps items rotated so order is not leaked. */
function questionsOnly(l: LessonDraft) {
  return l.steps.map((s, idx) => {
    switch (s.widget) {
      case "read":
        return { idx, widget: s.widget, text: s.text, diagram_mermaid: s.diagram_mermaid };
      case "true_false":
        return { idx, widget: s.widget, prompt: s.prompt };
      case "order_steps":
        return { idx, widget: s.widget, prompt: s.prompt, items: [...s.items.slice(1), s.items[0]] };
      case "code_predict":
        return { idx, widget: s.widget, prompt: s.prompt, code: s.code, language: s.language, options: s.options };
      case "diagram_label":
        return { idx, widget: s.widget, prompt: s.prompt, diagram_mermaid: s.diagram_mermaid, options: s.options };
      case "spot_bug":
        return {
          idx, widget: s.widget, prompt: s.prompt, language: s.language,
          numbered_code: s.code.split("\n").map((line, k) => `${k + 1}: ${line}`).join("\n"),
        };
      default:
        return { idx, widget: s.widget, prompt: s.prompt, options: s.options };
    }
  });
}

export function reviewerPrompt(l: LessonDraft): ChatMessage[] {
  const n = interactiveSteps(l).length;
  return [
    {
      role: "system",
      content: `You are a strict senior engineer and editor reviewing a micro-lesson before thousands of learners see it. ` +
        `Answer every question yourself using only the read step(s) and your expertise. Then check:\n` +
        `- factual errors or outdated claims (list each in factual_errors);\n` +
        `- any question that is ambiguous or has more than one correct option;\n` +
        `- weak distractor options that nobody would pick, or a giveaway answer;\n` +
        `- jargon not explained for the level, filler, or a read step that doesn't support the questions.\n` +
        `clarity: 5 = excellent and engaging, 3 = acceptable, 1 = confusing. Put concrete fixes in notes.\n` +
        `Output ONLY a JSON object:\n` +
        `{"answers":[one entry per interactive step in order: option index (number) for mcq/fill_blank/code_predict/diagram_label, ` +
        `true/false for true_false, the items in correct order (array of strings) for order_steps, ` +
        `the buggy line number for spot_bug],` +
        `"factual_errors":[strings; empty if none],"clarity":1-5,"too_long":boolean,"notes":string}`,
    },
    {
      role: "user",
      content: `Title: ${l.title}\nLevel: ${l.level}\nThere are ${n} interactive steps.\n` +
        JSON.stringify(questionsOnly(l)),
    },
  ];
}

export function revisePrompt(l: LessonDraft, review: ReviewResult, mismatches: number[]): ChatMessage[] {
  const steps = mismatches.map((i) => `step ${i + 1}`).join(", ") || "none";
  return [
    writerPrompt({ topicName: l.title, field: "", concepts: [], level: l.level, avoidTitles: [] })[0],
    {
      role: "user",
      content: `A reviewer checked your lesson. Fix it and return the full corrected lesson JSON.\n` +
        `Interactive steps where the reviewer's answer differed from yours: ${steps} ` +
        `(make these unambiguous, or correct the answer if you were wrong).\n` +
        `Factual errors reported: ${review.factual_errors.join(" | ") || "none"}\n` +
        `Clarity score: ${review.clarity}/5. Too long: ${review.too_long}.\nReviewer notes: ${review.notes || "none"}\n` +
        `Your lesson:\n${JSON.stringify(l)}`,
    },
  ];
}
