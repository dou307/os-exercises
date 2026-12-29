/**
 * 应用入口：加载元数据、初始化存储、检测本机 Obsidian 笔记服务、渲染导航与全部视图。
 *
 * 视图：学习工作台首页 / Obsidian 笔记库 / 章节题单 / 逐题练习 / 专项连续队列 / 单题 /
 * 错题回顾 / 我的收藏与知识点本 / 模拟考试 / 学习统计 / 搜索 / 原题库 / 设置与同步。
 */

import * as storage from "./storage.js";
import {
  getMeta,
  getIndex,
  getTopics,
  getChapterQuestions,
  getZjuExams,
  getZjuIndexEntries,
  getZjuSetQuestions,
  getZjuQuestion,
  isZjuQuestionId,
} from "./questions.js";
import {
  bindQuestionKeys,
  buildCard,
  buildPager,
  buildPracticeToggles,
  renderPlayer,
  renderQueuePlayer,
  setQuestionProgress,
  setSelectionPopoverQuestion,
  showToast,
} from "./practice.js";
import {
  parseHash,
  navigate,
  buildHash,
  questionHash,
  zjuHash,
  zjuPracticeHash,
  notesHash,
  topicHash,
  queueHash,
  examHash,
} from "./router.js";
import { matchesListFilters, questionGroup, questionNumber, questionNumbers } from "./numbering.js";
import { renderSearch, searchVisibleQuestions } from "./search.js";
import { completedChapters, toggleChapterCompleted, withEffectiveTier, SCOPE_TEXT, defaultPracticeScope } from "./tiers.js";
import {
  loadSettings,
  getSettings,
  getPrefs,
  saveSettings,
  setToken,
  getToken,
  noteLink,
  getDetectedNotesConfig,
} from "./settings.js";
import { initSync, syncNow, syncStatus, resumeSync } from "./sync.js";
import { hideChapterQuestionToc, showChapterQuestionToc } from "./question-toc.js";
import { renderExam } from "./exam.js";
import { renderStats } from "./stats.js";
import { initTheme, cycleTheme } from "./theme.js";
import { initShortcuts, openShortcutsHelp } from "./shortcuts.js";
import { checkNotesHealth } from "./notes-client.js";
import { renderNotesPage } from "./notes-view.js";
import { initCommandPalette } from "./command-palette.js";
import { headingSlug } from "./markdown.js";
import {
  buildHomeSprintBanner,
  buildChapterLearnCard,
  computeSprintSummary,
  getSprintCountdown,
  getChapterGuide,
  getDueReviewItems,
  getBeginnerChapterQueue,
  renderPlanPage,
} from "./study-plan.js";

const TIER1_CORE_CHAPTERS = new Set(["3", "4", "5", "6", "7", "8", "9", "10"]);
const TIER1_CHAPTER_ORDER = ["3", "4", "5", "6", "7", "8", "9", "10"];
const TIER2_CHAPTER_ORDER = ["1", "2", "2.1", "11", "12", "13", "14", "15"];

function isCoreChapter(chapterId) {
  return TIER1_CORE_CHAPTERS.has(String(chapterId));
}

const state = {
  meta: null,
  index: null,
  topics: null,
  zju: { sets: [], questions: [] },
  zjuEntries: [],
  chapterCache: new Map(),
  byId: null,
  dispose: null,
  routeVersion: 0,
  palette: null,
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
  return state.meta.chapters.find((c) => String(c.id) === String(id));
}

function chapterLabel(chapter) {
  const prefix = chapter.kind === "supplement" ? "补充" : `第 ${chapter.id} 章`;
  return `${prefix} · ${chapter.titleZh}`;
}

function shortLabel(chapter) {
  if (!chapter) return "章节";
  return chapter.kind === "supplement" ? `补充 · ${chapter.titleZh}` : `第 ${chapter.id} 章`;
}

function indexEntry(id) {
  if (!state.byId) {
    state.byId = new Map(state.index.questions.map((q) => [q.id, q]));
  }
  return state.byId.get(id) || null;
}

function zjuSetMeta(setId) {
  return (state.zju?.sets || []).find((s) => s.id === setId) || null;
}

function entryNumberLabel(entry, numbers) {
  if (!entry) return "";
  const num = numbers.get(entry.id);
  return num ? `第${num}题` : (entry.label || "真题");
}

function chapterTitleOf(chapterId) {
  const chapter = chapterMeta(String(chapterId));
  return chapter ? shortLabel(chapter) : `第 ${chapterId} 章`;
}

function indexAsQuestion(entry) {
  return {
    id: entry.id,
    primaryChapterId: entry.ch,
    readinessTier: entry.tier,
    reviewStatus: entry.review,
    scoring: entry.scoring,
    type: entry.type,
    bank: entry.bank || (isZjuQuestionId(entry.id) ? "zju" : "408"),
    setId: entry.setId || "",
    setTitle: entry.setTitle || "",
    stemText: entry.stem,
    topicIds: entry.topics || [],
    source: { originalLabel: entry.label, bank: entry.bank || "408", setTitle: entry.setTitle || "" },
  };
}

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function todayAnsweredCount() {
  const today = localDateKey();
  const daily = storage.getDailyActivity();
  let count = daily[today] || 0;
  if (!count) {
    storage.answeredIds().forEach((id) => {
      const rec = storage.getAnswer(id);
      if (rec && rec.lastAt && localDateKey(new Date(rec.lastAt)) === today) count += 1;
    });
  }
  return count;
}

function currentStreakDays() {
  const daily = storage.getDailyActivity();
  const active = new Set(Object.entries(daily).filter(([, c]) => c > 0).map(([k]) => k));
  storage.answeredIds().forEach((id) => {
    const rec = storage.getAnswer(id);
    if (!rec) return;
    if (rec.firstAt) active.add(localDateKey(new Date(rec.firstAt)));
    if (rec.lastAt) active.add(localDateKey(new Date(rec.lastAt)));
  });
  const now = new Date();
  let offset = active.has(localDateKey(now)) ? 0 : 1;
  let streak = 0;
  while (streak < 3650) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    if (active.has(localDateKey(d))) {
      streak += 1;
      offset += 1;
    } else break;
  }
  return streak;
}

async function loadChapter(id) {
  if (state.chapterCache.has(id)) return state.chapterCache.get(id);
  const list = await getChapterQuestions(id);
  state.chapterCache.set(id, list);
  return list;
}

function detailStatsForEntries(items) {
  let answered = 0;
  let correct = 0;
  let wrong = 0;
  let selfReview = 0;
  items.forEach((entry) => {
    const rec = storage.getAnswer(entry.id);
    if (!rec || !(rec.attempts > 0)) return;
    answered += 1;
    if (rec.correct === true) correct += 1;
    else if (rec.correct === false) wrong += 1;
    else if (rec.selfAssessment === "got") correct += 1;
    else if (rec.selfAssessment === "review") selfReview += 1;
  });
  const total = items.length;
  const scored = correct + wrong;
  const accuracy = scored > 0 ? Math.round((correct / scored) * 100) : null;
  const pct = total ? Math.round((answered / total) * 100) : 0;
  return { total, answered, correct, wrong, needReview: wrong + selfReview, accuracy, pct };
}

function chapterDetailStats(chapterId) {
  const items = state.index.questions.filter((q) => String(q.ch) === String(chapterId));
  return detailStatsForEntries(items);
}

function chapterBankStats(chapterId) {
  const items = state.index.questions.filter((q) => String(q.ch) === String(chapterId));
  const zjuItems = items.filter((q) => (q.bank || (isZjuQuestionId(q.id) ? "zju" : "408")) === "zju");
  const baseItems = items.filter((q) => (q.bank || (isZjuQuestionId(q.id) ? "zju" : "408")) !== "zju");
  return {
    zju: detailStatsForEntries(zjuItems),
    base: detailStatsForEntries(baseItems),
  };
}

function computeDualTierStats() {
  const all = state.index.questions;
  const zjuItems = all.filter((q) => (q.bank || (isZjuQuestionId(q.id) ? "zju" : "408")) === "zju");
  const core408Items = all.filter((q) => (q.bank || (isZjuQuestionId(q.id) ? "zju" : "408")) !== "zju" && isCoreChapter(q.ch));
  const tier1Items = all.filter((q) => (q.bank || (isZjuQuestionId(q.id) ? "zju" : "408")) === "zju" || isCoreChapter(q.ch));
  const tier2Items = all.filter((q) => (q.bank || (isZjuQuestionId(q.id) ? "zju" : "408")) !== "zju" && !isCoreChapter(q.ch));
  return {
    zju: detailStatsForEntries(zjuItems),
    core408: detailStatsForEntries(core408Items),
    tier1: detailStatsForEntries(tier1Items),
    tier2: detailStatsForEntries(tier2Items),
  };
}

/* ------------------------------------------------------------------ */
/* 顶栏状态与布局模式切换                                              */
/* ------------------------------------------------------------------ */
function applyLayoutPrefs() {
  const prefs = getPrefs();
  document.documentElement.dataset.focusMode = prefs.focusMode ? "1" : "";
  document.documentElement.dataset.sidebarCollapsed = prefs.sidebarCollapsed ? "1" : "";
  const focusBtn = document.getElementById("focusToggle");
  if (focusBtn) {
    focusBtn.setAttribute("aria-pressed", String(prefs.focusMode));
    focusBtn.classList.toggle("is-active", prefs.focusMode);
  }
  const sideBtn = document.getElementById("sidebarCollapseBtn");
  if (sideBtn) {
    sideBtn.classList.toggle("is-active", prefs.sidebarCollapsed);
  }
}

function toggleFocusMode() {
  const next = !getPrefs().focusMode;
  saveSettings({ focusMode: next });
  applyLayoutPrefs();
  showToast(next ? "已进入专注模式（按 z 退出）" : "已退出专注模式");
}

function toggleSidebarCollapsed() {
  const next = !getPrefs().sidebarCollapsed;
  saveSettings({ sidebarCollapsed: next });
  applyLayoutPrefs();
}

function paintNotesStatusIndicator() {
  const info = getDetectedNotesConfig();
  const pill = document.getElementById("notesStatusBtn");
  if (!pill) return;
  pill.classList.toggle("is-online", info.available);
  const textEl = pill.querySelector(".pill-text");
  if (textEl) textEl.textContent = info.available ? "Obsidian 已连" : "笔记库";
  pill.title = info.available
    ? `已直连本地 Obsidian 笔记库（${info.vault || "本地目录"} · ${info.fileCount} 篇），点击浏览`
    : "打开笔记库（启动本机服务可内嵌阅读本地 Obsidian 笔记）";
}

/* ------------------------------------------------------------------ */
/* 导航                                                                */
/* ------------------------------------------------------------------ */
function renderNav(activeChapterId) {
  const nav = document.getElementById("chapterNav");
  if (!nav || !state.meta || !state.index) return;
  nav.innerHTML = "";

  const wrongCount = storage.reviewEntries().length;
  const favCount = storage.favoriteIds().length;
  const notesOnline = getDetectedNotesConfig().available;
  const completed = completedChapters(state.meta);

  const sprintCd = getSprintCountdown();
  const mainGroup = el("div", { class: "nav-group" });
  mainGroup.appendChild(el("div", { class: "nav-label", text: "学习工作台" }));
  mainGroup.appendChild(navLink("#/", "概览工作台", null, activeChapterId === "home", { icon: "⌂" }));
  mainGroup.appendChild(navLink("#/plan", "24 天冲刺计划", sprintCd.navBadge, activeChapterId === "plan", {
    icon: "🎯",
    badgeClass: "is-plan-pill",
  }));
  mainGroup.appendChild(navLink("machine-exam/", "上机考训练营", "6 关", false, {
    icon: "💻",
    badgeClass: "is-plan-pill",
  }));
  if (state.zjuEntries.length > 0) {
    const zjuSt = storage.chapterStats(state.zjuEntries.map((q) => q.id));
    const zjuBadge = zjuSt.answered > 0 ? `${zjuSt.answered}/${zjuSt.total}` : String(zjuSt.total);
    mainGroup.appendChild(navLink("#/zju", "浙大真题", zjuBadge, activeChapterId === "zju", {
      icon: "🎓",
      badgeClass: "is-zju-pill",
    }));
  }
  mainGroup.appendChild(navLink("#/notes", "Obsidian 笔记", notesOnline ? "在线" : null, activeChapterId === "notes", {
    icon: "📓",
    badgeClass: notesOnline ? "is-notes-online" : "",
  }));
  mainGroup.appendChild(navLink("#/review", "错题回顾", wrongCount ? String(wrongCount) : null, activeChapterId === "review", {
    icon: "⚑",
    badgeClass: wrongCount ? "is-warn-pill" : "",
  }));
  mainGroup.appendChild(navLink("#/favorites", "我的收藏", favCount ? String(favCount) : null, activeChapterId === "favorites", { icon: "★" }));
  mainGroup.appendChild(navLink("#/exam", "模拟考试", null, activeChapterId === "exam", { icon: "⏱" }));
  mainGroup.appendChild(navLink("#/stats", "学习统计", null, activeChapterId === "stats", { icon: "◔" }));
  nav.appendChild(mainGroup);

  const chaptersById = new Map(state.meta.chapters.map((c) => [String(c.id), c]));
  const groups = [
    {
      label: "第一梯队 · 核心章",
      cls: "is-tier1",
      items: TIER1_CHAPTER_ORDER.map((id) => chaptersById.get(id)).filter(Boolean),
    },
    {
      label: "第二梯队 · 拓展章",
      cls: "is-tier2",
      items: TIER2_CHAPTER_ORDER.map((id) => chaptersById.get(id)).filter(Boolean),
    },
  ];
  groups.forEach((group) => {
    const box = el("div", { class: `nav-group ${group.cls}` });
    box.appendChild(el("div", { class: "nav-label", text: group.label }));
    group.items.forEach((chapter) => {
      const st = chapterDetailStats(chapter.id);
      const isDone = completed.has(String(chapter.id));
      const a = el("a", {
        class: `nav-item nav-chapter-item${!st.total ? " is-empty" : ""}${isDone ? " is-done" : ""}`,
        href: `#/ch/${encodeURIComponent(chapter.id)}`,
      });
      if (String(activeChapterId) === String(chapter.id)) a.setAttribute("aria-current", "page");
      a.appendChild(el("span", { class: "no", text: chapter.id }));
      const mid = el("span", { class: "nav-ch-mid" });
      mid.appendChild(el("span", { class: "label", text: chapter.titleZh }));
      if (st.total > 0) {
        const pct = Math.round((st.answered / st.total) * 100);
        const bar = el("span", { class: "nav-mini-bar", "aria-hidden": "true" }, [
          el("i", { style: `width:${pct}%` }),
        ]);
        mid.appendChild(bar);
      }
      a.appendChild(mid);
      const countText = st.total ? (st.answered > 0 ? `${st.answered}/${st.total}` : String(st.total)) : "";
      if (countText) a.appendChild(el("span", { class: "count", text: countText }));
      box.appendChild(a);
    });
    nav.appendChild(box);
  });

  const tools = el("div", { class: "nav-group" });
  tools.appendChild(el("div", { class: "nav-label", text: "工具与同步" }));
  tools.appendChild(navLink("#/source", "原题库阅读", null, activeChapterId === "source", { icon: "▤" }));
  tools.appendChild(navLink("#/settings", "设置与同步", null, activeChapterId === "settings", { icon: "⚙" }));
  nav.appendChild(tools);
}

function navLink(href, text, count, active, { icon = "", badgeClass = "" } = {}) {
  const a = el("a", { class: "nav-item", href });
  if (active) a.setAttribute("aria-current", "page");
  a.appendChild(el("span", { class: "no nav-icon", text: icon, "aria-hidden": "true" }));
  a.appendChild(el("span", { class: "label", text }));
  if (count !== null && count !== undefined && count !== "0") {
    a.appendChild(el("span", { class: `count${badgeClass ? ` ${badgeClass}` : ""}`, text: count }));
  }
  return a;
}

/* ------------------------------------------------------------------ */
/* 首页：学习驾驶舱 + 6 大模块 16 章可视化网格                          */
/* ------------------------------------------------------------------ */
async function renderHome() {
  const meta = state.meta;
  const stats = storage.stats();
  const completed = completedChapters(meta);
  const prefs = getPrefs();
  const todayCount = todayAnsweredCount();
  const streak = currentStreakDays();
  const wrongEntries = storage.reviewEntries();
  const favCount = storage.favoriteIds().length;
  const scored = stats.correct + stats.wrong;
  const accuracy = scored > 0 ? `${Math.round((stats.correct / scored) * 100)}%` : "—";
  const totalQuestions = meta.counts.total;
  const baseTotal = meta.counts.baseTotal || totalQuestions;
  const zjuTotal = meta.counts.zjuTotal || 0;
  const overallPct = totalQuestions ? Math.round((stats.answered / totalQuestions) * 100) : 0;

  const dualTier = computeDualTierStats();

  const container = main();
  container.innerHTML = "";

  // 1. 学习驾驶舱 Hero（精简无冗余介绍与重复侧栏入口）
  const sprint = computeSprintSummary(meta, state.index);
  const hero = el("section", { class: "card home-hero" });
  const heroMain = el("div", { class: "home-hero-main" });

  const examTag = sprint.rawDaysToExam < 0
    ? "考试已结束"
    : (sprint.rawDaysToExam === 0 ? "今日考试" : `距考 ${sprint.daysToExam} 天`);
  heroMain.appendChild(el("div", { class: "home-eyebrow" }, [
    el("span", {
      class: "badge core",
      text: zjuTotal ? `全库 ${totalQuestions} 题（408 ${baseTotal} 逐题复核 + 浙大 ${zjuTotal}）` : `全库 ${totalQuestions} 题逐题复核`,
    }),
    el("span", { class: "badge is-obsidian", text: examTag }),
    ...(sprint.rawDaysToFinish >= 0
      ? [el("span", { class: "badge", text: `目标学完剩 ${sprint.daysToFinish} 天` })]
      : []),
  ]));

  heroMain.appendChild(el("h1", { text: "OS 练习室" }));

  const ui = storage.getUI();
  const last = ui.lastQuestionId;
  const lastEntry = last ? indexEntry(last) : null;
  const numbersMap = questionNumbers(state.index.questions, completed);

  const primaryActions = el("div", { class: "actions home-actions" });
  primaryActions.appendChild(el("a", {
    class: "btn primary",
    href: sprint.oneClickHref,
    text: sprint.oneClickText,
  }));
  if (lastEntry) {
    primaryActions.appendChild(el("a", {
      class: "btn",
      href: `#/q/${encodeURIComponent(lastEntry.id)}`,
      text: `继续上次（${chapterTitleOf(lastEntry.ch)} · ${entryNumberLabel(lastEntry, numbersMap)}）`,
    }));
  }
  if (wrongEntries.length > 0 && sprint.due.all.length === 0) {
    primaryActions.appendChild(el("a", {
      class: "btn bad-soft-btn",
      href: queueHash({ mode: "wrong", fresh: "1" }),
      text: `⚑ 错题攻坚（${wrongEntries.length}）`,
    }));
  }
  primaryActions.appendChild(el("a", {
    class: "btn ghost",
    href: "#/plan",
    text: "冲刺路线图 →",
  }));
  heroMain.appendChild(primaryActions);

  // 右侧：今日目标进度环 + 4 项精炼数据
  const inNewCoverageMode = sprint.startOfDayCoreRemaining > 0;
  const ringGoal = sprint.effectiveDailyGoal;
  const ringValue = inNewCoverageMode ? sprint.todayNewCount : todayCount;
  const ringDone = inNewCoverageMode
    ? (sprint.coreRemaining === 0 || sprint.todayNewCount >= ringGoal)
    : todayCount >= ringGoal;
  const ringTitle = inNewCoverageMode ? "今日新增覆盖目标" : "今日保温刷题目标";
  const goalPct = ringDone ? 100 : Math.min(100, Math.round((ringValue / Math.max(1, ringGoal)) * 100));
  const r = 36;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - goalPct / 100);

  const heroSide = el("div", { class: "home-hero-side" });
  const ringCard = el("div", { class: "goal-ring-card" });
  ringCard.innerHTML = `
    <div class="goal-ring-svg-wrap">
      <svg class="goal-ring-svg" viewBox="0 0 88 88" width="88" height="88" aria-hidden="true">
        <circle class="goal-ring-track" cx="44" cy="44" r="${r}" />
        <circle class="goal-ring-fill" cx="44" cy="44" r="${r}" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}" />
      </svg>
      <div class="goal-ring-center">
        <b>${ringValue}</b>
        <span>/ ${ringGoal}</span>
      </div>
    </div>
    <div class="goal-ring-meta">
      <div class="goal-ring-title">${ringTitle}</div>
      <div class="goal-ring-sub">${ringDone ? "🎉 今日目标已达成！" : `还差 ${Math.max(0, ringGoal - ringValue)} 题达成${inNewCoverageMode && todayCount > ringValue ? `（今日总作答 ${todayCount} 次）` : ""}`}</div>
      <div class="goal-ring-tags">
        <span class="badge ok">连续 ${streak} 天</span>
        <span class="badge">正确率 ${accuracy}</span>
      </div>
    </div>
  `;
  heroSide.appendChild(ringCard);

  const miniStats = el("div", { class: "home-mini-stats" }, [
    miniStatBox(`${dualTier.tier1.answered}/${dualTier.tier1.total}`, `第一梯队主线 (${dualTier.tier1.pct}%)`, "accent"),
    miniStatBox(String(stats.correct), "累计答对", "ok"),
    miniStatBox(String(wrongEntries.length), "待攻坚错题", wrongEntries.length ? "bad" : ""),
    miniStatBox(String(favCount), "收藏与笔记"),
  ]);
  heroSide.appendChild(miniStats);

  hero.append(heroMain, heroSide);
  container.appendChild(hero);

  // 1.5 今日冲刺 3 件事（零基础 24 天通关入口，复用同一份 sprint 统计避免重复计算与口径偏差）
  container.appendChild(buildHomeSprintBanner(meta, state.index, { sprint }));

  // 2. 结构化双梯队主分区（第一梯队·必刷主线 vs 第二梯队·拓展加练池）
  const chaptersById = new Map(meta.chapters.map((c) => [String(c.id), c]));
  const renderChapterCard = (chapter, tier) => {
    const st = chapterDetailStats(chapter.id);
    const bankSt = chapterBankStats(chapter.id);
    const isDone = completed.has(String(chapter.id));
    const confirmed = (meta.studyDefaults.confirmedCompletedChapters || []).map(String).includes(String(chapter.id));
    const okPct = st.total ? (st.correct / st.total) * 100 : 0;
    const badPct = st.total ? (st.needReview / st.total) * 100 : 0;
    const otherPct = st.total ? Math.max(0, ((st.answered - st.correct - st.needReview) / st.total) * 100) : 0;

    const card = el("article", {
      class: `card chapter-card is-tier-${tier}${!st.total ? " is-empty" : ""}${isDone ? " is-completed" : ""}`,
      "data-chapter": String(chapter.id),
      "data-tier": String(tier),
    });

    const top = el("div", { class: "chapter-card-top" });
    const guide = getChapterGuide(chapter.id);
    const topLeft = el("div", { class: "chapter-card-pills" }, [
      el("span", { class: "chapter-no-pill", text: chapter.kind === "supplement" ? "补充 2.1" : `Ch ${chapter.id}` }),
      ...(tier === 1 && guide.weight >= 4
        ? [el("span", { class: `chapter-weight-tag${guide.weight >= 5 ? " is-hot" : ""}`, text: guide.weight >= 5 ? "必考大头" : "核心必刷" })]
        : []),
      ...(tier === 2 && bankSt.base.total > 0
        ? [el("span", { class: "chapter-tier2-pill", text: `408 拓展 ${bankSt.base.total}` })]
        : []),
    ]);
    top.appendChild(topLeft);

    const statusBtn = el("button", {
      type: "button",
      class: `chapter-done-btn${isDone ? " is-done" : ""}`,
      text: isDone ? "✓ 已学完" : "标记已学",
      disabled: confirmed,
      title: confirmed ? "第一章已确认学完" : (isDone ? "点击取消本机已学标记" : "点击标记本章已学完"),
    });
    if (!confirmed) {
      statusBtn.addEventListener("click", () => {
        toggleChapterCompleted(state.meta, chapter.id);
        renderNav("home");
        renderHome();
      });
    }
    top.appendChild(statusBtn);
    card.appendChild(top);

    const titleLink = el("a", { class: "chapter-card-title-link", href: `#/ch/${encodeURIComponent(chapter.id)}` }, [
      el("h3", { class: "chapter-card-zh", text: chapter.titleZh }),
      el("p", { class: "chapter-card-en", text: chapter.title }),
    ]);
    card.appendChild(titleLink);

    const progWrap = el("div", { class: "chapter-card-prog" });
    const bar = el("div", { class: "dual-bar", "aria-label": `已作答 ${st.answered} / ${st.total}` }, [
      el("i", { class: "bar-ok", style: `width:${okPct.toFixed(1)}%` }),
      el("i", { class: "bar-bad", style: `width:${badPct.toFixed(1)}%` }),
      el("i", { class: "bar-other", style: `width:${otherPct.toFixed(1)}%` }),
    ]);
    const zjuInCh = bankSt.zju.total;
    const progText = st.total
      ? (tier === 2
        ? (bankSt.base.total > 0
          ? `408 ${bankSt.base.answered}/${bankSt.base.total}${zjuInCh ? ` · 含浙大 ${zjuInCh}（主线）` : ""}`
          : `仅浙大 ${zjuInCh}（含浙大 ${zjuInCh} · 计入主线）`)
        : `${st.answered} / ${st.total} 题${zjuInCh ? `（含浙大 ${zjuInCh}）` : ""}`)
      : "仅笔记 · 暂无题";
    const progMeta = el("div", { class: "chapter-card-meta" }, [
      el("span", { text: progText }),
      el("span", {
        class: st.accuracy !== null ? (st.accuracy >= 80 ? "is-ok" : (st.accuracy < 60 ? "is-bad" : "")) : "",
        text: st.accuracy !== null ? `正确率 ${st.accuracy}%` : (st.needReview ? `错题 ${st.needReview}` : ""),
      }),
    ]);
    progWrap.append(bar, progMeta);
    card.appendChild(progWrap);

    const foot = el("div", { class: "chapter-card-actions" });
    if (st.total > 0) {
      if (tier === 1) {
        const scope = defaultPracticeScope(chapter, completed);
        foot.appendChild(el("a", {
          class: "btn small primary",
          href: `#/practice/${encodeURIComponent(chapter.id)}?scope=${encodeURIComponent(scope)}&i=0`,
          text: st.answered > 0 ? "继续刷题" : "开始刷题",
        }));
      } else if (zjuInCh > 0) {
        foot.appendChild(el("a", {
          class: "btn small zju-soft-btn",
          href: queueHash({ mode: "chapter", ch: chapter.id, bank: "zju", title: `${shortLabel(chapter)} · 浙大真题` }),
          text: `刷浙大 (${zjuInCh})`,
        }));
      }
      foot.appendChild(el("a", {
        class: "btn small",
        href: `#/ch/${encodeURIComponent(chapter.id)}`,
        text: "题单",
      }));
    }
    if (chapter.file) {
      foot.appendChild(el("a", {
        class: "btn small ghost obsidian-ghost",
        href: notesHash(chapter.id),
        text: "📓 笔记",
      }));
    }
    if (st.needReview > 0) {
      foot.appendChild(el("a", {
        class: "badge bad chapter-wrong-link",
        href: queueHash({ mode: "wrong", ch: chapter.id }),
        text: `错 ${st.needReview}`,
        title: "直接连续重刷本章错题",
      }));
    }
    card.appendChild(foot);
    return card;
  };

  // ---- 第一梯队 · 必刷主线（独立主容器 + 独立总覆盖进度条）----
  const tier1Sec = el("section", { class: "tier-section tier-primary", "data-tier-section": "1", "aria-label": "第一梯队 必刷主线" });
  const t1OkPct = dualTier.tier1.total ? (dualTier.tier1.correct / dualTier.tier1.total) * 100 : 0;
  const t1BadPct = dualTier.tier1.total ? (dualTier.tier1.needReview / dualTier.tier1.total) * 100 : 0;
  const t1OtherPct = dualTier.tier1.total
    ? Math.max(0, ((dualTier.tier1.answered - dualTier.tier1.correct - dualTier.tier1.needReview) / dualTier.tier1.total) * 100)
    : 0;
  tier1Sec.appendChild(el("div", { class: "tier-header" }, [
    el("div", { class: "tier-header-top" }, [
      el("div", { class: "tier-title-wrap" }, [
        el("span", { class: "tier-kicker is-t1", text: "第一梯队 · 必刷主线" }),
        el("h2", { class: "tier-heading", text: `期末主战区（${dualTier.tier1.total} 题）` }),
      ]),
      el("span", {
        class: "tier-progress-text",
        text: `已覆盖 ${dualTier.tier1.answered} / ${dualTier.tier1.total} 题（${dualTier.tier1.pct}%）· 浙大 ${dualTier.zju.total} + 核心章 408 ${dualTier.core408.total}`,
      }),
    ]),
    el("div", { class: "dual-bar is-tall", "aria-label": `第一梯队进度 ${dualTier.tier1.answered} / ${dualTier.tier1.total}` }, [
      el("i", { class: "bar-ok", style: `width:${t1OkPct.toFixed(1)}%` }),
      el("i", { class: "bar-bad", style: `width:${t1BadPct.toFixed(1)}%` }),
      el("i", { class: "bar-other", style: `width:${t1OtherPct.toFixed(1)}%` }),
    ]),
  ]));

  // 第一梯队子区 ①：浙大 6 套真题与薄弱强化（282 题）
  if (state.zju?.sets?.length) {
    const zjuBlock = el("div", { class: "tier-subblock is-zju-block" });
    zjuBlock.appendChild(el("div", { class: "tier-subhead" }, [
      el("div", { class: "tier-subhead-left" }, [
        el("h3", { class: "tier-subtitle", text: `① 浙大 ${state.zju.sets.length} 套真题与薄弱强化` }),
        el("span", { class: "badge is-zju", text: `${dualTier.zju.answered} / ${dualTier.zju.total} 题` }),
      ]),
      el("a", { class: "btn small zju-soft-btn", href: "#/zju", text: "查看全部套卷 →" }),
    ]));
    const zjuGrid = el("div", { class: "home-zju-grid" });
    state.zju.sets.forEach((set) => {
      const setEntries = state.zjuEntries.filter((q) => q.setId === set.id);
      const setSt = detailStatsForEntries(setEntries);
      const sOkPct = setSt.total ? (setSt.correct / setSt.total) * 100 : 0;
      const sBadPct = setSt.total ? (setSt.needReview / setSt.total) * 100 : 0;
      const sOtherPct = setSt.total ? Math.max(0, ((setSt.answered - setSt.correct - setSt.needReview) / setSt.total) * 100) : 0;
      const zCard = el("article", { class: "home-zju-card" }, [
        el("div", { class: "home-zju-top" }, [
          el("span", { class: "badge is-zju", text: set.year || "浙大" }),
          el("span", { class: "home-zju-count", text: `${setSt.answered}/${setSt.total} 题` }),
        ]),
        el("a", { class: "home-zju-title", href: `#/zju/${encodeURIComponent(set.id)}`, text: set.title }),
        el("div", { class: "dual-bar", "aria-label": `${set.title} 已作答 ${setSt.answered} / ${setSt.total}` }, [
          el("i", { class: "bar-ok", style: `width:${sOkPct.toFixed(1)}%` }),
          el("i", { class: "bar-bad", style: `width:${sBadPct.toFixed(1)}%` }),
          el("i", { class: "bar-other", style: `width:${sOtherPct.toFixed(1)}%` }),
        ]),
        el("div", { class: "home-zju-actions" }, [
          el("a", {
            class: "btn small primary",
            href: zjuPracticeHash(set.id),
            text: setSt.answered > 0 ? "继续刷" : "开刷",
          }),
          el("a", {
            class: "btn small ghost",
            href: zjuHash(set.id),
            text: "题单",
          }),
        ]),
      ]);
      zjuGrid.appendChild(zCard);
    });
    zjuBlock.appendChild(zjuGrid);
    tier1Sec.appendChild(zjuBlock);
  }

  // 第一梯队子区 ②：重点章核心必刷（Ch3–10）
  const coreBlock = el("div", { class: "tier-subblock is-core-chapters" });
  coreBlock.appendChild(el("div", { class: "tier-subhead" }, [
    el("div", { class: "tier-subhead-left" }, [
      el("h3", { class: "tier-subtitle", text: "② 重点章核心必刷（Ch3–10 · 进程 / 调度 / 同步 / 死锁 / 内存与虚存）" }),
      el("span", { class: "badge core", text: `408 ${dualTier.core408.answered}/${dualTier.core408.total}` }),
    ]),
  ]));
  const coreGrid = el("div", { class: "chapter-cards-grid" });
  TIER1_CHAPTER_ORDER.map((id) => chaptersById.get(id)).filter(Boolean).forEach((chapter) => {
    coreGrid.appendChild(renderChapterCard(chapter, 1));
  });
  coreBlock.appendChild(coreGrid);
  tier1Sec.appendChild(coreBlock);
  container.appendChild(tier1Sec);

  // ---- 第二梯队 · 拓展加练池（独立次级容器，独立计数不混入主线压力）----
  const tier2Sec = el("section", { class: "tier-section tier-secondary", "data-tier-section": "2", "aria-label": "第二梯队 拓展加练池" });
  const t2OkPct = dualTier.tier2.total ? (dualTier.tier2.correct / dualTier.tier2.total) * 100 : 0;
  const t2BadPct = dualTier.tier2.total ? (dualTier.tier2.needReview / dualTier.tier2.total) * 100 : 0;
  const t2OtherPct = dualTier.tier2.total
    ? Math.max(0, ((dualTier.tier2.answered - dualTier.tier2.correct - dualTier.tier2.needReview) / dualTier.tier2.total) * 100)
    : 0;
  tier2Sec.appendChild(el("div", { class: "tier-header is-t2" }, [
    el("div", { class: "tier-header-top" }, [
      el("div", { class: "tier-title-wrap" }, [
        el("span", { class: "tier-kicker is-t2", text: "第二梯队 · 拓展加练池" }),
        el("h2", { class: "tier-heading is-t2", text: `非重点章 408 选刷（${dualTier.tier2.total} 题）` }),
      ]),
      el("span", {
        class: "tier-progress-text",
        text: `已选刷 ${dualTier.tier2.answered} / ${dualTier.tier2.total} 题（${dualTier.tier2.pct}%）· 独立计数不计入主线压力`,
      }),
    ]),
    el("p", {
      class: "tier-note",
      text: "Ch1–2、2.1、Ch11–15 的 408 常规题按薄弱点按需选刷；这些章节内的浙大真题均已计入第一梯队必刷。",
    }),
    el("div", { class: "dual-bar", "aria-label": `第二梯队选刷进度 ${dualTier.tier2.answered} / ${dualTier.tier2.total}` }, [
      el("i", { class: "bar-ok", style: `width:${t2OkPct.toFixed(1)}%` }),
      el("i", { class: "bar-bad", style: `width:${t2BadPct.toFixed(1)}%` }),
      el("i", { class: "bar-other", style: `width:${t2OtherPct.toFixed(1)}%` }),
    ]),
  ]));
  const extGrid = el("div", { class: "chapter-cards-grid" });
  TIER2_CHAPTER_ORDER.map((id) => chaptersById.get(id)).filter(Boolean).forEach((chapter) => {
    extGrid.appendChild(renderChapterCard(chapter, 2));
  });
  tier2Sec.appendChild(extGrid);
  container.appendChild(tier2Sec);

  // 3. 底部紧凑备份与同步条
  container.appendChild(buildRecordsCard());
}

function miniStatBox(value, label, tone = "") {
  return el("div", { class: `home-mini-stat${tone ? ` is-${tone}` : ""}` }, [
    el("b", { text: value }),
    el("span", { text: label }),
  ]);
}

function buildRecordsCard() {
  const card = el("div", { class: "card records-bar-card" });
  const stats = storage.stats();
  const left = el("div", { class: "records-bar-info" }, [
    el("strong", { text: "备份与同步" }),
    el("span", {
      class: "sub",
      style: "margin:0",
      text: `已记录 ${stats.answered} 题 · ${syncStatus()}`,
    }),
  ]);

  const actions = el("div", { class: "actions", style: "margin-top:0" });
  const exportBtn = el("button", { type: "button", class: "btn small", text: "导出 JSON" });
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

  const importLabel = el("button", { type: "button", class: "btn small ghost", text: "导入 JSON" });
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
  actions.append(
    fileInput,
    exportBtn,
    importLabel,
    el("a", { class: "btn small ghost", href: "#/settings", text: "同步与偏好设置" }),
  );

  card.append(left, actions);
  if (!storage.isPersistent()) {
    card.appendChild(el("div", { class: "notice bad", style: "width:100%", text: "当前浏览器无法持久保存记录；导出仍可用于备份。" }));
  }
  return card;
}

/* ------------------------------------------------------------------ */
/* 章节页：按分层 / 按笔记小节双视图 + 筛选结果一键连刷                */
/* ------------------------------------------------------------------ */
async function renderChapter(chapterId, params = {}) {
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

  const st = chapterDetailStats(chapter.id);
  const head = el("div", { class: "card chapter-hero" });
  head.appendChild(el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 章节' }));

  const titleRow = el("div", { class: "chapter-hero-row" }, [
    el("div", null, [
      el("h1", { text: chapterLabel(chapter) }),
      el("p", {
        class: "sub",
        style: "margin-bottom:0",
        text: `${chapter.title}${chapter.file ? ` · ${chapter.file}` : ""}`,
      }),
    ]),
  ]);

  const confirmed = (state.meta.studyDefaults.confirmedCompletedChapters || []).map(String).includes(String(chapterId));
  if (!confirmed) {
    const isLocalDone = (storage.getUI().completedChapters || []).map(String).includes(String(chapterId));
    const toggle = el("button", {
      type: "button",
      class: `btn small ${isLocalDone ? "ok-soft-btn" : "ghost"}`,
      text: isLocalDone ? "✓ 已标记本章学完（点此取消）" : "标记本章已学完",
    });
    toggle.addEventListener("click", () => {
      toggleChapterCompleted(state.meta, chapterId);
      route();
    });
    titleRow.appendChild(toggle);
  }
  head.appendChild(titleRow);

  if (!chapter.counts.total) {
    head.appendChild(el("div", { class: "notice", style: "margin-top:14px", text: "本章暂无对应题目，可直接阅读对应本地 Obsidian 笔记。" }));
    if (chapter.file) {
      const noteActs = el("div", { class: "actions" }, [
        el("a", { class: "btn primary", href: notesHash(chapter.id), text: "📓 在线阅读本章笔记" }),
      ]);
      const uri = noteLink(chapter.file, state.meta);
      if (uri) noteActs.appendChild(el("a", { class: "btn", href: uri, text: "在 Obsidian 中打开" }));
      head.appendChild(noteActs);
    }
    container.appendChild(head);
    return;
  }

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
  const wrongCount = tagged.filter((q) => storage.getAnswer(q.id)?.correct === false).length;
  const todoCount = tagged.filter((q) => !(storage.getAnswer(q.id)?.attempts > 0)).length;

  // 双色进度条与简报
  const okPct = st.total ? (st.correct / st.total) * 100 : 0;
  const badPct = st.total ? (st.needReview / st.total) * 100 : 0;
  const otherPct = st.total ? Math.max(0, ((st.answered - st.correct - st.needReview) / st.total) * 100) : 0;
  head.appendChild(el("div", { class: "chapter-hero-progress" }, [
    el("div", { class: "dual-bar is-tall" }, [
      el("i", { class: "bar-ok", style: `width:${okPct.toFixed(1)}%` }),
      el("i", { class: "bar-bad", style: `width:${badPct.toFixed(1)}%` }),
      el("i", { class: "bar-other", style: `width:${otherPct.toFixed(1)}%` }),
    ]),
    el("p", {
      class: "sub",
      style: "margin:6px 0 0",
      text: `已作答 ${st.answered} / ${st.total} 道 · 答对 ${st.correct} · 错题 ${wrongCount} · 未做 ${todoCount}${st.accuracy !== null ? ` · 正确率 ${st.accuracy}%` : ""}`,
    }),
  ]));

  const actions = el("div", { class: "actions" });
  const primaryScope = defaultPracticeScope(chapter, completed);
  if (counts.core || counts.bridge || counts.later) {
    actions.appendChild(el("a", {
      class: "btn primary",
      href: `#/practice/${encodeURIComponent(chapterId)}?scope=${encodeURIComponent(primaryScope)}&i=0`,
      text: "开始练习",
    }));
  }
  if (chapter.file) {
    actions.appendChild(el("a", { class: "btn obsidian-btn", href: notesHash(chapter.id), text: "📓 读笔记" }));
  }
  if (wrongCount) {
    actions.appendChild(el("a", { class: "btn bad-soft-btn", href: `#/practice/${encodeURIComponent(chapterId)}?scope=wrong&i=0`, text: `错题（${wrongCount}）` }));
  }
  if (todoCount > 0 && todoCount < st.total) {
    actions.appendChild(el("a", {
      class: "btn",
      href: queueHash({ mode: "chapter", ch: chapterId, status: "todo", title: `${shortLabel(chapter)}未做题` }),
      text: `只刷未做（${todoCount}）`,
    }));
  }
  head.appendChild(actions);

  // 次要范围入口收拢为一行轻量文字链接，避免与上方「开始练习」重复同一范围
  const subLinks = [];
  if (counts.later && primaryScope !== "later") subLinks.push(el("a", { href: `#/practice/${encodeURIComponent(chapterId)}?scope=later&i=0`, text: SCOPE_TEXT.later }));
  if (counts.supplement) subLinks.push(el("a", { href: `#/practice/${encodeURIComponent(chapterId)}?scope=supplement&i=0`, text: `补充题（${counts.supplement}）` }));
  if (counts.disputed) subLinks.push(el("a", { href: `#/practice/${encodeURIComponent(chapterId)}?scope=disputed&i=0`, text: `待核对（${counts.disputed}）` }));
  subLinks.push(el("a", { href: `#/practice/${encodeURIComponent(chapterId)}?scope=all&i=0`, text: `全部（${st.total}）` }));
  if (chapter.file) {
    const uri = noteLink(chapter.file, state.meta);
    if (uri) subLinks.push(el("a", { href: uri, text: "↗ Obsidian" }));
  }
  if (subLinks.length) {
    const subRow = el("div", { class: "chapter-sub-links" });
    subLinks.forEach((node, i) => {
      if (i > 0) subRow.appendChild(document.createTextNode(" · "));
      subRow.appendChild(node);
    });
    head.appendChild(subRow);
  }
  container.appendChild(head);
  const learnCard = buildChapterLearnCard(chapter, state.meta, state.index);
  container.appendChild(learnCard.element);

  // ---- 本章双梯队题池结构化拆分（浙大真题/小测 vs 408 章节题库）----
  const bankSt = chapterBankStats(chapterId);
  const chIsCore = isCoreChapter(chapterId);
  const tierSplit = el("section", { class: "chapter-tier-split", "aria-label": "本章双梯队题池" });
  const poolCards = [];
  let setBankFilter = null;

  const makePoolCard = ({ kind, badgeText, badgeCls, title, st: pSt, primaryText, primaryCls, primaryHref, bankKey }) => {
    const pOk = pSt.total ? (pSt.correct / pSt.total) * 100 : 0;
    const pBad = pSt.total ? (pSt.needReview / pSt.total) * 100 : 0;
    const pOther = pSt.total ? Math.max(0, ((pSt.answered - pSt.correct - pSt.needReview) / pSt.total) * 100) : 0;
    const filterBtn = el("button", { type: "button", class: "btn small ghost", text: "筛选题单" });
    filterBtn.addEventListener("click", () => {
      if (typeof setBankFilter === "function") setBankFilter(bankKey);
      filterCard.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return el("article", { class: `card chapter-pool-card is-${kind}`, "data-pool": kind }, [
      el("div", { class: "chapter-pool-head" }, [
        el("span", { class: `badge ${badgeCls}`, text: badgeText }),
        el("span", { class: "chapter-pool-ratio", text: `${pSt.answered} / ${pSt.total} 题（${pSt.pct}%）` }),
      ]),
      el("h3", { class: "chapter-pool-title", text: title }),
      el("div", { class: "dual-bar", "aria-label": `${title} 已作答 ${pSt.answered} / ${pSt.total}` }, [
        el("i", { class: "bar-ok", style: `width:${pOk.toFixed(1)}%` }),
        el("i", { class: "bar-bad", style: `width:${pBad.toFixed(1)}%` }),
        el("i", { class: "bar-other", style: `width:${pOther.toFixed(1)}%` }),
      ]),
      el("div", { class: "chapter-pool-actions" }, [
        el("a", { class: `btn small ${primaryCls}`, href: primaryHref, text: primaryText }),
        ...(bankSt.zju.total > 0 && bankSt.base.total > 0 ? [filterBtn] : []),
      ]),
    ]);
  };

  if (bankSt.zju.total > 0) {
    poolCards.push(makePoolCard({
      kind: "t1-zju",
      badgeText: "第一梯队 · 浙大必刷",
      badgeCls: "is-zju",
      title: `浙大真题 / 作业 / 小测（${bankSt.zju.total} 题）`,
      st: bankSt.zju,
      primaryText: bankSt.zju.answered > 0 ? "继续刷浙大题" : "开刷本章浙大题",
      primaryCls: "primary",
      primaryHref: queueHash({ mode: "chapter", ch: chapterId, bank: "zju", title: `${shortLabel(chapter)} · 浙大真题` }),
      bankKey: "zju",
    }));
  }
  if (bankSt.base.total > 0) {
    poolCards.push(makePoolCard({
      kind: chIsCore ? "t1-408" : "t2-408",
      badgeText: chIsCore ? "第一梯队 · 408 核心必刷" : "第二梯队 · 408 拓展选刷",
      badgeCls: chIsCore ? "core" : "is-tier2-badge",
      title: `408 章节题库（${bankSt.base.total} 题）`,
      st: bankSt.base,
      primaryText: chIsCore
        ? (bankSt.base.answered > 0 ? "继续刷 408 核心" : "开刷 408 核心")
        : (bankSt.base.answered > 0 ? "继续选刷 408" : "按需选刷 408"),
      primaryCls: chIsCore ? "primary" : "ghost",
      primaryHref: queueHash({ mode: "chapter", ch: chapterId, bank: "408", title: `${shortLabel(chapter)} · 408 ${chIsCore ? "核心" : "拓展"}` }),
      bankKey: "408",
    }));
  }
  if (poolCards.length) {
    poolCards.forEach((c) => tierSplit.appendChild(c));
    container.appendChild(tierSplit);
  }

  const groups = [
    { title: SCOPE_TEXT.core, filter: (q) => q.effectiveTier === "core" || q.effectiveTier === "bridge" },
    { title: SCOPE_TEXT.later, filter: (q) => q.effectiveTier === "later" },
    { title: SCOPE_TEXT.supplement, filter: (q) => q.effectiveTier === "supplement" },
    { title: "待核对", filter: (q) => q.effectiveTier === "disputed" },
  ];

  // ---- 筛选与视图切换（按分层 vs 按笔记小节）----
  const listFilter = { status: "all", type: "all", bank: "all" };
  let viewMode = params.view === "topics" ? "topics" : "tier";
  const chapterHasZju = tagged.some((q) => q.bank === "zju");
  const chapterHas408 = tagged.some((q) => q.bank !== "zju");

  const filterCard = el("div", { class: "card" });
  const filterHead = el("div", { class: "chapter-filter-head" }, [
    el("h2", { style: "margin:0", text: "题单" }),
  ]);

  const viewSeg = el("div", { class: "seg", role: "group", "aria-label": "题单分组方式" });
  const tierViewBtn = el("button", { type: "button", text: "按分层", "aria-pressed": String(viewMode === "tier") });
  const topicViewBtn = el("button", { type: "button", text: "按笔记小节", "aria-pressed": String(viewMode === "topics") });
  tierViewBtn.addEventListener("click", () => {
    viewMode = "tier";
    tierViewBtn.setAttribute("aria-pressed", "true");
    topicViewBtn.setAttribute("aria-pressed", "false");
    paint();
  });
  topicViewBtn.addEventListener("click", () => {
    viewMode = "topics";
    tierViewBtn.setAttribute("aria-pressed", "false");
    topicViewBtn.setAttribute("aria-pressed", "true");
    paint();
  });
  viewSeg.append(tierViewBtn, topicViewBtn);
  filterHead.appendChild(viewSeg);
  filterCard.appendChild(filterHead);

  const filterBar = el("div", { class: "filters", style: "margin:12px 0 0" });
  const statusChips = el("div", { class: "chips", role: "group", "aria-label": "按作答状态筛选" });
  const statusKeys = ["all", "todo", "wrong", "right", "favorite"];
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
        node.setAttribute("aria-pressed", String(statusKeys[i] === option.key));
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

  if (chapterHasZju && chapterHas408) {
    const bankSeg = el("div", { class: "seg", role: "group", "aria-label": "按题源筛选" });
    const bankButtons = new Map();
    [
      { key: "all", label: "全部来源" },
      { key: "408", label: "408" },
      { key: "zju", label: "浙大真题" },
    ].forEach((opt) => {
      const btn = el("button", { type: "button", text: opt.label, "aria-pressed": String(listFilter.bank === opt.key) });
      btn.addEventListener("click", () => {
        listFilter.bank = opt.key;
        bankButtons.forEach((b, k) => b.setAttribute("aria-pressed", String(k === opt.key)));
        paint();
      });
      bankButtons.set(opt.key, btn);
      bankSeg.appendChild(btn);
    });
    setBankFilter = (bankKey) => {
      listFilter.bank = bankKey;
      bankButtons.forEach((b, k) => b.setAttribute("aria-pressed", String(k === bankKey)));
      paint();
    };
    filterBar.appendChild(bankSeg);
  }

  const launchFilteredBtn = el("a", { class: "btn small primary launch-filtered-btn", href: "#", text: "连续练习筛选结果" });
  filterBar.appendChild(launchFilteredBtn);

  filterCard.appendChild(filterBar);
  const filterNote = el("p", { class: "sub foot-note", text: "" });
  filterCard.appendChild(filterNote);
  container.appendChild(filterCard);

  const lists = el("div", { class: "chapter-lists" });
  container.appendChild(lists);

  const renderQuestionRow = (q, displayNo, href) => {
    const record = storage.getAnswer(q.id);
    const li = el("li");
    const a = el("a", { class: "qitem", href });
    a.appendChild(el("span", { class: "no", text: `第${displayNo}题` }));
    a.appendChild(el("span", { class: "txt", text: q.stemText.slice(0, 110) }));
    const metaBox = el("span", { class: "meta" });
    if (q.bank === "zju" || isZjuQuestionId(q.id)) metaBox.appendChild(el("span", { class: "badge is-zju", text: "浙大真题" }));
    if (storage.isFavorite(q.id)) metaBox.appendChild(el("span", { class: "badge favorite", text: "★ 已收藏" }));
    if (q.type !== "single_choice") metaBox.appendChild(el("span", { class: "badge", text: q.type === "multi_blank" ? "多空" : "综合" }));
    if (record && record.correct === true) metaBox.appendChild(el("span", { class: "badge ok", text: "做对" }));
    if (record && record.correct === false) metaBox.appendChild(el("span", { class: "badge bad", text: "做错" }));
    if (record && record.selfAssessment === "got") metaBox.appendChild(el("span", { class: "badge ok", text: "自评会" }));
    if (record && record.selfAssessment === "review") metaBox.appendChild(el("span", { class: "badge bad", text: "需复习" }));
    a.appendChild(metaBox);
    li.appendChild(a);
    return li;
  };

  function paint() {
    lists.innerHTML = "";
    const filtering = listFilter.status !== "all" || listFilter.type !== "all" || listFilter.bank !== "all";
    const matchedAll = tagged.filter((q) => matchesListFilters(q, listFilter));
    let shown = 0;

    if (matchedAll.length > 0 && filtering) {
      launchFilteredBtn.hidden = false;
      launchFilteredBtn.textContent = `▶ 连续练习这 ${matchedAll.length} 题`;
      launchFilteredBtn.href = queueHash({
        mode: "chapter",
        ch: chapterId,
        status: listFilter.status === "all" ? "" : listFilter.status,
        type: listFilter.type === "all" ? "" : listFilter.type,
        bank: listFilter.bank === "all" ? "" : listFilter.bank,
        title: `${shortLabel(chapter)}筛选练习`,
      });
    } else {
      launchFilteredBtn.hidden = true;
    }

    if (viewMode === "tier") {
      groups.forEach((group) => {
        const all = tagged.filter(group.filter);
        const items = all.filter((q) => matchesListFilters(q, listFilter));
        shown += items.length;
        if (!items.length) return;
        const card = el("div", { class: "card" });
        card.appendChild(el("h2", { text: `${group.title}（${items.length === all.length ? all.length : `${items.length} / ${all.length}`}）` }));
        const ul = el("ul", { class: "qlist" });
        items.forEach((q, index) => {
          const href = questionHash(q.id, filtering ? {
            ...(listFilter.type !== "all" ? { type: listFilter.type } : {}),
            ...(listFilter.status !== "all" ? { status: listFilter.status } : {}),
            ...(listFilter.bank !== "all" ? { bank: listFilter.bank } : {}),
          } : {});
          ul.appendChild(renderQuestionRow(q, index + 1, href));
        });
        card.appendChild(ul);
        lists.appendChild(card);
      });
    } else {
      // 按笔记小节分组视图
      const byTopic = new Map();
      const ungrouped = [];
      const numbers = questionNumbers(tagged, completed);
      matchedAll.forEach((q) => {
        const primaryTid = (q.topicIds || []).find((tid) => state.topics.get(tid)?.chapterId === String(chapter.id))
          || (q.topicIds && q.topicIds[0]);
        if (primaryTid && state.topics.has(primaryTid)) {
          if (!byTopic.has(primaryTid)) byTopic.set(primaryTid, []);
          byTopic.get(primaryTid).push(q);
        } else {
          ungrouped.push(q);
        }
      });

      const orderedTids = (chapter.topicIds || []).filter((tid) => byTopic.has(tid));
      byTopic.forEach((_, tid) => {
        if (!orderedTids.includes(tid)) orderedTids.push(tid);
      });

      orderedTids.forEach((tid) => {
        const topic = state.topics.get(tid);
        const items = byTopic.get(tid) || [];
        if (!items.length) return;
        shown += items.length;
        const card = el("div", { class: "card" });
        const okCount = items.filter((q) => {
          const r = storage.getAnswer(q.id);
          return r && (r.correct === true || r.selfAssessment === "got");
        }).length;
        const headRow = el("div", { class: "topic-group-head" }, [
          el("div", null, [
            el("h2", { style: "margin:0;font-size:17px", text: topic ? topic.title : tid }),
            el("span", { class: "sub", style: "margin:0", text: `${items.length} 题 · 已掌握 ${okCount}/${items.length}` }),
          ]),
          el("div", { class: "actions", style: "margin-top:0" }, [
            ...(topic ? [el("a", {
              class: "btn small ghost obsidian-ghost",
              href: notesHash(topic.chapterId, { section: headingSlug(topic.title), line: topic.noteLine }),
              text: "📓 看本节笔记",
            })] : []),
            el("a", { class: "btn small", href: topicHash(tid), text: "▶ 专项刷本节" }),
          ]),
        ]);
        card.appendChild(headRow);
        const ul = el("ul", { class: "qlist" });
        items.forEach((q) => {
          ul.appendChild(renderQuestionRow(q, numbers.get(q.id), questionHash(q.id)));
        });
        card.appendChild(ul);
        lists.appendChild(card);
      });

      if (ungrouped.length) {
        shown += ungrouped.length;
        const card = el("div", { class: "card" });
        card.appendChild(el("h2", { text: `其他题目（${ungrouped.length}）` }));
        const ul = el("ul", { class: "qlist" });
        ungrouped.forEach((q) => ul.appendChild(renderQuestionRow(q, numbers.get(q.id), questionHash(q.id))));
        card.appendChild(ul);
        lists.appendChild(card);
      }
    }

    if (!shown) {
      lists.appendChild(el("div", { class: "card" }, [
        el("p", { class: "empty", text: "当前筛选没有题目。换成“全部”或换一个题型试试。" }),
      ]));
    }
    filterNote.textContent = filtering
      ? `当前筛选显示 ${shown} / ${tagged.length} 道，可点上方按钮直接连续刷完。`
      : `共 ${tagged.length} 道；支持按分层或按 Obsidian 笔记小节浏览。`;
  }

  paint();

  // 没有对应题的笔记知识点（支持点击直接读对应小节笔记！）
  const uncovered = uncoveredTopics(state.meta, state.index, state.topics, chapter.id);
  if (uncovered.length) {
    const card = el("div", { class: "card" });
    card.appendChild(el("h2", { text: `暂无对应题的笔记知识点（${uncovered.length}）` }));
    card.appendChild(el("p", { class: "sub", text: "以下笔记小节当前题库暂未覆盖，点击任意知识点可直接翻阅对应本地笔记：" }));
    const wrap = el("div", { class: "topic-list" });
    uncovered.slice(0, 40).forEach((topic) => {
      wrap.appendChild(el("a", {
        class: "topic-pill",
        href: notesHash(topic.chapterId, { section: headingSlug(topic.title), line: topic.noteLine }),
        text: topic.title,
      }));
    });
    if (uncovered.length > 40) wrap.appendChild(el("span", { class: "badge", text: `……另有 ${uncovered.length - 40} 个` }));
    card.appendChild(wrap);
    container.appendChild(card);
  }
  return () => learnCard.dispose();
}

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

function uncoveredTopics(meta, index, topics, chapterId) {
  const gaps = buildUncoveredTopics({ chapters: meta.chapters, topics, entries: index.questions });
  const hit = gaps.find((gap) => gap.id === String(chapterId));
  return hit ? hit.topics : [];
}

/* ------------------------------------------------------------------ */
/* 浙大 OS 期末真题与作业专区（#/zju 、#/zju/<setId> 、#/zju-practice） */
/* ------------------------------------------------------------------ */
function zjuDetailStats(items) {
  let answered = 0;
  let correct = 0;
  let wrong = 0;
  let selfReview = 0;
  items.forEach((entry) => {
    const rec = storage.getAnswer(entry.id);
    if (!rec || !(rec.attempts > 0)) return;
    answered += 1;
    if (rec.correct === true) correct += 1;
    else if (rec.correct === false) wrong += 1;
    else if (rec.selfAssessment === "got") correct += 1;
    else if (rec.selfAssessment === "review") selfReview += 1;
  });
  const total = items.length;
  const scored = correct + wrong;
  const accuracy = scored > 0 ? Math.round((correct / scored) * 100) : null;
  return { total, answered, correct, wrong, needReview: wrong + selfReview, accuracy };
}

function renderZjuHub(params = {}) {
  const container = main();
  container.innerHTML = "";
  const sets = state.zju?.sets || [];
  const allEntries = state.zjuEntries || [];

  if (!sets.length || !allEntries.length) {
    container.appendChild(el("div", { class: "card" }, [
      el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 浙大真题' }),
      el("h1", { text: "浙大 OS 期末真题与作业" }),
      el("p", { class: "empty", text: "当前尚未载入浙大校内题库，请先运行 build 构建数据。" }),
      el("a", { class: "btn", href: "#/", text: "返回首页" }),
    ]));
    return;
  }

  if (params.setId) {
    const set = zjuSetMeta(params.setId);
    if (!set) {
      container.appendChild(el("div", { class: "card" }, [
        el("h1", { text: "找不到这套浙大试卷" }),
        el("a", { class: "btn", href: "#/zju", text: "返回浙大真题列表" }),
      ]));
      return;
    }

    const entries = allEntries.filter((e) => e.setId === set.id);
    const st = zjuDetailStats(entries);
    const todoCount = entries.filter((e) => !(storage.getAnswer(e.id)?.attempts > 0)).length;
    const scCount = entries.filter((e) => e.type === "single_choice").length;
    const crCount = entries.length - scCount;

    const head = el("div", { class: "card chapter-hero" });
    head.appendChild(el("div", { class: "crumbs" }, [
      el("a", { href: "#/", text: "首页" }),
      document.createTextNode(" / "),
      el("a", { href: "#/zju", text: "浙大真题" }),
      document.createTextNode(` / ${set.title}`),
    ]));
    head.appendChild(el("div", { class: "zju-meta-row" }, [
      el("span", { class: "badge is-zju", text: set.year || "浙大校内" }),
      ...(set.teacher ? [el("span", { class: "badge", text: set.teacher })] : []),
      el("span", { class: "badge", text: `单选 ${scCount} · 简答/综合 ${crCount}` }),
    ]));
    head.appendChild(el("h1", { text: set.title }));
    const setDesc = set.subtitle || set.description || "";
    if (setDesc) {
      head.appendChild(el("p", { class: "sub", style: "margin-bottom:0", text: setDesc }));
    }

    const okPct = st.total ? (st.correct / st.total) * 100 : 0;
    const badPct = st.total ? (st.needReview / st.total) * 100 : 0;
    const otherPct = st.total ? Math.max(0, ((st.answered - st.correct - st.needReview) / st.total) * 100) : 0;
    head.appendChild(el("div", { class: "chapter-hero-progress" }, [
      el("div", { class: "dual-bar is-tall" }, [
        el("i", { class: "bar-ok", style: `width:${okPct.toFixed(1)}%` }),
        el("i", { class: "bar-bad", style: `width:${badPct.toFixed(1)}%` }),
        el("i", { class: "bar-other", style: `width:${otherPct.toFixed(1)}%` }),
      ]),
      el("p", {
        class: "sub",
        style: "margin:6px 0 0",
        text: `已作答 ${st.answered} / ${st.total} 道 · 答对 ${st.correct} · 待复习 ${st.needReview} · 未做 ${todoCount}${st.accuracy !== null ? ` · 正确率 ${st.accuracy}%` : ""}`,
      }),
    ]));

    const actions = el("div", { class: "actions" });
    actions.appendChild(el("a", {
      class: "btn primary",
      href: zjuPracticeHash(set.id, { i: 0 }),
      text: st.answered > 0 ? "继续顺序刷本套" : "开始顺序刷本套",
    }));
    if (todoCount > 0 && todoCount < st.total) {
      actions.appendChild(el("a", {
        class: "btn",
        href: zjuPracticeHash(set.id, { filter: "todo", i: 0 }),
        text: `只刷未做（${todoCount}）`,
      }));
    }
    if (st.needReview > 0) {
      actions.appendChild(el("a", {
        class: "btn bad-soft-btn",
        href: zjuPracticeHash(set.id, { filter: "wrong", i: 0 }),
        text: `错题重刷（${st.needReview}）`,
      }));
    }
    actions.appendChild(el("a", { class: "btn ghost", href: "#/zju", text: "← 全部套卷" }));
    head.appendChild(actions);

    const setNote = set.note || set.sourceNotes || "";
    if (setNote) {
      head.appendChild(el("details", { class: "zju-source-details" }, [
        el("summary", { text: "查看来源与核校说明" }),
        el("p", { class: "sub", style: "margin:8px 0 0", text: setNote }),
      ]));
    }
    container.appendChild(head);

    const listFilter = {
      status: ["all", "todo", "wrong", "right", "favorite"].includes(params.status) ? params.status : "all",
      type: ["all", "single_choice", "constructed_response"].includes(params.type) ? params.type : "all",
    };

    const filterCard = el("div", { class: "card" });
    filterCard.appendChild(el("h2", { style: "margin:0", text: "本套题单" }));
    const filterBar = el("div", { class: "filters", style: "margin:12px 0 0" });
    const statusChips = el("div", { class: "chips", role: "group", "aria-label": "按作答状态筛选" });
    const statusKeys = ["all", "todo", "wrong", "right", "favorite"];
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
          node.setAttribute("aria-pressed", String(statusKeys[i] === option.key));
        });
        paintSetList();
      });
      statusChips.appendChild(chip);
    });
    filterBar.appendChild(statusChips);

    const typeSelect = el("select", { class: "select", "aria-label": "按题型筛选" });
    [
      ["all", "全部题型"],
      ["single_choice", "单选"],
      ["constructed_response", "简答/综合"],
    ].forEach(([value, text]) => {
      typeSelect.appendChild(el("option", { value, text }));
    });
    typeSelect.value = listFilter.type;
    typeSelect.addEventListener("change", () => {
      listFilter.type = typeSelect.value;
      paintSetList();
    });
    filterBar.appendChild(typeSelect);

    const launchBtn = el("a", { class: "btn small primary launch-filtered-btn", href: "#", text: "连续练习筛选结果" });
    filterBar.appendChild(launchBtn);
    filterCard.appendChild(filterBar);

    const ul = el("ul", { class: "qlist", style: "margin-top:12px" });
    const emptyMsg = el("p", { class: "empty", hidden: true, text: "当前筛选条件下没有题目。" });
    filterCard.append(ul, emptyMsg);
    container.appendChild(filterCard);

    function paintSetList() {
      ul.innerHTML = "";
      const filtering = listFilter.status !== "all" || listFilter.type !== "all";
      const matched = entries.filter((entry) => matchesListFilters(entry, listFilter));
      if (filtering && matched.length > 0) {
        launchBtn.hidden = false;
        launchBtn.textContent = `▶ 连续刷这 ${matched.length} 题`;
        launchBtn.href = zjuPracticeHash(set.id, {
          filter: listFilter.status,
          type: listFilter.type === "all" ? "" : listFilter.type,
          i: 0,
        });
      } else {
        launchBtn.hidden = true;
      }
      emptyMsg.hidden = matched.length > 0;
      matched.forEach((entry) => {
        const seqNo = entries.findIndex((item) => item.id === entry.id) + 1;
        const record = storage.getAnswer(entry.id);
        const li = el("li");
        const a = el("a", {
          class: "qitem",
          href: questionHash(entry.id, {
            from: "zju",
            set: set.id,
            ...(listFilter.type !== "all" ? { type: listFilter.type } : {}),
            ...(listFilter.status !== "all" ? { status: listFilter.status } : {}),
          }),
        });
        a.appendChild(el("span", { class: "no", text: `第${seqNo}题` }));
        a.appendChild(el("span", { class: "txt", text: entry.stem.slice(0, 115) }));
        const metaBox = el("span", { class: "meta" });
        if (entry.label) metaBox.appendChild(el("span", { class: "badge", text: entry.label }));
        metaBox.appendChild(el("span", { class: "badge", text: chapterTitleOf(entry.ch) }));
        if (entry.type !== "single_choice") metaBox.appendChild(el("span", { class: "badge", text: "简答/综合" }));
        if (storage.isFavorite(entry.id)) metaBox.appendChild(el("span", { class: "badge favorite", text: "★" }));
        if (record && record.correct === true) metaBox.appendChild(el("span", { class: "badge ok", text: "做对" }));
        if (record && record.correct === false) metaBox.appendChild(el("span", { class: "badge bad", text: "做错" }));
        if (record && record.selfAssessment === "got") metaBox.appendChild(el("span", { class: "badge ok", text: "自评会" }));
        if (record && record.selfAssessment === "review") metaBox.appendChild(el("span", { class: "badge bad", text: "需复习" }));
        a.appendChild(metaBox);
        li.appendChild(a);
        ul.appendChild(li);
      });
    }
    paintSetList();
    return;
  }

  // 浙大真题总览页（#/zju）
  const overall = zjuDetailStats(allEntries);
  const scTotal = allEntries.filter((e) => e.type === "single_choice").length;
  const crTotal = allEntries.length - scTotal;

  const head = el("section", { class: "card chapter-hero" });
  head.appendChild(el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 浙大真题' }));
  head.appendChild(el("div", { class: "zju-meta-row" }, [
    el("span", { class: "badge is-zju", text: `共 ${sets.length} 套 · ${allEntries.length} 题` }),
    el("span", { class: "badge", text: `单选 ${scTotal} · 简答/综合 ${crTotal}` }),
    el("span", { class: "badge ok", text: `已作答 ${overall.answered} / ${overall.total}` }),
  ]));
  head.appendChild(el("h1", { text: "浙大 OS 期末真题与作业" }));
  head.appendChild(el("p", {
    class: "sub",
    style: "margin-bottom:0",
    text: "收录 CC98 整理的浙大历年 OS 期末回忆卷、伍赛作业、寿黎但与季江民小测；与 408 基准库共享判分、收藏、错题与 Obsidian 笔记联动。",
  }));
  head.appendChild(el("div", { class: "actions" }, [
    el("a", { class: "btn primary", href: examHash({ preset: "zju" }), text: "⏱ 浙大真题模拟考" }),
    el("a", { class: "btn", href: "#/search?bank=zju", text: "⌕ 搜索浙大题库" }),
  ]));
  container.appendChild(head);

  const grid = el("div", { class: "zju-grid" });
  sets.forEach((set) => {
    const items = allEntries.filter((e) => e.setId === set.id);
    const st = zjuDetailStats(items);
    const sc = items.filter((e) => e.type === "single_choice").length;
    const cr = items.length - sc;
    const okPct = st.total ? (st.correct / st.total) * 100 : 0;
    const badPct = st.total ? (st.needReview / st.total) * 100 : 0;
    const otherPct = st.total ? Math.max(0, ((st.answered - st.correct - st.needReview) / st.total) * 100) : 0;

    const card = el("article", { class: "card zju-set-card", "data-set-id": set.id });
    card.appendChild(el("div", { class: "zju-meta-row" }, [
      el("span", { class: "badge is-zju", text: set.year || "浙大" }),
      ...(set.teacher ? [el("span", { class: "badge", text: set.teacher })] : []),
      el("span", { class: "badge", text: `${items.length} 题（单选 ${sc}${cr ? ` / 简答 ${cr}` : ""}）` }),
    ]));

    const setDesc = set.subtitle || set.description || "";
    card.appendChild(el("a", { class: "zju-set-title-link", href: zjuHash(set.id) }, [
      el("h2", { class: "zju-set-title", text: set.title }),
      ...(setDesc ? [el("p", { class: "zju-set-desc", text: setDesc })] : []),
    ]));

    const progWrap = el("div", { class: "chapter-card-prog" });
    progWrap.append(
      el("div", { class: "dual-bar", "aria-label": `已作答 ${st.answered} / ${st.total}` }, [
        el("i", { class: "bar-ok", style: `width:${okPct.toFixed(1)}%` }),
        el("i", { class: "bar-bad", style: `width:${badPct.toFixed(1)}%` }),
        el("i", { class: "bar-other", style: `width:${otherPct.toFixed(1)}%` }),
      ]),
      el("div", { class: "chapter-card-meta" }, [
        el("span", { text: `${st.answered} / ${st.total} 题` }),
        el("span", {
          class: st.accuracy !== null ? (st.accuracy >= 80 ? "is-ok" : (st.accuracy < 60 ? "is-bad" : "")) : "",
          text: st.accuracy !== null ? `正确率 ${st.accuracy}%` : (st.needReview ? `待复习 ${st.needReview}` : "未开始"),
        }),
      ]),
    );
    card.appendChild(progWrap);

    const foot = el("div", { class: "chapter-card-actions" }, [
      el("a", { class: "btn small primary", href: zjuPracticeHash(set.id, { i: 0 }), text: st.answered > 0 ? "继续刷题" : "开始刷题" }),
      el("a", { class: "btn small", href: zjuHash(set.id), text: "题单" }),
      ...(st.needReview > 0 ? [el("a", {
        class: "badge bad chapter-wrong-link",
        href: zjuPracticeHash(set.id, { filter: "wrong", i: 0 }),
        text: `错 ${st.needReview}`,
      })] : []),
    ]);
    card.appendChild(foot);
    grid.appendChild(card);
  });
  container.appendChild(grid);
}

async function renderZjuPractice(params, isCurrent) {
  const setId = params.setId;
  const set = zjuSetMeta(setId);
  const allSetEntries = (state.zjuEntries || []).filter((e) => e.setId === setId);
  const filter = params.filter || "all";
  const type = params.type || "";
  const matched = allSetEntries.filter((entry) => matchesListFilters(entry, {
    status: filter,
    type: type || "all",
  }));
  const filterText = filter === "wrong" ? "错题重刷" : (filter === "todo" ? "未做题" : (filter === "favorite" ? "已收藏" : ""));
  return renderQueuePlayer(main(), {
    title: set ? `${set.title}${filterText ? ` · ${filterText}` : ""}` : "浙大真题练习",
    subtitle: [set?.year, set?.teacher].filter(Boolean).join(" · "),
    backHref: zjuHash(setId),
    backLabel: set ? set.title : "浙大真题",
    ids: matched,
    currentIndex: params.i,
    currentQid: params.qid,
    blindReview: filter === "wrong",
    tocMode: "set",
    onNavigate: (nextIdx, nextQid) => {
      location.hash = zjuPracticeHash(setId, { filter, type, i: nextIdx, qid: nextQid });
    },
  }, isCurrent);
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
  const { from, ch, set, bank, q, type, tier, status } = params;
  let entries, back, label;
  if (from === "search") {
    const filters = { ch, type, tier, bank };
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
  } else if (from === "zju") {
    const setId = set || question.setId;
    const setInfo = zjuSetMeta(setId);
    const listFilters = { type: type || "all", status: status || "all" };
    const filtered = chapterQuestions.filter((item) => matchesListFilters(item, listFilters));
    entries = filtered.some(({ id }) => id === question.id) ? filtered : chapterQuestions;
    back = zjuHash(setId, { type, status });
    label = setInfo ? setInfo.title : "浙大真题";
    return { entries, params: { from: "zju", set: setId, type, status }, back, label };
  }
  if (entries?.some(({ id }) => id === question.id)) return { entries, params, back, label };

  const group = questionGroup(question, completed);
  const groupEntries = chapterQuestions.filter((item) => questionGroup(item, completed) === group);
  const filters = from ? {} : { type, status, bank };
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
  const isZju = isZjuQuestionId(id);
  const inSetView = isZju && filters.from === "zju";
  let question = null;
  let chapterQuestions = [];
  try {
    const entry = indexEntry(id);
    if (!entry) throw new Error("题目不存在");
    if (inSetView) {
      question = await getZjuQuestion(id);
      if (!isCurrent()) return () => {};
      if (question) {
        chapterQuestions = await getZjuSetQuestions(question.setId);
        if (!isCurrent()) return () => {};
      }
    } else {
      const list = await loadChapter(entry.ch);
      chapterQuestions = list;
      if (!isCurrent()) return () => {};
      question = list.find((q) => q.id === id) || null;
    }
  } catch (error) {
    if (!isCurrent()) return () => {};
    container.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "无法打开这道题" }),
      el("div", { class: "notice bad", text: error.message }),
      el("a", { class: "btn", href: "#/", text: "返回首页" }),
    ]));
    return () => {};
  }
  if (!question) {
    container.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "无法打开这道题" }),
      el("a", { class: "btn", href: "#/", text: "返回首页" }),
    ]));
    return () => {};
  }

  const chapter = chapterMeta(String(question.primaryChapterId));
  const setInfo = isZju ? zjuSetMeta(question.setId) : null;
  const completed = completedChapters(state.meta);
  const sequence = questionSequence(question, chapterQuestions, completed, filters);
  const index = sequence.entries.findIndex((item) => item.id === id);
  const go = (next) => {
    const entry = sequence.entries[next];
    if (!entry || next === index) return;
    window.scrollTo(0, 0);
    navigate(questionHash(entry.id, sequence.params));
  };

  const head = el("div", { class: "card practice-head-card" });
  const headTop = el("div", { class: "practice-head-top" });
  const crumbsEl = el("div", { class: "crumbs" });
  if (inSetView) {
    crumbsEl.append(
      el("a", { href: "#/", text: "首页" }),
      document.createTextNode(" / "),
      el("a", { href: "#/zju", text: "浙大真题" }),
      document.createTextNode(" / "),
      el("a", { href: zjuHash(question.setId), text: setInfo ? setInfo.title : question.setId }),
      document.createTextNode(" / 单题"),
    );
  } else {
    crumbsEl.append(
      el("a", { href: "#/", text: "首页" }),
      document.createTextNode(" / "),
      el("a", { href: `#/ch/${encodeURIComponent(question.primaryChapterId)}`, text: shortLabel(chapter) }),
      document.createTextNode(" / 单题"),
    );
  }
  const titleBlock = el("div", { class: "practice-title-block" }, [
    crumbsEl,
    el("h1", {
      class: "practice-title",
      text: inSetView ? `${setInfo ? setInfo.title : "浙大真题"} · 单题练习` : `${shortLabel(chapter)} · 单题练习`,
    }),
  ]);
  headTop.append(titleBlock, buildPracticeToggles());
  head.appendChild(headTop);

  const actions = el("div", { class: "actions", style: "margin-top:8px" });
  if (sequence.back && !inSetView) {
    actions.appendChild(el("a", { class: "btn small", href: sequence.back, text: "← 返回" + (sequence.backLabel || sequence.label) }));
  }
  if (inSetView) {
    actions.appendChild(el("a", { class: "btn small", href: zjuHash(question.setId), text: "回到本套题单" }));
    actions.appendChild(el("a", { class: "btn ghost small", href: `#/ch/${encodeURIComponent(question.primaryChapterId)}`, text: `所属章节：${shortLabel(chapter)}` }));
  } else {
    actions.appendChild(el("a", {
      class: "btn small",
      href: `#/ch/${encodeURIComponent(question.primaryChapterId)}`,
      text: "回到章节题单",
    }));
    if (isZju && question.setId) {
      actions.appendChild(el("a", {
        class: "btn ghost small",
        href: zjuHash(question.setId),
        text: `所属套卷：${setInfo ? setInfo.title : "浙大真题"}`,
      }));
    } else if (question.source.sectionId) {
      actions.appendChild(el("a", {
        class: "btn ghost small",
        href: `vendor/kaoyan-408-os/${question.source.path}#${question.source.sectionId}`,
        target: "_blank",
        rel: "noopener",
        text: "在原题库中打开本节",
      }));
    }
  }
  head.appendChild(actions);
  head.appendChild(buildPager("top", index, sequence.entries.length, go));
  container.appendChild(head);

  storage.setUI({ lastChapter: question.primaryChapterId, lastQuestionId: question.id });
  showChapterQuestionToc({
    chapterId: String(question.primaryChapterId),
    chapterTitle: inSetView ? (setInfo ? setInfo.title : question.setId) : chapterLabel(chapter),
    questions: chapterQuestions,
    completed,
    currentId: question.id,
    currentQuestion: question,
    topics: state.topics,
    meta: state.meta,
    sequential: inSetView,
    tocTitle: inSetView ? "套卷题目目录" : "",
    linkParams: inSetView ? { from: "zju", set: question.setId } : {},
  });

  const qNum = inSetView
    ? (chapterQuestions.findIndex((item) => item.id === question.id) + 1)
    : questionNumber(chapterQuestions, question, completed, sequence.params.from ? {} : sequence.params);
  const questionCard = buildCard(withEffectiveTier(question, completed), {
    topics: state.topics,
    meta: state.meta,
    questionNumber: qNum,
    sourceContext: inSetView ? "set" : "chapter",
    onAutoNext: () => {
      if (index + 1 < sequence.entries.length) go(index + 1);
    },
    onChange: () => showToast(storage.isPersistent() ? "记录已保存" : "记录只保留在本页内存中"),
  });
  questionCard.appendChild(buildPager("bottom", index, sequence.entries.length, go));
  container.appendChild(questionCard);

  const foot = el("div", { class: "practice-foot" });
  const redo = el("button", { type: "button", class: "btn ghost small q-redo-btn", text: "重做本题" });
  redo.addEventListener("click", () => { storage.resetQuestion(question.id); route(); });
  foot.appendChild(el("div", { class: "actions", style: "margin-top:0" }, [redo]));
  container.appendChild(foot);
  setQuestionProgress(index, sequence.entries.length);

  const unbind = bindQuestionKeys(container, () => go(index - 1), () => go(index + 1), true);
  return () => {
    unbind();
    setSelectionPopoverQuestion(null);
  };
}

/* ------------------------------------------------------------------ */
/* 知识点专项刷题（#/topic/:topicId）& 通用队列刷题（#/queue）           */
/* ------------------------------------------------------------------ */
async function renderTopicPractice(params, isCurrent) {
  const topicId = params.topicId;
  const topic = state.topics.get(topicId);
  const matching = state.index.questions.filter((q) => (q.topics || []).includes(topicId));
  return renderQueuePlayer(main(), {
    title: topic ? `知识点专项 · ${topic.title}` : `知识点专项 · ${topicId}`,
    subtitle: topic ? chapterTitleOf(topic.chapterId) : "",
    backHref: topic ? notesHash(topic.chapterId, { section: headingSlug(topic.title), line: topic.noteLine }) : "#/notes",
    backLabel: topic ? "回到本节笔记" : "笔记库",
    ids: matching,
    currentIndex: params.i,
    currentQid: params.qid,
    onNavigate: (nextIdx, nextQid) => {
      location.hash = topicHash(topicId, { i: nextIdx, qid: nextQid });
    },
  }, isCurrent);
}

const QUEUE_SESSIONS_KEY = "os-exercises:queue-sessions:v1";
const MAX_QUEUE_SESSIONS = 16;

function readAllQueueSessions() {
  try {
    const raw = sessionStorage.getItem(QUEUE_SESSIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readQueueSnapshot(runId, sig) {
  const all = readAllQueueSessions();
  if (runId && all[runId] && all[runId].sig === sig && Array.isArray(all[runId].ids)) {
    return { runId, snap: all[runId] };
  }
  // 无 runId 的旧历史链接，按最新匹配 sig 回退查找
  const candidates = Object.entries(all)
    .filter(([, item]) => item && item.sig === sig && Array.isArray(item.ids))
    .sort((a, b) => (b[1].updatedAt || b[1].createdAt || 0) - (a[1].updatedAt || a[1].createdAt || 0));
  if (candidates.length) return { runId: candidates[0][0], snap: candidates[0][1] };
  return null;
}

function saveQueueSnapshot(runId, sig, entries, reasonsObj = null, roundAnswered = [], roundCorrect = []) {
  try {
    const all = readAllQueueSessions();
    const now = Date.now();
    all[runId] = {
      sig,
      ids: entries.map((e) => e.id),
      reasons: reasonsObj || null,
      roundAnswered: [...roundAnswered],
      roundCorrect: [...roundCorrect],
      createdAt: all[runId]?.createdAt || now,
      updatedAt: now,
    };
    const keys = Object.keys(all);
    if (keys.length > MAX_QUEUE_SESSIONS) {
      keys
        .sort((a, b) => (all[a]?.updatedAt || 0) - (all[b]?.updatedAt || 0))
        .slice(0, keys.length - MAX_QUEUE_SESSIONS)
        .forEach((k) => { delete all[k]; });
    }
    sessionStorage.setItem(QUEUE_SESSIONS_KEY, JSON.stringify(all));
  } catch {}
}

function makeQueueRunId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

async function renderQueueRoute(params, isCurrent) {
  const mode = params.mode || "wrong";
  let resolvedCh = params.ch || "";
  if (mode === "beginner" && !resolvedCh) {
    const sprint = computeSprintSummary(state.meta, state.index);
    resolvedCh = sprint.recommendedChapter ? sprint.recommendedChapter.id : "1";
  }

  let title = params.title || "连续刷题";
  let subtitle = "";
  let backHref = "#/";
  let backLabel = "首页";
  const blindReview = mode === "due" || mode === "wrong";

  const sig = [mode, resolvedCh, params.type || "", params.status || "", params.bank || "", params.ids || ""].join("|");
  const isMidSession = Boolean(params.run || params.qid || Number.parseInt(params.i, 10) > 0);
  const wantFresh = params.fresh === "1" || params.fresh === "unmastered" || !isMidSession;

  let activeRunId = params.run || "";
  let ids = [];
  let reasonsObj = null;
  let reasonById = null;
  let roundState = { answered: new Set(), correct: new Set() };
  let effectiveIndex = params.i;
  let effectiveQid = params.qid;

  const computeFresh = () => {
    let freshIds = [];
    let freshReasons = null;
    if (mode === "wrong") {
      const review = reviewQuestions(resolvedCh);
      freshIds = review.map((item) => indexEntry(item.id)).filter(Boolean);
      freshReasons = Object.fromEntries(review.map((item) => [
        item.id,
        item.record.correct === false ? "错题重刷" : "自评需复习",
      ]));
    } else if (mode === "favorites") {
      freshIds = favoriteQuestions(resolvedCh);
    } else if (mode === "weak") {
      const seen = new Set();
      storage.reviewEntries().forEach((item) => {
        const entry = indexEntry(item.id);
        if (entry && !seen.has(entry.id)) { seen.add(entry.id); freshIds.push(entry); }
      });
      storage.favoriteIds().forEach((id) => {
        const entry = indexEntry(id);
        if (entry && !seen.has(entry.id)) { seen.add(entry.id); freshIds.push(entry); }
      });
    } else if (mode === "chapter" && resolvedCh) {
      const completed = completedChapters(state.meta);
      const list = state.index.questions
        .filter((entry) => String(entry.ch) === String(resolvedCh))
        .map(indexAsQuestion)
        .map((q) => withEffectiveTier(q, completed))
        .filter((q) => matchesListFilters(q, { status: params.status || "all", type: params.type || "all", bank: params.bank || "all" }));
      freshIds = list.map((q) => indexEntry(q.id)).filter(Boolean);
    } else if (mode === "due") {
      const due = getDueReviewItems(state.index);
      freshIds = due.all.map((item) => item.entry).filter(Boolean);
      freshReasons = Object.fromEntries(due.all.map((item) => [item.entry.id, item.reason]));
    } else if (mode === "beginner" && resolvedCh) {
      freshIds = getBeginnerChapterQueue(state.index, resolvedCh, { unmasteredOnly: params.fresh === "unmastered" });
    } else if (mode === "ids" && params.ids) {
      const rawIds = params.ids.split(",").map((s) => s.trim()).filter(Boolean);
      freshIds = rawIds.map((id) => indexEntry(id)).filter(Boolean);
    }
    return { freshIds, freshReasons };
  };

  if (mode === "wrong") {
    title = resolvedCh ? `${chapterTitleOf(resolvedCh)} · 错题攻坚` : "全库错题攻坚";
    backHref = buildHash("#/review", { ch: resolvedCh });
    backLabel = "错题回顾";
  } else if (mode === "favorites") {
    title = resolvedCh ? `${chapterTitleOf(resolvedCh)} · 收藏练习` : "收藏练习";
    backHref = buildHash("#/favorites", { ch: resolvedCh });
    backLabel = "我的收藏";
  } else if (mode === "weak") {
    title = "薄弱点突击";
    backHref = "#/stats";
    backLabel = "学习统计";
  } else if (mode === "chapter" && resolvedCh) {
    title = params.title || `${chapterTitleOf(resolvedCh)} · 筛选练习`;
    backHref = `#/ch/${encodeURIComponent(resolvedCh)}`;
    backLabel = "章节题单";
  } else if (mode === "due") {
    title = "到期防遗忘复习";
    backHref = "#/plan";
    backLabel = "冲刺计划";
  } else if (mode === "beginner" && resolvedCh) {
    title = params.title || `${chapterTitleOf(resolvedCh)} · 核心顺序刷`;
    backHref = `#/ch/${encodeURIComponent(resolvedCh)}`;
    backLabel = "章节页";
  } else if (mode === "ids" && params.ids) {
    title = params.title || "错题重刷";
    backHref = "#/exam";
    backLabel = "模拟考试";
  }

  // 按独立 run 标识冻结多轮队列快照（LRU 保留最近 16 轮），并用 replaceState 消费 fresh 并固定 run / qid / ch，
  // 确保同队列内刷新、前进、后退，以及切换其他队列后按浏览器后退返回原队列，均严格复用原快照与本轮进度。
  const found = wantFresh ? null : readQueueSnapshot(activeRunId, sig);
  if (found && found.snap.ids.length) {
    activeRunId = found.runId;
    ids = found.snap.ids.map((id) => indexEntry(id)).filter(Boolean);
    reasonsObj = found.snap.reasons || null;
    if (reasonsObj) reasonById = new Map(Object.entries(reasonsObj));
    roundState = {
      answered: new Set(Array.isArray(found.snap.roundAnswered) ? found.snap.roundAnswered : []),
      correct: new Set(Array.isArray(found.snap.roundCorrect) ? found.snap.roundCorrect : []),
    };
  }
  if (!ids.length) {
    const { freshIds, freshReasons } = computeFresh();
    ids = freshIds;
    reasonsObj = freshReasons || null;
    if (reasonsObj) reasonById = new Map(Object.entries(reasonsObj));
    roundState = { answered: new Set(), correct: new Set() };
    activeRunId = makeQueueRunId();
    saveQueueSnapshot(activeRunId, sig, ids, reasonsObj, [], []);
    if (ids.length) {
      effectiveIndex = 0;
      effectiveQid = ids[0].id;
      const canonicalHash = queueHash({
        mode,
        ch: resolvedCh,
        type: params.type,
        status: params.status,
        bank: params.bank,
        ids: params.ids,
        title: params.title,
        i: 0,
        qid: ids[0].id,
        run: activeRunId,
      });
      if (window.location.hash !== canonicalHash) {
        try { history.replaceState(null, "", canonicalHash); } catch {}
      }
    }
  }

  const refreshLabel = mode === "beginner" ? "🔄 完成本轮并刷新剩余未掌握题" : "🔄 完成本轮并刷新剩余队列";

  return renderQueuePlayer(main(), {
    title,
    subtitle,
    backHref,
    backLabel,
    ids,
    currentIndex: effectiveIndex,
    currentQid: effectiveQid,
    blindReview,
    reasonById,
    roundState,
    refreshLabel,
    onRoundRecord: () => {
      saveQueueSnapshot(activeRunId, sig, ids, reasonsObj, roundState.answered, roundState.correct);
    },
    onRestartFresh: () => {
      navigate(queueHash({
        mode,
        ch: resolvedCh,
        type: params.type,
        status: params.status,
        bank: params.bank,
        ids: params.ids,
        title: params.title,
        i: 0,
        fresh: mode === "beginner" ? "unmastered" : "1",
      }));
    },
    onNavigate: (nextIdx, nextQid) => {
      location.hash = queueHash({
        mode,
        ch: resolvedCh,
        type: params.type,
        status: params.status,
        bank: params.bank,
        ids: params.ids,
        title: params.title,
        i: nextIdx,
        qid: nextQid,
        run: activeRunId,
      });
    },
  }, isCurrent);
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

  const all = storage.reviewEntries();
  const entries = reviewQuestions(activeChapter, all);
  const selfReview = entries.filter((item) => item.record.selfAssessment === "review" && item.record.correct !== false).length;

  const headTop = el("div", { class: "chapter-hero-row" }, [
    el("div", null, [
      el("h1", { text: "错题回顾" }),
      el("p", {
        class: "sub",
        style: "margin-bottom:0",
        text: entries.length
          ? `共 ${entries.length} 道${activeChapter ? `（第 ${activeChapter} 章）` : ""}：答错 ${entries.length - selfReview} 道、自评需复习 ${selfReview} 道。`
          : "按最近一次结果统计：答错或自评“还需复习”的题会出现在这里。",
      }),
    ]),
  ]);
  if (entries.length > 0) {
    headTop.appendChild(el("a", {
      class: "btn primary",
      href: queueHash({ mode: "wrong", ch: activeChapter }),
      text: `▶ 一键连续刷这 ${entries.length} 道错题`,
    }));
  }
  head.appendChild(headTop);

  const chapterCounts = new Map();
  all.forEach((item) => {
    const entry = indexEntry(item.id);
    if (!entry) return;
    chapterCounts.set(String(entry.ch), (chapterCounts.get(String(entry.ch)) || 0) + 1);
  });
  if (chapterCounts.size > 1 || activeChapter) {
    const bar = el("div", { class: "actions", style: "margin-top:14px" });
    bar.appendChild(filterChip("#/review", "全部", !activeChapter, all.length));
    Array.from(chapterCounts.entries())
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .forEach(([ch, count]) => {
        bar.appendChild(filterChip(`#/review?ch=${encodeURIComponent(ch)}`, `第 ${ch} 章`, activeChapter === ch, count));
      });
    head.appendChild(bar);
  }
  container.appendChild(head);

  if (!entries.length) {
    const empty = el("div", { class: "card" });
    empty.appendChild(el("p", { class: "empty", text: activeChapter ? "这一章暂时没有错题，保持得不错！" : "当前没有待复习错题，去刷几道新题或做一套模拟考吧。" }));
    empty.appendChild(el("div", { class: "actions", style: "justify-content:center" }, [
      el("a", { class: "btn primary", href: activeChapter ? `#/ch/${encodeURIComponent(activeChapter)}` : "#/practice/1?scope=core&i=0", text: activeChapter ? "回到章节" : "去刷题" }),
    ]));
    container.appendChild(empty);
    return;
  }

  let sortMode = "recent";
  const card = el("div", { class: "card" });
  const listHead = el("div", { class: "chapter-filter-head", style: "margin-bottom:10px" }, [
    el("h2", { style: "margin:0", text: "错题清单" }),
  ]);
  const sortSeg = el("div", { class: "seg" });
  [
    { key: "recent", label: "最近作答" },
    { key: "attempts", label: "错得最多" },
    { key: "chapter", label: "按章节" },
  ].forEach(({ key, label }) => {
    const btn = el("button", { type: "button", text: label, "aria-pressed": String(sortMode === key) });
    btn.addEventListener("click", () => {
      sortMode = key;
      sortSeg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      paintList();
    });
    sortSeg.appendChild(btn);
  });
  listHead.appendChild(sortSeg);
  card.appendChild(listHead);

  const ul = el("ul", { class: "qlist" });
  card.appendChild(ul);
  container.appendChild(card);

  const numbers = questionNumbers(state.index.questions, completedChapters(state.meta));
  const paintList = () => {
    ul.innerHTML = "";
    const sorted = entries.slice().sort((a, b) => {
      if (sortMode === "attempts") return (b.record.attempts || 0) - (a.record.attempts || 0);
      if (sortMode === "chapter") {
        const ea = indexEntry(a.id);
        const eb = indexEntry(b.id);
        return Number(ea?.ch || 0) - Number(eb?.ch || 0);
      }
      return String(b.record.lastAt || "").localeCompare(String(a.record.lastAt || ""));
    });
    sorted.forEach((item) => {
      const entry = indexEntry(item.id);
      if (!entry) return;
      const record = item.record;
      const li = el("li");
      const row = el("div", { class: "qitem" });
      const isZju = entry.bank === "zju" || isZjuQuestionId(entry.id);
      row.appendChild(el("span", { class: "no", text: entryNumberLabel(entry, numbers) }));
      const href = questionHash(entry.id, { from: "review", ch: activeChapter });
      row.appendChild(el("a", { class: "txt", href, text: entry.stem }));
      const metaBox = el("span", { class: "meta" });
      if (isZju) metaBox.appendChild(el("a", { class: "badge is-zju", href: zjuHash(entry.setId), text: "浙大真题" }));
      metaBox.appendChild(el("a", { class: "badge", href: `#/ch/${encodeURIComponent(entry.ch)}`, text: chapterTitleOf(entry.ch) }));
      if (record.correct === false) {
        metaBox.appendChild(el("span", { class: "badge bad", text: `选 ${record.selected || "—"} / 答 ${entry.answer}` }));
      }
      if (record.attempts > 1) metaBox.appendChild(el("span", { class: "badge", text: `${record.attempts}次` }));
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
  };
  paintList();
}

/* ------------------------------------------------------------------ */
/* 我的收藏 & 知识点笔记墙（支持导出 Obsidian Markdown 复习本！）        */
/* ------------------------------------------------------------------ */
function exportSavedNotesMarkdown(entries) {
  const byChapter = new Map();
  entries.forEach((entry) => {
    const notes = storage.getQuestionNotes(entry.id);
    if (!notes.length) return;
    const ch = String(entry.ch);
    if (!byChapter.has(ch)) byChapter.set(ch, []);
    byChapter.get(ch).push({ entry, notes });
  });

  const lines = [
    "# OS 练习室 · 错题与核心知识点汇总",
    "",
    `> [!info] 导出时间：${new Date().toLocaleString()}`,
    "",
  ];
  const numbers = questionNumbers(state.index.questions, completedChapters(state.meta));
  Array.from(byChapter.entries())
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .forEach(([chId, rows]) => {
      const ch = chapterMeta(chId);
      lines.push(`## ${ch ? chapterLabel(ch) : `第 ${chId} 章`}`);
      lines.push("");
      rows.forEach(({ entry, notes }) => {
        const stemShort = entry.stem.replace(/\s+/g, " ").trim().slice(0, 90);
        lines.push(`### ${entryNumberLabel(entry, numbers)} · ${stemShort}${entry.stem.length > 90 ? "…" : ""}`);
        lines.push("");
        notes.forEach((n) => lines.push(`- ${n.text}`));
        lines.push("");
      });
    });

  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = el("a", { href: url, download: `OS-错题知识点汇总-${localDateKey()}.md` });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("已导出 Obsidian 兼容 Markdown 笔记");
}

function renderFavorites(params = {}) {
  const container = main();
  container.innerHTML = "";
  const chapterId = params.ch || "";
  const activeTab = params.tab === "notes" ? "notes" : "questions";
  const entries = favoriteQuestions(chapterId);
  const allWithNotes = entries.filter((e) => storage.getQuestionNotes(e.id).length > 0);
  const totalNotesCount = allWithNotes.reduce((sum, e) => sum + storage.getQuestionNotes(e.id).length, 0);

  const head = el("div", { class: "card" });
  head.appendChild(el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 我的收藏' }));

  const headTop = el("div", { class: "chapter-hero-row" }, [
    el("div", null, [
      el("h1", { text: "我的收藏与知识点本" }),
      el("p", {
        class: "sub",
        style: "margin-bottom:0",
        text: `收藏 ${entries.length} 道题 · 提炼知识点 ${totalNotesCount} 条。答错自动收藏，答对后仍保留。`,
      }),
    ]),
  ]);

  const headBtns = el("div", { class: "actions", style: "margin-top:0" });
  if (entries.length > 0) {
    headBtns.appendChild(el("a", {
      class: "btn primary small",
      href: queueHash({ mode: "favorites", ch: chapterId }),
      text: `▶ 连续刷收藏（${entries.length}）`,
    }));
  }
  if (totalNotesCount > 0) {
    const exportMdBtn = el("button", { type: "button", class: "btn small obsidian-btn", text: "⬇ 导出 Obsidian Markdown" });
    exportMdBtn.addEventListener("click", () => exportSavedNotesMarkdown(entries));
    headBtns.appendChild(exportMdBtn);
  }
  headTop.appendChild(headBtns);
  head.appendChild(headTop);

  const controls = el("div", { class: "filters", style: "margin:14px 0 0" });
  const seg = el("div", { class: "seg" });
  const qTabBtn = el("button", { type: "button", text: `收藏题目（${entries.length}）`, "aria-pressed": String(activeTab === "questions") });
  const nTabBtn = el("button", { type: "button", text: `知识点笔记墙（${totalNotesCount}）`, "aria-pressed": String(activeTab === "notes") });
  qTabBtn.addEventListener("click", () => navigate(buildHash("#/favorites", { ch: chapterId, tab: "" })));
  nTabBtn.addEventListener("click", () => navigate(buildHash("#/favorites", { ch: chapterId, tab: "notes" })));
  seg.append(qTabBtn, nTabBtn);
  controls.appendChild(seg);

  const select = el("select", { class: "select", "aria-label": "按收藏章节筛选" });
  select.appendChild(el("option", { value: "", text: "全部章节" }));
  state.meta.chapters.forEach((chapter) => {
    select.appendChild(el("option", { value: String(chapter.id), text: chapterLabel(chapter) }));
  });
  select.value = chapterId;
  select.addEventListener("change", () => navigate(buildHash("#/favorites", { ch: select.value, tab: activeTab === "notes" ? "notes" : "" })));
  controls.appendChild(select);
  head.appendChild(controls);
  container.appendChild(head);

  const numbers = questionNumbers(state.index.questions, completedChapters(state.meta));

  if (activeTab === "notes") {
    const card = el("div", { class: "card" });
    if (!allWithNotes.length) {
      card.appendChild(el("p", { class: "empty", text: "还没有收藏的知识点。做题时在解析、AI 讲解或本地笔记中划选文字，即可一键收入这里！" }));
      container.appendChild(card);
      return;
    }
    const filterInput = el("input", {
      type: "search",
      class: "setting-input",
      placeholder: "筛选已收藏的知识点关键词…",
      style: "margin-bottom:14px",
    });
    const wall = el("div", { class: "notes-wall" });
    const paintWall = () => {
      wall.innerHTML = "";
      const kw = filterInput.value.trim().toLowerCase();
      let shown = 0;
      allWithNotes.forEach((entry) => {
        const notes = storage.getQuestionNotes(entry.id).filter((n) => !kw || n.text.toLowerCase().includes(kw) || entry.stem.toLowerCase().includes(kw));
        if (!notes.length) return;
        shown += notes.length;
        const block = el("div", { class: "notes-wall-card" });
        block.appendChild(el("div", { class: "notes-wall-head" }, [
          el("a", {
            class: "notes-wall-q",
            href: questionHash(entry.id, { from: "favorites", ch: chapterId }),
            text: `${(entry.bank === "zju" || isZjuQuestionId(entry.id)) ? "浙大真题" : chapterTitleOf(entry.ch)} · ${entryNumberLabel(entry, numbers)} · ${entry.stem.slice(0, 68)}`,
          }),
        ]));
        const ul = el("ul", { class: "fav-notes", style: "margin:8px 0 0" });
        notes.forEach((item) => {
          const del = el("button", { type: "button", class: "btn ghost small fav-note-del", text: "删除", "aria-label": "删除此条知识点" });
          del.addEventListener("click", () => {
            storage.removeQuestionNote(entry.id, item.id);
            renderFavorites(params);
            showToast("已删除该条知识点");
          });
          ul.appendChild(el("li", { class: "fav-note-item" }, [
            el("span", { class: "fav-note-text", text: item.text }),
            del,
          ]));
        });
        block.appendChild(ul);
        wall.appendChild(block);
      });
      if (!shown) wall.appendChild(el("p", { class: "empty", text: "没有匹配该关键词的知识点。" }));
    };
    filterInput.addEventListener("input", paintWall);
    paintWall();
    card.append(filterInput, wall);
    container.appendChild(card);
    return;
  }

  const card = el("div", { class: "card" });
  if (!entries.length) {
    card.appendChild(el("p", { class: "empty", text: "这里还没有收藏。打开题目点“收藏”，或答错一道题后会自动加入。" }));
  } else {
    const ul = el("ul", { class: "qlist" });
    entries.forEach((entry) => {
      const notes = storage.getQuestionNotes(entry.id);
      const isZju = entry.bank === "zju" || isZjuQuestionId(entry.id);
      const row = el("div", { class: "qitem" });
      row.appendChild(el("span", { class: "no", text: entryNumberLabel(entry, numbers) }));
      row.appendChild(el("a", { class: "txt", href: questionHash(entry.id, { from: "favorites", ch: chapterId }), text: entry.stem }));
      const meta = el("span", { class: "meta" });
      if (isZju) meta.appendChild(el("a", { class: "badge is-zju", href: zjuHash(entry.setId), text: "浙大真题" }));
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

/* ------------------------------------------------------------------ */
/* 设置与同步                                                          */
/* ------------------------------------------------------------------ */
function renderSettings() {
  const container = main();
  container.innerHTML = "";
  const config = getSettings();
  const prefs = getPrefs();
  const detected = getDetectedNotesConfig();

  const head = el("div", { class: "card" });
  head.appendChild(el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 设置与同步' }));
  head.appendChild(el("h1", { text: "设置与同步" }));
  head.appendChild(el("p", { class: "sub", style: "margin-bottom:0", text: "定制刷题手感、本地 Obsidian 笔记连接与 GitHub 私有进度同步。" }));
  container.appendChild(head);

  const field = (parent, title, value, attrs = {}) => {
    const label = el("label", { class: "setting-field" });
    label.appendChild(el("span", { text: title }));
    const input = el("input", { class: "setting-input", value: value || "", ...attrs });
    label.appendChild(input);
    parent.appendChild(label);
    return input;
  };

  // 1. 刷题偏好
  const prefCard = el("form", { class: "card" });
  prefCard.appendChild(el("h2", { text: "刷题体验偏好" }));
  const makeCheck = (title, checked, onChange) => {
    const label = el("label", { class: "setting-check-row" });
    const input = el("input", { type: "checkbox" });
    input.checked = checked;
    input.addEventListener("change", () => onChange(input.checked));
    label.append(input, el("span", { text: title }));
    prefCard.appendChild(label);
    return input;
  };
  makeCheck("秒刷模式：单选题点击或按键后立即判分并展开解析", prefs.instantSubmit, (v) => {
    saveSettings({ instantSubmit: v });
    showToast(v ? "已开启秒刷模式" : "已关闭秒刷模式");
  });
  makeCheck("答对自动下一题：单选题答对后短暂停顿自动切入下一题", prefs.autoNext, (v) => {
    saveSettings({ autoNext: v });
    showToast(v ? "已开启答对自动下一题" : "已关闭答对自动下一题");
  });
  makeCheck("做错或自评仍需复习时自动收藏题目", prefs.autoStarWrong, (v) => {
    saveSettings({ autoStarWrong: v });
    showToast(v ? "已开启错题自动收藏" : "已关闭错题自动收藏");
  });
  makeCheck("AI 讲解自动结合本地 Obsidian 笔记小节上下文（推荐）", prefs.aiUseNotes, (v) => {
    saveSettings({ aiUseNotes: v });
    showToast(v ? "AI 将结合本地笔记进行讲解" : "AI 已关闭本地笔记上下文");
  });
  const goalInput = field(prefCard, "每日刷题目标（题/天）", String(prefs.dailyGoal), { type: "number", min: "1", max: "300" });
  prefCard.appendChild(el("button", { type: "submit", class: "btn small", text: "保存目标" }));
  prefCard.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = Math.min(300, Math.max(1, Number.parseInt(goalInput.value, 10) || 20));
    goalInput.value = String(val);
    saveSettings({ dailyGoal: val });
    showToast(`每日目标已设为 ${val} 题`);
  });
  container.appendChild(prefCard);

  // 2. Obsidian 笔记
  const notes = el("form", { class: "card" });
  notes.appendChild(el("h2", { text: "Obsidian 本地笔记" }));
  notes.appendChild(el("div", {
    class: `notice${detected.available ? " ok-notice" : ""}`,
    text: detected.available
      ? `✅ 本机笔记服务已直连（自动识别库名：${detected.vault || "未命名"}，相对目录：${detected.prefix || "根目录"}，共 ${detected.fileCount} 篇笔记）。无需手动配置即可在网站内直接对照阅读与搜索！`
      : "当前未连上本机笔记只读服务（127.0.0.1:8765）；在电脑运行 scripts/install-autostart.ps1 或 scripts/start.ps1 即可内嵌直读本地 Obsidian 笔记。下方设置用于手机/多设备自定义 obsidian:// 协议跳转。",
  }));
  const vault = field(notes, "库名称", config.notesVault, { placeholder: detected.vault || "例如 Obsidian" });
  const prefix = field(notes, "课程笔记在库内的相对目录", config.notesPrefix, { placeholder: detected.prefix || "例如 1大三秋冬/OS" });
  const notesActRow = el("div", { class: "actions" });
  notesActRow.appendChild(el("button", { type: "submit", class: "btn", text: "保存笔记设置" }));
  const notesPreview = el("span", { style: "display:inline-flex;gap:8px;flex-wrap:wrap" });
  const updateNotesPreview = () => {
    notesPreview.replaceChildren();
    const uri = noteLink("1-Introduction.md", state.meta);
    if (uri) notesPreview.appendChild(el("a", { class: "btn ghost", href: uri, text: "测试打开第一章笔记" }));
    notesPreview.appendChild(el("a", { class: "btn ghost obsidian-ghost", href: "#/notes/1", text: "站内预览第一章笔记" }));
  };
  notes.addEventListener("submit", (event) => {
    event.preventDefault();
    if (prefix.value.split(/[\\/]/).includes("..") || /^[A-Za-z]:/.test(prefix.value) || prefix.value.startsWith("/")) {
      showToast("请输入库内相对目录，不能使用绝对路径或上级目录");
      return;
    }
    showToast(saveSettings({ notesVault: vault.value.trim(), notesPrefix: prefix.value.trim() }) ? "笔记设置已保存" : "当前页生效，浏览器无法持久保存设置");
    updateNotesPreview();
  });
  updateNotesPreview();
  notesActRow.appendChild(notesPreview);
  notes.appendChild(notesActRow);
  container.appendChild(notes);

  // 3. GitHub 私有同步
  const form = el("form", { class: "card" });
  form.appendChild(el("h2", { text: "GitHub 私有进度同步" }));
  const repository = field(form, "私有数据仓库", config.syncRepository || "dou307/os-exercises-progress");
  const credential = field(form, "此设备的 GitHub 令牌", "", {
    type: "password",
    autocomplete: "off",
    placeholder: getToken() ? "已保存令牌，留空保留" : "仅此私有仓库的 Contents 读写权限",
  });
  form.appendChild(el("a", {
    href: "https://github.com/settings/personal-access-tokens/new",
    target: "_blank",
    rel: "noopener noreferrer",
    text: "在 GitHub 创建仅授权该私有仓库的令牌",
  }));
  form.appendChild(el("p", {
    class: "sub",
    text: "令牌默认保存在本机浏览器，不进入公开源码、导出备份或进度仓库；如在公共设备使用可勾选下方“仅本次会话”。",
  }));
  const sessionTokenLabel = el("label", { class: "setting-check-row" });
  const sessionTokenCheck = el("input", { type: "checkbox" });
  sessionTokenCheck.checked = Boolean(config.syncTokenSessionOnly);
  sessionTokenLabel.append(sessionTokenCheck, el("span", { text: "仅本次会话保存令牌（关闭标签页后清除）" }));
  form.appendChild(sessionTokenLabel);
  const autoLabel = el("label", { class: "setting-check-row" });
  const auto = el("input", { type: "checkbox" });
  auto.checked = Boolean(config.syncAuto);
  autoLabel.append(auto, el("span", { text: "连接后自动同步（作答后及重新进入页面时）" }));
  form.appendChild(autoLabel);
  const result = el("p", { id: "syncStatus", role: "status", class: "notice", text: syncStatus() });
  form.appendChild(result);
  const actions = el("div", { class: "actions" });
  const connect = el("button", { type: "submit", class: "btn primary", text: "保存并立即同步" });
  actions.appendChild(connect);
  const disconnect = el("button", { type: "button", class: "btn ghost", text: "断开本次连接" });
  disconnect.addEventListener("click", () => {
    setToken("");
    saveSettings({ syncAuto: false });
    auto.checked = false;
    credential.placeholder = "仅此私有仓库的 Contents 读写权限";
    result.textContent = "已断开，本机学习记录保留";
  });
  actions.appendChild(disconnect);
  form.appendChild(actions);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository.value.trim())) { result.textContent = "仓库格式应为 账号/仓库名"; return; }
    const sessionOnly = sessionTokenCheck.checked;
    saveSettings({ syncRepository: repository.value.trim(), syncAuto: auto.checked, syncTokenSessionOnly: sessionOnly });
    if (credential.value.trim()) setToken(credential.value, sessionOnly);
    else if (getToken()) setToken(getToken(), sessionOnly);
    credential.value = "";
    credential.placeholder = getToken() ? "已保存令牌，留空保留" : "仅此私有仓库的 Contents 读写权限";
    connect.disabled = true;
    try { await syncNow(); } catch { /* 具体失败由同步状态区显示 */ }
    finally { connect.disabled = false; }
  });
  container.appendChild(form);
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
    a.appendChild(el("span", { class: "meta" }, [el("span", { class: "badge", text: "打开 ↗" })]));
    li.appendChild(a);
    ul.appendChild(li);
  });
  card.appendChild(ul);
  container.appendChild(card);
}

/* ------------------------------------------------------------------ */
/* 路由与启动                                                          */
/* ------------------------------------------------------------------ */
let currentActiveNav = "home";

async function route() {
  const version = ++state.routeVersion;
  const isCurrent = () => state.routeVersion === version;
  setQuestionProgress();
  setSelectionPopoverQuestion(null);
  if (state.dispose) {
    try { state.dispose(); } catch {}
    state.dispose = null;
  }
  hideChapterQuestionToc();

  let name, params;
  const container = main();
  try {
    ({ name, params } = parseHash());
    if (name === "home") { currentActiveNav = "home"; renderNav("home"); await renderHome(); }
    else if (name === "chapter") {
      currentActiveNav = params.chapterId;
      renderNav(params.chapterId);
      const dispose = await renderChapter(params.chapterId, params);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "practice") {
      currentActiveNav = params.chapterId;
      renderNav(params.chapterId);
      const chapter = chapterMeta(params.chapterId);
      if (!chapter || !chapter.counts.total) { await renderChapter(params.chapterId); return; }
      container.innerHTML = "";
      const dispose = await renderPlayer(container, params, isCurrent);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "zju") {
      currentActiveNav = "zju";
      renderNav("zju");
      renderZjuHub(params);
    }
    else if (name === "zju-practice") {
      currentActiveNav = "zju";
      renderNav("zju");
      container.innerHTML = "";
      const dispose = await renderZjuPractice(params, isCurrent);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "topic") {
      currentActiveNav = "notes";
      renderNav("notes");
      container.innerHTML = "";
      const dispose = await renderTopicPractice(params, isCurrent);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "queue") {
      const navKey = params.mode === "favorites"
        ? "favorites"
        : (params.mode === "wrong"
          ? "review"
          : (params.mode === "due" ? "plan" : (params.ch || "home")));
      currentActiveNav = navKey;
      renderNav(navKey);
      container.innerHTML = "";
      const dispose = await renderQueueRoute(params, isCurrent);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "question") {
      currentActiveNav = null;
      renderNav(null);
      const dispose = await renderQuestion(params.id, isCurrent, params);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "notes") {
      currentActiveNav = "notes";
      renderNav("notes");
      const dispose = await renderNotesPage(container, params, { meta: state.meta, index: state.index, topics: state.topics }, isCurrent);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "review") { currentActiveNav = "review"; renderNav("review"); await renderReview(params); }
    else if (name === "favorites") { currentActiveNav = "favorites"; renderNav("favorites"); renderFavorites(params); }
    else if (name === "plan") {
      currentActiveNav = "plan";
      renderNav("plan");
      renderPlanPage(container, {
        meta: state.meta,
        index: state.index,
        topics: state.topics,
        onUpdate: () => renderNav("plan"),
      });
    }
    else if (name === "exam") {
      currentActiveNav = "exam";
      renderNav("exam");
      const dispose = await renderExam(container, { meta: state.meta, index: state.index, params }, isCurrent);
      if (!isCurrent()) { if (dispose) dispose(); return; }
      state.dispose = dispose;
    }
    else if (name === "stats") {
      currentActiveNav = "stats";
      renderNav("stats");
      await renderStats(container, { meta: state.meta, index: state.index, topics: state.topics });
    }
    else if (name === "settings") { currentActiveNav = "settings"; renderNav("settings"); renderSettings(); }
    else if (name === "search") { currentActiveNav = null; renderNav(null); await renderSearch(container, params, isCurrent); }
    else if (name === "source") { currentActiveNav = "source"; renderNav("source"); renderSource(); }
    else {
      currentActiveNav = null;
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
  const searchInput = document.getElementById("searchInput");
  if (searchInput) searchInput.value = name === "search" ? (params.q || "") : "";
  if (name !== "practice" && name !== "zju-practice" && name !== "queue" && name !== "topic") {
    container.focus({ preventScroll: true });
  }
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
    state.zju = await getZjuExams();
    state.zjuEntries = await getZjuIndexEntries();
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
  applyLayoutPrefs();
  storage.init(state.meta.datasetVersion, showStorageWarning, state.index.questions);
  initSync(state.index.questions, (text) => {
    const target = document.getElementById("syncStatus");
    if (target) target.textContent = text;
  });
  window.__osExercises = { storage, meta: state.meta };
  if (!storage.isPersistent()) {
    showStorageWarning(storage.storageFailure());
  }

  // 静默探测本机 Obsidian 笔记服务状态（不阻塞首屏）
  checkNotesHealth().then(() => {
    paintNotesStatusIndicator();
    renderNav(currentActiveNav);
  });

  document.querySelector(".skip-link").addEventListener("click", (event) => {
    event.preventDefault(); main().focus(); main().scrollIntoView({ block: "start" });
  });

  document.getElementById("navToggle").addEventListener("click", () => {
    const open = document.body.classList.toggle("nav-open");
    document.getElementById("navToggle").setAttribute("aria-expanded", String(open));
  });
  document.getElementById("sidebarCollapseBtn")?.addEventListener("click", toggleSidebarCollapsed);
  document.getElementById("focusToggle")?.addEventListener("click", toggleFocusMode);

  // 全局命令面板
  state.palette = initCommandPalette({
    getState: () => ({ meta: state.meta, index: state.index, topics: state.topics }),
    onAction: (actionId) => {
      if (actionId === "toggle-theme") {
        const label = cycleTheme();
        showToast(`主题：${label}`);
      } else if (actionId === "toggle-focus") {
        toggleFocusMode();
      } else if (actionId === "toggle-instant") {
        const next = !getPrefs().instantSubmit;
        saveSettings({ instantSubmit: next });
        showToast(next ? "已开启秒刷模式" : "已关闭秒刷模式");
      } else if (actionId === "open-shortcuts") {
        openShortcutsHelp();
      } else if (actionId === "sync-now") {
        syncNow().catch(() => {});
      }
    },
  });
  document.getElementById("cmdPaletteTrigger")?.addEventListener("click", () => {
    state.palette?.open(document.getElementById("searchInput")?.value || "");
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
  window.addEventListener("os-exercises:changed", () => {
    renderNav(currentActiveNav);
  });
  window.addEventListener("os-exercises:synced", () => {
    const current = parseHash().name;
    if (["home", "plan", "chapter", "zju", "favorites", "review", "stats"].includes(current)) route();
  });

  initTheme();
  initShortcuts({
    onToggleFocus: toggleFocusMode,
    onToggleSidebar: toggleSidebarCollapsed,
    onOpenPalette: (q) => state.palette?.open(q),
  });
  await route();
  resumeSync();
}

boot();
