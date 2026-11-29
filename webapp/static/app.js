/* Security+ Study Hub — vanilla JS single page app. All data rendered with textContent (no innerHTML of data).
   UI strings go through t() (static/i18n.js). Keys are the Vietnamese source strings. */
"use strict";

// ---------------------------------------------------------------- helpers
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else if (k === "style") el.style.cssText = v; // CSSOM (allowed by CSP, unlike inline style attributes)
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function toast(msg) { const el = $("#toast"); el.textContent = msg; el.classList.add("show"); clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove("show"), 2200); }
function bar(p) { return h("div", { class: "bar" }, h("i", { style: `width:${Math.max(0, Math.min(100, p))}%` })); }
function highlight(snippet) { // "[[x]]" markers from server -> <mark>
  const out = []; const re = /\[\[(.*?)\]\]/g; let last = 0, m;
  while ((m = re.exec(snippet))) { out.push(snippet.slice(last, m.index), h("mark", null, m[1])); last = re.lastIndex; }
  out.push(snippet.slice(last)); return out;
}
function download(name, text, type) {
  const a = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
}
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const AI_BADGE = () => h("span", { class: "badge ai", title: t("Do AI tạo dựa trên nội dung bài; không phải nội dung gốc") }, t("AI tạo"));
const SRC_BADGE = () => h("span", { class: "badge src", title: t("Nguyên văn từ tài liệu gốc") }, t("Nguyên văn"));
const VI_ONLY = () => (LANG !== "vi" ? h("p", { class: "muted small" }, t("Giải thích đáp án hiện chỉ có bằng tiếng Việt.")) : null);

// ---------------------------------------------------------------- data
const D = { src: null, lessons: {}, chapters: {}, content: {}, trans: {}, acr: {}, state: null };
async function loadSource() {
  D.src = await api("/data/source.json");
  for (const c of D.src.chapters) D.chapters[c.id] = c;
  D.src.lessons.forEach((l, i) => { l.idx = i; D.lessons[l.id] = l; });
  const a = await api("/data/content/acronyms.json");
  for (const x of a.acronyms || []) D.acr[x.acr] = x;
}
async function loadChapter(cid) {
  if (!D.content[cid]) {
    const j = await api(`/data/content/${cid}.json`);
    const m = {}; for (const l of j.lessons || []) m[l.lesson_id] = l;
    D.content[cid] = m;
  }
  return D.content[cid];
}
async function loadAllContent() { await Promise.all(D.src.chapters.map((c) => loadChapter(c.id))); }
async function loadTranslation(cid) { // -> {lesson_id: {i: {ja, vi}}}
  if (!D.trans[cid]) {
    const j = await api(`/data/translations/${cid}.json`);
    const m = {}; for (const l of j.lessons || []) { m[l.lesson_id] = {}; for (const b of l.blocks) m[l.lesson_id][b.i] = b; }
    D.trans[cid] = m;
  }
  return D.trans[cid];
}
const contentOf = (lid) => (D.content[D.lessons[lid].chapter] || {})[lid];
async function refreshState() { D.state = await api("/api/state"); applyTheme(); applyLang(); return D.state; }
const setting = (k, d) => (D.state && D.state.settings[k] != null ? D.state.settings[k] : d);
async function saveSetting(key, value) { await api("/api/settings", { key, value }); await refreshState(); }
const studiedSet = () => new Set(D.state.progress.filter((p) => p.studied).map((p) => p.lesson_id));
function lessonDomains(l) {
  const objs = l.objectives.length ? l.objectives : D.chapters[l.chapter].objectives;
  return [...new Set(objs.map((o) => o.split(".")[0]))];
}
const domainName = (d) => (D.src.domains.find((x) => x.id === d) || {}).title || `Domain ${d}`;
const isReview = (l) => l.title === "Section Review";
function allQuestions() {
  const out = [];
  for (const c of D.src.chapters) for (const lid of c.lessons) { const x = contentOf(lid); if (x) for (const q of x.questions) out.push(q); }
  return out;
}
const qStats = () => { const m = {}; for (const s of D.state.question_stats) m[s.question_id] = s; return m; };
const chLabel = (c) => `${c.id.slice(2)}. ${c.title}`;

// ---------------------------------------------------------------- TTS (offline voices only)
const TTS = {
  voices: [], last: null,
  init() {
    if (!("speechSynthesis" in window)) return;
    const load = () => { this.voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en") && v.localService); };
    load(); speechSynthesis.onvoiceschanged = load;
    $("#ttsStop").onclick = () => this.stop();
    $("#ttsPause").onclick = () => { if (speechSynthesis.paused) { speechSynthesis.resume(); $("#ttsPause").textContent = t("Tạm dừng"); } else { speechSynthesis.pause(); $("#ttsPause").textContent = t("Tiếp tục"); } };
    $("#ttsRepeat").onclick = () => this.last && this.play(this.last);
  },
  voice() { const n = setting("voice", ""); return this.voices.find((v) => v.name === n) || this.voices[0]; },
  play(parts) { // parts: [{text, rate}]
    if (!("speechSynthesis" in window)) return toast(t("Trình duyệt không hỗ trợ đọc to"));
    const v = this.voice();
    if (!v) return toast(t("Không tìm thấy giọng tiếng Anh offline trên máy (xem Cài đặt)"));
    speechSynthesis.cancel(); this.last = parts;
    const base = parseFloat(setting("rate", "1")) || 1;
    $("#ttsbar").hidden = false; $("#ttsPause").textContent = t("Tạm dừng");
    parts.forEach((p, i) => {
      const u = new SpeechSynthesisUtterance(p.text); u.voice = v; u.lang = v.lang; u.rate = Math.max(0.3, Math.min(2, base * (p.rate || 1)));
      u.onstart = () => { $("#ttsText").textContent = p.text; };
      if (i === parts.length - 1) u.onend = () => { $("#ttsbar").hidden = true; };
      speechSynthesis.speak(u);
    });
  },
  say(text, mode) { // mode: normal | slow | slow-normal
    if (mode === "slow") return this.play([{ text, rate: 0.6 }]);
    if (mode === "slow-normal") return this.play([{ text, rate: 0.6 }, { text, rate: 1 }]);
    return this.play([{ text, rate: 1 }]);
  },
  stop() { if ("speechSynthesis" in window) speechSynthesis.cancel(); $("#ttsbar").hidden = true; },
};
const sayBtn = (text, title) => { title = title || t("Nghe"); return h("button", { class: "say", title, "aria-label": title, onclick: (e) => { e.stopPropagation(); TTS.say(text); } }, "🔊"); };

// ---------------------------------------------------------------- router
const routes = {};
let cleanup = null;
async function render() {
  if (cleanup) { cleanup(); cleanup = null; }
  TTS.stop();
  const hash = location.hash.slice(2) || "";
  const [path, qs] = hash.split("?");
  const parts = path.split("/");
  const params = new URLSearchParams(qs || "");
  const name = parts[0] || "";
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === (name === "lesson" ? "chapters" : name)));
  document.body.classList.remove("side-open");
  const view = $("#view"); view.replaceChildren(h("div", { class: "loading" }, t("Đang tải…")));
  try {
    const fn = routes[name] || routes[""];
    const node = await fn(parts.slice(1), params);
    view.replaceChildren(node);
  } catch (e) {
    console.error(e);
    view.replaceChildren(h("div", { class: "notice" }, t("Có lỗi khi hiển thị trang: {m}", { m: e.message })));
  }
  window.scrollTo(0, 0);
}
const crumb = (s) => { $("#crumb").textContent = s; document.title = s + " · Security+ Study Hub"; };

// ---------------------------------------------------------------- Dashboard
routes[""] = async () => {
  crumb(t("Tổng quan"));
  await refreshState(); await loadAllContent();
  const st = studiedSet();
  const L = D.src.lessons;
  const studied = L.filter((l) => st.has(l.id)).length;
  const cards = buildCards("all");
  const srs = Object.fromEntries(D.state.srs.map((c) => [c.card_id, c]));
  const due = cards.filter((c) => srs[c.id] && srs[c.id].due <= D.state.today).length;
  const vocabLearned = D.state.vocab.filter((v) => v.status === "learned").length;
  const qs = D.state.question_stats; const attempted = qs.length; const right = qs.filter((s) => s.last === 1).length;
  const last = setting("last_lesson"); const lastL = last && D.lessons[last];
  const exDate = setting("exam_date");
  const days = exDate ? Math.ceil((new Date(exDate) - new Date(D.state.today)) / 864e5) : null;

  const domRows = D.src.domains.map((d) => {
    const ls = L.filter((l) => !isReview(l) && lessonDomains(l).includes(d.id));
    const s = ls.filter((l) => st.has(l.id)).length;
    return h("div", { class: "prog-row" }, h("span", null, `${d.id}.0 ${d.title}`), bar(pct(s, ls.length)), h("span", { class: "muted small nowrap" }, `${s}/${ls.length}`));
  });
  const chRows = D.src.chapters.map((c) => {
    const s = c.lessons.filter((x) => st.has(x)).length;
    return h("div", { class: "prog-row" }, h("a", { href: `#/chapters?open=${c.id}` }, chLabel(c)), bar(pct(s, c.lessons.length)), h("span", { class: "muted small nowrap" }, `${s}/${c.lessons.length}`));
  });
  const weak = weakAreas();
  return h("div", null,
    h("h1", null, t("Tổng quan")),
    h("p", { class: "muted" }, t("Mọi con số được tính từ dữ liệu học thật của bạn trên máy này.")),
    h("div", { class: "grid k4" },
      stat(`${pct(studied, L.length)}%`, t("Bài đã học ({a}/{b})", { a: studied, b: L.length })),
      stat(due, t("Flashcard đến hạn hôm nay"), "#/flashcards"),
      stat(attempted ? `${pct(right, attempted)}%` : "–", attempted ? t("Câu hỏi đúng ở lần gần nhất ({a}/{b} câu đã làm)", { a: right, b: attempted }) : t("Chưa làm câu hỏi nào"), "#/practice"),
      stat(vocabLearned, t("Từ vựng đã thuộc"), "#/vocab"),
      stat(days == null ? "–" : days >= 0 ? t("{n} ngày", { n: days }) : t("Đã qua"), exDate ? t("Đến ngày thi ({d})", { d: exDate }) : t("Chưa đặt ngày thi — vào Cài đặt"), "#/settings")),
    h("div", { class: "row", style: "margin-top:16px" },
      lastL ? h("a", { class: "btn primary", href: `#/lesson/${lastL.id}` }, t("▶ Học tiếp: {x}", { x: lastL.title })) : h("a", { class: "btn primary", href: `#/lesson/${L[0].id}` }, t("▶ Bắt đầu học từ bài 1")),
      h("a", { class: "btn", href: "#/flashcards" }, t("Ôn flashcard")), h("a", { class: "btn", href: "#/practice" }, t("Luyện câu hỏi")), h("a", { class: "btn", href: "#/exam" }, t("Thi thử"))),
    h("div", { class: "grid k2", style: "margin-top:18px" },
      h("div", { class: "card" }, h("h2", { style: "margin-top:0" }, t("Tiến độ theo domain")), domRows,
        h("p", { class: "muted small" }, t("Bài được gán domain theo tag (OBJ. x.y) trong tiêu đề bài của Dion Study Guide."))),
      h("div", { class: "card" }, h("h2", { style: "margin-top:0" }, t("Điểm yếu (theo câu hỏi đã làm)")),
        weak.length ? h("table", null, h("tr", null, h("th", null, "Domain"), h("th", null, t("Đúng")), h("th", null, t("Số lần"))),
          weak.map((w) => h("tr", null, h("td", null, `${w.d}.0 ${domainName(w.d)}`), h("td", null, `${w.p}%`), h("td", null, w.n))))
          : h("p", { class: "muted" }, t("Chưa đủ dữ liệu (cần ≥ 5 lần trả lời mỗi domain).")),
        D.state.exams.length ? [h("h3", null, t("Thi thử gần đây")), h("table", null, D.state.exams.slice(0, 5).map((e) =>
          h("tr", null, h("td", null, e.finished.replace("T", " ")), h("td", null, `${e.correct}/${e.total}`), h("td", null, `${pct(e.correct, e.total)}%`))))] : null)),
    h("div", { class: "card", style: "margin-top:18px" }, h("h2", { style: "margin-top:0" }, t("Tiến độ theo chương")), chRows));
};
function stat(v, l, href) { const c = h("div", { class: "card stat" }, h("div", { class: "v" }, v), h("div", { class: "l" }, l)); return href ? h("a", { href, style: "color:inherit;text-decoration:none" }, c) : c; }
function weakAreas() {
  const by = {};
  for (const s of D.state.question_stats) {
    const l = D.lessons[s.question_id.slice(0, 4)]; if (!l) continue;
    for (const d of lessonDomains(l)) { by[d] = by[d] || { n: 0, ok: 0 }; by[d].n += s.n; by[d].ok += s.ok; }
  }
  return Object.entries(by).filter(([, v]) => v.n >= 5).map(([d, v]) => ({ d, n: v.n, p: pct(v.ok, v.n) })).sort((a, b) => a.p - b.p);
}

// ---------------------------------------------------------------- Chapters
routes.chapters = async (_, params) => {
  crumb(t("Học theo chương"));
  await refreshState();
  const st = studiedSet(); const bm = new Set(D.state.bookmarks); const open = params.get("open");
  return h("div", null, h("h1", null, t("Học theo chương")),
    h("p", { class: "muted" }, t("Dion Training Security+ (SY0-801) Study Guide — 31 chương, 336 bài. Bấm tên chương để mở danh sách bài.")),
    h("div", { class: "grid ch-list" }, D.src.chapters.map((c) => {
      const s = c.lessons.filter((x) => st.has(x)).length;
      const list = h("ul", { class: "lesson-list", hidden: open !== c.id }, c.lessons.map((lid) => {
        const l = D.lessons[lid];
        return h("li", null, h("span", { class: "tick" }, st.has(lid) ? "✓" : ""), h("a", { href: `#/lesson/${lid}` }, l.title),
          bm.has(lid) ? h("span", { class: "badge warn" }, "★") : null, h("span", { class: "spacer" }), h("span", { class: "muted small" }, t("PDF tr.{p}", { p: l.page })));
      }));
      return h("div", { class: "card ch" },
        h("div", { class: "ch-head", onclick: () => { list.hidden = !list.hidden; } },
          h("span", { class: "t" }, chLabel(c)), h("span", { class: "muted small" }, c.meta),
          h("div", { style: "width:140px" }, bar(pct(s, c.lessons.length))), h("span", { class: "muted small nowrap" }, `${s}/${c.lessons.length}`)), list);
    })));
};

// ---------------------------------------------------------------- Lesson
routes.lesson = async ([lid]) => {
  const l = D.lessons[lid]; if (!l) return h("div", { class: "empty" }, t("Không tìm thấy bài."));
  const ch = D.chapters[l.chapter];
  crumb(`${chLabel(ch)} › ${l.title}`);
  await loadChapter(l.chapter);
  await api("/api/lesson", { lesson_id: lid, opened: true }); await refreshState();
  const x = contentOf(lid);
  const tr = (await loadTranslation(l.chapter))[lid];
  const hasTr = tr && Object.keys(tr).length > 0;
  const prev = D.src.lessons[l.idx - 1], next = D.src.lessons[l.idx + 1];
  const isStudied = studiedSet().has(lid); const isBm = D.state.bookmarks.includes(lid);
  const lblStudied = (on) => (on ? t("✓ Đã học") : t("Đánh dấu đã học"));

  // ---- left: original text
  const allText = l.blocks.map((b) => b.x).join(". ");
  const src = h("div", { class: "src-text" });
  let ul = null, stack = [];
  for (const b of l.blocks) {
    if (b.t === "li") {
      if (!ul) { ul = h("ul"); stack = [ul]; src.append(ul); }
      while (stack.length > b.lv + 1) stack.pop();
      while (stack.length < b.lv + 1) { const parentLi = stack[stack.length - 1].lastElementChild; const sub = h("ul"); (parentLi || stack[stack.length - 1]).append(sub); stack.push(sub); }
      stack[stack.length - 1].append(h("li", null, b.x, sayBtn(b.x, t("Nghe đoạn này"))));
    } else {
      ul = null;
      src.append(b.t === "h" ? h("h3", null, b.x) : h("p", null, b.x, sayBtn(b.x, t("Nghe đoạn này"))));
    }
  }
  const studiedBtn = h("button", { class: "btn" + (isStudied ? " on" : ""), onclick: async () => {
    const on = !studiedBtn.classList.contains("on"); await api("/api/lesson", { lesson_id: lid, studied: on });
    studiedBtn.classList.toggle("on", on); studiedBtn.textContent = lblStudied(on); toast(on ? t("Đã đánh dấu đã học") : t("Đã bỏ đánh dấu"));
  } }, lblStudied(isStudied));
  const bmBtn = h("button", { class: "btn" + (isBm ? " on" : ""), onclick: async () => {
    const on = !bmBtn.classList.contains("on"); await api("/api/bookmark", { lesson_id: lid, on }); bmBtn.classList.toggle("on", on); bmBtn.textContent = on ? "★ Bookmark" : "☆ Bookmark";
  } }, isBm ? "★ Bookmark" : "☆ Bookmark");
  const left = h("div", { class: "card" },
    h("div", { class: "row" }, h("span", { class: "badge" }, t("Chương {c} · {l}", { c: ch.id.slice(2), l: lid })), l.objectives.map((o) => h("a", { class: "badge src", href: `#/objectives?o=${o}` }, `OBJ ${o}`)),
      h("span", { class: "spacer" }), SRC_BADGE()),
    h("h1", { style: "margin-top:8px" }, l.title),
    h("div", { class: "row", style: "margin:8px 0 4px" },
      h("a", { class: "btn", href: `/pdf/dion#page=${l.page}`, target: "_blank", rel: "noopener" }, t("📄 Mở PDF gốc trang {p}", { p: l.page })),
      h("button", { class: "btn", onclick: () => TTS.say(allText) }, t("🔊 Đọc cả bài")),
      h("button", { class: "btn", onclick: () => TTS.say(allText, "slow-normal") }, t("🐢 Chậm → thường")),
      studiedBtn, bmBtn),
    h("p", { class: "muted small" }, t("Rê chuột lên một dòng rồi bấm 🔊 để nghe riêng dòng đó. Phím ← / → để chuyển bài.")),
    src,
    h("div", { class: "row", style: "margin-top:18px" },
      prev ? h("a", { class: "btn", href: `#/lesson/${prev.id}` }, `← ${prev.title}`) : null, h("span", { class: "spacer" }),
      next ? h("a", { class: "btn primary", href: `#/lesson/${next.id}` }, `${next.title} →`) : null));

  // ---- right: AI learning content
  const panes = {}; const tabBar = h("div", { class: "tabs" }); const paneBox = h("div");
  const addTab = (key, label, build) => { panes[key] = build; tabBar.append(h("button", { "data-k": key, onclick: () => show(key) }, label)); };
  const show = (key) => { tabBar.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.k === key)); paneBox.replaceChildren(panes[key]()); };
  if (hasTr || l.blocks.some((b) => b.t !== "h")) addTab("tr", "Translate", () => translatePane(l, tr || {}));
  if (x) {
    addTab("sum", t("Tóm tắt"), () => h("div", null, h("div", { class: "notice ai" }, t("Nội dung bên phải do AI tạo từ chính bài này (mỗi mục có trích dẫn nguyên văn). Luôn đối chiếu với text gốc bên trái.")),
      h("h3", null, "Tiếng Việt ", AI_BADGE()), h("ul", null, x.summary_vi.map((s) => h("li", null, s))),
      h("h3", null, "日本語 ", AI_BADGE()), h("ul", { class: "jp", lang: "ja" }, x.summary_ja.map((s) => h("li", null, s)))));
    addTab("terms", t("Thuật ngữ ({n})", { n: x.terms.length }), () => termsTable(x.terms));
    addTab("vocab", t("Từ vựng ({n})", { n: x.vocab.length }), () => vocabList(x.vocab));
    addTab("quiz", t("Câu hỏi ({n})", { n: x.questions.length }), () => h("div", null, VI_ONLY(), x.questions.map((q, i) => quizCard(q, i + 1, "lesson"))));
  }
  addTab("notes", t("Ghi chú"), () => notesPane(lid));
  const right = h("div", { class: "card sticky-side" }, tabBar, paneBox,
    !x && !isReview(l) ? h("p", { class: "muted small" }, t("Bài này chưa có nội dung AI (thuật ngữ/câu hỏi).")) : null);
  show(hasTr ? "tr" : x ? "sum" : "notes");

  const onKey = (e) => {
    if (e.target.closest("input, textarea, select")) return;
    if (e.key === "ArrowLeft" && prev) location.hash = `#/lesson/${prev.id}`;
    if (e.key === "ArrowRight" && next) location.hash = `#/lesson/${next.id}`;
  };
  document.addEventListener("keydown", onKey); cleanup = () => document.removeEventListener("keydown", onKey);
  return h("div", { class: "lesson-wrap" }, left, right);
};
// ---- full translation tab (JA on top, then VI; or line-by-line with EN)
const HEADINGS = { "Key Takeaways": { ja: "要点", vi: "Ý chính" }, "Exam Tips": { ja: "試験のポイント", vi: "Mẹo thi" } };
function blockTree(blocks, textOf, cls) { // same nesting as the original text
  const root = h("div", { class: "src-text " + (cls || "") });
  let ul = null, stack = [];
  blocks.forEach((b, i) => {
    if (b.t === "li") {
      if (!ul) { ul = h("ul"); stack = [ul]; root.append(ul); }
      while (stack.length > b.lv + 1) stack.pop();
      while (stack.length < b.lv + 1) { const p = stack[stack.length - 1].lastElementChild; const sub = h("ul"); (p || stack[stack.length - 1]).append(sub); stack.push(sub); }
      stack[stack.length - 1].append(h("li", null, textOf(b, i)));
    } else { ul = null; root.append(b.t === "h" ? h("h3", null, textOf(b, i)) : h("p", null, textOf(b, i))); }
  });
  return root;
}
function translatePane(l, tr) {
  let mode = "lang"; try { mode = localStorage.getItem("trMode") || "lang"; } catch (e) { /* storage unavailable */ }
  const box = h("div");
  const missing = () => h("span", { class: "muted small" }, t("(chưa có bản dịch dòng này)"));
  const total = l.blocks.filter((b) => b.t !== "h").length, done = Object.keys(tr).length;
  const draw = () => {
    try { localStorage.setItem("trMode", mode); } catch (e) { /* ignore */ }
    const sw = h("div", { class: "row", style: "margin-bottom:10px" },
      h("button", { class: "btn sm" + (mode === "lang" ? " on" : ""), onclick: () => { mode = "lang"; draw(); } }, t("日本語 → Tiếng Việt")),
      h("button", { class: "btn sm" + (mode === "line" ? " on" : ""), onclick: () => { mode = "line"; draw(); } }, t("Song song từng dòng (EN / JA / VI)")),
      h("span", { class: "spacer" }), h("span", { class: "badge ai", title: t("Bản dịch do AI thực hiện, đã kiểm tra tự động: đủ dòng, giữ nguyên số liệu và thuật ngữ viết tắt") }, t("AI dịch")),
      done < total ? h("span", { class: "badge warn" }, t("{a}/{b} dòng", { a: done, b: total })) : null);
    let body;
    if (mode === "lang") {
      const head = (lang) => (b, i) => (b.t === "h" ? (HEADINGS[b.x] || {})[lang] || b.x : tr[i] ? tr[i][lang] : missing());
      body = h("div", null,
        h("h2", { style: "margin-top:4px" }, "日本語"), h("div", { class: "jp", lang: "ja" }, blockTree(l.blocks, head("ja"))),
        h("h2", null, "Tiếng Việt"), h("div", { lang: "vi" }, blockTree(l.blocks, head("vi"))));
    } else {
      body = blockTree(l.blocks, (b, i) => (b.t === "h" ? `${b.x} · ${(HEADINGS[b.x] || {}).ja || ""} · ${(HEADINGS[b.x] || {}).vi || ""}`
        : h("span", null, h("span", { class: "tr-en" }, b.x), tr[i] ? [h("span", { class: "tr-ja jp", lang: "ja" }, tr[i].ja), h("span", { class: "tr-vi", lang: "vi" }, tr[i].vi)] : [h("br"), missing()])), "tr-lines");
    }
    box.replaceChildren(sw, h("div", { class: "notice ai small", style: "margin-bottom:10px" }, t("Bản dịch sát nghĩa từng dòng của text gốc bên trái. Khi cần chắc chắn, luôn lấy text gốc tiếng Anh làm chuẩn.")), body);
  };
  draw(); return box;
}
function termsTable(terms) {
  if (!terms.length) return h("div", { class: "empty" }, t("Chưa có thuật ngữ."));
  const tb = h("tbody");
  for (const it of terms) {
    const detail = h("tr", { class: "term-vi", hidden: true }, h("td", { colspan: 4 },
      h("div", null, h("b", null, "Tiếng Việt: "), `${it.vi} — ${it.def_vi}`), h("div", { class: "quote" }, "“", it.source_quote, "”")));
    tb.append(h("tr", { class: "clickable", title: t("Bấm để xem nghĩa tiếng Việt + trích dẫn gốc"), onclick: () => { detail.hidden = !detail.hidden; } },
      h("td", null, h("b", null, it.en), sayBtn(it.en)), h("td", { class: "jp", lang: "ja" }, it.ja), h("td", null, it.def_en), h("td", { class: "jp", lang: "ja" }, it.def_ja)), detail);
  }
  return h("div", null, h("p", { class: "muted small" }, t("Bấm vào một dòng để xem tiếng Việt và câu trích dẫn gốc."), " ", AI_BADGE()),
    h("table", null, h("thead", null, h("tr", null, h("th", null, "English Term"), h("th", null, "Japanese Term"), h("th", null, "English Explanation"), h("th", null, "Japanese Explanation"))), tb));
}
function vocabList(vs) {
  if (!vs.length) return h("div", { class: "empty" }, t("Chưa có từ vựng."));
  return h("div", null, h("p", { class: "muted small" }, AI_BADGE()), vs.map((v) => h("div", { class: "card", style: "margin-bottom:8px;padding:10px 14px" },
    h("div", { class: "row" }, h("b", null, v.word), h("span", { class: "muted" }, v.ipa), h("span", { class: "badge" }, v.pos), sayBtn(v.word),
      h("button", { class: "btn sm", onclick: () => TTS.say(v.word, "slow-normal") }, t("chậm→thường"))),
    h("div", null, "🇻🇳 ", v.vi), h("div", { class: "jp", lang: "ja" }, "🇯🇵 ", v.ja),
    h("div", { class: "quote" }, v.source_quote, " ", sayBtn(v.source_quote, t("Nghe câu ví dụ"))))));
}
function notesPane(lid) {
  const box = h("div");
  const draw = () => {
    const notes = D.state.notes.filter((n) => n.lesson_id === lid);
    const ta = h("textarea", { placeholder: t("Viết ghi chú cho bài này (Markdown được)…") });
    box.replaceChildren(
      ta, h("div", { class: "row", style: "margin:6px 0 14px" }, h("button", { class: "btn primary", onclick: async () => {
        if (!ta.value.trim()) return; await api("/api/note", { lesson_id: lid, body: ta.value }); await refreshState(); draw(); toast(t("Đã lưu ghi chú"));
      } }, t("Lưu ghi chú"))),
      notes.length ? notes.map((n) => noteCard(n, draw)) : h("p", { class: "muted small" }, t("Chưa có ghi chú.")));
  };
  draw(); return box;
}
function noteCard(n, redraw) {
  const body = h("div", { style: "white-space:pre-wrap" }, n.body);
  const c = h("div", { class: "card", style: "margin-bottom:8px;padding:10px 14px" },
    h("div", { class: "row muted small" }, n.lesson_id ? h("a", { href: `#/lesson/${n.lesson_id}` }, `${n.lesson_id} ${(D.lessons[n.lesson_id] || {}).title || ""}`) : t("Chung"),
      h("span", { class: "spacer" }), n.updated.replace("T", " "),
      h("button", { class: "btn sm", onclick: () => {
        const ta = h("textarea", null); ta.value = n.body;
        body.replaceWith(ta);
        c.append(h("div", { class: "row", style: "margin-top:6px" }, h("button", { class: "btn sm primary", onclick: async () => { await api("/api/note", { id: n.id, body: ta.value }); await refreshState(); redraw(); } }, t("Lưu"))));
      } }, t("Sửa")),
      h("button", { class: "btn sm", onclick: async () => { if (!confirm(t("Xoá ghi chú này?"))) return; await api("/api/note", { id: n.id, body: "" }); await refreshState(); redraw(); } }, t("Xoá"))),
    body);
  return c;
}

// Shuffle answer order on every display (source data has a position bias); `perm[i]` = original index of shown choice i.
function shuffleQ(q) {
  const perm = shuffle(q.choices.map((_, i) => i));
  return { ...q, perm, choices: perm.map((i) => q.choices[i]), choice_notes_vi: perm.map((i) => q.choice_notes_vi[i]),
    answer: q.answer.map((a) => perm.indexOf(a)).sort((a, b) => a - b) };
}
const toOriginal = (q, chosen) => chosen.map((i) => q.perm[i]).sort((a, b) => a - b);
const pickLabel = (q) => (q.type === "multi" ? t("Chọn {n}", { n: q.answer.length }) : t("Chọn 1"));
const unofficial = () => h("span", { class: "badge ai", title: t("Câu hỏi luyện tập do AI tạo từ nội dung bài, không phải câu hỏi thi thật của CompTIA") }, t("Không chính thức"));

// ---------------------------------------------------------------- Question card (used in lesson / practice)
function quizCard(q0, num, mode, onAnswered) {
  const q = shuffleQ(q0);
  const sel = new Set(); let done = false;
  const fb = h("div");
  const choiceEls = q.choices.map((c, i) => h("div", { class: "choice", role: "button", tabindex: 0, onclick: () => pick(i), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(i); } } },
    h("span", { class: "key" }, "ABCDEF"[i]), h("span", null, c)));
  function pick(i) {
    if (done) return;
    if (q.type === "single") sel.clear();
    sel.has(i) ? sel.delete(i) : sel.add(i);
    choiceEls.forEach((el, k) => el.classList.toggle("sel", sel.has(k)));
  }
  const submit = h("button", { class: "btn primary", onclick: async () => {
    if (done || !sel.size) return toast(t("Hãy chọn đáp án"));
    done = true; submit.disabled = true;
    const ok = sel.size === q.answer.length && q.answer.every((a) => sel.has(a));
    choiceEls.forEach((el, k) => {
      el.classList.remove("sel");
      if (q.answer.includes(k)) el.classList.add("right"); else if (sel.has(k)) el.classList.add("wrong");
      el.append(h("span", { class: "note" }, q.choice_notes_vi[k]));
    });
    const L = D.lessons[q.lesson_id];
    fb.replaceChildren(h("div", { class: "feedback " + (ok ? "ok" : "bad") }, h("b", null, ok ? t("✓ Chính xác. ") : t("✗ Chưa đúng. ")), q.explain_vi,
      h("div", { class: "quote" }, t("Nguồn (nguyên văn): "), "“", q.source_quote, "” — ", h("a", { href: `#/lesson/${q.lesson_id}` }, `${q.lesson_id} ${L.title}`), ` (${t("PDF tr.{p}", { p: L.page })})`)));
    try { await api("/api/attempts", { mode, items: [{ question_id: q.id, chosen: toOriginal(q, [...sel]), correct: ok }] }); } catch (e) { toast(t("Không lưu được kết quả: {m}", { m: e.message })); }
    if (onAnswered) onAnswered(ok);
  } }, t("Trả lời"));
  return h("div", { class: "card", style: "margin-bottom:12px" },
    h("div", { class: "row small muted" }, t("Câu {n}", { n: num }), h("span", { class: "badge" }, pickLabel(q)), h("span", { class: "spacer" }), unofficial()),
    h("div", { class: "q-stem" }, q.stem), choiceEls, h("div", { class: "row", style: "margin-top:8px" }, submit), fb);
}

// ---------------------------------------------------------------- Objectives
routes.objectives = async (_, params) => {
  crumb("Exam Objectives");
  const o = params.get("o"); await refreshState(); const st = studiedSet();
  const lessonsFor = (oid) => D.src.lessons.filter((l) => l.objectives.includes(oid));
  const w = D.src.domain_weights;
  const view = h("div", null, h("h1", null, "CompTIA Exam Objectives (SY0-801 V8)"),
    h("div", { class: "row" }, SRC_BADGE(), h("a", { class: "btn sm", href: "/pdf/comptia#page=3", target: "_blank", rel: "noopener" }, t("📄 Mở PDF Exam Objectives"))),
    h("h2", null, t("Tỷ trọng domain")), h("table", { style: "max-width:620px" }, w.values.map((v) => h("tr", null, h("td", null, v.domain), h("td", null, v.pct)))),
    h("p", { class: "notice small", style: "max-width:820px" }, t("Nguồn: {s}. Lưu ý: Dion Study Guide (trang 335) ghi tỷ trọng khác (12% / 22% / 18% / 28% / 20%). App dùng số chính thức của CompTIA cho thi thử.", { s: w.source })),
    D.src.domains.map((d) => h("div", null, h("h2", null, `${d.id}.0 ${d.title}`),
      D.src.objectives.filter((x) => x.domain === d.id).map((ob) => {
        const ls = lessonsFor(ob.id); const done = ls.filter((l) => st.has(l.id)).length;
        const items = h("ul", { class: "small" }, ob.items.map((it) => h("li", { style: `margin-left:${it.lv * 18}px;${it.lv === 0 ? "font-weight:600" : ""}` }, it.x)));
        const body = h("div", { hidden: o !== ob.id }, h("div", { class: "grid k2" },
          h("div", null, h("h3", null, t("Nội dung objective"), " ", SRC_BADGE()), items),
          h("div", null, h("h3", null, t("Bài học liên quan ({n})", { n: ls.length })), ls.length ? h("ul", null, ls.map((l) => h("li", null, st.has(l.id) ? "✓ " : "", h("a", { href: `#/lesson/${l.id}` }, l.title), h("span", { class: "muted small" }, ` · ${D.chapters[l.chapter].title}`)))) : h("p", { class: "muted" }, t("Không có bài nào gắn tag objective này.")),
            h("a", { class: "btn sm", href: `#/practice?scope=obj:${ob.id}` }, t("Luyện câu hỏi objective này")))));
        return h("div", { class: "card", id: `obj-${ob.id}`, style: "margin-bottom:8px" },
          h("div", { class: "ch-head", onclick: () => { body.hidden = !body.hidden; } }, h("span", { class: "t" }, `${ob.id} ${ob.title}`), h("div", { style: "width:120px" }, bar(pct(done, ls.length))), h("span", { class: "muted small nowrap" }, t("{a}/{b} bài", { a: done, b: ls.length }))), body);
      }))));
  if (o) setTimeout(() => { const el = document.getElementById(`obj-${o}`); if (el) el.scrollIntoView(); }, 50);
  return view;
};

// ---------------------------------------------------------------- Search
routes.search = async (_, params) => {
  crumb(t("Tìm kiếm"));
  const q = params.get("q") || "";
  const input = h("input", { type: "search", value: q, placeholder: t("VD: phishing, 機密性, xác thực, SIEM…"), style: "width:min(520px,100%)" });
  const res = h("div");
  const KIND = { lesson: t("Bài học (gốc)"), objective: t("Objective (gốc)"), acronym: "Acronym", term: t("Thuật ngữ (AI)"), vocab: t("Từ vựng (AI)"), summary: t("Tóm tắt (AI)"), translation: t("Bản dịch (AI)") };
  async function run() {
    const v = input.value.trim(); history.replaceState(null, "", `#/search?q=${encodeURIComponent(v)}`);
    if (!v) { res.replaceChildren(h("p", { class: "muted" }, t("Nhập từ khoá. Tìm được cả tiếng Anh, tiếng Nhật, tiếng Việt và acronym."))); return; }
    const { results } = await api(`/api/search?q=${encodeURIComponent(v)}`);
    if (!results.length) { res.replaceChildren(h("div", { class: "empty" }, t("Không tìm thấy “{q}”.", { q: v }))); return; }
    const groups = {}; for (const r of results) (groups[r.kind] = groups[r.kind] || []).push(r);
    res.replaceChildren(...Object.entries(groups).map(([k, rs]) => h("div", null, h("h2", null, `${KIND[k] || k} (${rs.length})`),
      rs.map((r) => {
        const link = k === "objective" ? `#/objectives?o=${r.ref}` : k === "acronym" ? `#/acronyms?q=${encodeURIComponent(r.ref)}` : `#/lesson/${r.ref}`;
        const label = ["lesson", "objective", "acronym"].includes(k) ? r.title : `${r.title || ""} · ${r.ref} ${(D.lessons[r.ref] || {}).title || ""}`;
        return h("div", { class: "card", style: "margin-bottom:8px;padding:10px 14px" }, h("a", { href: link }, label), h("div", { class: "small muted" }, highlight(r.snippet || "")));
      }))));
  }
  let tm; input.addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(run, 250); });
  setTimeout(() => input.focus(), 0); run();
  return h("div", null, h("h1", null, t("Tìm kiếm")), input, res);
};

// ---------------------------------------------------------------- Acronyms
routes.acronyms = async (_, params) => {
  crumb("Acronym");
  const list = D.src.acronyms;
  const filter = h("input", { type: "search", placeholder: t("Lọc acronym / tên đầy đủ / nghĩa…"), value: params.get("q") || "", style: "width:min(420px,100%)" });
  const tb = h("tbody");
  const draw = () => {
    const f = filter.value.trim().toLowerCase();
    tb.replaceChildren(...list.filter((a) => !f || [a.acr, a.full, (D.acr[a.acr] || {}).ja, (D.acr[a.acr] || {}).vi].join(" ").toLowerCase().includes(f)).map((a) => {
      const x = D.acr[a.acr] || {};
      return h("tr", null, h("td", null, h("b", null, a.acr)), h("td", null, a.full), h("td", { class: "jp", lang: "ja" }, x.ja || "–"), h("td", null, x.vi || "–"),
        h("td", { class: "nowrap" }, h("button", { class: "say", title: t("Nghe acronym rồi tên đầy đủ"), onclick: () => TTS.play([{ text: a.acr.split("").join(" "), rate: 0.8 }, { text: a.full, rate: 1 }]) }, "🔊"),
          h("a", { class: "small", href: `#/search?q=${encodeURIComponent(a.acr)}` }, t("tìm"))));
    }));
  };
  filter.addEventListener("input", draw); draw();
  return h("div", null, h("h1", null, "Acronym"),
    h("p", { class: "muted" }, t("{n} acronym từ danh sách chính thức trong CompTIA Exam Objectives (cột Acronym/Full name là nguyên văn; cột 日本語 / Tiếng Việt do AI tạo).", { n: list.length })),
    h("div", { class: "row" }, filter, h("a", { class: "btn", href: "#/flashcards?deck=acr-full" }, t("Luyện: acronym → tên đầy đủ")), h("a", { class: "btn", href: "#/flashcards?deck=full-acr" }, t("Luyện: tên đầy đủ → acronym"))),
    h("table", { style: "margin-top:12px" }, h("thead", null, h("tr", null, h("th", null, "Acronym"), h("th", null, "Full name ", SRC_BADGE()), h("th", null, "日本語 ", AI_BADGE()), h("th", null, "Tiếng Việt ", AI_BADGE()), h("th", null, ""))), tb));
};

// ---------------------------------------------------------------- Vocabulary
function allVocab() {
  const m = new Map();
  for (const c of D.src.chapters) for (const lid of c.lessons) { const x = contentOf(lid); if (!x) continue;
    for (const v of x.vocab) { const k = v.word.toLowerCase(); if (!m.has(k)) m.set(k, { ...v, lesson_id: lid }); } }
  return [...m.values()];
}
routes.vocab = async () => {
  crumb(t("Từ vựng"));
  await refreshState(); await loadAllContent();
  const vs = allVocab(); const status = Object.fromEntries(D.state.vocab.map((v) => [v.word, v]));
  const filter = h("input", { type: "search", placeholder: t("Lọc…"), style: "width:min(320px,100%)" });
  const only = h("select", null, h("option", { value: "" }, t("Tất cả")), h("option", { value: "new" }, t("Chưa thuộc")), h("option", { value: "learned" }, t("Đã thuộc")), h("option", { value: "hard" }, t("Từ khó")));
  const tb = h("tbody");
  const setStatus = async (v, patch) => { const cur = status[v.word] || { status: "", hard: 0 }; const n = { ...cur, ...patch }; await api("/api/vocab", { word: v.word, status: n.status, hard: n.hard }); status[v.word] = n; draw(); };
  const draw = () => {
    const f = filter.value.trim().toLowerCase(), o = only.value;
    tb.replaceChildren(...vs.filter((v) => {
      const s = status[v.word] || {};
      if (o === "learned" && s.status !== "learned") return false; if (o === "new" && s.status === "learned") return false; if (o === "hard" && !s.hard) return false;
      return !f || [v.word, v.vi, v.ja].join(" ").toLowerCase().includes(f);
    }).map((v) => {
      const s = status[v.word] || {};
      return h("tr", null, h("td", null, h("b", null, v.word), sayBtn(v.word), h("div", { class: "muted small" }, v.ipa, " · ", v.pos)), h("td", null, v.vi), h("td", { class: "jp", lang: "ja" }, v.ja),
        h("td", { class: "small" }, v.source_quote, " ", h("a", { href: `#/lesson/${v.lesson_id}` }, v.lesson_id)),
        h("td", { class: "nowrap" }, h("button", { class: "btn sm" + (s.status === "learned" ? " on" : ""), onclick: () => setStatus(v, { status: s.status === "learned" ? "" : "learned" }) }, t("Đã thuộc")),
          " ", h("button", { class: "btn sm" + (s.hard ? " on" : ""), onclick: () => setStatus(v, { hard: s.hard ? 0 : 1 }) }, t("Khó"))));
    }));
  };
  filter.addEventListener("input", draw); only.addEventListener("change", draw); draw();
  const csv = () => {
    const esc = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
    const rows = [["word", "ipa", "pos", "vi", "ja", "source_quote", "lesson", "status", "hard"]].concat(vs.map((v) => [v.word, v.ipa, v.pos, v.vi, v.ja, v.source_quote, v.lesson_id, (status[v.word] || {}).status || "", (status[v.word] || {}).hard ? 1 : 0]));
    download("vocabulary.csv", "﻿" + rows.map((r) => r.map(esc).join(",")).join("\r\n"), "text/csv");
  };
  return h("div", null, h("h1", null, t("Từ vựng")), h("p", { class: "muted" }, t("{n} từ/cụm từ tiếng Anh lấy từ các câu trong tài liệu (nghĩa, IPA do AI tạo; câu ví dụ là nguyên văn).", { n: vs.length })),
    h("div", { class: "row" }, filter, only, h("a", { class: "btn", href: "#/flashcards?deck=vocab-vi" }, t("Flashcard từ vựng")), h("button", { class: "btn", onclick: csv }, t("Xuất CSV"))),
    vs.length ? h("table", { style: "margin-top:12px" }, h("thead", null, h("tr", null, h("th", null, t("Từ")), h("th", null, "Tiếng Việt"), h("th", null, "日本語"), h("th", null, t("Câu trong tài liệu")), h("th", null, ""))), tb)
      : h("div", { class: "empty" }, t("Chưa có dữ liệu từ vựng.")));
};

// ---------------------------------------------------------------- Flashcards
const DECKS = {
  "term-vi": "Thuật ngữ EN → Tiếng Việt", "term-ja": "Thuật ngữ EN → 日本語", "vi-term": "Tiếng Việt → thuật ngữ EN", "ja-term": "日本語 → thuật ngữ EN",
  "def-term": "Định nghĩa → thuật ngữ", "term-def": "Thuật ngữ → định nghĩa", "acr-full": "Acronym → tên đầy đủ", "full-acr": "Tên đầy đủ → acronym", "vocab-vi": "Từ vựng EN → nghĩa",
};
function buildCards(deck, chapter) {
  const cards = [];
  const decks = deck === "all" ? Object.keys(DECKS) : [deck];
  for (const dk of decks) {
    if (dk === "acr-full" || dk === "full-acr") {
      if (chapter) continue;
      for (const a of D.src.acronyms) { const x = D.acr[a.acr] || {};
        cards.push(dk === "acr-full" ? { id: `${dk}:${a.acr}`, front: a.acr, back: a.full, extra: [x.vi, x.ja].filter(Boolean).join(" · "), speakF: a.acr.split("").join(" "), speakB: a.full }
          : { id: `${dk}:${a.acr}`, front: a.full, back: a.acr, extra: [x.vi, x.ja].filter(Boolean).join(" · "), speakF: a.full, speakB: a.acr.split("").join(" ") }); }
      continue;
    }
    for (const c of D.src.chapters) { if (chapter && c.id !== chapter) continue;
      for (const lid of c.lessons) { const x = contentOf(lid); if (!x) continue;
        if (dk === "vocab-vi") for (const v of x.vocab) cards.push({ id: `${dk}:${v.word.toLowerCase()}`, front: v.word, sub: `${v.ipa} · ${v.pos}`, back: v.vi, extra: v.ja, quote: v.source_quote, speakF: v.word, lid });
        else for (const it of x.terms) {
          const id = `${dk}:${lid}:${it.en}`;
          const m = { "term-vi": [it.en, `${it.vi} — ${it.def_vi}`], "term-ja": [it.en, `${it.ja} — ${it.def_ja}`], "vi-term": [it.vi, it.en], "ja-term": [it.ja, it.en],
            "def-term": [it.def_en, it.en], "term-def": [it.en, it.def_en] }[dk];
          cards.push({ id, front: m[0], back: m[1], quote: it.source_quote, speakF: ["term-vi", "term-ja", "term-def"].includes(dk) ? it.en : dk === "def-term" ? it.def_en : null, speakB: ["vi-term", "ja-term", "def-term"].includes(dk) ? it.en : dk === "term-def" ? it.def_en : null, lid });
        } } }
  }
  const seen = new Set(); return cards.filter((c) => !seen.has(c.id) && seen.add(c.id));
}
routes.flashcards = async (_, params) => {
  crumb("Flashcard");
  await refreshState(); await loadAllContent();
  const deck = params.get("deck") || "term-vi"; const chapter = params.get("ch") || "";
  const deckSel = h("select", null, Object.entries(DECKS).map(([k, v]) => h("option", { value: k, selected: k === deck }, t(v))));
  const chSel = h("select", null, h("option", { value: "" }, t("Tất cả chương")), D.src.chapters.map((c) => h("option", { value: c.id, selected: c.id === chapter }, chLabel(c))));
  const go = () => { location.hash = `#/flashcards?deck=${deckSel.value}&ch=${chSel.value}`; };
  deckSel.onchange = go; chSel.onchange = go;
  const cards = buildCards(deck, chapter);
  const srs = Object.fromEntries(D.state.srs.map((c) => [c.card_id, c]));
  const today = D.state.today; const newLimit = parseInt(setting("daily_new", "20"), 10) || 20;
  const due = shuffle(cards.filter((c) => srs[c.id] && srs[c.id].due <= today));
  const fresh = cards.filter((c) => !srs[c.id]).slice(0, newLimit);
  const queue = due.concat(fresh); let i = 0; let revealed = false; let doneCount = 0;
  const box = h("div");
  const head = h("div", { class: "row", style: "margin-bottom:12px" }, deckSel, chSel, h("span", { class: "spacer" }),
    h("span", { class: "muted small" }, t("{a} thẻ · đến hạn {b} · mới hôm nay {c}", { a: cards.length, b: due.length, c: fresh.length })));
  function draw() {
    if (i >= queue.length) {
      box.replaceChildren(h("div", { class: "card fc" }, h("div", { class: "front" }, queue.length ? t("🎉 Xong phiên ôn tập!") : t("Không có thẻ nào cần ôn lúc này.")),
        h("p", { class: "muted" }, queue.length ? t("Bạn đã ôn {n} thẻ.", { n: doneCount }) : cards.length ? t("Mọi thẻ đã ôn xong; quay lại vào ngày đến hạn.") : t("Bộ thẻ này chưa có dữ liệu.")),
        h("a", { class: "btn", href: "#/" }, t("Về Tổng quan"))));
      return;
    }
    const c = queue[i]; revealed = false;
    const back = h("div", { class: "back", hidden: true }, h("div", null, c.back), c.extra ? h("div", { class: "muted jp", lang: "ja" }, c.extra) : null,
      c.quote ? h("div", { class: "quote", style: "text-align:left" }, "“", c.quote, "”") : null,
      c.lid ? h("a", { class: "small", href: `#/lesson/${c.lid}` }, t("Mở bài {l}", { l: c.lid })) : null);
    const rate = h("div", { class: "rate", hidden: true },
      [["again", "Again (1)", "Quên"], ["hard", "Hard (2)", "Khó"], ["good", "Good (3)", "Nhớ"], ["easy", "Easy (4)", "Dễ"]].map(([r, l, sub]) =>
        h("button", { class: "btn" + (r === "good" ? " primary" : ""), onclick: () => grade(r) }, l, h("div", { class: "small muted" }, t(sub)))));
    const revealBtn = h("button", { class: "btn primary", onclick: reveal }, t("Hiện đáp án (Space)"));
    box.replaceChildren(h("div", { class: "card fc" },
      h("div", { class: "muted small" }, t("Thẻ {a}/{b}", { a: i + 1, b: queue.length }), " · ", srs[c.id] ? t("ôn lại") : t("thẻ mới")),
      h("div", { class: "front" }, c.front, c.speakF ? sayBtn(c.speakF) : null), c.sub ? h("div", { class: "hint" }, c.sub) : null,
      back, h("div", { class: "rate" }, revealBtn), rate));
    function reveal() { if (revealed) return; revealed = true; back.hidden = false; rate.hidden = false; revealBtn.parentNode.remove(); if (c.speakB) TTS.say(c.speakB); }
    draw.reveal = reveal;
  }
  async function grade(r) {
    const c = queue[i];
    try { const { card } = await api("/api/srs", { card_id: c.id, rating: r }); srs[c.id] = card; } catch (e) { return toast(t("Lỗi lưu: {m}", { m: e.message })); }
    doneCount++; if (r === "again") queue.push(c); i++; draw();
  }
  const onKey = (e) => {
    if (e.target.closest("input, textarea, select")) return;
    if (e.key === " ") { e.preventDefault(); draw.reveal && draw.reveal(); }
    const m = { 1: "again", 2: "hard", 3: "good", 4: "easy" }[e.key];
    if (m && document.querySelector(".rate:not([hidden]) .btn")) grade(m);
  };
  document.addEventListener("keydown", onKey); cleanup = () => document.removeEventListener("keydown", onKey);
  draw();
  return h("div", null, h("h1", null, t("Flashcard (lặp lại ngắt quãng)")),
    h("p", { class: "muted small" }, t("Phím:"), " ", h("kbd", null, "Space"), " ", t("hiện đáp án"), " · ", h("kbd", null, "1"), "–", h("kbd", null, "4"), " ", t("chấm Again/Hard/Good/Easy. Thẻ được tạo từ thuật ngữ/acronym/từ vựng có sẵn, không gọi AI.")),
    head, box);
};

// ---------------------------------------------------------------- Practice
function questionsForScope(scope) {
  const qs = allQuestions(); const [kind, val] = scope.split(":");
  if (kind === "ch") return qs.filter((q) => D.lessons[q.lesson_id].chapter === val);
  if (kind === "dom") return qs.filter((q) => lessonDomains(D.lessons[q.lesson_id]).includes(val));
  if (kind === "obj") return qs.filter((q) => D.lessons[q.lesson_id].objectives.includes(val));
  if (kind === "wrong") { const s = qStats(); return qs.filter((q) => s[q.id] && s[q.id].last === 0); }
  if (kind === "new") { const s = qStats(); return qs.filter((q) => !s[q.id]); }
  return qs;
}
routes.practice = async (_, params) => {
  crumb(t("Luyện câu hỏi"));
  await refreshState(); await loadAllContent();
  const scope = params.get("scope") || "all"; const n = parseInt(params.get("n") || "10", 10);
  const sel = h("select", null,
    h("option", { value: "all" }, t("Tất cả câu hỏi")), h("option", { value: "new" }, t("Câu chưa làm")), h("option", { value: "wrong" }, t("Câu làm sai lần gần nhất")),
    h("optgroup", { label: t("Theo domain") }, D.src.domains.map((d) => h("option", { value: `dom:${d.id}` }, `${d.id}.0 ${d.title}`))),
    h("optgroup", { label: t("Theo chương") }, D.src.chapters.map((c) => h("option", { value: `ch:${c.id}` }, chLabel(c)))),
    h("optgroup", { label: t("Theo objective") }, D.src.objectives.map((o) => h("option", { value: `obj:${o.id}` }, `${o.id} ${o.title.slice(0, 60)}`))));
  sel.value = scope;
  const num = h("select", null, [5, 10, 20, 30, 50].map((x) => h("option", { value: x, selected: x === n }, t("{n} câu", { n: x }))));
  const pool = questionsForScope(scope);
  const list = shuffle(pool).slice(0, n);
  let answered = 0, correct = 0; const score = h("span", { class: "badge" }, "");
  const upd = () => { score.textContent = t("Đã làm {a}/{b} · đúng {c}", { a: answered, b: list.length, c: correct }); }; upd();
  return h("div", null, h("h1", null, t("Luyện câu hỏi")),
    h("div", { class: "notice ai", style: "margin-bottom:12px" }, t("Câu hỏi luyện tập KHÔNG chính thức, do AI tạo từ nội dung từng bài; mỗi câu có trích dẫn nguyên văn làm căn cứ. Không phải câu hỏi thi thật của CompTIA.")),
    VI_ONLY(),
    h("div", { class: "row", style: "margin-bottom:14px" }, sel, num, h("button", { class: "btn primary", onclick: () => { location.hash = `#/practice?scope=${sel.value}&n=${num.value}&t=${Date.now()}`; } }, t("Tạo bộ câu hỏi mới")),
      h("span", { class: "spacer" }), h("span", { class: "muted small" }, t("{n} câu phù hợp", { n: pool.length })), score),
    list.length ? list.map((q, k) => quizCard(q, k + 1, "practice", (ok) => { answered++; if (ok) correct++; upd(); })) : h("div", { class: "empty" }, t("Không có câu hỏi nào cho lựa chọn này.")));
};

// ---------------------------------------------------------------- Exam simulation
routes.exam = async () => {
  crumb(t("Thi thử"));
  await refreshState(); await loadAllContent();
  const qs = allQuestions();
  const box = h("div");
  const count = h("select", null, [10, 30, 60, 90].map((x) => h("option", { value: x, selected: x === 90 }, t("{n} câu", { n: x }))));
  const mins = h("select", null, [15, 30, 60, 90].map((x) => h("option", { value: x, selected: x === 90 }, t("{n} phút", { n: x }))));
  box.append(h("h1", null, t("Thi thử")),
    h("div", { class: "notice ai" }, t("Đề được ghép ngẫu nhiên từ câu hỏi luyện tập không chính thức (AI tạo), phân bổ theo tỷ trọng domain chính thức của CompTIA. Điểm hiển thị là % câu đúng — không mô phỏng thang điểm scaled 100–900 của CompTIA.")),
    h("div", { class: "card", style: "margin-top:14px;max-width:640px" }, h("div", { class: "row" }, t("Số câu:"), count, t("Thời gian:"), mins,
      h("button", { class: "btn primary", onclick: () => start(parseInt(count.value, 10), parseInt(mins.value, 10)) }, t("Bắt đầu"))),
      h("p", { class: "muted small" }, t("Ngân hàng hiện có {n} câu.", { n: qs.length }))));
  function pickExam(total) {
    const weights = D.src.domain_weights.values.filter((v) => /^\d/.test(v.domain)).map((v) => ({ d: v.domain[0], w: parseFloat(v.pct) }));
    const byDom = {}; for (const w of weights) byDom[w.d] = shuffle(qs.filter((q) => lessonDomains(D.lessons[q.lesson_id])[0] === w.d));
    const chosen = []; const used = new Set();
    for (const w of weights) { const k = Math.round((total * w.w) / 100); for (const q of byDom[w.d].slice(0, k)) { chosen.push(q); used.add(q.id); } }
    for (const q of shuffle(qs)) { if (chosen.length >= total) break; if (!used.has(q.id)) { chosen.push(q); used.add(q.id); } }
    return shuffle(chosen.slice(0, total));
  }
  function start(total, minutes) {
    const exam = pickExam(total).map(shuffleQ); if (!exam.length) return toast(t("Chưa có câu hỏi"));
    const ans = exam.map(() => new Set()); const flags = new Set(); let cur = 0; const t0 = Date.now(); const end = t0 + minutes * 60000; let submitted = false;
    const timer = h("span", { class: "timer" }); const grid = h("div", { class: "exam-grid" }); const qbox = h("div");
    const tick = () => { const s = Math.max(0, Math.round((end - Date.now()) / 1000)); timer.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; if (s <= 0 && !submitted) submit(true); };
    const iv = setInterval(tick, 1000); tick();
    const onLeave = (e) => { if (!submitted) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", onLeave);
    cleanup = () => { clearInterval(iv); window.removeEventListener("beforeunload", onLeave); };
    const isRight = (q, k) => ans[k].size === q.answer.length && q.answer.every((a) => ans[k].has(a));
    function drawGrid() {
      grid.replaceChildren(...exam.map((q, k) => h("button", { class: [ans[k].size ? "answered" : "", flags.has(k) ? "flag" : "", k === cur ? "cur" : "", submitted ? (isRight(q, k) ? "right" : "wrong") : ""].join(" "), onclick: () => { cur = k; drawQ(); } }, k + 1)));
    }
    function drawQ() {
      const q = exam[cur];
      const choices = q.choices.map((c, i) => {
        const cls = ["choice", ans[cur].has(i) ? "sel" : "", submitted && q.answer.includes(i) ? "right" : "", submitted && ans[cur].has(i) && !q.answer.includes(i) ? "wrong" : ""].join(" ");
        return h("div", { class: cls, onclick: () => { if (submitted) return; if (q.type === "single") ans[cur].clear(); ans[cur].has(i) ? ans[cur].delete(i) : ans[cur].add(i); drawQ(); } },
          h("span", { class: "key" }, "ABCDEF"[i]), h("span", null, c, submitted ? h("span", { class: "note" }, q.choice_notes_vi[i]) : null));
      });
      qbox.replaceChildren(h("div", { class: "card" },
        h("div", { class: "row small muted" }, t("Câu {a}/{b}", { a: cur + 1, b: exam.length }), h("span", { class: "badge" }, pickLabel(q)),
          h("span", { class: "badge" }, `Domain ${lessonDomains(D.lessons[q.lesson_id])[0] || "–"}`), h("span", { class: "spacer" }),
          !submitted ? h("button", { class: "btn sm" + (flags.has(cur) ? " on" : ""), onclick: () => { flags.has(cur) ? flags.delete(cur) : flags.add(cur); drawQ(); } }, flags.has(cur) ? t("⚑ Đã đánh dấu") : t("⚐ Đánh dấu xem lại")) : null),
        h("div", { class: "q-stem" }, q.stem), choices,
        submitted ? h("div", { class: "feedback" }, q.explain_vi, h("div", { class: "quote" }, "“", q.source_quote, "” — ", h("a", { href: `#/lesson/${q.lesson_id}` }, `${q.lesson_id} ${D.lessons[q.lesson_id].title}`))) : null,
        h("div", { class: "row", style: "margin-top:10px" }, h("button", { class: "btn", disabled: cur === 0, onclick: () => { cur--; drawQ(); } }, t("← Trước")),
          h("button", { class: "btn", disabled: cur === exam.length - 1, onclick: () => { cur++; drawQ(); } }, t("Tiếp →")))));
      drawGrid();
    }
    async function submit(auto) {
      if (submitted) return;
      if (!auto) { const left = ans.filter((a) => !a.size).length; if (!confirm(left ? t("Còn {n} câu chưa trả lời. Nộp bài?", { n: left }) : t("Nộp bài?"))) return; }
      submitted = true; cleanup();
      const items = exam.map((q, k) => ({ question_id: q.id, chosen: toOriginal(q, [...ans[k]]), correct: isRight(q, k) }));
      const correct = items.filter((x) => x.correct).length; const byDom = {};
      exam.forEach((q, k) => { const d = lessonDomains(D.lessons[q.lesson_id])[0] || "?"; byDom[d] = byDom[d] || { n: 0, ok: 0 }; byDom[d].n++; if (items[k].correct) byDom[d].ok++; });
      try { await api("/api/attempts", { mode: "exam", items, exam: { started: new Date(t0).toISOString(), total: exam.length, correct, duration_sec: Math.round((Date.now() - t0) / 1000), by_domain: byDom } }); }
      catch (e) { toast(t("Không lưu được kết quả: {m}", { m: e.message })); }
      head.replaceChildren(h("div", { class: "card", style: "width:100%" }, h("h2", { style: "margin-top:0" }, t("Kết quả: {a}/{b} ({p}%)", { a: correct, b: exam.length, p: pct(correct, exam.length) })),
        auto ? h("p", { class: "notice small" }, t("Hết giờ — bài đã tự động nộp.")) : null,
        h("table", { style: "max-width:600px" }, Object.entries(byDom).sort().map(([d, v]) => h("tr", null, h("td", null, `${d}.0 ${domainName(d)}`), h("td", null, `${v.ok}/${v.n}`), h("td", null, `${pct(v.ok, v.n)}%`)))),
        h("p", { class: "muted small" }, t("Bấm số câu bên dưới để xem đáp án và giải thích. Các câu sai được đưa vào mục “Câu sai & điểm yếu”.")), VI_ONLY(),
        h("a", { class: "btn", href: "#/mistakes" }, t("Xem câu sai"))));
      drawQ();
    }
    const head = h("div", { class: "row", style: "margin-bottom:12px" }, h("span", null, "⏱ ", timer), h("span", { class: "spacer" }), h("button", { class: "btn primary", onclick: () => submit(false) }, t("Nộp bài")));
    box.replaceChildren(h("h1", null, t("Thi thử")), head, h("div", { class: "card", style: "margin-bottom:12px" }, grid), qbox);
    drawQ();
  }
  return box;
};

// ---------------------------------------------------------------- Mistakes
routes.mistakes = async () => {
  crumb(t("Câu sai & điểm yếu"));
  await refreshState(); await loadAllContent();
  const s = qStats(); const byId = Object.fromEntries(allQuestions().map((q) => [q.id, q]));
  const wrong = Object.values(s).filter((x) => x.last === 0 && byId[x.question_id]).sort((a, b) => (b.n - b.ok) - (a.n - a.ok));
  const repeated = Object.values(s).filter((x) => x.n - x.ok >= 2 && byId[x.question_id]);
  const byCh = {};
  for (const x of Object.values(s)) { const l = D.lessons[x.question_id.slice(0, 4)]; if (!l) continue; const c = l.chapter; byCh[c] = byCh[c] || { n: 0, ok: 0 }; byCh[c].n += x.n; byCh[c].ok += x.ok; }
  const chRows = Object.entries(byCh).map(([c, v]) => ({ c, ...v, p: pct(v.ok, v.n) })).sort((a, b) => a.p - b.p);
  const weak = weakAreas();
  return h("div", null, h("h1", null, t("Câu sai & điểm yếu")),
    h("div", { class: "row" }, h("a", { class: "btn primary", href: "#/practice?scope=wrong&n=30" }, t("Luyện lại {n} câu đang sai", { n: wrong.length }))),
    h("div", { class: "grid k2", style: "margin-top:14px" },
      h("div", { class: "card" }, h("h2", { style: "margin-top:0" }, t("Theo domain")), weak.length ? h("table", null, weak.map((w) => h("tr", null, h("td", null, `${w.d}.0 ${domainName(w.d)}`), h("td", null, `${w.p}%`), h("td", { class: "muted" }, t("{n} lần", { n: w.n })))))
        : h("p", { class: "muted" }, t("Cần ≥ 5 lần trả lời mỗi domain để đánh giá."))),
      h("div", { class: "card" }, h("h2", { style: "margin-top:0" }, t("Theo chương (tỷ lệ đúng thấp nhất)")), chRows.length ? h("table", null, chRows.slice(0, 10).map((r) => h("tr", null, h("td", null, h("a", { href: `#/practice?scope=ch:${r.c}` }, chLabel(D.chapters[r.c]))), h("td", null, `${r.p}%`), h("td", { class: "muted" }, t("{n} lần", { n: r.n })))))
        : h("p", { class: "muted" }, t("Chưa có dữ liệu.")))),
    h("h2", null, t("Câu đang sai (lần gần nhất) — {n}", { n: wrong.length })),
    wrong.length ? h("table", null, h("tr", null, h("th", null, t("Câu hỏi")), h("th", null, t("Bài")), h("th", null, t("Sai/Tổng"))),
      wrong.map((x) => { const q = byId[x.question_id]; return h("tr", null, h("td", null, q.stem), h("td", null, h("a", { href: `#/lesson/${q.lesson_id}` }, `${q.lesson_id} ${D.lessons[q.lesson_id].title}`)), h("td", { class: "nowrap" }, `${x.n - x.ok}/${x.n}`, x.n - x.ok >= 2 ? h("span", { class: "badge bad" }, t("sai nhiều lần")) : null)); }))
      : h("div", { class: "empty" }, t("Không có câu nào đang sai. 👍")),
    repeated.length ? h("p", { class: "muted small" }, t("{n} câu đã từng sai ≥ 2 lần.", { n: repeated.length })) : null);
};

// ---------------------------------------------------------------- Notes & bookmarks
routes.notes = async () => {
  crumb(t("Ghi chú & Bookmark"));
  await refreshState();
  const box = h("div");
  const draw = () => box.replaceChildren(...(D.state.notes.length ? D.state.notes.map((n) => noteCard(n, async () => { await refreshState(); draw(); })) : [h("div", { class: "empty" }, t("Chưa có ghi chú. Ghi chú được tạo ở tab “Ghi chú” trong từng bài."))]));
  draw();
  const filter = h("input", { type: "search", placeholder: t("Lọc ghi chú…"), style: "width:min(320px,100%)", oninput: () => {
    const f = filter.value.toLowerCase(); box.querySelectorAll(".card").forEach((c) => { c.hidden = f && !c.textContent.toLowerCase().includes(f); });
  } });
  return h("div", null, h("h1", null, t("Ghi chú & Bookmark")),
    h("h2", null, `Bookmark (${D.state.bookmarks.length})`),
    D.state.bookmarks.length ? h("ul", null, D.state.bookmarks.map((lid) => h("li", null, h("a", { href: `#/lesson/${lid}` }, `${lid} ${D.lessons[lid].title}`), h("span", { class: "muted small" }, ` · ${D.chapters[D.lessons[lid].chapter].title}`)))) : h("p", { class: "muted" }, t("Chưa có bookmark.")),
    h("div", { class: "row" }, h("h2", null, t("Ghi chú ({n})", { n: D.state.notes.length })), h("span", { class: "spacer" }), filter, h("a", { class: "btn", href: "/api/export/notes.md" }, t("Xuất Markdown"))),
    box);
};

// ---------------------------------------------------------------- Settings
const THEMES = [["auto", "Theo hệ thống"], ["light", "Sáng"], ["dark", "Tối"], ["pink", "Hồng"]];
const LANGS = [["vi", "Tiếng Việt"], ["en", "English"], ["ja", "日本語"]];
routes.settings = async () => {
  crumb(t("Cài đặt"));
  await refreshState();
  const lang = h("select", { onchange: async () => { await saveSetting("lang", lang.value); render(); toast(t("Đã lưu")); } },
    LANGS.map(([v, l]) => h("option", { value: v, selected: LANG === v }, l)));
  const theme = h("select", { onchange: async () => { await saveSetting("theme", theme.value); toast(t("Đã lưu")); } },
    THEMES.map(([v, l]) => h("option", { value: v, selected: setting("theme", "auto") === v }, t(l))));
  const date = h("input", { type: "date", value: setting("exam_date", ""), onchange: async () => { await saveSetting("exam_date", date.value); toast(t("Đã lưu ngày thi")); } });
  const voices = TTS.voices;
  const voice = h("select", { onchange: async () => { await saveSetting("voice", voice.value); toast(t("Đã lưu giọng đọc")); } },
    voices.length ? voices.map((v) => h("option", { value: v.name, selected: v.name === (TTS.voice() || {}).name }, `${v.name} (${v.lang})`)) : h("option", null, t("Không có giọng tiếng Anh offline")));
  const rate = h("input", { type: "range", min: "0.5", max: "1.5", step: "0.1", value: setting("rate", "1") });
  const rateLbl = h("span", null, `${rate.value}x`);
  rate.oninput = () => { rateLbl.textContent = `${rate.value}x`; };
  rate.onchange = async () => { await saveSetting("rate", rate.value); toast(t("Đã lưu tốc độ")); };
  const daily = h("input", { type: "number", min: "5", max: "200", value: setting("daily_new", "20"), style: "width:90px", onchange: async () => { await saveSetting("daily_new", String(Math.max(5, Math.min(200, parseInt(daily.value, 10) || 20)))); toast(t("Đã lưu")); } });
  const file = h("input", { type: "file", accept: ".sqlite" });
  const restore = h("button", { class: "btn", onclick: async () => {
    const f = file.files[0]; if (!f) return toast(t("Hãy chọn file .sqlite đã sao lưu"));
    if (!confirm(t("Khôi phục từ \"{f}\"? Toàn bộ tiến độ hiện tại sẽ được thay bằng bản sao lưu (bản hiện tại được tự động lưu vào thư mục backups trước).", { f: f.name }))) return;
    const r = await fetch("/api/restore", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast(t("Không khôi phục được: {m}", { m: j.error || r.statusText }));
    await refreshState(); toast(t("Đã khôi phục. Bản cũ lưu tại backups/{f}", { f: j.safety_backup }));
  } }, t("Khôi phục"));
  const row = (label, ...ctrl) => h("tr", null, h("th", { style: "width:220px;background:none" }, label), h("td", null, ...ctrl));
  return h("div", null, h("h1", null, t("Cài đặt")),
    h("div", { class: "card", style: "max-width:860px" }, h("table", null,
      row(t("Ngôn ngữ giao diện"), lang, h("div", { class: "muted small" }, t("Đổi ngôn ngữ của menu, nút và thông báo. Nội dung học (text gốc, tóm tắt, thuật ngữ) giữ nguyên ngôn ngữ của dữ liệu."))),
      row(t("Giao diện"), theme),
      row(t("Ngày thi dự kiến"), date),
      row(t("Giọng đọc tiếng Anh"), voice, " ", h("button", { class: "btn sm", onclick: () => TTS.say("Confidentiality, integrity, and availability.") }, t("Thử giọng")),
        h("div", { class: "muted small" }, t("Chỉ liệt kê giọng có sẵn trên máy (chạy offline). Nếu danh sách trống — Windows: Settings → Time & language → Speech → thêm giọng English. macOS: System Settings → Accessibility → Spoken Content → System voice → Manage Voices → tải giọng English."))),
      row(t("Tốc độ đọc"), rate, " ", rateLbl),
      row(t("Số thẻ flashcard mới mỗi lần"), daily),
      row(t("Sao lưu dữ liệu học"), h("a", { class: "btn", href: "/api/backup" }, t("Tải bản sao lưu (.sqlite)")), h("div", { class: "muted small" }, t("Bản sao cũng được giữ trong thư mục webapp/backups."))),
      row(t("Khôi phục"), file, " ", restore))),
    h("h2", null, t("Phím tắt")),
    h("ul", { class: "small" }, h("li", null, h("kbd", null, "←"), " / ", h("kbd", null, "→"), " ", t("chuyển bài (trong trang học bài)")), h("li", null, h("kbd", null, "Space"), " ", t("hiện đáp án flashcard,"), " ", h("kbd", null, "1"), "–", h("kbd", null, "4"), " ", t("chấm điểm")), h("li", null, h("kbd", null, "/"), " ", t("nhảy tới ô tìm kiếm"))),
    h("h2", null, t("Về dữ liệu")),
    h("ul", { class: "small" },
      h("li", null, t("Nội dung gốc: Dion Training Security+ Study Guide v1.0 (336 trang) và CompTIA Exam Objectives v2.0 (27 trang), chuyển từ PDF sang Markdown.")),
      h("li", null, t("Nội dung có nhãn “AI tạo” do AI tạo; mỗi thuật ngữ / từ vựng / câu hỏi đều kèm trích dẫn nguyên văn và đã được kiểm tra tự động là có trong bài.")),
      h("li", null, t("Tiến độ học lưu tại webapp/data/study.sqlite trên máy này; không gửi đi đâu."))));
};

// ---------------------------------------------------------------- theme, language & boot
function applyTheme() { const v = setting("theme", "auto"); if (v === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v; }
function applyLang() {
  const l = setting("lang", "vi");
  if (l === LANG && document.documentElement.lang === l) return;
  setLang(l);
  document.documentElement.lang = l;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => { el.title = t(el.dataset.i18nTitle); });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
}
async function boot() {
  $("#toggleSidebar").onclick = () => { if (window.innerWidth <= 760) document.body.classList.toggle("side-open"); else document.body.classList.toggle("side-collapsed"); };
  $("#quickSearch").onsubmit = (e) => { e.preventDefault(); location.hash = `#/search?q=${encodeURIComponent($("#quickSearchInput").value)}`; };
  document.addEventListener("keydown", (e) => { if (e.key === "/" && !e.target.closest("input, textarea, select")) { e.preventDefault(); $("#quickSearchInput").focus(); } });
  try { await loadSource(); await refreshState(); }
  catch (e) { $("#view").replaceChildren(h("div", { class: "notice" }, t("Không tải được dữ liệu. Server còn chạy không? ({m})", { m: e.message }))); return; }
  TTS.init();
  window.addEventListener("hashchange", render);
  render();
}
boot();
