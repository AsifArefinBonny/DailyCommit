import { getOptionalEnv } from "../env.ts";
import { line } from "./copy.ts";
import { fieldsCard, prefsCard, setTimezone, timeCard, tzCard, validTimezone } from "./onboarding.ts";
import type { Ctx } from "./session.ts";
import { esc } from "./tg.ts";
import { cb, newToken, type TokenRow } from "./tokens.ts";
import { type AppUser, logEvent } from "./users.ts";

const MAX_FEEDBACK = 2000;
const FEEDBACK_PER_DAY = 5;
const CUSTOM_PER_DAY = 3;
const CUSTOM_GLOBAL_PER_DAY = 50;

async function sha(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`dailycommit:${s}`));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

export const HELP = [
  "<b>DailyCommit</b> — five focused minutes a day.",
  "",
  "/learn — take a lesson now",
  "/learn <i>topic</i> — request a lesson on any topic",
  "/progress — streak, XP and accuracy",
  "/history — your past lessons",
  "/settings — topics, time, time zone, reminders",
  "/feedback — report a bug or suggest an idea",
  "/stop — pause daily lessons · /resume — turn them back on",
  "",
  "🔒 <b>Privacy:</b> no sign-up, email or phone. I store only your Telegram id, first name, settings and learning " +
    "history. Your first name (or a nickname) can appear in the weekly league — hide it in the app's Settings. " +
    "/settings → Delete my data removes everything.",
].join("\n");

export async function progress(ctx: Ctx, user: AppUser) {
  const { data: uls } = await ctx.db.from("user_lesson").select("id, completed_at, correct, total").eq("user_id", user.id);
  const done = ((uls ?? []) as { completed_at: string | null; correct: number; total: number }[]).filter((u) => u.completed_at);
  const correct = done.reduce((s, u) => s + (u.correct ?? 0), 0);
  const total = done.reduce((s, u) => s + (u.total ?? 0), 0);
  const { data: fresh } = await ctx.db.from("app_user").select("current_streak, longest_streak, xp, streak_freezes").eq("id", user.id).single();
  const u = (fresh ?? user) as AppUser & { streak_freezes?: number };
  await ctx.bot.send(ctx.chatId, [
    "📊 <b>Your progress</b>",
    `🔥 Streak: <b>${u.current_streak ?? 0}</b> days (best ${u.longest_streak ?? 0}) · ❄️ freezes: ${u.streak_freezes ?? 0}`,
    `⭐ XP: <b>${u.xp ?? 0}</b>`,
    `📚 Lessons completed: <b>${done.length}</b>`,
    `🎯 Accuracy: <b>${total ? Math.round((correct / total) * 100) : 0}%</b>`,
  ].join("\n"));
}

export async function history(ctx: Ctx, user: AppUser) {
  const { data: uls } = await ctx.db.from("user_lesson").select("lesson_id, completed_at, correct, total")
    .eq("user_id", user.id).order("completed_at", { ascending: false });
  const done = ((uls ?? []) as { lesson_id: string; completed_at: string | null; correct: number; total: number }[])
    .filter((u) => u.completed_at).slice(0, 10);
  if (!done.length) return ctx.bot.send(ctx.chatId, "No lessons yet — send /learn to take your first one. 🙂");
  const { data: ls } = await ctx.db.from("lesson").select("id, title").in("id", done.map((d) => d.lesson_id));
  const title = new Map(((ls ?? []) as { id: string; title: string }[]).map((l) => [l.id, l.title]));
  const rows = [];
  for (const d of done.slice(0, 5)) {
    const t = await newToken(ctx.db, user.id, "redo", { lesson: d.lesson_id });
    rows.push([{ text: `↻ ${String(title.get(d.lesson_id) ?? "Lesson").slice(0, 40)}`, callback_data: cb(t) }]);
  }
  await ctx.bot.send(ctx.chatId, ["📜 <b>Your recent lessons</b>", ...done.map((d) =>
    `• ${esc(title.get(d.lesson_id) ?? "Lesson")} — ${d.correct}/${d.total} · ${String(d.completed_at).slice(0, 10)}`), "", "Tap one to practise it again (half XP)."].join("\n"),
    { inline_keyboard: rows });
}

export async function settings(ctx: Ctx, user: AppUser) {
  const t = await newToken(ctx.db, user.id, "settings", {});
  const { data } = await ctx.db.from("app_user").select("*").eq("id", user.id).single();
  const u = (data ?? user) as AppUser;
  await ctx.bot.send(ctx.chatId, [
    "⚙️ <b>Settings</b>",
    `⏰ Daily lesson: ${esc(String(u.delivery_time).slice(0, 5))} (${esc(u.timezone)})`,
    `📚 Lessons a day: ${u.lessons_per_day} · 📰 News: ${u.news_enabled ? "on" : "off"}`,
    `🔔 Reminder if I haven't learned yet: ${u.nudge_enabled ? "on" : "off"}`,
  ].join("\n"), {
    inline_keyboard: [
      [{ text: "📚 Topics", callback_data: cb(t, "topics") }, { text: "⏰ Time", callback_data: cb(t, "time") }],
      [{ text: "🌍 Time zone", callback_data: cb(t, "tz") }, { text: "🔢 Lessons & news", callback_data: cb(t, "prefs") }],
      [{ text: `🔔 Reminders: ${u.nudge_enabled ? "turn off" : "turn on"}`, callback_data: cb(t, "nudge") }],
      [{ text: "🗑 Delete my data", callback_data: cb(t, "delete") }],
    ],
  });
}

export async function onSettings(ctx: Ctx, user: AppUser, tok: TokenRow, arg?: string) {
  switch (arg) {
    case "topics": return fieldsCard(ctx, user, [], false, "settings");
    case "time": return timeCard(ctx, user, "settings");
    case "tz": return tzCard(ctx, user, "settings");
    case "prefs": return prefsCard(ctx, user, user.news_enabled, "settings");
    case "nudge": {
      await ctx.db.from("app_user").update({ nudge_enabled: !user.nudge_enabled }).eq("id", user.id);
      return ctx.bot.send(ctx.chatId, `🔔 Reminders ${user.nudge_enabled ? "off" : "on"}.`);
    }
    case "delete": {
      const t = await newToken(ctx.db, user.id, "delete_confirm", {});
      return ctx.bot.send(ctx.chatId, "This permanently deletes your progress, history and settings. Are you sure?", {
        inline_keyboard: [[{ text: "Yes, delete everything", callback_data: cb(t, "yes") }, { text: "Cancel", callback_data: cb(t, "no") }]],
      });
    }
  }
  void tok;
}

export async function onDeleteConfirm(ctx: Ctx, user: AppUser, arg?: string) {
  if (arg !== "yes") return ctx.bot.send(ctx.chatId, "Cancelled — nothing was deleted. 🙂");
  // purge the custom topics this user asked for (their own words), then everything keyed to them
  const { data: jobs } = await ctx.db.from("ai_job").select("id, topic_id").eq("requested_by", user.id).eq("kind", "custom_lesson");
  const topicIds = [...new Set(((jobs ?? []) as { topic_id: string }[]).map((j) => j.topic_id).filter(Boolean))];
  await ctx.db.from("ai_job").delete().eq("requested_by", user.id).eq("kind", "custom_lesson");
  if (topicIds.length) {
    await ctx.db.from("lesson").delete().in("topic_id", topicIds);
    await ctx.db.from("topic").delete().in("id", topicIds).eq("source", "user");
  }
  await ctx.db.from("app_error").update({ context: null }).eq("user_id", user.id);
  await ctx.db.from("app_user").delete().eq("id", user.id);
  await ctx.bot.send(ctx.chatId, "Done. All your data is deleted. If you ever want to come back, just send /start. 👋");
}

export async function stop(ctx: Ctx, user: AppUser) {
  await ctx.db.from("app_user").update({ paused: true }).eq("id", user.id);
  await logEvent(ctx.db, user.id, "paused", {});
  await ctx.bot.send(ctx.chatId, line("goodbye"));
}

export async function resume(ctx: Ctx, user: AppUser) {
  await ctx.db.from("app_user").update({ paused: false }).eq("id", user.id);
  await ctx.bot.send(ctx.chatId, line("resume"));
}

// ---- custom topics ------------------------------------------------------------------------------
export async function customLesson(ctx: Ctx, user: AppUser, text: string) {
  const topic = text.replace(/\s+/g, " ").trim().slice(0, 60);
  const day = new Date().toISOString().slice(0, 10);
  // keyed by a hash of the Telegram id so the limit survives "delete my data" without storing the id itself
  const { data: mine } = await ctx.db.rpc("rate_hit", { p_key: `custom:${await sha(String(user.telegram_user_id))}:${day}`, p_max: CUSTOM_PER_DAY });
  if (mine === false) {
    return ctx.bot.send(ctx.chatId, `You've requested ${CUSTOM_PER_DAY} custom topics today — that's the daily limit so the free AI quota lasts for everyone. Try again tomorrow! 🙏`);
  }
  const { data: all } = await ctx.db.rpc("rate_hit", { p_key: `custom-global:${day}`, p_max: CUSTOM_GLOBAL_PER_DAY });
  if (all === false) {
    return ctx.bot.send(ctx.chatId, "Lots of custom requests today — please try again tomorrow. Meanwhile /learn has fresh lessons for you. 🙏");
  }
  const slug = `user-${crypto.randomUUID().slice(0, 8)}`;
  const { data: t } = await ctx.db.from("topic").insert({
    slug, name: topic, field: "custom", source: "user", status: "pending", concepts: [],
  }).select("id").single();
  const topicId = (t as { id: string }).id;
  await ctx.db.from("ai_job").insert({
    kind: "custom_lesson", topic_id: topicId, level: "intermediate", requested_by: user.id,
    custom_topic_text: topic, state: "write", priority: 10, attempts: 0,
  });
  await ctx.db.from("user_topic").upsert({ user_id: user.id, topic_id: topicId }, { onConflict: "user_id,topic_id" });
  await logEvent(ctx.db, user.id, "custom_topic", { topic });
  const s = await newToken(ctx.db, user.id, "lesson_start", {});
  await ctx.bot.send(ctx.chatId,
    `🧠 I'm preparing your lesson on <b>${esc(topic)}</b> — a second AI checks it before you see it. I'll send it as soon as it's ready (usually a few minutes).\n\nWant a lesson from your topics meanwhile?`,
    { inline_keyboard: [[{ text: "▶ Start a lesson", callback_data: cb(s) }]] });
}

// ---- feedback ----------------------------------------------------------------------------------
export async function feedbackMenu(ctx: Ctx, user: AppUser, from?: { ul?: string }) {
  const t = await newToken(ctx.db, user.id, "fb_type", { ul: from?.ul ?? null });
  const text = "💬 <b>Feedback</b> — what would you like to share?";
  const kb = { inline_keyboard: [[
    { text: "🐞 Bug", callback_data: cb(t, "bug") }, { text: "💡 Idea", callback_data: cb(t, "idea") },
    { text: "❤️ Praise", callback_data: cb(t, "praise") },
  ]] };
  await ctx.bot.send(ctx.chatId, text, kb);
}

export async function onFeedbackType(ctx: Ctx, user: AppUser, tok: TokenRow, arg?: string) {
  if (!["bug", "idea", "praise"].includes(arg ?? "")) return;
  await ctx.db.from("bot_state").upsert({
    user_id: user.id, kind: "feedback", payload: { type: arg, ul: tok.payload.ul ?? null },
    expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  }, { onConflict: "user_id" });
  const ask = arg === "bug" ? "What went wrong? A sentence or two is perfect (you can attach a screenshot too)."
    : arg === "idea" ? "What would make DailyCommit better for you?" : "Thank you! What did you like? 😊";
  await ctx.bot.send(ctx.chatId, ask);
}

export async function saveFeedback(ctx: Ctx, user: AppUser, state: { type: string; ul?: string | null }, text: string, photo?: string) {
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { data: recent } = await ctx.db.from("feedback").select("id").eq("user_id", user.id).gte("created_at", since);
  await ctx.db.from("bot_state").delete().eq("user_id", user.id);
  if (((recent ?? []) as unknown[]).length >= FEEDBACK_PER_DAY) {
    return ctx.bot.send(ctx.chatId, "Thanks! You've sent a lot today — I've got it all. 🙏");
  }
  let lessonId: string | null = null;
  if (state.ul) {
    const { data } = await ctx.db.from("user_lesson").select("lesson_id, user_id").eq("id", state.ul).maybeSingle();
    const r = data as { lesson_id: string; user_id: string } | null;
    if (r && r.user_id === user.id) lessonId = r.lesson_id;
  }
  const message = (text || "(screenshot)").slice(0, MAX_FEEDBACK);
  await ctx.db.from("feedback").insert({ user_id: user.id, type: state.type, message, photo_file_id: photo ?? null, lesson_id: lessonId });
  await logEvent(ctx.db, user.id, "feedback", { type: state.type });
  const owner = Number(getOptionalEnv("OWNER_TELEGRAM_ID"));
  if (owner) {
    const icon = state.type === "bug" ? "🐞" : state.type === "idea" ? "💡" : "❤️";
    await ctx.bot.send(owner, `${icon} <b>New ${state.type}</b> from ${esc(user.display_name ?? "a user")}\n\n${esc(message.slice(0, 900))}`).catch(() => {});
  }
  await ctx.bot.send(ctx.chatId, "Thank you! 🙏 I read every message — this helps make DailyCommit better.");
}

export async function onTzText(ctx: Ctx, user: AppUser, state: { mode?: string }, text: string) {
  const tz = text.trim();
  if (!validTimezone(tz)) return ctx.bot.send(ctx.chatId, "I couldn't recognise that time zone. Try something like <code>Asia/Tokyo</code>.");
  await ctx.db.from("bot_state").delete().eq("user_id", user.id);
  ctx.messageId = undefined;
  return setTimezone(ctx, user, tz, state.mode ?? "onboard");
}
