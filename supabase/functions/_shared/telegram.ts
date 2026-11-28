import { getEnv } from "./env.ts";

export interface TgResult {
  ok: boolean;
  status: number;
  messageId?: number;
  description?: string;
}

export async function tgSend(
  chatId: number | string,
  text: string,
  opts: { parseMode?: "HTML"; replyMarkup?: unknown } = {},
  f: typeof fetch = fetch,
): Promise<TgResult> {
  try {
    const res = await f(`https://api.telegram.org/bot${getEnv("TELEGRAM_BOT_TOKEN")}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: opts.parseMode,
        reply_markup: opts.replyMarkup,
        link_preview_options: { is_disabled: true },
      }),
    });
    const j = await res.json().catch(() => ({}));
    return {
      ok: res.ok && j.ok === true,
      status: res.status,
      messageId: j?.result?.message_id,
      description: j?.description,
    };
  } catch (e) {
    return { ok: false, status: 0, description: String(e) };
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
