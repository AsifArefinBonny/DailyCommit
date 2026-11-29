import { CATALOG } from "../config/catalog.ts";
import { INDUSTRIES, PROFESSIONS, professionField } from "../config/professions.ts";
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

// ---- New-user onboarding: 3 one-tap steps (role → topics pre-picked → time), then the first lesson.
// Everything else has a sensible default and lives in /settings (owner: "no complications").

/** Best guess from the Telegram language; people can change it in /settings (the app also auto-detects). */
const TZ_BY_LANG: Record<string, string> = {
  bn: "Asia/Dhaka", hi: "Asia/Kolkata", ur: "Asia/Karachi", ar: "Asia/Dubai", fa: "Asia/Tehran", tr: "Europe/Istanbul",
  de: "Europe/Berlin", fr: "Europe/Paris", es: "Europe/Madrid", it: "Europe/Rome", nl: "Europe/Amsterdam", pl: "Europe/Warsaw",
  uk: "Europe/Kyiv", ru: "Europe/Moscow", "pt-br": "America/Sao_Paulo", pt: "Europe/Lisbon", ja: "Asia/Tokyo", ko: "Asia/Seoul",
  zh: "Asia/Shanghai", id: "Asia/Jakarta", ms: "Asia/Kuala_Lumpur", vi: "Asia/Ho_Chi_Minh", th: "Asia/Bangkok",
};
export function guessTimezone(lang?: string | null): string | null {
  const l = (lang ?? "").toLowerCase();
  return TZ_BY_LANG[l] ?? TZ_BY_LANG[l.split("-")[0]] ?? null;
}

export async function roleCard(ctx: Ctx, user: AppUser) {
  const t = await newToken(ctx.db, user.id, "ob_role", {});
  const btns = PROFESSIONS.map((p, i) => ({ text: p.name, callback_data: cb(t, `r${i}`) }));
  const rows = [];
  for (let i = 0; i < btns.length; i += 2) rows.push(btns.slice(i, i + 2));
  rows.push([{ text: "Skip — just show me lessons", callback_data: cb(t, "skip") }]);
  await show(ctx, `${esc(line("welcome", { name: user.display_name ?? "there" }))}\n\n` +
    "<b>What do you do?</b> One tap — it shapes your lessons and your daily news. (Step 1 of 3)", { inline_keyboard: rows });
}

export async function onRole(ctx: Ctx, user: AppUser, _tok: TokenRow, arg?: string) {
  if (arg === "skip") {
    await saveTopics(ctx, user, null);
    return finishOnboarding(ctx, user);
  }
  const p = PROFESSIONS[Number(arg?.slice(1))];
  if (!p) return;
  await ctx.db.from("app_user").update({ profession: p.slug }).eq("id", user.id);
  return fieldsCard(ctx, user, [p.field], false, "onboard");
}

export async function routineCard(ctx: Ctx, user: AppUser) {
  const t = await newToken(ctx.db, user.id, "ob_routine", {});
  await show(ctx, "<b>When should your daily lesson arrive?</b> (Step 3 of 3)", {
    inline_keyboard: [[
      { text: "🌅 Morning 8:00", callback_data: cb(t, "0800") },
      { text: "🍱 Lunch 13:00", callback_data: cb(t, "1300") },
      { text: "🌙 Evening 20:00", callback_data: cb(t, "2000") },
    ]],
  });
}

export async function onRoutine(ctx: Ctx, user: AppUser, _tok: TokenRow, arg?: string) {
  if (!["0800", "1300", "2000"].includes(arg ?? "")) return;
  const patch: Record<string, unknown> = { delivery_time: `${arg!.slice(0, 2)}:00`, lessons_per_day: 1 };
  const tz = guessTimezone(user.language_code);
  if (tz && (!user.timezone || user.timezone === "UTC")) patch.timezone = tz;
  await ctx.db.from("app_user").update(patch).eq("id", user.id);
  return finishOnboarding(ctx, { ...user, ...patch } as AppUser);
}

// ---- after the first lesson: industry (optional, one tap) for the daily news ------------------
export async function industryCard(ctx: Ctx, user: AppUser) {
  const t = await newToken(ctx.db, user.id, "ob_ind", {});
  const btns = INDUSTRIES.map((x, i) => ({ text: x.name, callback_data: cb(t, `i${i}`) }));
  const rows = [];
  for (let i = 0; i < btns.length; i += 2) rows.push(btns.slice(i, i + 2));
  rows.push([{ text: "Skip", callback_data: cb(t, "skip") }]);
  await ctx.bot.send(ctx.chatId, "<b>Which industry do you work in?</b> I'll add one tech story from it to your daily news.", { inline_keyboard: rows });
}

export async function onIndustry(ctx: Ctx, user: AppUser, _tok: TokenRow, arg?: string) {
  if (arg === "skip") return show(ctx, "👍 No problem — you can add it any time in /settings.");
  const ind = INDUSTRIES[Number(arg?.slice(1))];
  if (!ind) return;
  await ctx.db.from("app_user").update({ industry: ind.slug }).eq("id", user.id);
  return show(ctx, `✅ Got it — your daily news now includes <b>${esc(ind.name)}</b>.`);
}

// ---- topics (onboarding step 2, and /settings) ---------------------------------------------------
export async function fieldsCard(ctx: Ctx, user: AppUser, sel: string[] = [], intro = true, mode = "onboard") {
  const t = await newToken(ctx.db, user.id, "ob_fields", { sel, mode });
  const btns = CATALOG.map((f, i) => ({
    text: `${sel.includes(f.slug) ? "✅" : f.emoji} ${f.name}`,
    callback_data: cb(t, `f${i}`),
  }));
  const rows = [];
  for (let i = 0; i < btns.length; i += 2) rows.push(btns.slice(i, i + 2));
  rows.push([{ text: mode === "onboard" ? "Looks good ▶" : "Done ▶", callback_data: cb(t, "done") }]);
  const picked = CATALOG.filter((f) => sel.includes(f.slug)).map((f) => f.name).join(", ");
  const head = intro
    ? `${esc(line("welcome", { name: user.display_name ?? "there" }))}\n\n<b>What do you want to get better at?</b> Tap to pick (you can change this any time).`
    : mode === "onboard"
    ? `<b>Your topics</b> (Step 2 of 3)${picked ? ` — I picked <b>${esc(picked)}</b> for you.` : ""} Tap to add more, then <b>Looks good</b>.`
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
    return routineCard(ctx, user);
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
  const when = `${String(user.delivery_time ?? "09:00").slice(0, 5)} (${user.timezone ?? "UTC"})`;
  await show(ctx,
    `🎉 <b>All set!</b> Your lesson arrives every day at <b>${esc(when)}</b> — change it any time in /settings.\n\n` +
      "<b>How it works:</b> read a short real-world scenario → answer a few questions → see why. " +
      "One lesson a day builds your 🔥 streak.\n\n<i>Your first name appears in the weekly league — use a nickname or hide it in the app's Settings.</i>\n\n" +
      "Shall we do your first one now? It takes about 3 minutes.",
    { inline_keyboard: [[{ text: "▶ Start my first lesson", callback_data: cb(t) }]] });
}
