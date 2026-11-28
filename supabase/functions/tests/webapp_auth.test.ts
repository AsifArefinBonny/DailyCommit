import { assertEquals } from "@std/assert";
import { verifyInitData } from "../_shared/webapp_auth.ts";

const TOKEN = "FAKE_TEST_BOT_TOKEN_FOR_HMAC";

async function hmac(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", (typeof key === "string" ? new TextEncoder().encode(key) : key) as BufferSource,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)));
}
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** Builds initData exactly the way Telegram does. */
async function sign(fields: Record<string, string>, token = TOKEN): Promise<string> {
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = await hmac("WebAppData", token as string);
  const hash = hex(await hmac(secret, dcs));
  return new URLSearchParams({ ...fields, hash }).toString();
}

const now = 1_800_000_000;
const user = JSON.stringify({ id: 5001, first_name: "Asif" });

Deno.test("initData: valid signature → user id", async () => {
  const raw = await sign({ auth_date: String(now - 60), user, query_id: "q1" });
  const r = await verifyInitData(raw, TOKEN, now);
  assertEquals(r?.userId, 5001);
  assertEquals(r?.firstName, "Asif");
});
Deno.test("initData: tampered user → rejected", async () => {
  const raw = await sign({ auth_date: String(now - 60), user });
  const forged = raw.replace("5001", "5002");
  assertEquals(await verifyInitData(forged, TOKEN, now), null);
});
Deno.test("initData: signed with another bot's token → rejected", async () => {
  const raw = await sign({ auth_date: String(now - 60), user }, "SOME_OTHER_TOKEN");
  assertEquals(await verifyInitData(raw, TOKEN, now), null);
});
Deno.test("initData: older than 24h → rejected", async () => {
  const raw = await sign({ auth_date: String(now - 86_401), user });
  assertEquals(await verifyInitData(raw, TOKEN, now), null);
});
Deno.test("initData: missing hash or user → rejected", async () => {
  assertEquals(await verifyInitData("auth_date=1&user=%7B%7D", TOKEN, now), null);
  const raw = await sign({ auth_date: String(now - 60) });
  assertEquals(await verifyInitData(raw, TOKEN, now), null);
});
Deno.test("initData: empty / junk → rejected", async () => {
  assertEquals(await verifyInitData("", TOKEN, now), null);
  assertEquals(await verifyInitData("%%%", TOKEN, now), null);
});
