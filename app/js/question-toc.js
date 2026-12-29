/** 右侧智慧工作台：上方为可折叠/可筛选/可上下拖高的本章题目目录，下方为「AI 助手 / Obsidian 笔记」双 Tab（窄屏抽屉为三 Tab）。 */

import * as storage from "./storage.js";
import { questionGroup, questionNumbers } from "./numbering.js";
import { questionHash } from "./router.js";
import { SCOPE_TEXT } from "./tiers.js";
import { mountAiPanel } from "./ai-panel.js";
import { mountNotesPane } from "./notes-view.js";

const RAIL_WIDTH_KEY = "os-exercises:rail-width";
const TOC_HEIGHT_KEY = "os-exercises:toc-height-pct";
const TOC_COLLAPSED_KEY = "os-exercises:toc-collapsed";
const DEFAULT_TOC_HEIGHT_PCT = 36;
const MIN_TOC_HEIGHT_PCT = 15;
const MAX_TOC_HEIGHT_PCT = 80;
const MIN_WORK_HEIGHT_PX = 180;

const GROUPS = [
  { key: "core", label: SCOPE_TEXT.core },
  { key: "later", label: SCOPE_TEXT.later },
  { key: "supplement", label: SCOPE_TEXT.supplement },
  { key: "disputed", label: "待核对" },
];

let activeController = null;

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    Object.entries(attrs).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else node.setAttribute(key, value);
    });
  }
  (children || []).forEach((child) => node.appendChild(child));
  return node;
}

function statusFor(id) {
  const record = storage.getAnswer(id);
  if (!record || !(record.attempts > 0)) return { key: "todo", text: "未作答" };
  if (record.correct === true || record.selfAssessment === "got") return { key: "right", text: "已答对" };
  if (record.correct === false || record.selfAssessment === "review") return { key: "wrong", text: "需复习" };
  return { key: "neutral", text: "已查看" };
}

function setDrawer(open) {
  document.body.classList.toggle("toc-open", open);
  document.getElementById("tocToggle")?.setAttribute("aria-expanded", String(open));
}

function scrollCurrentIntoView(container, active) {
  if (!container || !active) return;
  requestAnimationFrame(() => {
    const hostBox = container.getBoundingClientRect();
    const activeBox = active.getBoundingClientRect();
    const offset = activeBox.top - hostBox.top - (container.clientHeight - activeBox.height) / 2;
    container.scrollTop = Math.max(0, container.scrollTop + offset);
  });
}

function restoreRailWidth() {
  try {
    const saved = Number(localStorage.getItem(RAIL_WIDTH_KEY));
    if (Number.isFinite(saved) && saved >= 280 && saved <= 620) {
      document.documentElement.style.setProperty("--rail-width", `${saved}px`);
    }
  } catch {}
}

function clampTocPct(pct, minPct = MIN_TOC_HEIGHT_PCT, maxPct = MAX_TOC_HEIGHT_PCT) {
  const lo = Math.min(minPct, maxPct);
  const hi = Math.max(minPct, maxPct);
  return Math.round(Math.max(lo, Math.min(hi, pct)) * 100) / 100;
}

function readTocHeightPct() {
  try {
    const raw = localStorage.getItem(TOC_HEIGHT_KEY);
    if (raw === null || raw === "") return DEFAULT_TOC_HEIGHT_PCT;
    const saved = Number(raw);
    if (Number.isFinite(saved) && saved >= MIN_TOC_HEIGHT_PCT && saved <= MAX_TOC_HEIGHT_PCT) {
      return clampTocPct(saved);
    }
  } catch {}
  return DEFAULT_TOC_HEIGHT_PCT;
}

function restoreTocHeight() {
  const pct = readTocHeightPct();
  if (pct === DEFAULT_TOC_HEIGHT_PCT) {
    document.documentElement.style.removeProperty("--toc-height");
  } else {
    document.documentElement.style.setProperty("--toc-height", `${pct}%`);
  }
  return pct;
}

function readTocCollapsed() {
  try {
    return localStorage.getItem(TOC_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeTocCollapsed(flag) {
  try {
    localStorage.setItem(TOC_COLLAPSED_KEY, flag ? "1" : "0");
  } catch {}
}

export function openRightPanel(tab = "notes", { topicId = "", askText = "" } = {}) {
  if (!activeController) return false;
  activeController.activate(tab, { topicId, askText });
  return true;
}

export function hideChapterQuestionToc() {
  const host = document.getElementById("questionToc");
  activeController = null;
  if (!host) return;
  if (host._dispose) {
    host._dispose();
    host._dispose = null;
  }
  delete host.dataset.railTab;
  delete host.dataset.workTab;
  host.replaceChildren();
  host.hidden = true;
  document.body.classList.remove("question-toc-open");
  setDrawer(false);
}

/**
 * @param {{chapterId: string, chapterTitle: string, questions: object[], completed: Set<string>, currentId: string, currentQuestion?: object, topics?: Map, meta?: object, sequential?: boolean, tocTitle?: string, linkParams?: object}} options
 */
export function showChapterQuestionToc({ chapterId, chapterTitle, questions, completed, currentId, currentQuestion, topics, meta, sequential = false, tocTitle = "", linkParams = {} }) {
  const host = document.getElementById("questionToc");
  if (!host) return;
  if (host._dispose) {
    host._dispose();
    host._dispose = null;
  }

  restoreRailWidth();
  let currentTocPct = restoreTocHeight();
  host.hidden = false;
  host.dataset.railTab = "toc";
  host.dataset.workTab = "ai";
  host.replaceChildren();
  document.body.classList.add("question-toc-open");
  setDrawer(false);

  const controller = new AbortController();
  const { signal } = controller;

  // 桌面端左侧拖拽调宽手柄
  const resizer = el("div", {
    class: "rail-resizer",
    role: "separator",
    "aria-orientation": "vertical",
    "aria-label": "拖拽调节右侧工具栏宽度",
    title: "拖拽调节宽度（双击重置）",
  });
  let dragging = false;
  const onPointerMove = (e) => {
    if (!dragging) return;
    const width = Math.min(620, Math.max(280, Math.round(window.innerWidth - e.clientX - 16)));
    document.documentElement.style.setProperty("--rail-width", `${width}px`);
  };
  const onPointerUp = () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove("is-resizing-rail");
    const val = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--rail-width"), 10);
    if (Number.isFinite(val)) {
      try { localStorage.setItem(RAIL_WIDTH_KEY, String(val)); } catch {}
    }
  };
  resizer.addEventListener("pointerdown", (e) => {
    if (window.innerWidth <= 1180) return;
    if (e.button !== undefined && e.button !== 0) return;
    dragging = true;
    document.body.classList.add("is-resizing-rail");
    e.preventDefault();
  }, { signal });
  resizer.addEventListener("dblclick", () => {
    document.documentElement.style.removeProperty("--rail-width");
    try { localStorage.removeItem(RAIL_WIDTH_KEY); } catch {}
  }, { signal });
  window.addEventListener("pointermove", onPointerMove, { signal });
  window.addEventListener("pointerup", onPointerUp, { signal });
  window.addEventListener("pointercancel", onPointerUp, { signal });
  window.addEventListener("blur", onPointerUp, { signal });
  host.appendChild(resizer);

  const numbers = sequential
    ? new Map(questions.map((question, idx) => [question.id, idx + 1]))
    : questionNumbers(questions, completed);
  const activeGroups = sequential ? [{ key: "all", label: "本套试卷" }] : GROUPS;
  const grouped = new Map(activeGroups.map((group) => [group.key, []]));
  questions.forEach((question) => {
    const group = sequential ? "all" : questionGroup(question, completed);
    if (grouped.has(group)) grouped.get(group).push(question);
  });

  // 窄屏（<=1180px）抽屉顶部三 Tab 切换
  const tabs = el("div", { class: "rail-tabs", role: "tablist", "aria-label": "右侧工具切换" });
  const tocTab = el("button", { type: "button", class: "rail-tab", role: "tab", "aria-selected": "true", "data-tab": "toc", text: "题目目录" });
  const notesTab = el("button", { type: "button", class: "rail-tab", role: "tab", "aria-selected": "false", "data-tab": "notes", text: "本地笔记" });
  const aiTab = el("button", { type: "button", class: "rail-tab", role: "tab", "aria-selected": "false", "data-tab": "ai", text: "AI 讲解" });

  // 桌面端下方工作区 Tab（AI 助手 / Obsidian 笔记）
  const workTabs = el("div", { class: "work-tabs", role: "tablist", "aria-label": "助手与笔记切换" });
  const workAiBtn = el("button", { type: "button", class: "work-tab", role: "tab", "aria-selected": "true", "data-work-tab": "ai", text: "✨ AI 助手" });
  const workNotesBtn = el("button", { type: "button", class: "work-tab", role: "tab", "aria-selected": "false", "data-work-tab": "notes", text: "📓 本地笔记" });

  const switchMobileTab = (next) => {
    host.dataset.railTab = next;
    tocTab.setAttribute("aria-selected", String(next === "toc"));
    notesTab.setAttribute("aria-selected", String(next === "notes"));
    aiTab.setAttribute("aria-selected", String(next === "ai"));
    if (next === "ai" || next === "notes") switchWorkTab(next);
  };

  let notesMounted = false;
  let disposeNotes = () => {};
  const notesPane = el("section", { class: "notes-pane", "aria-label": "本地 Obsidian 笔记" });
  const aiPane = el("section", { class: "ai-pane", "aria-label": "AI 快捷讲解" });

  const ensureNotesMounted = (initialTopicId = "") => {
    if (!notesMounted && currentQuestion) {
      notesMounted = true;
      disposeNotes = mountNotesPane(notesPane, {
        question: currentQuestion,
        meta,
        topics,
        initialTopicId,
        onAskAiSelection: (text) => {
          openRightPanel("ai", { askText: text });
        },
      }) || (() => {});
    } else if (initialTopicId && typeof notesPane._focusTopic === "function") {
      notesPane._focusTopic(initialTopicId);
    }
  };

  const switchWorkTab = (next) => {
    host.dataset.workTab = next;
    workAiBtn.setAttribute("aria-selected", String(next === "ai"));
    workNotesBtn.setAttribute("aria-selected", String(next === "notes"));
    if (next === "notes") ensureNotesMounted();
  };

  tocTab.addEventListener("click", () => switchMobileTab("toc"));
  notesTab.addEventListener("click", () => switchMobileTab("notes"));
  aiTab.addEventListener("click", () => switchMobileTab("ai"));
  tabs.append(tocTab, notesTab, aiTab);
  host.appendChild(tabs);

  // 上方：可折叠/可筛选题目目录
  const headingText = tocTitle || "本章题目目录";
  const tocPane = el("section", { class: "toc-pane", "aria-label": headingText });
  const head = el("header", { class: "question-toc-head" });
  const titleRow = el("div", { class: "question-toc-title-row" });
  titleRow.appendChild(el("h2", { text: headingText }));
  const collapseBtn = el("button", {
    type: "button",
    class: "btn ghost small toc-collapse-btn",
    text: "收起",
    "aria-expanded": "true",
    "aria-label": "收起或展开本章题目目录",
  });
  titleRow.appendChild(collapseBtn);
  head.appendChild(titleRow);
  head.appendChild(el("p", { class: "question-toc-chapter", text: chapterTitle }));
  const progressRow = el("div", { class: "question-toc-meta-row" });
  const progress = el("p", { class: "question-toc-progress" });
  const filterWrap = el("div", { class: "toc-mini-filters", role: "group", "aria-label": "目录筛选" });
  let tocFilter = "all";
  const filterBtns = [
    { key: "all", label: "全部" },
    { key: "todo", label: "未做" },
    { key: "wrong", label: "错题" },
    { key: "fav", label: "收藏" },
  ].map(({ key, label }) => {
    const b = el("button", {
      type: "button",
      class: `toc-filter-btn${key === "all" ? " is-active" : ""}`,
      text: label,
      "data-filter": key,
    });
    b.addEventListener("click", () => {
      tocFilter = key;
      filterBtns.forEach((btn) => btn.classList.toggle("is-active", btn.dataset.filter === key));
      update();
    });
    filterWrap.appendChild(b);
    return b;
  });
  progressRow.append(progress, filterWrap);
  head.appendChild(progressRow);
  tocPane.appendChild(head);

  const body = el("div", { class: "question-toc-body" });
  const links = [];
  const groupSections = [];
  activeGroups.forEach((group) => {
    const items = grouped.get(group.key);
    if (!items.length) return;
    const section = el("section", { class: "question-toc-group" });
    const countSpan = el("span", { class: "question-toc-count", text: String(items.length) });
    section.appendChild(el("h3", null, [
      el("span", { text: group.label }),
      countSpan,
    ]));
    const grid = el("div", { class: "question-toc-grid" });
    const sectionLinks = [];
    items.forEach((question) => {
      const link = el("a", {
        class: "question-toc-link",
        href: questionHash(question.id, linkParams),
        "data-qid": question.id,
        "aria-current": question.id === currentId ? "page" : null,
      });
      link.appendChild(el("span", { text: String(numbers.get(question.id)) }));
      grid.appendChild(link);
      const itemRef = { link, question, number: numbers.get(question.id), groupLabel: group.label };
      links.push(itemRef);
      sectionLinks.push(itemRef);
    });
    section.appendChild(grid);
    body.appendChild(section);
    groupSections.push({ section, countSpan, items: sectionLinks });
  });
  tocPane.appendChild(body);
  host.appendChild(tocPane);

  // 目录与下方工作区之间的上下拖拽分隔条（仅桌面端显示）
  const splitResizer = el("div", {
    class: "rail-split-resizer",
    role: "separator",
    "aria-orientation": "horizontal",
    "aria-label": "上下拖动调整题目目录与下方助手高度",
    "aria-valuemin": String(MIN_TOC_HEIGHT_PCT),
    "aria-valuemax": String(MAX_TOC_HEIGHT_PCT),
    "aria-valuenow": String(Math.round(currentTocPct)),
    tabindex: "0",
    title: "上下拖动调整目录与下方工作区高度（双击恢复默认）",
  });

  function getTocPctBounds() {
    const hostH = host.getBoundingClientRect().height;
    if (!hostH || hostH < 120) {
      return { minPct: MIN_TOC_HEIGHT_PCT, maxPct: MAX_TOC_HEIGHT_PCT };
    }
    const headH = head.getBoundingClientRect().height || 84;
    const splitH = splitResizer.getBoundingClientRect().height || 9;
    const minWorkPx = Math.min(MIN_WORK_HEIGHT_PX, hostH * 0.5);
    const desiredMinTocPx = Math.max(108, Math.round(headH + 28));
    const minTocPx = Math.min(desiredMinTocPx, hostH * 0.35);
    const maxTocPx = Math.max(minTocPx, hostH - splitH - minWorkPx);
    const rawMinPct = Math.max(MIN_TOC_HEIGHT_PCT, (minTocPx / hostH) * 100);
    const rawMaxPct = Math.min(MAX_TOC_HEIGHT_PCT, (maxTocPx / hostH) * 100);
    return {
      minPct: Math.min(rawMinPct, rawMaxPct),
      maxPct: Math.max(rawMinPct, rawMaxPct),
    };
  }

  function applyTocPct(pct, { persist = true } = {}) {
    const { minPct, maxPct } = getTocPctBounds();
    currentTocPct = clampTocPct(pct, minPct, maxPct);
    document.documentElement.style.setProperty("--toc-height", `${currentTocPct}%`);
    splitResizer.setAttribute("aria-valuenow", String(Math.round(currentTocPct)));
    if (persist) {
      try { localStorage.setItem(TOC_HEIGHT_KEY, String(currentTocPct)); } catch {}
    }
  }

  function resetTocPct() {
    currentTocPct = DEFAULT_TOC_HEIGHT_PCT;
    document.documentElement.style.removeProperty("--toc-height");
    splitResizer.setAttribute("aria-valuenow", String(DEFAULT_TOC_HEIGHT_PCT));
    try { localStorage.removeItem(TOC_HEIGHT_KEY); } catch {}
  }

  splitResizer.addEventListener("pointerdown", (startEvent) => {
    if (window.innerWidth <= 1180 || tocPane.classList.contains("is-collapsed")) return;
    if (startEvent.button !== undefined && startEvent.button !== 0) return;
    startEvent.preventDefault();
    document.body.classList.add("is-resizing-rail-split");
    splitResizer.classList.add("is-dragging");
    const hostRect = host.getBoundingClientRect();
    const splitH = splitResizer.getBoundingClientRect().height || 9;
    const pointerId = startEvent.pointerId;
    if (splitResizer.setPointerCapture && pointerId !== undefined) {
      try { splitResizer.setPointerCapture(pointerId); } catch {}
    }
    const onSplitMove = (ev) => {
      if (!hostRect.height) return;
      const nextPx = ev.clientY - hostRect.top - splitH / 2;
      applyTocPct((nextPx / hostRect.height) * 100, { persist: true });
    };
    const onSplitUp = () => {
      document.body.classList.remove("is-resizing-rail-split");
      splitResizer.classList.remove("is-dragging");
      if (splitResizer.releasePointerCapture && pointerId !== undefined) {
        try { splitResizer.releasePointerCapture(pointerId); } catch {}
      }
      window.removeEventListener("pointermove", onSplitMove);
      window.removeEventListener("pointerup", onSplitUp);
      window.removeEventListener("pointercancel", onSplitUp);
      window.removeEventListener("blur", onSplitUp);
    };
    window.addEventListener("pointermove", onSplitMove, { signal });
    window.addEventListener("pointerup", onSplitUp, { signal });
    window.addEventListener("pointercancel", onSplitUp, { signal });
    window.addEventListener("blur", onSplitUp, { signal });
  }, { signal });

  splitResizer.addEventListener("dblclick", (ev) => {
    if (window.innerWidth <= 1180 || tocPane.classList.contains("is-collapsed")) return;
    ev.preventDefault();
    resetTocPct();
  }, { signal });

  splitResizer.addEventListener("keydown", (ev) => {
    if (window.innerWidth <= 1180 || tocPane.classList.contains("is-collapsed")) return;
    const step = ev.shiftKey ? 8 : 4;
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      ev.stopPropagation();
      applyTocPct(currentTocPct - step, { persist: true });
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      ev.stopPropagation();
      applyTocPct(currentTocPct + step, { persist: true });
    } else if (ev.key === "Home") {
      ev.preventDefault();
      ev.stopPropagation();
      const { minPct } = getTocPctBounds();
      applyTocPct(minPct, { persist: true });
    } else if (ev.key === "End") {
      ev.preventDefault();
      ev.stopPropagation();
      const { maxPct } = getTocPctBounds();
      applyTocPct(maxPct, { persist: true });
    } else if (ev.key === "Enter" || ev.key === "0") {
      ev.preventDefault();
      ev.stopPropagation();
      resetTocPct();
    }
  }, { signal });

  window.addEventListener("resize", () => {
    if (window.innerWidth <= 1180 || tocPane.classList.contains("is-collapsed")) return;
    if (!document.documentElement.style.getPropertyValue("--toc-height")) return;
    applyTocPct(currentTocPct, { persist: false });
  }, { signal });

  host.appendChild(splitResizer);

  const applyCollapsed = (collapsed) => {
    tocPane.classList.toggle("is-collapsed", collapsed);
    collapseBtn.textContent = collapsed ? "展开" : "收起";
    collapseBtn.setAttribute("aria-expanded", String(!collapsed));
  };
  if (readTocCollapsed()) applyCollapsed(true);

  collapseBtn.addEventListener("click", () => {
    const collapsed = !tocPane.classList.contains("is-collapsed");
    applyCollapsed(collapsed);
    writeTocCollapsed(collapsed);
  }, { signal });

  // 下方：AI 助手 & Obsidian 笔记 双工作区
  const workspace = el("div", { class: "rail-workspace" });
  workAiBtn.addEventListener("click", () => switchWorkTab("ai"));
  workNotesBtn.addEventListener("click", () => switchWorkTab("notes"));
  workTabs.append(workAiBtn, workNotesBtn);
  workspace.append(workTabs, aiPane, notesPane);
  host.appendChild(workspace);

  const disposeAi = currentQuestion
    ? mountAiPanel(aiPane, { question: currentQuestion, topics, meta })
    : () => {};

  const update = () => {
    const answered = questions.filter((question) => {
      const record = storage.getAnswer(question.id);
      return Boolean(record && record.attempts > 0);
    }).length;
    progress.textContent = `已作答 ${answered} / ${questions.length} 道`;
    links.forEach(({ link, question, number, groupLabel }) => {
      const status = statusFor(question.id);
      const fav = storage.isFavorite(question.id);
      link.dataset.status = status.key;
      link.classList.toggle("is-fav", fav);
      link.title = `${groupLabel} · 第 ${number} 题 · ${status.text}${fav ? " · 已收藏" : ""}`;
      link.setAttribute("aria-label", `${groupLabel}，第 ${number} 题，${status.text}`);

      let visible = true;
      if (tocFilter === "todo") visible = status.key === "todo";
      else if (tocFilter === "wrong") visible = status.key === "wrong";
      else if (tocFilter === "fav") visible = fav;
      link.hidden = !visible;
    });
    groupSections.forEach(({ section, countSpan, items }) => {
      const shown = items.filter((item) => !item.link.hidden).length;
      section.hidden = shown === 0;
      countSpan.textContent = tocFilter === "all" ? String(items.length) : `${shown}/${items.length}`;
    });
  };
  update();

  activeController = {
    activate(tab, { topicId = "", askText = "" } = {}) {
      if (window.innerWidth <= 1180) {
        setDrawer(true);
        switchMobileTab(tab);
      } else {
        if (tab === "notes" || tab === "ai") {
          switchWorkTab(tab);
        }
      }
      if (tab === "notes") {
        ensureNotesMounted(topicId);
      } else if (tab === "ai" && askText) {
        const askFn = (disposeAi && disposeAi.ask) || aiPane._askAi;
        if (typeof askFn === "function") askFn(askText);
      }
    },
  };

  const changed = () => update();
  window.addEventListener("os-exercises:changed", changed, { signal });
  host._dispose = () => {
    controller.abort();
    document.body.classList.remove("is-resizing-rail", "is-resizing-rail-split");
    try { if (typeof disposeAi === "function") disposeAi(); } catch {}
    try { if (typeof disposeNotes === "function") disposeNotes(); } catch {}
    if (activeController) activeController = null;
  };

  const active = body.querySelector('[aria-current="page"]');
  scrollCurrentIntoView(body, active);
}
