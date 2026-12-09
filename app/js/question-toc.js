/** 右侧栏：上方为可折叠/可滚动本章题目目录，下方为极简 AI 快捷讲解窗口。 */

import * as storage from "./storage.js";
import { questionGroup, questionNumbers } from "./numbering.js";
import { questionHash } from "./router.js";
import { SCOPE_TEXT } from "./tiers.js";
import { mountAiPanel } from "./ai-panel.js";

const GROUPS = [
  { key: "core", label: SCOPE_TEXT.core },
  { key: "later", label: SCOPE_TEXT.later },
  { key: "supplement", label: SCOPE_TEXT.supplement },
  { key: "disputed", label: "待核对" },
];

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

export function hideChapterQuestionToc() {
  const host = document.getElementById("questionToc");
  if (!host) return;
  if (host._dispose) {
    host._dispose();
    host._dispose = null;
  }
  delete host.dataset.railTab;
  host.replaceChildren();
  host.hidden = true;
  document.body.classList.remove("question-toc-open");
  setDrawer(false);
}

/**
 * @param {{chapterId: string, chapterTitle: string, questions: object[], completed: Set<string>, currentId: string, currentQuestion?: object, topics?: Map}} options
 */
export function showChapterQuestionToc({ chapterId, chapterTitle, questions, completed, currentId, currentQuestion, topics }) {
  const host = document.getElementById("questionToc");
  if (!host) return;
  if (host._dispose) {
    host._dispose();
    host._dispose = null;
  }

  host.hidden = false;
  host.dataset.railTab = "toc";
  host.replaceChildren();
  document.body.classList.add("question-toc-open");
  setDrawer(false);

  const numbers = questionNumbers(questions, completed);
  const grouped = new Map(GROUPS.map((group) => [group.key, []]));
  questions.forEach((question) => {
    const group = questionGroup(question, completed);
    if (grouped.has(group)) grouped.get(group).push(question);
  });

  // 窄屏（<=1180px）抽屉顶部 Tab 切换
  const tabs = el("div", { class: "rail-tabs", role: "tablist", "aria-label": "右侧工具切换" });
  const tocTab = el("button", { type: "button", class: "rail-tab", role: "tab", "aria-selected": "true", "data-tab": "toc", text: "题目目录" });
  const aiTab = el("button", { type: "button", class: "rail-tab", role: "tab", "aria-selected": "false", "data-tab": "ai", text: "AI 讲解" });
  const switchTab = (next) => {
    host.dataset.railTab = next;
    tocTab.setAttribute("aria-selected", String(next === "toc"));
    aiTab.setAttribute("aria-selected", String(next === "ai"));
  };
  tocTab.addEventListener("click", () => switchTab("toc"));
  aiTab.addEventListener("click", () => switchTab("ai"));
  tabs.append(tocTab, aiTab);
  host.appendChild(tabs);

  // 上方：可折叠/可滚动题目目录
  const tocPane = el("section", { class: "toc-pane", "aria-label": "本章题目目录" });
  const head = el("header", { class: "question-toc-head" });
  const titleRow = el("div", { class: "question-toc-title-row" });
  titleRow.appendChild(el("h2", { text: "本章题目目录" }));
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
  const progress = el("p", { class: "question-toc-progress" });
  head.appendChild(progress);
  tocPane.appendChild(head);

  const body = el("div", { class: "question-toc-body" });
  const links = [];
  GROUPS.forEach((group) => {
    const items = grouped.get(group.key);
    if (!items.length) return;
    const section = el("section", { class: "question-toc-group" });
    section.appendChild(el("h3", null, [
      el("span", { text: group.label }),
      el("span", { class: "question-toc-count", text: String(items.length) }),
    ]));
    const grid = el("div", { class: "question-toc-grid" });
    items.forEach((question) => {
      const link = el("a", {
        class: "question-toc-link",
        href: questionHash(question.id),
        "data-qid": question.id,
        "aria-current": question.id === currentId ? "page" : null,
      });
      link.appendChild(el("span", { text: String(numbers.get(question.id)) }));
      grid.appendChild(link);
      links.push({ link, question, number: numbers.get(question.id), groupLabel: group.label });
    });
    section.appendChild(grid);
    body.appendChild(section);
  });
  tocPane.appendChild(body);
  host.appendChild(tocPane);

  collapseBtn.addEventListener("click", () => {
    const collapsed = tocPane.classList.toggle("is-collapsed");
    collapseBtn.textContent = collapsed ? "展开" : "收起";
    collapseBtn.setAttribute("aria-expanded", String(!collapsed));
  });

  // 下方：AI 快捷讲解面板
  const aiPane = el("section", { class: "ai-pane", "aria-label": "AI 快捷讲解" });
  host.appendChild(aiPane);
  const disposeAi = currentQuestion
    ? mountAiPanel(aiPane, { question: currentQuestion, topics })
    : () => {};

  const update = () => {
    const answered = questions.filter((question) => {
      const record = storage.getAnswer(question.id);
      return Boolean(record && record.attempts > 0);
    }).length;
    progress.textContent = `已作答 ${answered} / ${questions.length} 道`;
    links.forEach(({ link, question, number, groupLabel }) => {
      const status = statusFor(question.id);
      link.dataset.status = status.key;
      link.title = `${groupLabel} · 第 ${number} 题 · ${status.text}`;
      link.setAttribute("aria-label", `${groupLabel}，第 ${number} 题，${status.text}`);
    });
  };
  update();

  const changed = () => update();
  window.addEventListener("os-exercises:changed", changed);
  host._dispose = () => {
    window.removeEventListener("os-exercises:changed", changed);
    disposeAi();
  };

  const active = body.querySelector('[aria-current="page"]');
  scrollCurrentIntoView(body, active);
}
