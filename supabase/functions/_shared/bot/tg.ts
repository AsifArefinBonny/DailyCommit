// Thin Telegram Bot API client (HTML parse mode, link previews off).
export interface Button {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}
export interface Keyboard {
  inline_keyboard: Button[][];
}
export interface Bot {
  send(chatId: number, html: string, kb?: Keyboard): Promise<number | undefined>;
  edit(chatId: number, messageId: number, html: string, kb?: Keyboard): Promise<boolean>;
  answer(callbackId: string, text?: string): Promise<void>;
  photo(chatId: number, photo: string, caption?: string): Promise<{ messageId?: number; fileId?: string }>;
}

/** Thrown when the user blocked the bot (HTTP 403) — caller pauses the user. */
export class BlockedError extends Error {
  blocked = true;
}

export function createBot(token: string, f: typeof fetch = fetch): Bot {
  const call = async (method: string, payload: Record<string, unknown>) => {
    const res = await f(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const j = await res.json().catch(() => ({}));
    if (res.status === 403) throw new BlockedError(j?.description ?? "blocked");
    // "message is not modified" is harmless (double tap on the same state)
    if (!j.ok && !/not modified/i.test(j?.description ?? "")) {
      throw new Error(`Telegram ${method} failed: HTTP ${res.status} ${j?.description ?? ""}`);
    }
    return j.result;
  };
  const common = { parse_mode: "HTML", link_preview_options: { is_disabled: true } };
  return {
    async send(chatId, html, kb) {
      const r = await call("sendMessage", { chat_id: chatId, text: html, reply_markup: kb, ...common });
      return r?.message_id;
    },
    async edit(chatId, messageId, html, kb) {
      await call("editMessageText", { chat_id: chatId, message_id: messageId, text: html, reply_markup: kb, ...common });
      return true;
    },
    async answer(callbackId, text) {
      await call("answerCallbackQuery", { callback_query_id: callbackId, text, show_alert: false }).catch(() => {});
    },
    async photo(chatId, photo, caption) {
      const r = await call("sendPhoto", { chat_id: chatId, photo, caption, parse_mode: "HTML" });
      const sizes = r?.photo as { file_id: string }[] | undefined;
      return { messageId: r?.message_id, fileId: sizes?.at(-1)?.file_id };
    },
  };
}

export const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
