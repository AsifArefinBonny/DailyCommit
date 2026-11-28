// Minimal, dependency-free RSS 2.0 / Atom parser for headline feeds.
export interface FeedItem {
  title: string;
  url: string;
  publishedAt: string | null;
  text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

export function stripHtml(s: string): string {
  return decode(decode(s)).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

const tag = (block: string, name: string): string | null => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : null;
};

function safeUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  const s = decode(u).trim();
  try {
    const url = new URL(s);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function date(s: string | null): string | null {
  if (!s) return null;
  const t = Date.parse(decode(s).trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export function parseFeed(xml: string): FeedItem[] {
  const out: FeedItem[] = [];
  const blocks = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi), ...xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)].map((m) => m[0]);
  for (const b of blocks.slice(0, 100)) {
    const title = stripHtml(tag(b, "title") ?? "").slice(0, 300);
    const atomLink = b.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i)?.[1] ??
      b.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i)?.[1];
    const url = safeUrl(tag(b, "link") || atomLink);
    if (!title || !url) continue;
    const text = stripHtml(tag(b, "description") ?? tag(b, "summary") ?? tag(b, "content") ?? "").slice(0, 1500);
    out.push({ title, url, publishedAt: date(tag(b, "pubDate") ?? tag(b, "updated") ?? tag(b, "published")), text });
  }
  return out;
}
