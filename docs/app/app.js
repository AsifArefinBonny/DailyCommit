/* DailyCommit Mini App — vanilla JS, no build step. All text is set via textContent (no HTML injection). */
"use strict";
const API = "https://ybblpzymovvngtllrsbn.supabase.co/functions/v1/miniapp-api";
const tg = window.Telegram && window.Telegram.WebApp;
const view = document.getElementById("view");
let state = { me: null, lesson: null };

// ---- tiny DOM helper -------------------------------------------------------------------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const show = (...kids) => { view.replaceChildren(...kids); window.scrollTo(0, 0); };
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2200);
}
const haptic = (kind) => { try { tg?.HapticFeedback?.notificationOccurred(kind); } catch (_) { /* optional */ } };

// ---- API -------------------------------------------------------------------------------------
async function api(op, extra = {}) {
  const res = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-init-data": tg?.initData || "" },
    body: JSON.stringify({ op, ...extra }),
  });
  if (res.status === 401) throw new Error("auth");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function outsideTelegram() {
  show(h("div", { class: "card" },
    h("h1", {}, "Open DailyCommit in Telegram"),
    h("p", { class: "muted" }, "This app runs inside Telegram so your progress stays private to you."),
    h("a", { class: "btn", href: "https://t.me/MyDailyCommitBot" }, "Open @MyDailyCommitBot")));
}

// ---- router -------------------------------------------------------------------------------------
const routes = { home, learn, progress, board, settings, history, review };
async function route() {
  const [, name, arg] = (location.hash || "#/home").split("/");
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === name || (name === "history" && a.dataset.tab === "progress")));
  try {
    await (routes[name] || home)(arg);
  } catch (e) {
    if (e.message === "auth") return outsideTelegram();
    show(h("div", { class: "card" }, h("p", {}, "Something went wrong. Please try again."), h("p", { class: "muted" }, e.message)));
  }
}
window.addEventListener("hashchange", route);

async function loadMe(force) {
  if (!state.me || force) state.me = await api("me");
  const s = document.getElementById("streak");
  s.hidden = false; s.querySelector("b").textContent = state.me.user.streak;
  return state.me;
}

// ---- Home ---------------------------------------------------------------------------------------
async function home() {
  show(h("div", { class: "loading" }, "Loading…"));
  const me = await loadMe(true);
  const u = me.user;
  show(
    h("div", { class: "hero" },
      h("div", {}, `Hi ${u.name} 👋`),
      h("div", { class: "big" }, `🔥 ${u.streak}`),
      h("div", {}, u.streak === 1 ? "day streak" : "day streak · best " + u.longest),
      h("p", {}, me.today.done ? "✅ Today's lesson is done — extra lessons are always welcome." : "Today's 5-minute lesson is waiting.")),
    h("button", { onclick: () => (location.hash = "#/learn") }, me.today.done ? "▶ Take another lesson" : "▶ Start today's lesson"),
    h("div", { class: "stats", style: "margin-top:14px" },
      h("div", { class: "stat" }, h("b", {}, u.xp), h("span", {}, "XP")),
      h("div", { class: "stat" }, h("b", {}, u.longest), h("span", {}, "best streak")),
      h("div", { class: "stat" }, h("b", {}, "❄️ " + u.freezes), h("span", {}, "freezes"))),
    h("div", { class: "row", style: "margin-top:12px" },
      h("button", { class: "secondary", onclick: () => (location.hash = "#/history") }, "📜 History"),
      h("button", { class: "secondary", onclick: () => (location.hash = "#/board") }, "🏆 League")));
}

// ---- Lesson player ----------------------------------------------------------------------------
async function learn() {
  show(h("div", { class: "loading" }, "Picking your next lesson…"));
  const l = await api("next");
  if (l.preparing) {
    return show(h("div", { class: "card" }, h("h1", {}, "🧪 Preparing fresh lessons"),
      h("p", {}, "You've finished everything available for your topics. New ones are being written and checked by two AIs — usually a few minutes."),
      h("button", { class: "secondary", onclick: () => (location.hash = "#/home") }, "Back home")));
  }
  state.lesson = l;
  renderStep();
}

function dots(l) {
  return h("div", { class: "dots" }, l.steps.map((s, i) => h("i", { class: i < l.currentIdx ? "done" : i === l.currentIdx ? "cur" : "" })));
}

function renderStep() {
  const l = state.lesson;
  const s = l.steps[l.currentIdx];
  if (!s) return finishLesson();
  const head = [h("div", { class: "muted" }, l.topic), h("h1", {}, l.title), dots(l)];
  const c = s.content || {};
  if (s.widget === "read") {
    return show(...head, h("div", { class: "read" }, c.text || ""), diagram(s.diagram),
      h("button", { style: "margin-top:14px", onclick: async () => { await api("answer", { ul: l.ul, idx: l.currentIdx, answer: null }); l.currentIdx++; renderStep(); } }, "Continue ▶"));
  }
  const body = [h("div", { class: "prompt" }, c.prompt || "")];
  if (s.widget === "code_predict") body.push(code(c.code));
  if (s.widget === "diagram_label") body.push(diagram(c.diagram_mermaid || s.diagram));
  const area = h("div", {});
  body.push(area);
  show(...head, ...body);
  if (s.widget === "true_false") return choiceButtons(area, s, [["True", true], ["False", false]]);
  if (s.widget === "spot_bug") return spotBug(area, s);
  if (s.widget === "order_steps") return orderSteps(area, s);
  return choiceButtons(area, s, (c.options || []).map((o, i) => [o, i]));
}

function choiceButtons(area, s, opts) {
  const btns = opts.map(([label, value]) => h("button", { class: "opt", onclick: () => submit(s, value, btns, opts) }, label));
  area.replaceChildren(...btns);
}

async function submit(s, value, btns, opts) {
  btns?.forEach((b) => (b.disabled = true));
  const l = state.lesson;
  const r = await api("answer", { ul: l.ul, idx: l.currentIdx, answer: value });
  haptic(r.correct ? "success" : "error");
  if (btns && opts) {
    opts.forEach(([, v], i) => {
      if (String(v) === String(r.correctAnswer)) btns[i].classList.add("right");
      else if (String(v) === String(value) && !r.correct) btns[i].classList.add("wrong");
    });
  }
  showResult(r, s);
}

function answerLabel(s, a) {
  const c = s.content || {};
  if (s.widget === "true_false") return a ? "True" : "False";
  if (s.widget === "spot_bug") return `line ${a}`;
  if (s.widget === "order_steps") return (a || []).join(" → ");
  return (c.options || [])[a] ?? String(a);
}

function showResult(r, s, container) {
  const l = state.lesson;
  const box = h("div", { class: "result " + (r.correct ? "ok" : "bad") },
    h("b", {}, r.correct ? "✅ Correct!" : "❌ Not quite"),
    !r.correct && r.optionWhy ? h("div", { class: "why" }, h("i", {}, "Why not that: "), r.optionWhy) : null,
    !r.correct ? h("div", { class: "why" }, h("b", {}, "Answer: "), answerLabel(s, r.correctAnswer)) : null,
    r.why ? h("div", { class: "why" }, "💡 ", r.why) : null);
  const next = h("button", { onclick: () => { l.currentIdx++; renderStep(); } }, l.currentIdx + 1 >= l.steps.length ? "Finish 🎉" : "Next ▶");
  (container || view).append(box, next);
  next.scrollIntoView({ behavior: "smooth", block: "end" });
}

function code(src, onTap) {
  const pre = h("pre", { class: "code" + (onTap ? " tappable" : "") });
  String(src || "").split("\n").forEach((line, i) => {
    const ln = h("span", { class: "ln", onclick: onTap ? () => onTap(i + 1, ln) : null }, h("span", { class: "n" }, i + 1), line || " ");
    pre.append(ln);
  });
  return pre;
}

function spotBug(area, s) {
  let done = false;
  const pre = code(s.content.code, async (line, el) => {
    if (done) return;
    done = true;
    const l = state.lesson;
    const r = await api("answer", { ul: l.ul, idx: l.currentIdx, answer: line });
    haptic(r.correct ? "success" : "error");
    pre.children[r.correctAnswer - 1]?.classList.add("right");
    if (!r.correct) el.classList.add("wrong");
    showResult(r, s);
  });
  area.replaceChildren(h("p", { class: "muted" }, "Tap the line with the bug."), pre);
}

function orderSteps(area, s) {
  const items = [...s.content.items];
  // shuffle (never leave it in the given order)
  for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
  if (items.every((x, i) => x === s.content.items[i])) items.push(items.shift());
  const list = h("ol", { class: "order" });
  const render = () => list.replaceChildren(...items.map((t, i) => {
    const li = h("li", { "data-i": i },
      h("span", { class: "grip", "aria-hidden": "true" }, "⠿"), h("span", { class: "t" }, t),
      h("button", { "aria-label": "Move up", onclick: () => { if (i > 0) { [items[i - 1], items[i]] = [items[i], items[i - 1]]; render(); } } }, "↑"),
      h("button", { "aria-label": "Move down", onclick: () => { if (i < items.length - 1) { [items[i + 1], items[i]] = [items[i], items[i + 1]]; render(); } } }, "↓"));
    dragify(li, i);
    return li;
  }));
  function dragify(li, from) {
    li.querySelector(".grip").addEventListener("pointerdown", (e) => {
      e.preventDefault(); li.classList.add("dragging");
      const move = (ev) => {
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("li[data-i]");
        if (over && over !== li) {
          const to = Number(over.dataset.i);
          const [x] = items.splice(from, 1); items.splice(to, 0, x); from = to; render();
        }
      };
      const up = () => { document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); render(); };
      document.addEventListener("pointermove", move); document.addEventListener("pointerup", up);
    });
  }
  render();
  const check = h("button", { onclick: () => { check.disabled = true; submit(s, items, null, null); } }, "Check order");
  area.replaceChildren(h("p", { class: "muted" }, "Drag ⠿ (or use ↑ ↓) to put the steps in order."), list, check);
}

let mermaidId = 0;
function diagram(src) {
  if (!src) return null;
  const box = h("div", { class: "diagram" }, h("span", { class: "muted" }, "Loading diagram…"));
  const tryRender = async () => {
    if (!window.mermaid) return setTimeout(tryRender, 300);
    try {
      window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "default" });
      const { svg } = await window.mermaid.render(`m${++mermaidId}`, src);
      box.innerHTML = svg; // mermaid output is sanitized (securityLevel strict)
    } catch (_) { box.replaceChildren(h("pre", {}, src)); }
  };
  tryRender();
  return box;
}

async function finishLesson() {
  const l = state.lesson;
  const r = await api("finish", { ul: l.ul });
  haptic("success");
  state.me = null;
  const perfect = r.total > 0 && r.correct === r.total;
  show(h("div", { class: "celebrate" },
    h("div", { class: "big" }, perfect ? "🏆" : "🎉"),
    h("h1", {}, perfect ? "Perfect lesson!" : "Lesson complete!"),
    h("p", {}, `Score ${r.correct}/${r.total} · +${r.xp} XP`),
    h("p", {}, `🔥 ${r.streak}-day streak`)),
    h("button", { onclick: () => learn() }, "▶ Next lesson"),
    h("div", { class: "row", style: "margin-top:8px" },
      h("button", { class: "secondary", onclick: () => (location.hash = "#/home") }, "Home"),
      h("button", { class: "secondary", onclick: () => (location.hash = "#/review/" + l.ul) }, "Review")));
}

// ---- Progress & history --------------------------------------------------------------------------
async function progress() {
  show(h("div", { class: "loading" }, "Loading…"));
  const p = await api("progress");
  const byDay = new Map(p.days.map((d) => [d.date, d]));
  const cells = [];
  const today = new Date();
  for (let i = 7 * 17 - 1; i >= 0; i--) {
    const d = new Date(today); d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const n = byDay.get(key)?.lessons || 0;
    cells.push(h("i", { class: n >= 3 ? "l3" : n === 2 ? "l2" : n === 1 ? "l1" : "", title: `${key}: ${n} lesson(s)` }));
  }
  show(h("h1", {}, "Your progress"),
    h("div", { class: "stats" },
      h("div", { class: "stat" }, h("b", {}, p.totals.lessons), h("span", {}, "lessons")),
      h("div", { class: "stat" }, h("b", {}, p.totals.accuracy + "%"), h("span", {}, "accuracy")),
      h("div", { class: "stat" }, h("b", {}, p.totals.xp), h("span", {}, "XP"))),
    h("h2", {}, "Last 4 months"), h("div", { class: "heat" }, cells),
    h("button", { class: "secondary", style: "margin-top:14px", onclick: () => (location.hash = "#/history") }, "📜 Lesson history"));
}

async function history() {
  show(h("div", { class: "loading" }, "Loading…"));
  const { items } = await api("history");
  if (!items.length) return show(h("h1", {}, "History"), h("div", { class: "empty" }, "No lessons yet — your first one is a tap away."));
  show(h("h1", {}, "History"), h("div", { class: "list" }, items.map((it) =>
    h("div", { class: "it", onclick: () => (location.hash = "#/review/" + it.ul) },
      h("div", {}, h("div", {}, it.title), h("div", { class: "muted" }, `${it.topic} · ${String(it.date).slice(0, 10)}${it.redo ? " · practice" : ""}`)),
      h("b", {}, `${it.correct}/${it.total}`)))));
}

async function review(ul) {
  show(h("div", { class: "loading" }, "Loading…"));
  const r = await api("review", { ul });
  const parts = [h("h1", {}, r.title)];
  for (const s of r.steps) {
    const c = s.content || {};
    if (s.widget === "read") { parts.push(h("div", { class: "card read" }, c.text || ""), diagram(s.diagram)); continue; }
    const fake = { widget: s.widget, content: c };
    const ow = s.optionWhys;
    const whyNot = !s.correct && ow ? (Array.isArray(ow) ? ow[s.given] : ow[String(s.given)]) : null;
    parts.push(h("div", { class: "card" },
      h("div", { class: "prompt" }, c.prompt || ""),
      s.widget === "code_predict" || s.widget === "spot_bug" ? code(c.code) : null,
      h("div", { class: "result " + (s.correct ? "ok" : "bad") },
        h("div", {}, h("b", {}, s.correct ? "✅ You: " : "❌ You: "), s.given == null ? "—" : answerLabel(fake, s.given)),
        !s.correct ? h("div", {}, h("b", {}, "Answer: "), answerLabel(fake, s.correctAnswer)) : null,
        whyNot ? h("div", { class: "why" }, h("i", {}, "Why not yours: "), whyNot) : null,
        s.why ? h("div", { class: "why" }, "💡 ", s.why) : null)));
  }
  parts.push(h("button", { class: "secondary", onclick: () => history() }, "◀ Back to history"));
  show(...parts);
}

// ---- League -------------------------------------------------------------------------------------
async function board() {
  show(h("div", { class: "loading" }, "Loading…"));
  const b = await api("leaderboard");
  show(h("h1", {}, "Weekly league"),
    h("p", { class: "muted" }, `${b.lessonsThisWeek} lessons completed by learners this week. Resets every Monday.`),
    h("div", { class: "board" }, b.entries.map((e) => h("div", { class: "e" + (e.me ? " me" : "") },
      h("span", { class: "rk" }, e.rank), h("span", { class: "nm" }, e.name, e.me ? " (you)" : "", e.isAi ? h("span", { class: "ai" }, "AI rival") : null),
      h("b", {}, e.xp + " XP")))),
    h("p", { class: "muted", style: "margin-top:12px" }, "🤖 AI rivals are practice companions that learn alongside you — they're clearly marked and never real people."));
}

// ---- Settings -------------------------------------------------------------------------------------
const TIMEZONES = ["Asia/Dhaka", "Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Australia/Sydney", "UTC"];
async function settings() {
  const me = await loadMe(true);
  const u = me.user;
  const save = async (patch) => { await api("settings", { patch }); state.me = null; toast("Saved ✓"); };
  const tz = h("select", { onchange: (e) => save({ timezone: e.target.value }) },
    [...new Set([u.timezone, ...TIMEZONES])].map((z) => h("option", { value: z, selected: z === u.timezone }, z)));
  const times = ["06:00", "07:00", "08:00", "09:00", "10:00", "12:00", "13:00", "17:00", "18:00", "19:00", "20:00", "21:00", "22:00"];
  const time = h("select", { onchange: (e) => save({ delivery_time: e.target.value }) },
    [...new Set([u.deliveryTime, ...times])].sort().map((t) => h("option", { value: t, selected: t === u.deliveryTime }, t)));
  const per = h("select", { onchange: (e) => save({ lessons_per_day: Number(e.target.value) }) },
    [1, 2, 3, 4, 5].map((n) => h("option", { value: n, selected: n === u.lessonsPerDay }, n)));
  const toggle = (key, val) => h("input", { type: "checkbox", checked: val, onchange: (e) => save({ [key]: e.target.checked }) });
  const nick = h("input", { type: "text", maxlength: 20, placeholder: u.name, value: u.nickname || "" });
  nick.addEventListener("change", () => save({ nickname: nick.value.trim() || null }).catch(() => toast("2–20 letters or numbers")));
  const sel = new Set(me.fields.filter((f) => f.selected).map((f) => f.slug));
  const chips = me.fields.map((f) => {
    const c = h("button", { class: "chip" + (sel.has(f.slug) ? " on" : ""), onclick: () => { sel.has(f.slug) ? sel.delete(f.slug) : sel.add(f.slug); c.classList.toggle("on"); } }, `${f.emoji} ${f.name}`);
    return c;
  });
  show(h("h1", {}, "Settings"),
    h("label", { class: "field" }, "Daily lesson time", time),
    h("label", { class: "field" }, "Time zone", tz),
    h("label", { class: "field" }, "Lessons per day", per),
    h("label", { class: "field" }, "📰 Daily tech news", toggle("news_enabled", u.news)),
    h("label", { class: "field" }, "🔔 Reminder if I haven't learned", toggle("nudge_enabled", u.nudge)),
    h("label", { class: "field" }, "🏆 Show me in the league", toggle("show_on_leaderboard", u.showOnLeaderboard)),
    h("label", { class: "field" }, "League nickname", nick),
    h("label", { class: "field" }, "⏸ Pause daily lessons", toggle("paused", u.paused)),
    h("h2", {}, "Topics"), h("div", { class: "chips" }, chips),
    h("button", { style: "margin-top:12px", onclick: async () => {
      if (!sel.size) return toast("Pick at least one");
      await api("topics", { fields: [...sel] }); toast("Topics saved ✓");
    } }, "Save topics"),
    h("p", { class: "muted", style: "margin-top:16px" }, "Feedback, bug reports and data deletion: use /feedback and /settings in the chat."));
}

// ---- boot ------------------------------------------------------------------------------------------
(function boot() {
  if (!tg || !tg.initData) return outsideTelegram();
  tg.ready(); tg.expand();
  try { tg.setHeaderColor?.("bg_color"); } catch (_) { /* older clients */ }
  const start = tg.initDataUnsafe?.start_param;
  if (start === "learn" && !location.hash) location.hash = "#/learn";
  route();
})();
