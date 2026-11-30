/* DailyCommit Mini App — vanilla JS, no build step. All text is set via textContent (no HTML injection). */
"use strict";
// Pinned to the database's region: every DB round trip stays local, wherever the user is.
const API = "https://ybblpzymovvngtllrsbn.supabase.co/functions/v1/miniapp-api?forceFunctionRegion=ap-south-1";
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
// Compact page header: title + optional subtitle, and an optional action on the right.
function head(title, sub, action) {
  return h("div", { class: "phead" }, h("div", {}, h("h1", {}, title), sub ? h("div", { class: "muted" }, sub) : null), action || null);
}
// One-row stat strip (replaces stacked stat boxes).
function strip(items) {
  return h("div", { class: "strip" }, items.map(([v, l]) => h("div", {}, h("b", {}, v), h("span", {}, l))));
}
const show = (...kids) => { view.replaceChildren(...kids.flat().filter((k) => k != null && k !== false)); window.scrollTo(0, 0); };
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
const routes = { home, learn, progress, board, settings, history, review, share, admin, "admin-issues": adminIssues, "admin-feedback": adminFeedback, "admin-users": adminUsers, "admin-user": adminUser };
// Where "Back" goes from each screen. Telegram's Back button (and Android's hardware back) use this too,
// so back never closes the app unless you're already on Home.
const PARENT = { learn: "home", progress: "home", board: "home", settings: "home", history: "progress", review: "history",
  share: "progress", admin: "home", "admin-issues": "admin", "admin-feedback": "admin", "admin-users": "admin", "admin-user": "admin-users" };
function currentName() {
  const name = (location.hash || "#/home").split("/")[1];
  return routes[name] ? name : "home";
}
function goBack() {
  try { tg?.HapticFeedback?.impactOccurred("light"); } catch (_) { /* optional */ }
  location.hash = "#/" + (PARENT[currentName()] || "home");
}
function syncBack() {
  const showIt = currentName() !== "home";
  document.getElementById("back").hidden = !showIt;
  try { showIt ? tg?.BackButton?.show() : tg?.BackButton?.hide(); } catch (_) { /* older clients */ }
}
async function route() {
  const [, name, arg] = (location.hash || "#/home").split("/");
  syncBack();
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
  if (state.me.isOwner && !document.querySelector('[data-tab="admin"]')) {
    document.getElementById("tabs").append(h("a", { href: "#/admin", "data-tab": "admin" }, "🛠", h("span", {}, "Admin")));
  }
  return state.me;
}

// ---- Home ---------------------------------------------------------------------------------------
// Last-known "me" per Telegram user, so Home paints instantly and refreshes quietly.
const ME_KEY = () => `dc_me_${tg?.initDataUnsafe?.user?.id ?? "x"}`;
function cachedMe() { try { return JSON.parse(localStorage.getItem(ME_KEY()) || "null"); } catch (_) { return null; } }
function saveMe(me) { try { localStorage.setItem(ME_KEY(), JSON.stringify(me)); } catch (_) { /* optional */ } }

async function home() {
  const cached = cachedMe();
  if (cached && cached.user?.onboarded) renderHome(cached);
  else show(h("div", { class: "loading" }, "Loading…"));
  const me = await loadMe(true);
  saveMe(me);
  if (currentName() !== "home") return; // the user already moved on
  // don't wipe what they're typing; only re-render when something changed
  const typing = document.activeElement && document.activeElement.tagName === "INPUT";
  if (cached && !typing && JSON.stringify(cached) === JSON.stringify(me)) return;
  if (cached && typing) return;
  renderHome(me);
}

function renderHome(me) {
  const u = me.user;
  if (!u.onboarded) return onboarding(me);
  show(
    h("div", { class: "hero" },
      h("div", { class: "hero-top" },
        h("div", {}, h("div", { class: "hi" }, `Hi ${u.name} 👋`),
          h("div", { class: "sub" }, me.today.done ? "✅ Today's lesson done" : "Today's 5-min lesson is waiting")),
        h("div", { class: "flame" }, `🔥 ${u.streak}`)),
      h("div", { class: "hero-stats" },
        h("span", {}, h("b", {}, u.xp), " XP"), h("span", {}, h("b", {}, u.longest), " best"), h("span", {}, h("b", {}, u.freezes), " ❄️"))),
    h("button", { onclick: () => (location.hash = "#/learn") }, me.today.done ? "▶ Take another lesson" : "▶ Start today's lesson"),
    !u.profession ? roleCard(me) : null,
    briefingCard(me.briefing || (me.news ? [me.news] : []), u, me),
    learnAnything());
}

// ---- Onboarding: 3 one-tap steps, then straight into the first lesson ------------------------------
function onboarding(me) {
  const st = { role: null, fields: new Set() };
  const tabs = document.getElementById("tabs");
  tabs.hidden = true;
  const frame = (n, title, sub, ...body) => show(
    h("div", { class: "ob-steps" }, [1, 2, 3].map((i) => h("i", { class: i <= n ? "on" : "" }))),
    h("div", { class: "muted ob-n" }, `Step ${n} of 3`), h("h1", {}, title), sub ? h("p", { class: "muted" }, sub) : null, ...body);
  const done = () => { tabs.hidden = false; state.me = null; };
  const step1 = () => frame(1, `Welcome${me.user.name ? ", " + me.user.name : ""}! What do you do?`, "One tap — it shapes your lessons and your daily news.",
    h("div", { class: "ob-grid" }, me.professions.map((p) => h("button", { class: "secondary", onclick: () => { st.role = p; st.fields = new Set([p.field]); step2(); } }, p.name))),
    h("button", { class: "linkish", onclick: async () => {
      await api("topics", { fields: me.fields.map((f) => f.slug), timezone: tz() }); done(); location.hash = "#/learn";
    } }, "Skip — just show me lessons"));
  const step2 = () => {
    const chips = me.fields.map((f) => {
      const c = h("button", { class: "chip" + (st.fields.has(f.slug) ? " on" : ""), onclick: () => { st.fields.has(f.slug) ? st.fields.delete(f.slug) : st.fields.add(f.slug); c.classList.toggle("on"); } }, `${f.emoji} ${f.name}`);
      return c;
    });
    frame(2, "Your topics", "We picked these for your role. Tap to add more.", h("div", { class: "chips" }, chips),
      h("button", { style: "margin-top:12px", onclick: () => (st.fields.size ? step3() : toast("Pick at least one")) }, "Looks good ▶"));
  };
  const step3 = () => frame(3, "When should your daily lesson arrive?", `Times are in your time zone (${tz() || "UTC"}).`,
    h("div", { class: "ob-grid one" }, [["🌅 Morning", "08:00"], ["🍱 Lunch", "13:00"], ["🌙 Evening", "20:00"]].map(([l, t]) =>
      h("button", { class: "secondary ob-time", onclick: async (e) => {
        e.currentTarget.disabled = true;
        try { await api("onboard", { profession: st.role.slug, fields: [...st.fields], delivery_time: t, timezone: tz() }); }
        catch (err) { e.currentTarget.disabled = false; return toast(err.message || "Couldn't save — try again"); }
        haptic("success"); ready(t);
      } }, h("b", {}, l), h("span", { class: "muted" }, t)))));
  const ready = (t) => show(h("div", { class: "celebrate" }, h("div", { class: "big" }, "🎉"), h("h1", {}, "You're all set!")),
    h("div", { class: "card tight how" },
      h("div", {}, "📖 ", h("b", {}, "Read"), " a short real-world scenario"),
      h("div", {}, "✅ ", h("b", {}, "Answer"), " 2–4 quick questions"),
      h("div", {}, "💡 ", h("b", {}, "See why"), " — then rate it 👍/👎"),
      h("div", { class: "muted" }, `A new lesson arrives daily at ${t}. One a day builds your 🔥 streak.`)),
    h("button", { onclick: () => { done(); location.hash = "#/learn"; } }, "▶ Start my first lesson (3 min)"));
  step1();
}
function tz() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) { return undefined; } }

// After the first lesson: the one optional question (industry) — onboarding "on the go".
function industryCard(me) {
  const box = h("div", { class: "card tight" }, h("b", {}, "🏢 One last thing (optional)"),
    h("div", { class: "muted" }, "Your industry adds one relevant tech story to your daily news."));
  const sel = h("select", { "aria-label": "Industry" }, h("option", { value: "" }, "Choose industry…"), me.industries.map((i) => h("option", { value: i.slug }, i.name)));
  const save = h("button", { class: "sm", onclick: async () => {
    if (!sel.value) return toast("Choose one, or Skip");
    await api("settings", { patch: { industry: sel.value } }); state.me = null; box.replaceChildren(h("span", {}, "✅ Saved — it'll be in tomorrow's briefing."));
  } }, "Save");
  const skip = h("button", { class: "secondary sm", onclick: () => { try { localStorage.setItem("dc_ind_skip", "1"); } catch (_) { /* optional */ } box.remove(); } }, "Skip");
  box.append(h("div", { class: "inline", style: "margin-top:6px" }, sel, save, skip));
  return box;
}

// Ask once: the daily news follows the person's role and industry, not the topics they study.
function roleCard(me) {
  const role = h("select", { "aria-label": "Your role" }, h("option", { value: "" }, "Your role…"),
    me.professions.map((p) => h("option", { value: p.slug }, p.name)));
  const ind = h("select", { "aria-label": "Your industry" }, h("option", { value: "" }, "Industry (optional)…"),
    me.industries.map((i) => h("option", { value: i.slug }, i.name)));
  const save = h("button", { onclick: async () => {
    if (!role.value) return toast("Pick your role first");
    save.disabled = true;
    try { await api("settings", { patch: { profession: role.value, industry: ind.value || null } }); state.me = null; toast("Saved ✓ — your news now follows your work"); home(); }
    catch (_) { save.disabled = false; toast("Couldn't save — try again"); }
  } }, "Save");
  return h("div", { class: "card tight" }, h("b", {}, "📰 Make your daily news relevant"),
    h("div", { class: "muted" }, "What do you do, and in which industry?"),
    h("div", { class: "stack" }, role, ind, save));
}

function briefingCard(items, u, me = {}) {
  // label each story with the learner's actual role / industry, so it's clear why it's there
  const nameOf = (list, slug) => ((list || []).find((x) => x.slug === slug) || {}).name;
  const label = (n) => n.field.startsWith("ind-")
    ? "🏢 " + (nameOf(me.industries, u.industry) || "Your industry")
    : "💼 " + (nameOf(me.professions, u.profession) || "Your field");
  if (!items.length) {
    return u.news === false ? null : h("div", { class: "card tight muted" }, "📰 Your briefing arrives each morning with your lesson.");
  }
  return h("div", { class: "card tight" },
    h("div", { class: "card-head" }, h("b", {}, "📰 Today's briefing"), h("a", { href: "#/settings", class: "muted" }, "Change")),
    items.map((n, i) => {
      const more = h("div", { class: "news-more", hidden: true },
        n.summary ? h("div", {}, n.summary) : null,
        n.why ? h("div", { class: "muted" }, "Why it matters: ", n.why) : null,
        h("a", { href: n.url, onclick: (e) => { e.preventDefault(); try { tg.openLink(n.url); } catch (_) { window.open(n.url, "_blank", "noopener"); } } }, "Read the source →"));
      return h("div", { class: "news-item" + (i ? " sep" : "") },
        h("button", { class: "news-head", "aria-expanded": "false", onclick: (e) => { more.hidden = !more.hidden; e.currentTarget.setAttribute("aria-expanded", String(!more.hidden)); } },
          h("span", { class: "tag" }, label(n)), h("span", { class: "hl" }, n.headline)),
        more);
    }));
}

// "Learn anything": type a topic, two AIs write + check a lesson, the bot pings you when it's ready.
function learnAnything() {
  const input = h("input", { type: "text", maxlength: 60, placeholder: "Learn anything… e.g. Kafka consumer groups", "aria-label": "Topic to learn" });
  const status = h("div", { class: "muted", hidden: true, style: "margin-top:6px" });
  const go = h("button", { class: "go", "aria-label": "Make me a lesson", onclick: async () => {
    const topic = input.value.trim();
    if (topic.length < 3) return toast("Type a topic first");
    go.disabled = true;
    try {
      const r = await api("custom", { topic });
      status.hidden = false;
      if (r.ok) {
        haptic("success");
        status.textContent = `🧠 Preparing “${r.topic}” — checked by a second AI, usually a few minutes. The bot will ping you.`;
        input.value = "";
      } else status.textContent = r.message;
    } catch (e) { toast(e.message || "Couldn't send — try again"); }
    go.disabled = false;
  } }, "✨");
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go.click(); });
  return h("div", { class: "card tight" }, h("div", { class: "inline" }, input, go), status);
}

function newsCard(n) {
  return h("div", { class: "card news" },
    h("div", { class: "muted" }, "📰 Today in your field"),
    h("div", { style: "font-weight:600;margin:4px 0" }, n.headline),
    n.summary ? h("p", {}, n.summary) : null,
    n.why ? h("p", { class: "muted" }, h("i", {}, "Why it matters: "), n.why) : null,
    h("a", { href: n.url, onclick: (e) => { e.preventDefault(); try { tg.openLink(n.url); } catch (_) { window.open(n.url, "_blank", "noopener"); } } }, "Read the source →"));
}

// ---- Lesson player ----------------------------------------------------------------------------
async function learn() {
  show(h("div", { class: "loading" }, "Picking your next lesson…"));
  const l = await api("next");
  if (l.limitReached) {
    return show(h("div", { class: "celebrate" }, h("div", { class: "big" }, "🌟"), h("h1", {}, "That's all for today!"),
      h("p", {}, l.message || "We're out of questions for today. Come back tomorrow for more.")),
      h("button", { class: "secondary", onclick: () => (location.hash = "#/progress") }, "📊 See my progress"),
      h("button", { class: "secondary", style: "margin-top:8px", onclick: () => (location.hash = "#/home") }, "‹ Back home"));
  }
  if (l.preparing) {
    return show(h("div", { class: "card" }, h("h1", {}, "🧪 Out of questions — for now"),
      h("p", {}, "You've finished every lesson we have for your topics. Fresh ones are being written and checked by two AIs — usually a few minutes. Come back here a little later for more, and the bot will message you when the next one is ready."),
      h("button", { class: "secondary", onclick: () => (location.hash = "#/home") }, "‹ Back home")), learnAnything());
  }
  state.lesson = l;
  if (l.steps.some((st) => st.diagram || st.content?.diagram_mermaid)) loadMermaid().catch(() => { /* handled per diagram */ });
  renderStep();
}

function dots(l) {
  return h("div", { class: "dots" }, l.steps.map((s, i) => h("i", { class: i < l.currentIdx ? "done" : i === l.currentIdx ? "cur" : "" })));
}

function renderStep() {
  const l = state.lesson;
  const s = l.steps[l.currentIdx];
  if (!s) return finishLesson();
  const head = [h("div", { class: "lhead" }, h("span", {}, l.topic), h("span", {}, `${Math.min(l.currentIdx + 1, l.steps.length)}/${l.steps.length}`)),
    h("h1", { class: "ltitle" }, l.title), dots(l)];
  const c = s.content || {};
  if (s.widget === "read") {
    return show(...head, h("div", { class: "read" }, c.text || ""), diagram(s.diagram, true),
      h("button", { style: "margin-top:10px", onclick: async () => { await api("answer", { ul: l.ul, idx: l.currentIdx, answer: null }); l.currentIdx++; renderStep(); } }, "Continue ▶"));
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
// The diagram library is ~2.7 MB: load it only when a lesson actually has a diagram.
let mermaidLoading = null;
function loadMermaid() {
  if (window.mermaid) return Promise.resolve();
  mermaidLoading ??= new Promise((res, rej) => {
    const sc = document.createElement("script");
    sc.src = "https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js";
    sc.integrity = "sha384-rbtjAdnIQE/aQJGEgXrVUlMibdfTSa4PQju4HDhN3sR2PmaKFzhEafuePsl9H/9I";
    sc.crossOrigin = "anonymous";
    sc.onload = () => res(); sc.onerror = (e) => { mermaidLoading = null; rej(e); };
    document.head.append(sc);
  });
  return mermaidLoading;
}
// optional: true for diagrams that only illustrate the text (read steps) — on failure they quietly disappear.
function diagram(src, optional = false) {
  if (!src) return null;
  const box = h("div", { class: "diagram" }, h("span", { class: "muted" }, "Loading diagram…"));
  const fail = () => (optional ? box.remove() : box.replaceChildren(h("pre", {}, src)));
  const tryRender = async () => {
    // a slow or blocked CDN must never leave "Loading diagram…" on screen forever
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 15_000));
    try { await Promise.race([loadMermaid(), timeout]); } catch (_) { return fail(); }
    try {
      window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "default" });
      const { svg } = await window.mermaid.render(`m${++mermaidId}`, src);
      box.innerHTML = svg; // mermaid output is sanitized (securityLevel strict)
    } catch (_) { fail(); }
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
  const meNow = await loadMe(true).catch(() => null);
  let skipped = false; try { skipped = localStorage.getItem("dc_ind_skip") === "1"; } catch (_) { /* optional */ }
  const askIndustry = meNow && !meNow.user.industry && !skipped;
  show(h("div", { class: "celebrate" },
    h("div", { class: "big" }, perfect ? "🏆" : "🎉"),
    h("h1", {}, perfect ? "Perfect lesson!" : "Lesson complete!")),
    strip([[`${r.correct}/${r.total}`, "score"], [`+${r.xp}`, "XP"], [`🔥 ${r.streak}`, "streak"]]),
    rateCard(l.ul),
    askIndustry ? industryCard(meNow) : null,
    h("button", { onclick: () => learn() }, "▶ Next lesson"),
    h("div", { class: "row", style: "margin-top:6px" },
      h("button", { class: "secondary", onclick: () => (location.hash = "#/review/" + l.ul) }, "Review answers"),
      h("button", { class: "secondary", onclick: () => (location.hash = "#/share") }, "📤 Share")));
}

// "Was this useful?" — learners are the final judges of lesson quality.
function rateCard(ul) {
  const box = h("div", { class: "card tight rate" }, h("span", {}, "Was this useful?"));
  const vote = async (useful) => {
    btns.forEach((b) => (b.disabled = true));
    try {
      const r = await api("rate", { ul, useful });
      haptic("success");
      box.replaceChildren(h("span", {}, useful ? "🙏 Thanks — glad it helped!"
        : r.hidden ? "🙏 Thanks. That lesson is out — a better one is coming." : "🙏 Thanks — this helps us improve."));
    } catch (_) { btns.forEach((b) => (b.disabled = false)); toast("Couldn't save — try again"); }
  };
  const btns = [h("button", { class: "secondary sm", "aria-label": "Useful", onclick: () => vote(true) }, "👍"), h("button", { class: "secondary sm", "aria-label": "Not useful", onclick: () => vote(false) }, "👎")];
  box.append(h("span", { class: "rate-btns" }, btns));
  return box;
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
  show(head("Your progress", "Every lesson compounds."),
    strip([[p.totals.lessons, "lessons"], [p.totals.accuracy + "%", "accuracy"], [p.totals.xp, "XP"]]),
    h("div", { class: "card tight" }, h("div", { class: "card-head" }, h("b", {}, "Last 4 months"), h("span", { class: "muted" }, "darker = more lessons")),
      h("div", { class: "heat" }, cells)),
    h("div", { class: "row" },
      h("button", { class: "secondary", onclick: () => (location.hash = "#/history") }, "📜 History"),
      h("button", { onclick: () => (location.hash = "#/share") }, "📤 Share progress")));
}


// ---- Share card ------------------------------------------------------------------------------------
const LANDING = "https://asifarefinbonny.github.io/DailyCommit/";
function loadImg(src) {
  return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
}

async function share() {
  show(h("div", { class: "loading" }, "Making your card…"));
  const [me, p, logo] = [await loadMe(true), await api("progress"), await loadImg("../brand/logo-mark.svg")];
  const u = me.user;
  const W = 1080, H = 1350, F = "-apple-system, 'Segoe UI', Roboto, Inter, sans-serif";
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d");
  // background: deep navy with soft brand glows
  x.fillStyle = "#0B1020"; x.fillRect(0, 0, W, H);
  const glow = (cx, cy, r, col) => { const g = x.createRadialGradient(cx, cy, 0, cx, cy, r); g.addColorStop(0, col); g.addColorStop(1, "rgba(11,16,32,0)"); x.fillStyle = g; x.fillRect(0, 0, W, H); };
  glow(120, 80, 700, "rgba(79,70,229,.55)"); glow(1000, 1250, 720, "rgba(14,165,164,.45)");
  const round = (X, Y, w, hh, r, fill) => { x.beginPath(); x.roundRect(X, Y, w, hh, r); x.fillStyle = fill; x.fill(); };
  // header: logo + wordmark
  if (logo) x.drawImage(logo, 80, 80, 88, 88);
  x.fillStyle = "#fff"; x.textAlign = "left";
  x.font = `700 46px ${F}`; x.fillText("Daily", 188, 138);
  const dw = x.measureText("Daily").width; x.fillStyle = "#2DD4BF"; x.fillText("Commit", 188 + dw, 138);
  x.fillStyle = "rgba(255,255,255,.6)"; x.font = `500 26px ${F}`; x.fillText("Daily micro-lessons for tech professionals", 188, 176);
  // who
  x.fillStyle = "rgba(255,255,255,.75)"; x.font = `500 34px ${F}`;
  x.fillText(`${u.nickname || u.name} is building real skills,`, 80, 300);
  x.fillText("5 minutes a day.", 80, 346);
  // streak hero
  x.fillStyle = "#fff"; x.font = `800 230px ${F}`; x.fillText(String(u.streak), 72, 590);
  const sw = x.measureText(String(u.streak)).width;
  x.font = `700 54px ${F}`; x.fillText("🔥", 96 + sw, 470);
  x.font = `600 46px ${F}`; x.fillText(u.streak === 1 ? "day streak" : "day learning streak", 96 + sw, 560);
  // stats
  const stats = [[p.totals.lessons, "lessons"], [p.totals.accuracy + "%", "accuracy"], [u.xp, "XP earned"]];
  stats.forEach(([v, l], i) => {
    const X = 80 + i * 314;
    round(X, 650, 290, 170, 28, "rgba(255,255,255,.08)");
    x.fillStyle = "#fff"; x.font = `800 66px ${F}`; x.fillText(String(v), X + 30, 745);
    x.fillStyle = "rgba(255,255,255,.6)"; x.font = `500 28px ${F}`; x.fillText(l, X + 30, 790);
  });
  // last 8 weeks
  x.fillStyle = "rgba(255,255,255,.75)"; x.font = `600 28px ${F}`; x.fillText("Last 8 weeks", 80, 885);
  const byDay = new Map(p.days.map((d) => [d.date, d.lessons]));
  const gap = 10, cell = 54, ox = 80 + (920 - (14 * cell + 13 * gap)) / 2, today = new Date();
  for (let i = 0; i < 56; i++) {
    const d = new Date(today); d.setDate(d.getDate() - (55 - i));
    const n = byDay.get(d.toISOString().slice(0, 10)) || 0;
    const X = ox + (i % 14) * (cell + gap), Y = 908 + Math.floor(i / 14) * (cell + gap); // ends at 1154, pill starts 1180
    round(X, Y, cell, cell, 10, n >= 3 ? "#10B981" : n === 2 ? "#34D399" : n === 1 ? "#6EE7B7" : "rgba(255,255,255,.08)");
  }
  // call to action
  round(80, 1180, 920, 110, 55, "#fff");
  x.textAlign = "center";
  const fit = (t, max, size, weight) => { let z = size; do { x.font = `${weight} ${z}px ${F}`; z -= 1; } while (x.measureText(t).width > max && z > 18); };
  x.fillStyle = "#0B1020"; fit("Start your own streak — free on Telegram", 840, 36, 700); x.fillText("Start your own streak — free on Telegram", 540, 1228);
  x.fillStyle = "#4F46E5"; fit("@MyDailyCommitBot", 840, 28, 600); x.fillText("@MyDailyCommitBot", 540, 1268);
  const url = c.toDataURL("image/png");
  const img = h("img", { src: url, alt: "My DailyCommit progress card", class: "share-img" });
  const caption = `🔥 ${u.streak}-day learning streak on DailyCommit!\n\n` +
    `${p.totals.lessons} bite-size tech lessons so far, ${p.totals.accuracy}% accuracy. ` +
    `Each one takes ~5 minutes: read a short real-world scenario, answer a few questions, learn why.\n\n` +
    `Small daily commits to your skills compound. Free on Telegram — join me: ${LANDING}\n\n#LearningInPublic #ContinuousLearning #DailyCommit`;
  // canvas.toBlob, not fetch(dataURL): the page's CSP only allows fetches to our API
  const file = async () => new File([await new Promise((r) => c.toBlob(r, "image/png"))], "dailycommit-streak.png", { type: "image/png" });
  show(head("Share your progress", "A card worth posting"), img,
    h("div", { class: "row", style: "margin-top:8px" },
      h("button", { onclick: async () => {
        try { const f = await file(); if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f], text: caption }); return; } } catch (_) { /* fall through */ }
        const a = h("a", { href: url, download: "dailycommit-streak.png" }); document.body.append(a); a.click(); a.remove(); toast("Long-press the image to save it");
      } }, "📤 Share image"),
      h("button", { class: "secondary", onclick: async () => { try { await navigator.clipboard.writeText(caption); toast("Caption copied ✓"); } catch (_) { toast("Select and copy the caption below"); } } }, "📋 Copy caption")),
    h("button", { class: "secondary", style: "margin-top:6px", onclick: () => tg.openLink(`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(LANDING)}`) }, "Post on LinkedIn"),
    h("details", { class: "card tight" }, h("summary", {}, "Caption"), h("div", { class: "caption" }, caption)));
}

// ---- Admin (owner only — enforced on the server) ------------------------------------------------------
async function admin() {
  show(h("div", { class: "loading" }, "Loading…"));
  const o = await api("admin_overview");
  show(head("Admin", "Only you can see this"),
    h("div", { class: "row" },
      h("button", { onclick: () => (location.hash = "#/admin-issues") }, "🚨 Issues"),
      h("button", { class: "secondary", onclick: () => (location.hash = "#/admin-feedback") }, "💬 Feedback"),
      h("button", { class: "secondary", onclick: () => (location.hash = "#/admin-users") }, "👥 Users")),
    strip([[o.users.total, "users"], [o.users.dau, "active today"], [o.users.wau, "active 7d"]]),
    strip([[o.lessons.completedToday, "lessons today"], [o.lessons.bankApproved, "in bank"], [o.lessons.hidden, "hidden"]]),
    o.ratings ? strip([[`👍 ${o.ratings.up}`, "useful (7d)"], [`👎 ${o.ratings.down}`, "not useful (7d)"]]) : null,
    h("div", { class: "card tight" }, h("b", {}, "Free AI usage today"), o.ai.map((p) => h("div", { style: "margin:6px 0" },
      h("b", {}, p.provider), ` · ${p.used}/${p.limit} requests`, p.paused ? " · ⏸ paused" : "",
      h("div", { style: `height:6px;border-radius:3px;background:var(--bg);margin-top:4px` },
        h("div", { style: `height:6px;border-radius:3px;width:${p.limit ? Math.min(100, Math.round((p.used / p.limit) * 100)) : 0}%;background:var(--brand2)` }))))));
}

async function adminIssues() {
  show(h("div", { class: "loading" }, "Loading…"));
  const { items } = await api("admin_issues");
  if (!items.length) return show(head("Issues"), h("div", { class: "empty" }, "No open issues 🎉"));
  const resolvable = (k) => k === "app_error" || k === "bug" || k === "alert";
  show(head(`Issues (${items.length})`, "🔴 = urgent · Copy for Claude to get it fixed",
      h("button", { class: "secondary sm", onclick: async () => { await api("admin_resolve_all"); toast("Cleared ✓"); adminIssues(); } }, "✓ All")),
    ...items.map((it) => h("div", { class: "card tight" },
      h("div", { class: "muted" }, `${it.kind} · ${String(it.at).replace("T", " ").slice(0, 16)} UTC`),
      h("div", { style: "font-weight:600;margin:4px 0" }, it.title),
      it.detail ? h("div", { class: "muted clamp", style: "word-break:break-word;white-space:pre-wrap" }, String(it.detail).slice(0, 400)) : null,
      h("div", { class: "row", style: "margin-top:6px" },
        h("button", { class: "secondary sm", onclick: async () => { try { await navigator.clipboard.writeText(it.copy); toast("Copied ✓"); } catch (_) { toast("Copy failed"); } } }, "📋 Copy for Claude"),
        resolvable(it.kind)
          ? h("button", { class: "secondary sm", onclick: async () => { await api("admin_resolve", { kind: it.kind, id: it.id }); toast("Resolved ✓"); adminIssues(); } }, "✓ Resolve")
          : null))));
}

async function adminFeedback() {
  show(h("div", { class: "loading" }, "Loading…"));
  const { items } = await api("admin_feedback");
  if (!items.length) return show(head("Feedback"), h("div", { class: "empty" }, "No feedback yet."));
  const icon = { bug: "🐞", idea: "💡", praise: "❤️" };
  show(head("Feedback", `${items.length} message${items.length === 1 ? "" : "s"}`), ...items.map((f) => {
    const box = h("textarea", { rows: 2, placeholder: "Reply to this user…", style: "width:100%;margin-top:8px;border-radius:10px;padding:8px;background:var(--bg);color:var(--text);border:1px solid var(--bg2)" });
    return h("div", { class: "card tight" },
      h("div", { class: "muted" }, `${icon[f.type] || ""} ${f.type} · ${f.user}${f.source === "ai_tester" ? " (AI tester)" : ""} · ${f.status} · ${String(f.at).slice(0, 10)}`),
      h("div", { style: "margin:6px 0" }, f.message),
      f.reply ? h("div", { class: "muted" }, "↪ You replied: ", f.reply) : null,
      f.source === "user" && !f.reply ? [box, h("button", { style: "margin-top:6px", onclick: async () => {
        if (!box.value.trim()) return toast("Write a reply first");
        await api("admin_reply", { id: f.id, text: box.value.trim() }); toast("Sent ✓"); adminFeedback();
      } }, "Send reply")] : null);
  }));
}

async function adminUsers() {
  show(h("div", { class: "loading" }, "Loading…"));
  const { items } = await api("admin_users");
  show(head(`Users (${items.length})`), h("div", { class: "list" }, items.map((u) =>
    h("div", { class: "it", onclick: () => (location.hash = "#/admin-user/" + u.id) },
      h("div", {}, h("div", {}, u.name, u.nickname ? ` (${u.nickname})` : "", u.paused ? " · paused" : ""),
        h("div", { class: "muted" }, `${u.timezone} · joined ${String(u.joined).slice(0, 10)} · seen ${String(u.lastSeen || "").slice(0, 10)}`)),
      h("b", {}, `🔥${u.streak} · ${u.xp}XP`)))));
}

async function adminUser(id) {
  show(h("div", { class: "loading" }, "Loading…"));
  const d = await api("admin_user", { id });
  const p = d.profile;
  show(head(p.name || "User"),
    h("div", { class: "card tight" },
      h("div", {}, `🔥 ${p.streak} (best ${p.longest}) · ${p.xp} XP`),
      h("div", { class: "muted" }, `${p.timezone} · ${String(p.deliveryTime).slice(0, 5)} · ${p.lessonsPerDay}/day · news ${p.news ? "on" : "off"} · reminders ${p.nudge ? "on" : "off"}${p.paused ? " · paused" : ""}`),
      h("div", { class: "muted" }, `Joined ${String(p.joined).slice(0, 10)} · last seen ${String(p.lastSeen || "").slice(0, 16)}`)),
    h("h2", {}, "Lessons"), h("div", { class: "list" }, d.history.map((x) =>
      h("div", { class: "it" }, h("span", {}, x.title), h("b", {}, x.date ? `${x.correct}/${x.total}` : "in progress")))),
    h("h2", {}, "Recent activity"), h("div", { class: "muted" }, d.events.map((e) => `${String(e.at).slice(5, 16)} ${e.name}`).join(" · ") || "—"));
}

async function history() {
  show(h("div", { class: "loading" }, "Loading…"));
  const { items } = await api("history");
  if (!items.length) return show(head("History"), h("div", { class: "empty" }, "No lessons yet — your first one is a tap away."));
  show(head("History", `${items.length} lesson${items.length === 1 ? "" : "s"} · tap one to review`), h("div", { class: "list" }, items.map((it) =>
    h("div", { class: "it", onclick: () => (location.hash = "#/review/" + it.ul) },
      h("div", {}, h("div", {}, it.title), h("div", { class: "muted" }, `${it.topic} · ${String(it.date).slice(0, 10)}${it.redo ? " · practice" : ""}`)),
      h("b", {}, `${it.correct}/${it.total}`)))));
}

async function review(ul) {
  show(h("div", { class: "loading" }, "Loading…"));
  const r = await api("review", { ul });
  const parts = [head(r.title, "Review")];
  for (const s of r.steps) {
    const c = s.content || {};
    if (s.widget === "read") { parts.push(h("div", { class: "card read" }, c.text || ""), diagram(s.diagram, true)); continue; }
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
  show(...parts);
}

// ---- League -------------------------------------------------------------------------------------
async function board() {
  show(h("div", { class: "loading" }, "Loading…"));
  const b = await api("leaderboard");
  const meIdx = b.entries.findIndex((e) => e.me);
  const ahead = meIdx > 0 ? b.entries[meIdx - 1] : null;
  const behind = meIdx >= 0 && meIdx < b.entries.length - 1 ? b.entries[meIdx + 1] : null;
  const me = meIdx >= 0 ? b.entries[meIdx] : null;
  const medal = (r) => (r === 1 ? "🥇" : r === 2 ? "🥈" : r === 3 ? "🥉" : r);
  let banner = null;
  if (me && ahead) {
    const gap = ahead.xp - me.xp + 1;
    banner = h("div", { class: "card tight duel" }, h("b", {}, `⚔️ ${gap} XP to pass ${ahead.name}`),
      h("div", { class: "muted" }, gap <= 50 ? "One perfect lesson could do it." : `About ${Math.ceil(gap / 40)} lessons — go!`),
      h("button", { class: "sm", onclick: () => (location.hash = "#/learn") }, "▶ Learn"));
  } else if (me && meIdx === 0) {
    banner = h("div", { class: "card tight duel" }, h("b", {}, "👑 You're #1 this week"),
      h("div", { class: "muted" }, behind ? `${behind.name} is ${me.xp - behind.xp} XP behind — keep going.` : "Defend your spot."));
  }
  show(head("Weekly league", `Resets Monday · ${b.lessonsThisWeek} lessons this week`),
    banner,
    h("div", { class: "board" }, b.entries.map((e) => h("div", { class: "e" + (e.me ? " me" : "") },
      h("span", { class: "rk" }, medal(e.rank)), h("span", { class: "nm" }, e.name, e.me ? " (you)" : "", e.isAi ? h("span", { class: "ai" }, "AI") : null),
      h("b", {}, e.xp + " XP")))),
    h("p", { class: "muted fine" }, "AI rivals are practice companions, clearly marked — never real people."));
}

// ---- Settings -------------------------------------------------------------------------------------
const TIMEZONES = ["Asia/Dhaka", "Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Australia/Sydney", "UTC"];
async function settings() {
  const me = state.me || await loadMe(true);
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
  const pick = (key, list, val, blank) => h("select", { onchange: (e) => save({ [key]: e.target.value || null }) },
    h("option", { value: "" }, blank), list.map((x) => h("option", { value: x.slug, selected: x.slug === val }, x.name)));
  const row = (label, ctl) => h("label", { class: "field" }, h("span", {}, label), ctl);
  show(head("Settings"),
    h("div", { class: "group" }, h("div", { class: "gtitle" }, "About you"),
      row("💼 Role", pick("profession", me.professions, u.profession, "Not set")),
      row("🏢 Industry", pick("industry", me.industries, u.industry, "Not set")),
      row("🏷 League nickname", nick)),
    h("div", { class: "group" }, h("div", { class: "gtitle" }, "Daily lesson"),
      row("⏰ Time", time), row("🌍 Time zone", tz), row("📚 Lessons per day", per), row("⏸ Pause", toggle("paused", u.paused))),
    h("div", { class: "group" }, h("div", { class: "gtitle" }, "Notifications & privacy"),
      row("📰 Daily briefing", toggle("news_enabled", u.news)), row("🔔 Reminder if I skip", toggle("nudge_enabled", u.nudge)),
      row("🏆 Show me in the league", toggle("show_on_leaderboard", u.showOnLeaderboard))),
    h("div", { class: "group" }, h("div", { class: "gtitle" }, "Topics I study"), h("div", { class: "chips" }, chips),
      h("button", { style: "margin-top:10px", onclick: async () => {
        if (!sel.size) return toast("Pick at least one");
        let timezone; try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) { /* optional */ }
        await api("topics", { fields: [...sel], timezone }); state.me = null; toast("Topics saved ✓");
      } }, "Save topics")),
    h("p", { class: "muted fine" }, "Feedback, bug reports and data deletion: /feedback and /settings in the chat."));
}

// ---- boot ------------------------------------------------------------------------------------------
(function boot() {
  if (!tg || !tg.initData) return outsideTelegram();
  tg.ready(); tg.expand();
  try { tg.setHeaderColor?.("bg_color"); } catch (_) { /* older clients */ }
  try { tg.disableVerticalSwipes?.(); } catch (_) { /* older clients: swipe-down could close the app */ }
  try { tg.BackButton.onClick(goBack); } catch (_) { /* older clients */ }
  document.getElementById("back").addEventListener("click", goBack);
  const start = tg.initDataUnsafe?.start_param;
  if (start === "learn" && !location.hash) location.hash = "#/learn";
  route();
  if (currentName() !== "home") loadMe().catch(() => { /* header badge + Admin tab are optional */ });
})();
