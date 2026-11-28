import type { Bot, Keyboard } from "../_shared/bot/tg.ts";

export interface Sent {
  kind: "send" | "edit" | "answer" | "photo";
  chatId?: number;
  messageId?: number;
  text?: string;
  kb?: Keyboard;
}

/** Records every Telegram call; message ids increase from 100. */
export class FakeBot implements Bot {
  log: Sent[] = [];
  private next = 100;
  blocked = new Set<number>();

  send(chatId: number, text: string, kb?: Keyboard) {
    if (this.blocked.has(chatId)) return Promise.reject(Object.assign(new Error("blocked"), { blocked: true }));
    const id = this.next++;
    this.log.push({ kind: "send", chatId, messageId: id, text, kb });
    return Promise.resolve(id);
  }
  edit(chatId: number, messageId: number, text: string, kb?: Keyboard) {
    this.log.push({ kind: "edit", chatId, messageId, text, kb });
    return Promise.resolve(true);
  }
  answer(_cbId: string, text?: string) {
    this.log.push({ kind: "answer", text });
    return Promise.resolve();
  }
  photo(chatId: number, _photo: string, caption?: string) {
    const id = this.next++;
    this.log.push({ kind: "photo", chatId, messageId: id, text: caption });
    return Promise.resolve({ messageId: id, fileId: "file-1" });
  }

  last(): Sent {
    return this.log.filter((l) => l.kind !== "answer").at(-1)!;
  }
  buttons(s: Sent = this.last()): { text: string; data?: string }[] {
    return (s.kb?.inline_keyboard ?? []).flat().map((b) => ({ text: b.text, data: b.callback_data }));
  }
  button(label: string | RegExp, s: Sent = this.last()): string {
    const b = this.buttons(s).find((x) => (typeof label === "string" ? x.text.includes(label) : label.test(x.text)));
    if (!b?.data) throw new Error(`no button ${label} in ${JSON.stringify(this.buttons(s).map((x) => x.text))}`);
    return b.data;
  }
}
