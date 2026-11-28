import type { Widget } from "../lesson/schema.ts";
import { esc } from "./tg.ts";

export interface StepRow {
  id: string;
  lesson_id: string;
  idx: number;
  widget: Widget;
  content: Record<string, unknown>;
  answer: unknown;
  why: string | null;
  option_whys: string[] | Record<string, string> | null;
  concept_tag?: string | null;
  diagram_mermaid?: string | null;
}

export const dots = (cur: number, total: number) =>
  Array.from({ length: total }, (_, i) => (i < cur ? "●" : i === cur ? "◉" : "○")).join("");

export function header(title: string, cur: number, total: number): string {
  return `📘 <b>${esc(title)}</b>  ${dots(cur, total)}`;
}

/** Choices shown as buttons, as [label, arg] pairs. */
export function choices(s: StepRow, picked: number[] = []): [string, string][] {
  const c = s.content;
  switch (s.widget) {
    case "true_false":
      return [["True", "true"], ["False", "false"]];
    case "spot_bug": {
      const n = String(c.code ?? "").split("\n").length;
      return Array.from({ length: n }, (_, i) => [`Line ${i + 1}`, String(i + 1)]);
    }
    case "order_steps":
      return shuffled(s).map((i) => [String((c.items as string[])[i]), String(i)] as [string, string])
        .filter(([, arg]) => !picked.includes(Number(arg)));
    case "read":
      return [];
    default: {
      const opts = (c.options as string[]) ?? [];
      return opts.map((o, i) => [lettered(opts) ? LETTERS[i] : o, String(i)]);
    }
  }
}

const LETTERS = ["A", "B", "C", "D"];
/** Long options read badly on buttons: list them in the text and use A/B/C/D buttons. */
const lettered = (opts: string[]) => opts.some((o) => o.length > 32);

/** Deterministic shuffle of order_steps items (never the correct order when avoidable). */
export function shuffled(s: StepRow): number[] {
  const n = ((s.content.items as string[]) ?? []).length;
  const idx = Array.from({ length: n }, (_, i) => i);
  let seed = [...s.id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
  for (let i = n - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const j = seed % (i + 1);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  if (n > 1 && idx.every((v, i) => v === i)) idx.push(idx.shift()!);
  return idx;
}

export function body(s: StepRow, picked: number[] = []): string {
  const c = s.content;
  switch (s.widget) {
    case "read":
      return esc(c.text);
    case "spot_bug":
      return `${esc(c.prompt)}\n<pre>${String(c.code ?? "").split("\n").map((l, i) => `${i + 1} │ ${esc(l)}`).join("\n")}</pre>`;
    case "code_predict": {
      const opts = (c.options as string[]) ?? [];
      const list = lettered(opts) ? "\n" + opts.map((o, i) => `${LETTERS[i]}) ${esc(o)}`).join("\n") : "";
      return `${esc(c.prompt)}\n<pre>${esc(c.code)}</pre>${list}`;
    }
    case "order_steps": {
      const items = c.items as string[];
      const sofar = picked.length ? `\n\nYour order: ${picked.map((i, k) => `${k + 1}. ${esc(items[i])}`).join("  ")}` : "";
      return `${esc(c.prompt)}\n<i>Tap the steps in the right order.</i>${sofar}`;
    }
    default: {
      const opts = (c.options as string[]) ?? [];
      const list = lettered(opts) ? "\n\n" + opts.map((o, i) => `${LETTERS[i]}) ${esc(o)}`).join("\n") : "";
      return `${esc(c.prompt)}${list}`;
    }
  }
}

/** The text of an answer as the learner would read it. */
export function answerText(s: StepRow, a: unknown): string {
  const c = s.content;
  if (s.widget === "true_false") return String(a) === "true" ? "True" : "False";
  if (s.widget === "spot_bug") return `line ${a}`;
  if (s.widget === "order_steps") return (a as string[]).join(" → ");
  return String((c.options as string[])?.[Number(a)] ?? a);
}

/** Result block shown after answering: verdict, why the pick was wrong, correct answer, why. */
export function result(s: StepRow, given: unknown, ok: boolean, verdict: string): string {
  const lines = [verdict];
  if (!ok) {
    const ow = s.option_whys;
    const specific = Array.isArray(ow) ? ow[Number(given)] : ow?.[String(given)];
    if (specific) lines.push(`<i>Why not “${esc(answerText(s, given))}”:</i> ${esc(specific)}`);
    lines.push(`✔️ <b>Answer:</b> ${esc(answerText(s, s.answer))}`);
  }
  if (s.why) lines.push(`💡 ${esc(s.why)}`);
  return lines.join("\n");
}
