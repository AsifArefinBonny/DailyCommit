import { CATALOG } from "../config/catalog.ts";
import { line } from "./copy.ts";
import type { Ctx } from "./session.ts";
import { esc, type Keyboard } from "./tg.ts";
import { cb, newToken, type TokenRow } from "./tokens.ts";
import { type AppUser, logEvent } from "./users.ts";

export const TIMES = ["07:00", "09:00", "13:00", "20:00"];
export const TIMEZONES = ["Asia/Dhaka", "Asia/Kolkata", "Asia/Dubai", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "UTC"];

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return /^[A-Za-z_]+(\/[A-Za-z_+-]+){0,2}$|^UTC$/.test(tz);
  } catch {
    return false;
  }
}

async function show(ctx: Ctx, text: string, kb?: Keyboard) {
  if (ctx.messageId) await ctx.bot.edit(ctx.chatId, ctx.messageId, text, kb);
  else ctx.messageId = await ctx.bot.send(ctx.chatId, text, kb);
}

// ---- step 1: fields ---------------------------------------------------------------------
export async function fieldsCard(ctx: Ctx, user: AppUser, sel: string[] = [], intro = true, mode = "onboard") {
  const t = await newToken(ctx.db, user.id, "ob_fields", { sel, mode });
  const btns = CATALOG.map((f, i) => ({
    text: `${sel.includes(f.slug) ? "✅" : f.emoji} ${f.name}`,
    callback_data: cb(t, `f${i}`),
  }));
  const rows = [];
  for (let i = 0; i < btns.length; i += 2) rows.push(btns.slice(i, i + 2));
  rows.push([{ text: "Done ▶", callback_data: cb(t, "done") }, ...(mode === "onboard" ? [{ text: "Skip", callback_data: cb(t, "skip") }] : [])]);
  const head = intro
    ? `${esc(line("welcome", { name: user.display_name ?? "there" }))}\n\n<b>What do you want to get better at?</b> Tap to pick (you can change this any time).`
    : `<b>Your topics</b> — tap to pick, then Done.`;
  await show(ctx, head, { inline_keyboard: rows });
}

export async function onFields(ctx: Ctx, user: AppUser, tok: TokenRow, arg?: string) {
  const sel = [...((tok.payload.sel as string[]) ?? [])];
  const mode = String(tok.payload.mode ?? "onboard");
  if (arg?.startsWith("f")) {
    const f = CATALOG[Number(arg.slice(1))];
    if (!f) return;
    const i = sel.indexOf(f.slug);
    if (i >= 0) sel.splice(i, 1);
    else sel.push(f.slug);
    return fieldsCard(ctx, user, sel, false, mode);
  }
  if (arg === "skip" || (arg === "done" && sel.length === 0 && mode === "onboard")) {
    await saveTopics(ctx, user, null);
    return finishOnboarding(ctx, user);
  }
  if (arg === "done") {
    await saveTopics(ctx, user, sel);
    if (mode === "settings") return show(ctx, "✅ Topics updated. Your next lessons will follow your new picks.");
    return timeCard(ctx, user);
  }
}

/** null → default: every active topic. */
async function saveTopics(ctx: Ctx, user: AppUser, fields: string[] | null) {
  let q = ctx.db.from("topic").select("id").eq("status", "active");
  if (fields && fields.length) q = q.in("field", fields);
  const { data } = await q;
  const ids = ((data ?? []) as { id: string }[]).map((t) => t.id);
  await ctx.db.from("user_topic").delete().eq("user_id", user.id);
  if (ids.length) await ctx.db.from("user_topic").insert(ids.map((topic_id) => ({ user_id: user.id, topic_id })));
}

// ---- step 2: time & timezone -------------------------------------------------------------------
export async function timeCard(ctx: Ctx, user: AppUser, mode = "onboard") {
  const t = await newToken(ctx.db, user.id, "ob_time", { mode });
  const icons = ["🌅", "☀️", "🍱", "🌙"];
  await show(ctx, "<b>When should your daily lesson arrive?</b>", {
    inline_keyboard: [TIMES.map((tm, i) => ({ text: `${icons[i]} ${tm}`, callback_data: cb(t, tm.replace(":", "")) }))],
  });
}

export async function onTime(ctx: Ctx, user: AppUser, tok: TokenRow, arg?: string) {
  const tm = TIMES.find((x) => x.replace(":", "") === arg);
  if (!tm) return;
  await ctx.db.from("app_user").update({ delivery_time: tm }).eq("id", user.id);
  return tzCard(ctx, user, String(tok.payload.mode ?? "onboard"));
}

export async function tzCard(ctx: Ctx, user: AppUser, mode = "onboard") {
  const t = await newToken(ctx.db, user.id, "ob_tz", { mode });
  const rows = [];
  for (let i = 0; i < TIMEZONES.length; i += 2) {
    rows.push(TIMEZONES.slice(i, i + 2).map((z, k) => ({ text: z, callback_data: cb(t, String(i + k)) })));
  }
  rows.push([{ text: "Other… (type it)", callback_data: cb(t, "other") }]);
  await show(ctx, "<b>Your time zone?</b> So lessons and streaks follow your local day.", { inline_keyboard: rows });
}

export async function onTz(ctx: Ctx, user: AppUser, tok: TokenRow, arg?: string) {
  const mode = String(tok.payload.mode ?? "onboard");
  if (arg === "other") {
    await ctx.db.from("bot_state").upsert({ user_id: user.id, kind: "tz", payload: { mode } }, { onConflict: "user_id" });
    return show(ctx, "Type your time zone, e.g. <code>Asia/Tokyo</code> or <code>Europe/Paris</code>.");
  }
  const tz = TIMEZONES[Number(arg)];
  if (!tz) return;
  return setTimezone(ctx, user, tz, mode);
}

export async function setTimezone(ctx: Ctx, user: AppUser, tz: string, mode: string) {
  await ctx.db.from("app_user").update({ timezone: tz }).eq("id", user.id);
  if (mode === "settings") return show(ctx, `✅ Time zone set to <b>${esc(tz)}</b>.`);
  return prefsCard(ctx, user, true);
}

// ---- step 3: lessons per day & news -----------------------------------------------------------
export async function prefsCard(ctx: Ctx, user: AppUser, news: boolean, mode = "onboard") {
  const t = await newToken(ctx.db, user.id, "ob_prefs", { news, mode });
  await show(ctx, "<b>How many lessons a day?</b> (You can always take extra ones.)", {
    inline_keyboard: [
      [1, 2, 3].map((n) => ({ text: `${n} a day`, callback_data: cb(t, `n${n}`) })),
      [{ text: `📰 Daily tech news: ${news ? "ON ✅" : "OFF"}`, callback_data: cb(t, "news") }],
    ],
  });
}

export async function onPrefs(ctx: Ctx, user: AppUser, tok: TokenRow, arg?: string) {
  const news = tok.payload.news !== false;
  const mode = String(tok.payload.mode ?? "onboard");
  if (arg === "news") return prefsCard(ctx, user, !news, mode);
  const n = Number(arg?.slice(1));
  if (![1, 2, 3].includes(n)) return;
  await ctx.db.from("app_user").update({ lessons_per_day: n, news_enabled: news }).eq("id", user.id);
  if (mode === "settings") return show(ctx, `✅ ${n} lesson${n > 1 ? "s" : ""} a day · news ${news ? "on" : "off"}.`);
  return finishOnboarding(ctx, user);
}

export async function finishOnboarding(ctx: Ctx, user: AppUser) {
  await ctx.db.from("app_user").update({ onboarded_at: new Date().toISOString() }).eq("id", user.id);
  await logEvent(ctx.db, user.id, "onboarded", {});
  const t = await newToken(ctx.db, user.id, "lesson_start", {});
  await show(ctx,
    "🎉 <b>All set!</b>\nYour lesson will arrive every day at your chosen time. Finish one lesson a day to build your 🔥 streak — " +
      "and take extra lessons whenever you like.\n\n<i>Your first name appears in the weekly league — use a nickname or hide it in the app's Settings.</i>\n\n" +
      "Shall we do your first one now? It takes about 3 minutes.",
    { inline_keyboard: [[{ text: "▶ Start my first lesson", callback_data: cb(t) }]] });
}
