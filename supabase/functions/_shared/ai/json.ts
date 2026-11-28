/** Pull the first JSON object out of a model reply (plain, fenced, or wrapped in prose). */
export function extractJson(text: string): Record<string, unknown> | null {
  const asObject = (v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;

  try {
    return asObject(JSON.parse(text.trim()));
  } catch { /* fall through */ }

  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try {
      const v = asObject(JSON.parse(fence[1].trim()));
      if (v) return v;
    } catch { /* fall through */ }
  }

  // Scan for a balanced {...}, ignoring braces inside JSON strings.
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try {
          const v = asObject(JSON.parse(text.slice(start, i + 1)));
          if (v) return v;
        } catch { /* try next start */ }
        break;
      }
    }
  }
  return null;
}
