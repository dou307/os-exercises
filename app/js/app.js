/**
 * 应用入口：加载元数据、初始化存储、渲染课程导航与各视图。
 *
 * 视图：首页 / 章节题单 / 逐题练习 / 单题 / 错题回顾 / 搜索 / 原题库入口。
 * 每次路由切换前先调用上一页注册的 dispose()，撤掉它加的全局监听。
 */

import * as storage from "./storage.js";
import { getMeta, getIndex, getTopics, getChapterQuestions } from "./questions.js";
import { bindQuestionKeys, buildCard, buildPager, renderPlayer, setQuestionProgress, showToast } from "./practice.js";
import { parseHash, navigate, buildHash, questionHash } from "./router.js";
import { matchesListFilters, questionGroup, questionNumber, questionNumbers } from "./numbering.js";
import { renderSearch, searchVisibleQuestions } from "./search.js";
import { completedChapters, toggleChapterCompleted, withEffectiveTier, SCOPE_TEXT } from "./tiers.js";
import { loadSettings, getSettings, saveSettings, setToken, getToken, setAiKey, getAiKey, getAiConfig, noteLink } from "./settings.js";
import { initSync, syncNow, syncStatus, resumeSync } from "./sync.js";
import { hideChapterQuestionToc, showChapterQuestionToc } from "./question-toc.js";
import { renderExam } from "./exam.js";
import { renderStats } from "./stats.js";
import { initTheme } from "./theme.js";
import { initShortcuts } from "./shortcuts.js";

const state = {
  meta: null,
  index: null,
  topics: null,
  chapterCache: new Map(),
  byId: null,
  dispose: null,
  routeVersion: 0,
};

const main = () => document.getElementById("main");

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    Object.entries(attrs).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "html") node.innerHTML = value;
      else if (key === "text") node.textContent = value;
      else node.setAttribute(key, value);
    });
  }
  (children || []).forEach((child) => node.appendChild(child));
  return node;
}

function chapterMeta(id) {
  return state.meta.chapters.find((c) => c.id === id);
}

function chapterLabel(chapter) {
  const prefix = chapter.kind === "supplement" ? "补充" : `第 ${chapter.id} 章`;
  return `${prefix} · ${chapter.titleZh}`;
}

/** “第 3 章” / “补充 · 重建 Linux 内核”，题单与练习页共用。 */
function shortLabel(chapter) {
  if (!chapter) return "章节";
  return chapter.kind === "supplement" ? `补充 · ${chapter.titleZh}` : `第 ${chapter.id} 章`;
}

function statusText(chapter) {
  const completed = completedChapters(state.meta);
  if (completed.has(String(chapter.id))) {
    return state.meta.studyDefaults.chapterStatus[chapter.id] === "completed" ? "已确认学完" : "本机标记已学";
  }
  return "进度未知";
}

function indexEntry(id) {
  if (!state.byId) {
    state.byId = new Map(state.index.questions.map((q) => [q.id, q]));
  }
  return state.byId.get(id) || null;
}

function chapterTitleOf(chapterId) {
  const chapter = chapterMeta(String(chapterId));
  return chapter ? shortLabel(chapter) : `第 ${chapterId} 章`;
}

/**
 * 索引条目 → 题单需要的题目对象。
 *
 * 字段名与完整题目对齐（`readinessTier`/`reviewStatus`/`source.originalLabel`），
 * 这样 `withEffectiveTier` 等逻辑不用为“索引里的题”再写一套分支。
 */
function indexAsQuestion(entry) {
  return {
    id: entry.id,
    primaryChapterId: entry.ch,
    readinessTier: entry.tier,
    reviewStatus: entry.review,
    scoring: entry.scoring,
    type: entry.type,
    stemText: entry.stem,
    topicIds: entry.topics || [],
    source: { originalLabel: entry.label },
  };
}

async function loadChapter(id) {
  if (state.chapterCache.has(id)) return state.chapterCache.get(id);
  const list = await getChapterQuestions(id);
  state.chapterCache.set(id, list);
  return list;
}

/* ------------------------------------------------------------------ */
/* 导航                                                                */
/* ------------------------------------------------------------------ */
function renderNav(activeChapterId) {
  const nav = document.getElementById("chapterNav");
  nav.innerHTML = "";
  const mainGroup = el("div", { class: "nav-group" });
  mainGroup.appendChild(el("div", { class: "nav-label", text: "课程章节" }));
  mainGroup.appendChild(navLink("#/", "首页 · 概览", null, activeChapterId === "home"));
  mainGroup.appendChild(navLink("#/review", "错题回顾", null, activeChapterId === "review"));
  mainGroup.appendChild(navLink("#/favorites", "我的收藏", null, activeChapterId === "favorites"));
  mainGroup.appendChild(navLink("#/exam", "模拟考试", null, activeChapterId === "exam"));
  mainGroup.appendChild(navLink("#/stats", "学习统计", null, activeChapterId === "stats"));
  nav.appendChild(mainGroup);

  const groups = [
    { label: "主线", items: state.meta.chapters.filter((c) => c.kind === "main") },
    { label: "补充", items: state.meta.chapters.filter((c) => c.kind === "supplement") },
  ];
  groups.forEach((group) => {
    const box = el("div", { class: "nav-group" });
    box.appendChild(el("div", { class: "nav-label", text: group.label }));
    group.items.forEach((chapter) => {
      const total = chapter.counts.total;
      const link = navLink(
        `#/ch/${encodeURIComponent(chapter.id)}`,
        chapterLabel(chapter),
        total ? String(total) : "0",
        String(activeChapterId) === String(chapter.id)
      );
      if (!total) link.classList.add("is-empty");
      box.appendChild(link);
    });
    nav.appendChild(box);
  });

  const tools = el("div", { class: "nav-group" });
  tools.appendChild(el("div", { class: "nav-label", text: "工具" }));
  tools.appendChild(navLink("#/source", "原题库（完整阅读）", null, false));
  tools.appendChild(navLink("#/settings", "设置与同步", null, activeChapterId === "settings"));
  nav.appendChild(tools);
}

function navLink(href, text, count, active) {
  const a = el("a", { class: "nav-item", href });
  if (active) a.setAttribute("aria-current", "page");
  a.appendChild(el("span", { class: "no", text: "" }));
  a.appendChild(el("span", { class: "label", text }));
  if (count !== null && count !== undefined && count !== "0") {
    a.appendChild(el("span", { class: "count", text: count }));
  }
  return a;
}

/* ------------------------------------------------------------------ */
/* 首页                                                                */
/* ------------------------------------------------------------------ */
async function renderHome() {
  const meta = state.meta;
  const stats = storage.stats();
  const ch1 = chapterMeta("1");
  const completed = completedChapters(meta);
  const firstChapter = state.index.questions.filter((q) => q.ch === "1");
  const practiceCount = firstChapter.filter((q) => questionGroup(q, completed) === "core").length;
  const supplementCount = firstChapter.filter((q) => q.tier === "supplement" && q.review !== "disputed").length;
  const container = main();
  container.innerHTML = "";

  const hero = el("div", { class: "card" });
  hero.appendChild(el("h1", { text: "OS 练习室" }));
  hero.appendChild(el("p", {
    class: "sub",
    text: `按本地笔记章节逐题练习，共 ${meta.counts.total} 道题。`,
  }));
  const statRow = el("div", { class: "stat-row" });
  statRow.appendChild(statBox(stats.answered, "已作答（本机）"));
  statRow.appendChild(statBox(stats.correct, "答对"));
  statRow.appendChild(statBox(stats.wrong, "答错"));
  statRow.appendChild(statBox(ch1.counts.coreScored, "第一章可判分题"));
  hero.appendChild(statRow);

  const actions = el("div", { class: "actions" });
  actions.appendChild(el("a", { class: "btn primary", href: "#/practice/1?scope=core&i=0", text: "开始第一章练习" }));
  const ui = storage.getUI();
  const last = ui.lastQuestionId;
  if (last) {
    const entry = indexEntry(last);
    const number = entry ? questionNumbers(state.index.questions, completed).get(entry.id) : null;
    const where = entry ? `（${chapterTitleOf(entry.ch)} · 第${number}题）` : "";
    actions.appendChild(el("a", { class: "btn", href: `#/q/${encodeURIComponent(last)}`, text: `继续上次的题${where}` }));
  }
  actions.appendChild(el("a", { class: "btn", href: "#/ch/1", text: "查看第一章题单" }));
  actions.appendChild(el("a", { class: "btn ghost", href: "#/review", text: "错题回顾" }));
  actions.appendChild(el("a", { class: "btn", href: "#/exam", text: "模拟考试 / 随机组卷" }));
  actions.appendChild(el("a", { class: "btn ghost", href: "#/stats", text: "学习统计" }));
  hero.appendChild(actions);

  container.appendChild(hero);

  const current = el("div", { class: "card" });
  current.appendChild(el("h2", { text: "当前学习范围" }));
  current.appendChild(el("p", {
    class: "sub",
    text: `第一章共 ${ch1.counts.total} 道，含 ${practiceCount} 道当前练习、${supplementCount} 道补充题和 ${ch1.counts.disputed} 道待核对题。`,
  }));
  container.appendChild(current);

  container.appendChild(buildRecordsCard());

  const list = el("div", { class: "card" });
  list.appendChild(el("h2", { text: "全部章节" }));
  const table = el("ul", { class: "qlist" });
  meta.chapters.forEach((chapter) => {
    const li = el("li");
    const a = el("a", { class: "qitem", href: `#/ch/${encodeURIComponent(chapter.id)}` });
    a.appendChild(el("span", { class: "no", text: chapter.id }));
    a.appendChild(el("span", { class: "txt", text: `${chapter.titleZh} · ${chapter.title}` }));
    const metaBox = el("span", { class: "meta" });
    const total = chapter.counts.total;
    metaBox.appendChild(el("span", {
      class: `badge${chapter.id === "1" ? " core" : ""}`,
      text: total ? `${total} 道` : "暂无对应题",
    }));
    if (completed.has(String(chapter.id))) metaBox.appendChild(el("span", { class: "badge", text: "已学完" }));
    a.appendChild(metaBox);
    li.appendChild(a);
    table.appendChild(li);
  });
  list.appendChild(table);
  container.appendChild(list);
}

function statBox(value, label) {
  const box = el("div", { class: "stat" });
  box.appendChild(el("b", { text: String(value) }));
  box.appendChild(el("span", { text: label }));
  return box;
}

function buildRecordsCard() {
  const card = el("div", { class: "card" });
  card.appendChild(el("h2", { text: "学习记录" }));
  const stats = storage.stats();
  card.appendChild(el("p", {
    class: "sub",
    text: `本机已记录 ${stats.answered} 道（答对 ${stats.correct}、答错 ${stats.wrong}、自评 ${stats.selfAssessed}）。支持导出 JSON 备份，或在“设置与同步”中开启 GitHub 私有同步。`,
  }));

  const actions = el("div", { class: "actions" });
  const exportBtn = el("button", { type: "button", class: "btn", text: "导出记录" });
  exportBtn.addEventListener("click", () => {
    const data = storage.exportData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = el("a", { href: url, download: `os-exercises-progress-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("已导出学习记录");
  });

  const importLabel = el("button", { type: "button", class: "btn ghost", text: "导入记录" });
  const fileInput = el("input", { type: "file", accept: "application/json,.json", style: "display:none" });
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    let text;
    try { text = await file.text(); } catch { showToast("无法读取所选文件，请重新选择。"); fileInput.value = ""; return; }
    const known = new Map(state.index.questions.map((q) => [q.id, q]));
    const result = storage.importData(text, known);
    fileInput.value = "";
    if (!result.ok) {
      showToast(`导入失败：${result.message}`);
      return;
    }
    showToast(`导入完成：作答新增 ${result.added}、更新 ${result.replaced}、跳过 ${result.skippedUnknown + result.skippedOlder}；收藏更新 ${result.favoritesUpdated}`);
    if (!result.persistent) showToast("本地存储不可用，导入只保留在内存中");
    route();
  });
  importLabel.addEventListener("click", () => fileInput.click());
  actions.appendChild(fileInput);
  actions.appendChild(exportBtn);
  actions.appendChild(importLabel);
  actions.appendChild(el("a", { class: "btn ghost", href: "#/favorites", text: "我的收藏（" + storage.favoriteIds().length + "）" }));
  card.appendChild(actions);

  if (!storage.isPersistent()) {
    card.appendChild(el("div", { class: "notice bad", text: "当前浏览器无法持久保存记录；导出仍可用于备份。" }));
  }

  const wrong = storage.wrongIds().length;
  if (wrong) {
    card.appendChild(el("p", {
      class: "sub foot-note",
      text: `当前有 ${wrong} 道题最近一次答错，可以在“错题回顾”里逐题重做。`,
    }));
  }
  return card;
}

/* ------------------------------------------------------------------ */
/* 章节                                                                */
/* ------------------------------------------------------------------ */
async function renderChapter(chapterId) {
  const chapter = chapterMeta(chapterId);
  const container = main();
  container.innerHTML = "";
  if (!chapter) {
    container.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "找不到这一章" }),
      el("a", { class: "btn", href: "#/", text: "返回首页" }),
    ]));
    return;
  }

  const head = el("div", { class: "card" });
  head.appendChild(el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 章节' }));
  head.appendChild(el("h1", { text: chapterLabel(chapter) }));
  const fileText = chapter.file ? `笔记文件 ${chapter.file}` : "这一章没有对应的笔记文件";
  head.appendChild(el("p", { class: "sub", text: `${fileText} · ${statusText(chapter)}` }));

  if (!chapter.counts.total) {
    head.appendChild(el("div", { class: "notice", text: "本章暂无对应题目。" }));
    container.appendChild(head);
    return;
  }

  // 题单只用启动时已加载的索引（含题干、题型、分层、审核状态），不再下载整章题目 JSON：
  // 第 10 章那种 300 KB 的章节文件，只为渲染一个列表不值得。点进具体题目时才按需加载。
  const questions = state.index.questions
    .filter((entry) => String(entry.ch) === String(chapterId))
    .map(indexAsQuestion);

  const completed = completedChapters(state.meta);
  const tagged = questions.map((q) => withEffectiveTier(q, completed));
  const counts = {
    core: tagged.filter((q) => q.effectiveTier === "core").length,
    bridge: tagged.filter((q) => q.effectiveTier === "bridge").length,
    supplement: tagged.filter((q) => q.effectiveTier === "supplement").length,
    later: tagged.filter((q) => q.effectiveTier === "later").length,
    disputed: tagged.filter((q) => q.reviewStatus === "disputed").length,
  };
  const progress = storage.chapterStats(questions.map((q) => q.id));
  const wrongCount = tagged.filter((q) => {
    const record = storage.getAnswer(q.id);
    return Boolean(record && record.correct === false);
  }).length;

  head.appendChild(el("p", { class: "sub", text: `已作答 ${progress.answered} / ${progress.total} 道` }));

  const actions = el("div", { class: "actions" });
  if (counts.core || counts.bridge) {
    actions.appendChild(el("a", { class: "btn primary", href: `#/practice/${encodeURIComponent(chapterId)}?scope=core&i=0`, text: "开始练习" }));
  }
  if (counts.later) {
    actions.appendChild(el("a", { class: "btn", href: `#/practice/${encodeURIComponent(chapterId)}?scope=later&i=0`, text: SCOPE_TEXT.later }));
  }
  if (counts.supplement) {
    actions.appendChild(el("a", { class: "btn", href: `#/practice/${encodeURIComponent(chapterId)}?scope=supplement&i=0`, text: "补充题" }));
  }
  if (counts.disputed) {
    actions.appendChild(el("a", { class: "btn", href: `#/practice/${encodeURIComponent(chapterId)}?scope=disputed&i=0`, text: "待核对题（不计分）" }));
  }
  if (wrongCount) {
    actions.appendChild(el("a", { class: "btn", href: `#/practice/${encodeURIComponent(chapterId)}?scope=wrong&i=0`, text: `只练本章错题（${wrongCount}）` }));
  }
  actions.appendChild(el("a", { class: "btn ghost", href: `#/practice/${encodeURIComponent(chapterId)}?scope=all&i=0`, text: "全部题目" }));

  const confirmed = (state.meta.studyDefaults.confirmedCompletedChapters || []).map(String).includes(String(chapterId));
  if (!confirmed) {
    const isLocalDone = (storage.getUI().completedChapters || []).map(String).includes(String(chapterId));
    const toggle = el("button", {
      type: "button",
      class: "btn ghost",
      text: isLocalDone ? "取消“本章已学”标记" : "标记本章已学完",
    });
    toggle.addEventListener("click", () => {
      toggleChapterCompleted(state.meta, chapterId);
      route();
    });
    actions.appendChild(toggle);
  }
  head.appendChild(actions);
  container.appendChild(head);

  const groups = [
    { title: SCOPE_TEXT.core, filter: (q) => q.effectiveTier === "core" || q.effectiveTier === "bridge" },
    { title: SCOPE_TEXT.later, filter: (q) => q.effectiveTier === "later" },
    { title: SCOPE_TEXT.supplement, filter: (q) => q.effectiveTier === "supplement" },
    { title: "待核对", filter: (q) => q.effectiveTier === "disputed" },
  ];

  // ---- 题单本地筛选：只在已加载的索引上过滤，不重新请求、不改地址栏 ----
  const listFilter = { status: "all", type: "all" };
  const filterCard = el("div", { class: "card" });
  filterCard.appendChild(el("h2", { text: "题单" }));
  const filterBar = el("div", { class: "filters", style: "margin:0" });
  const statusChips = el("div", { class: "chips", role: "group", "aria-label": "按作答状态筛选" });
  [
    { key: "all", label: "全部" },
    { key: "todo", label: "未作答" },
    { key: "wrong", label: "做错" },
    { key: "right", label: "做对" },
    { key: "favorite", label: "已收藏" },
  ].forEach((option) => {
    const chip = el("button", { type: "button", class: "chip", text: option.label, "aria-pressed": String(listFilter.status === option.key) });
    chip.addEventListener("click", () => {
      listFilter.status = option.key;
      statusChips.querySelectorAll(".chip").forEach((node, i) => {
        node.setAttribute("aria-pressed", String(["all", "todo", "wrong", "right", "favorite"][i] === option.key));
      });
      paint();
    });
    statusChips.appendChild(chip);
  });
  filterBar.appendChild(statusChips);

  const typeSelect = el("select", { class: "select", "aria-label": "按题型筛选" });
  [
    ["all", "全部题型"],
    ["single_choice", "单选"],
    ["multi_blank", "多空"],
    ["constructed_response", "综合"],
  ].forEach(([value, text]) => {
    typeSelect.appendChild(el("option", { value, text }));
  });
  typeSelect.addEventListener("change", () => {
    listFilter.type = typeSelect.value;
    paint();
  });
  filterBar.appendChild(typeSelect);
  filterCard.appendChild(filterBar);
  const filterNote = el("p", { class: "sub foot-note", text: "" });
  filterCard.appendChild(filterNote);
  container.appendChild(filterCard);

  const lists = el("div", { class: "chapter-lists" });
  container.appendChild(lists);

  function paint() {
    lists.innerHTML = "";
    const filtering = listFilter.status !== "all" || listFilter.type !== "all";
    let shown = 0;

    groups.forEach((group) => {
      const all = tagged.filter(group.filter);
      const items = all.filter((q) => matchesListFilters(q, listFilter));
      shown += items.length;
      if (!items.length) return;
      const card = el("div", { class: "card" });
      card.appendChild(el("h2", { text: `${group.title}（${items.length === all.length ? all.length : `${items.length} / ${all.length}`}）` }));
      const ul = el("ul", { class: "qlist" });
      items.forEach((q, index) => {
        const record = storage.getAnswer(q.id);
        const li = el("li");
        const href = questionHash(q.id, filtering ? listFilter : {});
        const a = el("a", { class: "qitem", href });
        a.appendChild(el("span", { class: "no", text: `第${index + 1}题` }));
        a.appendChild(el("span", { class: "txt", text: q.stemText.slice(0, 90) }));
        const metaBox = el("span", { class: "meta" });
        if (storage.isFavorite(q.id)) metaBox.appendChild(el("span", { class: "badge favorite", text: "★ 已收藏" }));
        if (q.type !== "single_choice") metaBox.appendChild(el("span", { class: "badge", text: q.type === "multi_blank" ? "多空" : "综合" }));
        if (record && record.correct === true) metaBox.appendChild(el("span", { class: "badge ok", text: "做对" }));
        if (record && record.correct === false) metaBox.appendChild(el("span", { class: "badge bad", text: "做错" }));
        if (record && record.selfAssessment === "got") metaBox.appendChild(el("span", { class: "badge ok", text: "自评会" }));
        if (record && record.selfAssessment === "review") metaBox.appendChild(el("span", { class: "badge bad", text: "需复习" }));
        a.appendChild(metaBox);
        li.appendChild(a);
        ul.appendChild(li);
      });
      card.appendChild(ul);
      lists.appendChild(card);
    });

    if (!shown) {
      lists.appendChild(el("div", { class: "card" }, [
        el("p", { class: "empty", text: "当前筛选没有题目。换成“全部”或换一个题型试试。" }),
      ]));
    }
    filterNote.textContent = filtering
      ? `当前筛选显示 ${shown} / ${tagged.length} 道。`
      : `共 ${tagged.length} 道，按分层分组；点题号进入单题，或用上方按钮进入逐题练习。`;
  }

  paint();

  // 上游没有覆盖的笔记知识点：明确列出缺口，而不是静默地只显示有题的组
  const uncovered = uncoveredTopics(state.meta, state.index, state.topics, chapter.id);
  if (uncovered.length) {
    const card = el("div", { class: "card" });
    card.appendChild(el("h2", { text: `没有对应题的知识点（${uncovered.length}）` }));
    card.appendChild(el("p", { class: "sub", text: "以下笔记小节在当前题库中暂无对应题目。" }));
    const wrap = el("div", { class: "topic-list" });
    uncovered.slice(0, 40).forEach((topic) => wrap.appendChild(el("span", { class: "badge", text: topic.title })));
    if (uncovered.length > 40) wrap.appendChild(el("span", { class: "badge", text: `……另有 ${uncovered.length - 40} 个` }));
    card.appendChild(wrap);
    container.appendChild(card);
  }
}

/**
 * 本章知识点里，没有任何一道题把它当作主归属知识点的那些。
 * 只看主归属章 == 本章的题，避免把“挂在别人章节上的知识点”误判成已覆盖。
 */
function buildUncoveredTopics({ chapters, topics, entries }) {
  const covered = new Map();
  entries.forEach((entry) => {
    const key = String(entry.ch);
    if (!covered.has(key)) covered.set(key, new Set());
    entry.topics.forEach((id) => covered.get(key).add(id));
  });
  const out = [];
  chapters.forEach((chapter) => {
    if (!chapter.counts.total) return;
    const set = covered.get(String(chapter.id)) || new Set();
    const missing = (chapter.topicIds || [])
      .map((id) => topics.get(id))
      .filter((topic) => topic && !set.has(topic.id));
    if (missing.length) out.push({ id: String(chapter.id), topics: missing });
  });
  return out;
}

/**
 * 章节页的“没有对应题的知识点”卡片。缺口直接从 meta/index/topics 现算，
 * 这样导入的旧数据没有这个函数也能正常显示。
 */
function uncoveredTopics(meta, index, topics, chapterId) {
  const gaps = buildUncoveredTopics({ chapters: meta.chapters, topics, entries: index.questions });
  const hit = gaps.find((gap) => gap.id === String(chapterId));
  return hit ? hit.topics : [];
}

/* ------------------------------------------------------------------ */
/* 单题                                                                */
/* ------------------------------------------------------------------ */
function reviewQuestions(chapterId, entries = storage.reviewEntries()) {
  return entries.filter(({ id }) => {
    const entry = indexEntry(id);
    return entry && (!chapterId || String(entry.ch) === chapterId);
  });
}

function favoriteQuestions(chapterId) {
  return storage.favoriteIds().map(indexEntry).filter((entry) => entry
    && (!chapterId || String(entry.ch) === chapterId));
}

function questionSequence(question, chapterQuestions, completed, params) {
  const { from, ch, q, type, tier, status } = params;
  let entries, back, label;
  if (from === "search") {
    const filters = { ch, type, tier };
    entries = searchVisibleQuestions(state.index, state.topics, q, filters, completed).items;
    back = buildHash("#/search", { q, ...filters });
    label = "搜索结果";
  } else if (from === "favorites") {
    entries = favoriteQuestions(ch);
    back = buildHash("#/favorites", { ch });
    label = "我的收藏";
  } else if (from === "review") {
    entries = reviewQuestions(ch);
    back = buildHash("#/review", { ch });
    label = "错题回顾";
  }
  if (entries?.some(({ id }) => id === question.id)) return { entries, params, back, label };

  const group = questionGroup(question, completed);
  const groupEntries = chapterQuestions.filter((item) => questionGroup(item, completed) === group);
  const filters = from ? {} : { type, status };
  const filtered = groupEntries.filter((item) => matchesListFilters(item, filters));
  return {
    entries: filtered.some(({ id }) => id === question.id) ? filtered : groupEntries,
    params: filters,
    back,
    label: back ? "章节题单" : "",
    backLabel: label,
  };
}

async function renderQuestion(id, isCurrent = () => true, filters = {}) {
  const container = main();
  container.innerHTML = "";
  let question = null;
  let chapterQuestions = [];
  try {
    const entry = indexEntry(id);
    if (!entry) throw new Error("题目不存在");
    const list = await loadChapter(entry.ch);
    chapterQuestions = list;
    if (!isCurrent()) return;
    question = list.find((q) => q.id === id) || null;
  } catch (error) {
    if (!isCurrent()) return;
    container.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "无法打开这道题" }),
      el("div", { class: "notice bad", text: error.message }),
      el("a", { class: "btn", href: "#/", text: "返回首页" }),
    ]));
    return;
  }
  if (!question) {
    container.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "无法打开这道题" }),
      el("a", { class: "btn", href: "#/", text: "返回首页" }),
    ]));
    return;
  }

  const chapter = chapterMeta(String(question.primaryChapterId));
  const completed = completedChapters(state.meta);
  const sequence = questionSequence(question, chapterQuestions, completed, filters);
  const index = sequence.entries.findIndex((item) => item.id === id);
  const go = (next) => {
    const entry = sequence.entries[next];
    if (!entry || next === index) return;
    window.scrollTo(0, 0);
    navigate(questionHash(entry.id, sequence.params));
  };
  const head = el("div", { class: "card" });
  head.appendChild(el("div", {
    class: "crumbs",
    html: `<a href="#/">首页</a> / <a href="#/ch/${encodeURIComponent(question.primaryChapterId)}">${shortLabel(chapter)}</a> / 单题`,
  }));
  head.appendChild(el("h1", { text: "单题查看" }));
  head.appendChild(el("p", { class: "sub", text: [sequence.label, "← → 切题"].filter(Boolean).join(" · ") }));
  const actions = el("div", { class: "actions" });
  if (sequence.back) actions.appendChild(el("a", {
    class: "btn", href: sequence.back, text: "返回" + (sequence.backLabel || sequence.label),
  }));
  actions.appendChild(el("a", {
    class: "btn",
    href: `#/ch/${encodeURIComponent(question.primaryChapterId)}`,
    text: "回到章节题单",
  }));
  if (question.source.sectionId) {
    actions.appendChild(el("a", {
      class: "btn ghost",
      href: `vendor/kaoyan-408-os/${question.source.path}#${question.source.sectionId}`,
      target: "_blank",
      rel: "noopener",
      text: "在原题库中打开本节",
    }));
  }
  head.appendChild(actions);
  head.appendChild(buildPager("top", index, sequence.entries.length, go));
  container.appendChild(head);

  storage.setUI({ lastChapter: question.primaryChapterId, lastQuestionId: question.id });
  showChapterQuestionToc({
    chapterId: String(question.primaryChapterId),
    chapterTitle: chapterLabel(chapter),
    questions: chapterQuestions,
    completed,
    currentId: question.id,
    currentQuestion: question,
    topics: state.topics,
  });
  const questionCard = buildCard(withEffectiveTier(question, completed), {
    topics: state.topics,
    meta: state.meta,
    questionNumber: questionNumber(chapterQuestions, question, completed, sequence.params.from ? {} : sequence.params),
    onChange: () => showToast(storage.isPersistent() ? "记录已保存" : "记录只保留在本页内存中"),
  });
  questionCard.appendChild(buildPager("bottom", index, sequence.entries.length, go));
  container.appendChild(questionCard);
  const redo = el("button", { type: "button", class: "btn ghost", text: "重做本题" });
  redo.addEventListener("click", () => { storage.resetQuestion(question.id); route(); });
  container.appendChild(el("div", { class: "actions" }, [redo]));
  setQuestionProgress(index, sequence.entries.length);
  return bindQuestionKeys(container, () => go(index - 1), () => go(index + 1));
}

/* ------------------------------------------------------------------ */
/* 错题回顾                                                            */
/* ------------------------------------------------------------------ */
async function renderReview(params) {
  const container = main();
  container.innerHTML = "";
  const activeChapter = params && params.ch ? String(params.ch) : "";
  const head = el("div", { class: "card" });
  head.appendChild(el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 错题回顾' }));
  head.appendChild(el("h1", { text: "错题回顾" }));

  const all = storage.reviewEntries();
  const entries = reviewQuestions(activeChapter, all);

  // 按章分组给筛选按钮：14 章里往往只有少数几章有错题，按数据现算
  const chapterCounts = new Map();
  all.forEach((item) => {
    const entry = indexEntry(item.id);
    if (!entry) return;
    chapterCounts.set(String(entry.ch), (chapterCounts.get(String(entry.ch)) || 0) + 1);
  });
  if (chapterCounts.size > 1 || activeChapter) {
    const bar = el("div", { class: "actions", style: "margin-top:12px" });
    bar.appendChild(filterChip("#/review", "全部", !activeChapter, all.length));
    Array.from(chapterCounts.entries())
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .forEach(([ch, count]) => {
        bar.appendChild(filterChip(`#/review?ch=${encodeURIComponent(ch)}`, `第 ${ch} 章`, activeChapter === ch, count));
      });
    head.appendChild(bar);
  }

  const selfReview = entries.filter((item) => item.record.selfAssessment === "review" && item.record.correct !== false).length;
  head.appendChild(el("p", {
    class: "sub",
    text: entries.length
      ? `共 ${entries.length} 道${activeChapter ? `（只看第 ${activeChapter} 章）` : ""}：答错 ${entries.length - selfReview} 道、自评“还需复习”且未判定答错 ${selfReview} 道。按最近作答时间倒序。`
      : "按最近一次结果统计：答错或自评“还需复习”的题会出现在这里。",
  }));
  container.appendChild(head);

  if (!entries.length) {
    const empty = el("div", { class: "card" });
    empty.appendChild(el("p", { class: "empty", text: activeChapter ? "这一章暂时没有错题。" : "答错或自评为需复习的题会出现在这里。" }));
    empty.appendChild(el("a", { class: "btn primary", href: activeChapter ? `#/ch/${encodeURIComponent(activeChapter)}` : "#/practice/1?scope=core&i=0", text: activeChapter ? "回到章节" : "去练习" }));
    container.appendChild(empty);
    return;
  }

  const card = el("div", { class: "card" });
  const ul = el("ul", { class: "qlist" });
  const numbers = questionNumbers(state.index.questions, completedChapters(state.meta));
  entries.forEach((item) => {
    const entry = indexEntry(item.id);
    if (!entry) return;
    const record = item.record;
    const li = el("li");
    const row = el("div", { class: "qitem" });
    row.appendChild(el("span", { class: "no", text: "第" + numbers.get(entry.id) + "题" }));
    const href = questionHash(entry.id, { from: "review", ch: activeChapter });
    const txt = el("a", { class: "txt", href, text: entry.stem });
    row.appendChild(txt);
    const metaBox = el("span", { class: "meta" });
    metaBox.appendChild(el("a", { class: "badge", href: `#/ch/${encodeURIComponent(entry.ch)}`, text: chapterTitleOf(entry.ch) }));
    if (record.correct === false) {
      metaBox.appendChild(el("span", { class: "badge bad", text: `选 ${record.selected || "—"} / 答 ${entry.answer}` }));
    }
    if (record.selfAssessment === "review") metaBox.appendChild(el("span", { class: "badge disputed", text: "需复习" }));
    const redo = el("button", { type: "button", class: "btn small", text: "重做" });
    redo.addEventListener("click", () => {
      storage.resetQuestion(entry.id);
      showToast("开始重做，首次作答与历史次数保留");
      navigate(href);
    });
    metaBox.appendChild(redo);
    row.appendChild(metaBox);
    li.appendChild(row);
    ul.appendChild(li);
  });
  card.appendChild(ul);
  container.appendChild(card);
}

function renderFavorites(params = {}) {
  const container = main();
  container.innerHTML = "";
  const chapterId = params.ch || "";
  const entries = favoriteQuestions(chapterId);
  const head = el("div", { class: "card" });
  head.appendChild(el("h1", { text: "我的收藏" }));
  head.appendChild(el("p", { class: "sub", text: "共 " + entries.length + " 道。答错自动收藏，答对后仍保留，也可以手动取消。" }));
  const select = el("select", { class: "select", "aria-label": "按收藏章节筛选" });
  select.appendChild(el("option", { value: "", text: "全部章节" }));
  state.meta.chapters.forEach((chapter) => {
    select.appendChild(el("option", { value: String(chapter.id), text: chapterLabel(chapter) }));
  });
  select.value = chapterId;
  select.addEventListener("change", () => navigate(buildHash("#/favorites", { ch: select.value })));
  head.appendChild(select);
  container.appendChild(head);
  const card = el("div", { class: "card" });
  if (!entries.length) {
    card.appendChild(el("p", { class: "empty", text: "这里还没有收藏。打开题目点“收藏”，或答错一道题后会自动加入。" }));
  } else {
    const numbers = questionNumbers(state.index.questions, completedChapters(state.meta));
    const ul = el("ul", { class: "qlist" });
    entries.forEach((entry) => {
      const notes = storage.getQuestionNotes(entry.id);
      const row = el("div", { class: "qitem" });
      row.appendChild(el("span", { class: "no", text: "第" + numbers.get(entry.id) + "题" }));
      row.appendChild(el("a", { class: "txt", href: questionHash(entry.id, { from: "favorites", ch: chapterId }), text: entry.stem }));
      const meta = el("span", { class: "meta" });
      if (notes.length) meta.appendChild(el("span", { class: "badge core", text: `知识点 ${notes.length}` }));
      meta.appendChild(el("a", { class: "badge", href: "#/ch/" + encodeURIComponent(entry.ch), text: chapterTitleOf(entry.ch) }));
      const remove = el("button", { class: "btn small ghost", type: "button", text: "取消收藏" });
      remove.addEventListener("click", () => {
        storage.setFavorite(entry.id, false);
        renderFavorites(params);
        showToast(storage.isPersistent() ? "已取消收藏" : "已取消收藏，本页内存中生效");
      });
      meta.appendChild(remove);
      row.appendChild(meta);
      const children = [row];
      if (notes.length) {
        const notesUl = el("ul", { class: "fav-notes" });
        notes.forEach((item) => {
          const del = el("button", {
            type: "button",
            class: "btn ghost small fav-note-del",
            text: "删除",
            "aria-label": "删除此条知识点",
          });
          del.addEventListener("click", () => {
            storage.removeQuestionNote(entry.id, item.id);
            renderFavorites(params);
            showToast("已删除该条知识点");
          });
          notesUl.appendChild(el("li", { class: "fav-note-item" }, [
            el("span", { class: "fav-note-text", text: item.text }),
            del,
          ]));
        });
        children.push(notesUl);
      }
      ul.appendChild(el("li", null, children));
    });
    card.appendChild(ul);
  }
  container.appendChild(card);
}

function renderSettings() {
  const container = main();
  container.innerHTML = "";
  const config = getSettings();
  const head = el("div", { class: "card" });
  head.appendChild(el("h1", { text: "设置与同步" }));
  head.appendChild(el("p", { class: "sub", text: "仅你自己使用：用GitHub私有仓库在电脑、安卓等浏览器间同步作答、收藏、草稿与已学标记。" }));
  container.appendChild(head);
  const field = (parent, title, value, attrs = {}) => {
    const label = el("label", { class: "setting-field" });
    label.appendChild(el("span", { text: title }));
    const input = el("input", { class: "setting-input", value: value || "", ...attrs });
    label.appendChild(input); parent.appendChild(label); return input;
  };
  const notes = el("form", { class: "card" });
  notes.appendChild(el("h2", { text: "Obsidian笔记" }));
  const vault = field(notes, "库名称", config.notesVault, { placeholder: "例如 Obsidian" });
  const prefix = field(notes, "课程笔记在库内的相对目录", config.notesPrefix, { placeholder: "例如 1大三秋冬/OS" });
  notes.appendChild(el("p", { class: "sub", text: "设置只保存在当前浏览器。需要本机安装Obsidian并注册该库；安卓可填写自己手机上的库名和目录。" }));
  notes.appendChild(el("button", { type: "submit", class: "btn", text: "保存笔记设置" }));
  const notesPreview = el("span");
  const updateNotesPreview = () => {
    notesPreview.replaceChildren();
    const uri = noteLink("1-Introduction.md", state.meta);
    if (uri) notesPreview.appendChild(el("a", { class: "btn ghost", href: uri, text: "测试打开第一章笔记" }));
  };
  notes.addEventListener("submit", event => {
    event.preventDefault();
    if (prefix.value.split(/[\\/]/).includes("..") || /^[A-Za-z]:/.test(prefix.value) || prefix.value.startsWith("/")) {
      showToast("请输入库内相对目录，不能使用绝对路径或上级目录"); return;
    }
    showToast(saveSettings({ notesVault: vault.value.trim(), notesPrefix: prefix.value.trim() }) ? "笔记设置已保存" : "当前页生效，浏览器无法持久保存设置");
    updateNotesPreview();
  });
  updateNotesPreview();
  notes.appendChild(notesPreview);
  container.appendChild(notes);
  const form = el("form", { class: "card" });
  form.appendChild(el("h2", { text: "GitHub私有进度同步" }));
  const repository = field(form, "私有数据仓库", config.syncRepository || "dou307/os-exercises-progress");
  const credential = field(form, "此设备的GitHub令牌", "", { type: "password", autocomplete: "off",
    placeholder: getToken() ? "已保存令牌，留空保留" : "仅此私有仓库的Contents读写权限" });
  form.appendChild(el("a", { href: "https://github.com/settings/personal-access-tokens/new", target: "_blank", rel: "noopener noreferrer",
    text: "在GitHub创建仅授权该私有仓库的令牌" }));
  form.appendChild(el("p", { class: "sub", text: "令牌默认保存在本机浏览器，不进入公开源码、导出备份或进度仓库；如在公共设备使用可勾选下方“仅本次会话”。" }));
  const sessionTokenLabel = el("label", { class: "setting-field" });
  const sessionTokenCheck = el("input", { type: "checkbox" }); sessionTokenCheck.checked = Boolean(config.syncTokenSessionOnly);
  sessionTokenLabel.appendChild(sessionTokenCheck); sessionTokenLabel.appendChild(el("span", { text: "仅本次会话保存令牌（关闭标签页后清除）" }));
  form.appendChild(sessionTokenLabel);
  const autoLabel = el("label", { class: "setting-field" });
  const auto = el("input", { type: "checkbox" }); auto.checked = Boolean(config.syncAuto);
  autoLabel.appendChild(auto); autoLabel.appendChild(el("span", { text: "连接后自动同步（作答后及重新进入页面时）" })); form.appendChild(autoLabel);
  const result = el("p", { id: "syncStatus", role: "status", class: "notice", text: syncStatus() });
  form.appendChild(result);
  const actions = el("div", { class: "actions" });
  const connect = el("button", { type: "submit", class: "btn primary", text: "保存并立即同步" });
  actions.appendChild(connect);
  const disconnect = el("button", { type: "button", class: "btn ghost", text: "断开本次连接" });
  disconnect.addEventListener("click", () => {
    setToken(""); saveSettings({ syncAuto: false }); auto.checked = false;
    credential.placeholder = "仅此私有仓库的Contents读写权限";
    result.textContent = "已断开，本机学习记录保留";
  });
  actions.appendChild(disconnect); form.appendChild(actions);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository.value.trim())) { result.textContent = "仓库格式应为 账号/仓库名"; return; }
    const sessionOnly = sessionTokenCheck.checked;
    saveSettings({ syncRepository: repository.value.trim(), syncAuto: auto.checked, syncTokenSessionOnly: sessionOnly });
    if (credential.value.trim()) setToken(credential.value, sessionOnly);
    else if (getToken()) setToken(getToken(), sessionOnly);
    credential.value = "";
    credential.placeholder = getToken() ? "已保存令牌，留空保留" : "仅此私有仓库的Contents读写权限";
    connect.disabled = true;
    try { await syncNow(); } catch { /* 具体失败由同步状态区显示 */ }
    finally { connect.disabled = false; }
  });
  container.appendChild(form);

  const aiCard = el("form", { class: "card" });
  aiCard.appendChild(el("h2", { text: "AI 快捷讲解接口（OpenAI 兼容）" }));
  const aiCfg = getAiConfig();
  const aiBase = field(aiCard, "接口地址（Base URL）", aiCfg.baseUrl, { type: "url", placeholder: "例如 https://api.deepseek.com/v1" });
  const aiModel = field(aiCard, "模型名称", aiCfg.model, { placeholder: "例如 deepseek-chat" });
  const aiKeyInput = field(aiCard, "API Key", "", { type: "password", autocomplete: "off",
    placeholder: aiCfg.apiKey ? "已保存 Key，留空保留" : "本地 Ollama 等无鉴权接口可留空" });
  aiCard.appendChild(el("p", { class: "sub", text: "API Key 默认保存在本机浏览器，不进入公开源码、导出备份或 GitHub 同步仓库。接口需支持浏览器跨域（CORS）。" }));
  const aiSessionLabel = el("label", { class: "setting-field" });
  const aiSessionCheck = el("input", { type: "checkbox" }); aiSessionCheck.checked = aiCfg.sessionOnly;
  aiSessionLabel.appendChild(aiSessionCheck); aiSessionLabel.appendChild(el("span", { text: "仅本次会话保存 API Key（关闭标签页后清除）" }));
  aiCard.appendChild(aiSessionLabel);
  const aiStatus = el("p", { id: "aiConfigStatus", role: "status", class: "notice",
    text: aiCfg.baseUrl && aiCfg.model ? `已配置模型：${aiCfg.model}` : "尚未配置 AI 接口" });
  aiCard.appendChild(aiStatus);
  const aiActions = el("div", { class: "actions" });
  aiActions.appendChild(el("button", { type: "submit", class: "btn primary", text: "保存 AI 配置" }));
  const clearAiBtn = el("button", { type: "button", class: "btn ghost", text: "清除 Key" });
  clearAiBtn.addEventListener("click", () => {
    setAiKey("");
    aiKeyInput.value = "";
    aiKeyInput.placeholder = "本地 Ollama 等无鉴权接口可留空";
    aiStatus.textContent = "已清除本地保存的 API Key";
  });
  aiActions.appendChild(clearAiBtn);
  aiCard.appendChild(aiActions);
  aiCard.addEventListener("submit", event => {
    event.preventDefault();
    const baseUrl = aiBase.value.trim();
    const model = aiModel.value.trim();
    const sessionOnly = aiSessionCheck.checked;
    saveSettings({ aiBaseUrl: baseUrl, aiModel: model, aiKeySessionOnly: sessionOnly });
    if (aiKeyInput.value.trim()) setAiKey(aiKeyInput.value, sessionOnly);
    else if (getAiKey()) setAiKey(getAiKey(), sessionOnly);
    aiKeyInput.value = "";
    aiKeyInput.placeholder = getAiKey() ? "已保存 Key，留空保留" : "本地 Ollama 等无鉴权接口可留空";
    aiStatus.textContent = baseUrl && model ? `已保存配置：${model}` : "已保存（请补充接口地址与模型名）";
    showToast("AI 配置已保存");
  });
  container.appendChild(aiCard);
}

function filterChip(href, text, active, count) {
  const a = el("a", { class: "btn small ghost", href, text: count === undefined ? text : `${text}（${count}）` });
  if (active) a.classList.add("is-active");
  return a;
}

/* ------------------------------------------------------------------ */
/* 原题库入口                                                          */
/* ------------------------------------------------------------------ */
function renderSource() {
  const container = main();
  container.innerHTML = "";
  const card = el("div", { class: "card" });
  card.appendChild(el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 原题库' }));
  card.appendChild(el("h1", { text: "原题库（完整阅读）" }));
  card.appendChild(el("p", {
    class: "sub",
    text: "原题库页面公式已本地化，作答记录与练习室互不干扰；部分原图边缘存在裁切，有争议时以练习室解析为准。",
  }));
  const ul = el("ul", { class: "qlist" });
  const chapters = [
    ["第1章 计算机系统概述", "ch1/quiz.html"],
    ["第2章 进程与线程", "ch2/quiz.html"],
    ["第3章 内存管理", "ch3/quiz.html"],
    ["第4章 文件管理", "ch4/quiz.html"],
    ["第5章 输入/输出管理", "ch5/quiz.html"],
  ];
  chapters.forEach(([title, path]) => {
    const li = el("li");
    const a = el("a", { class: "qitem", href: `vendor/kaoyan-408-os/${path}`, target: "_blank", rel: "noopener" });
    a.appendChild(el("span", { class: "no", text: "" }));
    a.appendChild(el("span", { class: "txt", text: title }));
    a.appendChild(el("span", { class: "meta" }, [el("span", { class: "badge", text: "打开" })]));
    li.appendChild(a);
    ul.appendChild(li);
  });
  card.appendChild(ul);
  container.appendChild(card);
}

/* ------------------------------------------------------------------ */
/* 路由与启动                                                          */
/* ------------------------------------------------------------------ */
async function route() {
  const version = ++state.routeVersion;
  const isCurrent = () => state.routeVersion === version;
  setQuestionProgress();
  if (state.dispose) {
    try { state.dispose(); } catch (error) { /* 清理失败不应阻断页面切换 */ }
    state.dispose = null;
  }
  hideChapterQuestionToc();
  let name, params;
  const container = main();
  try {
    ({ name, params } = parseHash());
    if (name === "home") { renderNav("home"); await renderHome(); }
    else if (name === "chapter") { renderNav(params.chapterId); await renderChapter(params.chapterId); }
    else if (name === "practice") {
      renderNav(params.chapterId);
      const chapter = chapterMeta(params.chapterId);
      if (!chapter || !chapter.counts.total) { await renderChapter(params.chapterId); return; }
      container.innerHTML = "";
      const dispose = await renderPlayer(container, params, isCurrent);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "question") {
      renderNav(null);
      const dispose = await renderQuestion(params.id, isCurrent, params);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "review") { renderNav("review"); await renderReview(params); }
    else if (name === "favorites") { renderNav("favorites"); renderFavorites(params); }
    else if (name === "exam") {
      renderNav("exam");
      const dispose = await renderExam(container, { meta: state.meta, index: state.index }, isCurrent);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "stats") { renderNav("stats"); renderStats(container, { meta: state.meta, index: state.index }); }
    else if (name === "settings") { renderNav("settings"); renderSettings(); }
    else if (name === "search") { renderNav(null); await renderSearch(container, params, isCurrent); }
    else if (name === "source") { renderNav(null); renderSource(); }
    else {
      renderNav(null);
      container.innerHTML = "";
      container.appendChild(el("div", { class: "card" }, [
        el("h1", { text: "页面不存在" }),
        el("a", { class: "btn", href: "#/", text: "返回首页" }),
      ]));
    }
  } catch (error) {
    if (!isCurrent()) return;
    setQuestionProgress();
    container.innerHTML = "";
    container.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "加载失败" }),
      el("div", { class: "notice bad", text: error.message }),
      el("p", { class: "sub", text: "如果直接双击打开了 index.html，请改用 scripts/start.ps1 通过本地 HTTP 服务访问。" }),
    ]));
  }
  if (!isCurrent()) return;
  document.body.classList.remove("nav-open");
  const toggle = document.getElementById("navToggle");
  if (toggle) toggle.setAttribute("aria-expanded", "false");
  // 顶栏搜索框回填当前关键词：从搜索结果点进题目再返回时，输入框不该是空的
  const searchInput = document.getElementById("searchInput");
  if (searchInput) searchInput.value = name === "search" ? (params.q || "") : "";
  // 换页后把焦点还给主内容区，读屏与键盘用户不用再从头 Tab
  if (name !== "practice") container.focus({ preventScroll: true });
}

function showStorageWarning(message) {
  const box = document.getElementById("storageWarning");
  box.hidden = false;
  box.textContent = `学习记录无法保存：${message} 当前作答只保留在本页内存中，刷新后会丢失。`;
}

async function boot() {
  try {
    state.meta = await getMeta();
    state.index = await getIndex();
    state.topics = await getTopics();
  } catch (error) {
    main().innerHTML = "";
    main().appendChild(el("div", { class: "card" }, [
      el("h1", { text: "无法加载数据" }),
      el("div", { class: "notice bad", text: error.message }),
      el("p", { class: "sub", text: "请先运行 python scripts/build.py 生成 dist/，再用 scripts/start.ps1 启动本地服务。" }),
    ]));
    return;
  }

  loadSettings();
  storage.init(state.meta.datasetVersion, showStorageWarning, state.index.questions);
  initSync(state.index.questions, text => {
    const target = document.getElementById("syncStatus");
    if (target) target.textContent = text;
  });
  // 调试钩子：浏览器验收与排障时可以直接看内存里的真实状态（不影响功能）
  window.__osExercises = { storage, meta: state.meta };
  if (!storage.isPersistent()) {
    showStorageWarning(storage.storageFailure());
  }
  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault(); main().focus(); main().scrollIntoView({ block: "start" });
  });

  document.getElementById("navToggle").addEventListener("click", () => {
    const open = document.body.classList.toggle("nav-open");
    document.getElementById("navToggle").setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (document.body.classList.contains("toc-open")) {
      document.body.classList.remove("toc-open");
      document.getElementById("tocToggle").setAttribute("aria-expanded", "false");
      document.getElementById("tocToggle").focus();
      return;
    }
    if (document.body.classList.contains("nav-open")) {
      document.body.classList.remove("nav-open");
      const toggle = document.getElementById("navToggle");
      toggle.setAttribute("aria-expanded", "false");
      toggle.focus();
    }
  });

  const tocToggle = document.getElementById("tocToggle");
  tocToggle.addEventListener("click", () => {
    document.body.classList.remove("nav-open");
    document.getElementById("navToggle").setAttribute("aria-expanded", "false");
    const open = document.body.classList.toggle("toc-open");
    tocToggle.setAttribute("aria-expanded", String(open));
  });

  // 移动端点遮罩关闭目录
  document.addEventListener("click", (event) => {
    if (document.body.classList.contains("toc-open")) {
      const toc = document.getElementById("questionToc");
      const toggle = document.getElementById("tocToggle");
      if (!toc.contains(event.target) && !toggle.contains(event.target)) {
        document.body.classList.remove("toc-open");
        toggle.setAttribute("aria-expanded", "false");
      }
    }
    if (!document.body.classList.contains("nav-open")) return;
    const sidebar = document.getElementById("sidebar");
    const toggle = document.getElementById("navToggle");
    if (sidebar.contains(event.target) || toggle.contains(event.target)) return;
    document.body.classList.remove("nav-open");
    toggle.setAttribute("aria-expanded", "false");
  });

  // 侧栏内点击链接后自动收起
  document.getElementById("sidebar").addEventListener("click", (event) => {
    if (event.target.closest("a")) {
      document.body.classList.remove("nav-open");
      document.getElementById("navToggle").setAttribute("aria-expanded", "false");
    }
  });

  document.getElementById("questionToc").addEventListener("click", (event) => {
    if (!event.target.closest("a")) return;
    document.body.classList.remove("toc-open");
    tocToggle.setAttribute("aria-expanded", "false");
  });

  const form = document.getElementById("searchForm");
  const input = document.getElementById("searchInput");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const query = input.value.trim();
    if (query) navigate(`#/search?q=${encodeURIComponent(query)}`);
  });

  window.addEventListener("hashchange", route);
  window.addEventListener("os-exercises:synced", () => {
    const current = parseHash().name;
    if (["home","chapter","favorites","review","stats"].includes(current)) route();
  });
  initTheme();
  initShortcuts();
  await route();
  resumeSync();
}

boot();
