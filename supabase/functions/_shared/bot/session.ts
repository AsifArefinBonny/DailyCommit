import type { Db } from "../db.ts";
import { answersMatch } from "../lesson/grade.ts";
import { line, MILESTONES } from "./copy.ts";
import { rateLesson } from "../lesson/rating.ts";
import { getOptionalEnv } from "../env.ts";
import { DAILY_LESSON_CAP, limitReachedText, pickLesson } from "./serve.ts";
import { MINIAPP_URL } from "./setup.ts";

import { body, choices, header, result, type StepRow } from "./render.ts";
import { type Bot, esc, type Keyboard } from "./tg.ts";
import { cb, consumeToken, newToken, type TokenRow } from "./tokens.ts";
import { type AppUser, logEvent } from "./users.ts";

export interface Ctx {
  db: Db;
  bot: Bot;
  chatId: number;
  /** message to edit in place (the one whose button was tapped) */
  messageId?: number;
}

interface UserLesson {
  id: string;
  user_id: string;
  lesson_id: string;
  current_idx: number;
  message_id: number | null;
  completed_at: string | null;
  is_redo: boolean;
}

async function lessonMeta(db: Db, lessonId: string) {
  const { data: l } = await db.from("lesson").select("id, title, topic_id, estimated_seconds").eq("id", lessonId).single();
  const { data: steps } = await db.from("lesson_step").select("*").eq("lesson_id", lessonId).order("idx", { ascending: true });
  return { lesson: l as { id: string; title: string; topic_id: string }, steps: (steps ?? []) as StepRow[] };
}

async function show(ctx: Ctx, text: string, kb?: Keyboard): Promise<number | undefined> {
  if (ctx.messageId) {
    await ctx.bot.edit(ctx.chatId, ctx.messageId, text, kb);
    return ctx.messageId;
  }
  const id = await ctx.bot.send(ctx.chatId, text, kb);
  ctx.messageId = id;
  return id;
}

const row = (...btns: { text: string; callback_data: string }[]) => btns;

/** Start (or resume) the next lesson for a user, or a specific one (redo). */
export async function startLesson(ctx: Ctx, user: AppUser, opts: { lessonId?: string; redo?: boolean } = {}) {
  let lessonId = opts.lessonId;
  let ulId: string | undefined;
  if (!lessonId) {
    const p = await pickLesson(ctx.db, user.id);
    if (p.kind === "preparing") {
      await show(ctx, "🧪 You've finished every lesson we have for your topics — we're out of questions for the moment! " +
        "Fresh ones are being prepared right now (usually a few minutes); I'll message you as soon as the next one is ready. " +
        "Meanwhile, /progress shows how far you've come.");
      return;
    }
    lessonId = p.lessonId;
    if (p.kind === "resume") ulId = p.userLessonId;
  }
  if (!ulId) {
    if (!opts.redo) {
      const day = new Date().toISOString().slice(0, 10);
      const { data: ok } = await ctx.db.rpc("rate_hit", { p_key: `lessons:${user.id}:${day}`, p_max: DAILY_LESSON_CAP });
      if (ok === false) {
        await show(ctx, limitReachedText());
        return;
      }
    }
    const { data, error } = await ctx.db.from("user_lesson").insert({
      user_id: user.id, lesson_id: lessonId, channel: "chat", is_redo: !!opts.redo, current_idx: 0,
      message_id: ctx.messageId ?? null,
    }).select("*").single();
    if (error || !data) throw new Error(`user_lesson insert failed: ${error?.message}`);
    ulId = (data as UserLesson).id;
    await logEvent(ctx.db, user.id, "lesson_started", { lesson_id: lessonId, redo: !!opts.redo });
  }
  await showStep(ctx, user, ulId);
}

export async function showStep(ctx: Ctx, user: AppUser, ulId: string, picked: number[] = []) {
  const { data } = await ctx.db.from("user_lesson").select("*").eq("id", ulId).single();
  const ul = data as UserLesson;
  const { lesson, steps } = await lessonMeta(ctx.db, ul.lesson_id);
  const s = steps[ul.current_idx];
  if (!s) return finish(ctx, user, ul.id);
  const head = header(lesson.title, ul.current_idx, steps.length);
  if (s.widget === "read") {
    const t = await newToken(ctx.db, user.id, "step_next", { ul: ul.id, idx: ul.current_idx });
    await show(ctx, `${head}\n\n${body(s)}`, { inline_keyboard: [row({ text: "Continue ▶", callback_data: cb(t) })] });
    return;
  }
  const action = s.widget === "order_steps" ? "order" : "answer";
  const t = await newToken(ctx.db, user.id, action, { ul: ul.id, idx: ul.current_idx, picked });
  const opts = choices(s, picked).map(([label, arg]) => ({ text: label, callback_data: cb(t, arg) }));
  const perRow = s.widget === "spot_bug" ? 4 : s.widget === "true_false" ? 2 : 1;
  const rows: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < opts.length; i += perRow) rows.push(opts.slice(i, i + perRow));
  await show(ctx, `${head}\n\n${body(s, picked)}`, { inline_keyboard: rows });
}

/** Handle a tap on an answer (or an order_steps item). Graded at most once per step. */
export async function onAnswer(ctx: Ctx, user: AppUser, tok: TokenRow, arg: string | undefined) {
  const { ul: ulId, idx } = tok.payload as { ul: string; idx: number };
  const { data } = await ctx.db.from("user_lesson").select("*").eq("id", ulId).single();
  const ul = data as UserLesson;
  if (!ul || ul.user_id !== user.id || ul.current_idx !== idx || ul.completed_at) return;
  const { lesson, steps } = await lessonMeta(ctx.db, ul.lesson_id);
  const s = steps[idx];

  let given: unknown = arg;
  if (s.widget === "order_steps") {
    const picked = [...((tok.payload.picked as number[]) ?? []), Number(arg)];
    const n = (s.content.items as string[]).length;
    if (picked.length < n) {
      await ctx.db.from("callback_action").update({ payload: { ...tok.payload, picked } }).eq("token", tok.token);
      await showStepWithToken(ctx, s, lesson.title, idx, steps.length, tok.token, picked);
      return;
    }
    given = picked.map((i) => (s.content.items as string[])[i]);
  } else if (s.widget === "true_false") {
    given = arg === "true";
  } else {
    given = Number(arg);
  }

  if (!(await consumeToken(ctx.db, tok.token))) return; // double tap
  const ok = answersMatch(s.widget, s.answer, given);
  await ctx.db.from("step_attempt").insert({ user_id: user.id, step_id: s.id, user_lesson_id: ul.id, answer: given, is_correct: ok });
  if (s.concept_tag) await updateReview(ctx.db, user.id, s.concept_tag, s.id, ok);
  await ctx.db.from("user_lesson").update({ current_idx: idx + 1 }).eq("id", ul.id);

  const last = idx + 1 >= steps.length;
  const t = await newToken(ctx.db, user.id, last ? "finish" : "step_next", { ul: ul.id, idx: idx + 1 });
  const text = `${header(lesson.title, idx, steps.length)}\n\n${body(s)}\n\n${result(s, given, ok, line(ok ? "correct" : "wrong"))}`;
  await show(ctx, text, { inline_keyboard: [row({ text: last ? "Finish 🎉" : "Next ▶", callback_data: cb(t) })] });
}

async function showStepWithToken(ctx: Ctx, s: StepRow, title: string, idx: number, total: number, token: string, picked: number[]) {
  const opts = choices(s, picked).map(([label, arg]) => [{ text: label, callback_data: cb(token, arg) }]);
  await show(ctx, `${header(title, idx, total)}\n\n${body(s, picked)}`, { inline_keyboard: opts });
}

export async function onNext(ctx: Ctx, user: AppUser, tok: TokenRow) {
  const { ul: ulId, idx } = tok.payload as { ul: string; idx: number };
  const { data } = await ctx.db.from("user_lesson").select("*").eq("id", ulId).single();
  const ul = data as UserLesson;
  if (!ul || ul.user_id !== user.id || ul.completed_at) return;
  if (tok.action_type === "step_next" && ul.current_idx === idx) {
    // read step → advance; answered step already advanced
    const { steps } = await lessonMeta(ctx.db, ul.lesson_id);
    if (steps[idx]?.widget === "read") await ctx.db.from("user_lesson").update({ current_idx: idx + 1 }).eq("id", ul.id);
  }
  await showStep(ctx, user, ul.id);
}

export async function finish(ctx: Ctx, user: AppUser, ulId: string) {
  const { data: attempts } = await ctx.db.from("step_attempt").select("is_correct").eq("user_lesson_id", ulId);
  const list = (attempts ?? []) as { is_correct: boolean }[];
  const correct = list.filter((a) => a.is_correct).length;
  const { data: res } = await ctx.db.rpc("complete_user_lesson", { p_user_lesson: ulId, p_correct: correct, p_total: list.length });
  const r = (Array.isArray(res) ? res[0] : res) as { xp: number; streak: number; first_today: boolean } | null;
  await logEvent(ctx.db, user.id, "lesson_completed", { user_lesson_id: ulId, correct, total: list.length });
  const perfect = list.length > 0 && correct === list.length;
  const lines = [
    `🎉 <b>Lesson complete!</b>`,
    `Score <b>${correct}/${list.length}</b> · +${r?.xp ?? 0} XP · 🔥 ${r?.streak ?? user.current_streak}-day streak`,
    "",
    perfect ? line("perfect") : line("finish"),
  ];
  if (r?.first_today && r.streak && MILESTONES[r.streak]) lines.push(MILESTONES[r.streak]);
  const next = await newToken(ctx.db, user.id, "lesson_start", {});
  const prog = await newToken(ctx.db, user.id, "progress", {});
  const fb = await newToken(ctx.db, user.id, "feedback_menu", { ul: ulId });
  const rate = await newToken(ctx.db, user.id, "rate", { ul: ulId });
  // onboarding "on the go": the optional industry question comes after the first lesson, not before it
  const { data: prof } = await ctx.db.from("app_user").select("industry").eq("id", user.id).maybeSingle();
  const ind = (prof as { industry?: string | null } | null)?.industry ? null : await newToken(ctx.db, user.id, "ind_card", {});
  lines.push("", "<i>Was this lesson useful?</i>");
  await show(ctx, lines.join("\n"), {
    inline_keyboard: [
      row({ text: "👍 Useful", callback_data: cb(rate, "up") }, { text: "👎 Not useful", callback_data: cb(rate, "down") }),
      row({ text: "▶ Next lesson", callback_data: cb(next) }),
      row({ text: "📊 Progress", callback_data: cb(prog) }, { text: "💬 Feedback", callback_data: cb(fb) }),
      ...(ind ? [row({ text: "🏢 Add your industry for news", callback_data: cb(ind) })] : []),
      [{ text: "✨ Open the app", web_app: { url: MINIAPP_URL } } as unknown as { text: string; callback_data: string }],
    ],
  });
}

export async function onRate(ctx: Ctx, user: AppUser, ulId: string, arg?: string) {
  if (arg !== "up" && arg !== "down") return;
  const { data } = await ctx.db.from("user_lesson").select("lesson_id, user_id").eq("id", ulId).maybeSingle();
  const ul = data as { lesson_id: string; user_id: string } | null;
  if (!ul || ul.user_id !== user.id) return;
  const isOwner = String(user.telegram_user_id) === (getOptionalEnv("OWNER_TELEGRAM_ID") ?? "");
  const r = await rateLesson(ctx.db, user.id, ul.lesson_id, arg === "up", { isOwner });
  await ctx.bot.send(ctx.chatId, arg === "up"
    ? "🙏 Thanks — glad it helped!"
    : `🙏 Thanks for the honest rating.${r.hidden ? " I've taken that lesson out and will write a better one." : " It helps me pick better lessons."} Tell me what was off with /feedback.`);
}

/** Tiny SM-2-style schedule per concept: right → longer gap, wrong → see it again tomorrow. */
export async function updateReview(db: Db, userId: string, concept: string, stepId: string, ok: boolean) {
  const { data } = await db.from("review_item").select("*").eq("user_id", userId).eq("concept_tag", concept).maybeSingle();
  const cur = data as { interval_days: number; repetitions: number; ease: number } | null;
  const reps = ok ? (cur?.repetitions ?? 0) + 1 : 0;
  const ease = Math.max(1.3, (cur?.ease ?? 2.5) + (ok ? 0.1 : -0.2));
  const interval = ok ? (reps === 1 ? 2 : Math.round((cur?.interval_days ?? 1) * ease)) : 1;
  const due = new Date(Date.now() + interval * 86_400_000).toISOString().slice(0, 10);
  await db.from("review_item").upsert({
    user_id: userId, concept_tag: concept, step_id: stepId, ease, interval_days: interval, repetitions: reps,
    due_date: due, last_result: ok ? "correct" : "wrong",
  }, { onConflict: "user_id,concept_tag" });
}

export { esc };
