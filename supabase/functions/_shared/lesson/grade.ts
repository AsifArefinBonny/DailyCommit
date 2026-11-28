import type { InteractiveStep, Widget } from "./schema.ts";

export function normalizeAnswer(v: unknown): string {
  if (Array.isArray(v)) return v.map(normalizeAnswer).join("|");
  return String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** The correct answer for a step: index, boolean, or the items in correct order. */
export function keyOf(s: InteractiveStep): number | boolean | string[] {
  if (s.widget === "true_false") return s.answer;
  if (s.widget === "order_steps") return s.items;
  if (s.widget === "spot_bug") return s.bug_line;
  return s.answer;
}

export function answersMatch(widget: Widget, key: unknown, given: unknown): boolean {
  if (given === null || given === undefined) return false;
  switch (widget) {
    case "true_false": {
      const g = typeof given === "boolean" ? given : normalizeAnswer(given);
      if (g === true || g === "true") return key === true;
      if (g === false || g === "false") return key === false;
      return false;
    }
    case "order_steps":
      return Array.isArray(key) && Array.isArray(given) && key.length === given.length &&
        normalizeAnswer(key) === normalizeAnswer(given);
    case "read":
      return false;
    default: {
      if (typeof given !== "number" && normalizeAnswer(given) === "") return false;
      const n = typeof given === "number" ? given : Number(normalizeAnswer(given));
      return Number.isInteger(n) && n === key;
    }
  }
}
