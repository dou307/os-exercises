/** 题库、本地笔记和常用操作的统一入口。 */
import * as storage from "./storage.js";
import { searchLocalNotes } from "./notes-client.js";
import { buildHash, navigate, notesHash, questionHash, queueHash, topicHash } from "./router.js";
import { questionNumbers } from "./numbering.js";
import { completedChapters } from "./tiers.js";
import { topicTitle } from "./questions.js";
import { highlightInto, searchTerms } from "./search.js";
import { headingSlug } from "./markdown.js";

let disposePrevious;

function commands() {
  const last = storage.getUI().lastQuestionId;
  const wrong = storage.wrongIds().length;
  const review = storage.reviewEntries().length;
  const shortcuts = [
    { title: "24 天零基础期末冲刺路线图", detail: "每日任务、14 关通关蓝图与倒计时", href: "#/plan" },
    { title: "浙大 OS 期末真题与作业", detail: "历年回忆卷、伍赛作业、寿黎但与季江民小测", href: "#/zju" },
    { title: "艾宾浩斯今日到期防遗忘复习", detail: "按遗忘曲线自动捞回错题与巩固题", href: queueHash({ mode: "due" }) },
    { title: "连续刷全部错题", detail: `${wrong} 道错题` + (review > wrong ? ` · 另有 ${review - wrong} 道自评待复习` : ""),
      href: queueHash({ mode: "wrong" }) },
    { title: "进入 Obsidian 笔记库", href: notesHash() },
    { title: "模拟考试", href: "#/exam" },
    { title: "学习统计与薄弱点", href: "#/stats" },
  ];
  if (last) shortcuts.unshift({ title: "继续上次题目", href: questionHash(last) });
  const actions = [
    { title: "切换深浅主题", keywords: "外观 亮色 暗色 深色 浅色 夜间", action: "toggle-theme" },
    { title: "切换专注模式", keywords: "专心", action: "toggle-focus" },
    { title: "切换秒刷模式", keywords: "即时提交 自动提交", action: "toggle-instant" },
    { title: "查看键盘快捷键", keywords: "帮助", action: "open-shortcuts" },
  ];
  return { shortcuts, actions };
}

function findGroups({ meta, index, topics, zjuEntries = [] }, q, terms) {
  const { shortcuts, actions } = commands();
  if (!q) return [["快捷直达", shortcuts], ["常用命令", actions]];
  function matches(...parts) {
    const text = parts.join(" ").toLowerCase();
    return terms.every(term => text.includes(term));
  }
  const chapters = new Map(meta.chapters.map(c => [String(c.id), c]));
  const sections = [];
  for (const c of chapters.values()) {
    const title = `第${c.id}章 · ${c.titleZh} ${c.title}`;
    if (matches(title)) sections.push({
      title, href: "#/ch/" + encodeURIComponent(c.id), note: notesHash(c.id),
    });
  }
  for (const t of topics.values()) {
    const chapter = chapters.get(String(t.chapterId));
    const detail = `第${t.chapterId}章 · ${chapter?.titleZh || ""}`;
    if (matches(t.id, t.title, detail)) sections.push({
      title: t.title, detail, href: topicHash(t.id),
      note: notesHash(t.chapterId, { section: headingSlug(t.title), line: t.noteLine }),
    });
    if (sections.length >= 6) break;
  }

  const numbers = questionNumbers(index.questions, completedChapters(meta));
  const questions = [];
  for (const entry of [...index.questions, ...zjuEntries]) {
    const isZju = entry.bank === "zju";
    const number = numbers.get(entry.id);
    const topicText = (entry.topics || []).map(id => topicTitle(topics, id)).join(" ");
    const chapter = `第${entry.ch}章 ${entry.chapterText || ""}`;
    const label = isZju ? (entry.label || "浙大真题") : `第${number}题`;
    if (!matches(entry.id, entry.stem, entry.label, entry.sec, entry.sub, entry.setTitle, entry.teacher, entry.year, label, chapter, topicText, entry.topics)) continue;
    const record = storage.getAnswer(entry.id);
    const status = !record ? "未答" : record.correct === true ? "答对" : record.correct === false
      ? "答错" : record.selfAssessment === "got" ? "已掌握" : "待复习";
    questions.push({
      title: entry.stem || entry.label || entry.id,
      detail: `${isZju ? `浙大真题 · ${entry.setTitle || ""}` : chapter} · ${label} · ${status}`,
      href: questionHash(entry.id),
    });
    if (questions.length === 8) break;
  }
  questions.push({ title: "在搜索页查看全部匹配 →", href: buildHash("#/search", { q, bank: zjuEntries.length ? "all" : "" }), more: true });
  return [
    ["章节与知识点", sections.slice(0, 6)],
    ["本地 Obsidian 笔记", []],
    ["题库题目", questions],
    ["命令", [...shortcuts, ...actions].filter(c => matches(c.title, c.keywords, c.detail))],
  ];
}

export function initCommandPalette({ getState, onAction }) {
  disposePrevious?.();
  const backdrop = document.createElement("div");
  backdrop.id = "cmdPaletteBackdrop";
  backdrop.className = "cmd-backdrop";
  backdrop.hidden = true;
  backdrop.innerHTML = `<div class="cmd-dialog" role="dialog" aria-modal="true" aria-label="快速搜索与命令">
    <div class="cmd-input-wrap"><input class="cmd-input" type="search" autocomplete="off" aria-label="快速搜索与命令"
      role="combobox" aria-expanded="true" aria-controls="cmdResults" placeholder="搜索章节、知识点、笔记、题目或命令…"></div>
    <div class="cmd-list" id="cmdResults" role="listbox"></div>
    <div class="cmd-foot">↑↓ 选择 · Enter 打开 · Esc 关闭</div></div>`;
  document.body.append(backdrop);
  const input = backdrop.querySelector(".cmd-input"), list = backdrop.querySelector(".cmd-list");
  const controller = new AbortController();
  const { signal } = controller;
  let active = 0, items = [], previous, timer, revision = 0;
  const isOpen = () => !backdrop.hidden;

  function select(i, scroll = true) {
    if (!items.length) return;
    const old = list.querySelector(".is-active");
    old?.classList.remove("is-active");
    old?.setAttribute("aria-selected", "false");
    active = (i + items.length) % items.length;
    const row = list.querySelector(`[data-index="${active}"]`);
    row.classList.add("is-active");
    row.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", row.id);
    if (scroll) row.scrollIntoView({ block: "nearest" });
  }

  function render(groups, terms, preserve = false) {
    const selected = preserve && items[active];
    items = [];
    list.replaceChildren();
    for (const [title, group] of groups) {
      if (!group.length) continue;
      const heading = document.createElement("div");
      heading.className = "cmd-group-label";
      heading.textContent = title;
      list.append(heading);
      for (const item of group) {
        const row = document.createElement("div");
        row.className = "cmd-item" + (item.more ? " cmd-more" : "");
        row.setAttribute("role", "option");
        row.dataset.index = items.length;
        row.id = "cmd-result-" + items.length;
        const text = document.createElement("div");
        text.className = "cmd-item-main";
        const label = document.createElement("div");
        label.className = "cmd-item-title";
        text.append(highlightInto(label, item.title, terms));
        if (item.detail) {
          const detail = document.createElement("div");
          detail.className = "cmd-item-sub";
          text.append(highlightInto(detail, item.detail, terms));
        }
        row.append(text);
        if (item.note) {
          const note = document.createElement("button");
          note.type = "button";
          note.className = "btn small cmd-note-link";
          note.textContent = "看笔记";
          row.append(note);
        }
        list.append(row);
        items.push(item);
      }
    }
    const index = items.indexOf(selected);
    select(index < 0 ? 0 : index, preserve);
    if (!preserve) list.scrollTop = 0;
  }

  function search() {
    clearTimeout(timer);
    const version = ++revision, q = input.value.trim();
    const state = getState(), terms = searchTerms(q);
    const groups = findGroups(state, q, terms);
    render(groups, terms);
    if (!q) return;
    timer = setTimeout(async () => {
      const hits = await searchLocalNotes(q, 6);
      if (!isOpen() || version !== revision || !hits.length) return;
      groups[1][1] = hits.slice(0, 6).map(hit => {
        const chapter = state.meta.chapters.find(c => c.file === hit.file);
        return {
          title: hit.heading || hit.file, detail: `${hit.file} · ${hit.snippet || ""}`,
          href: notesHash(chapter?.id || hit.file, { section: hit.slug, line: hit.headingLine || hit.line }),
        };
      });
      render(groups, terms, active > 0);
    }, 180);
  }

  function open(initialQuery = "") {
    if (!isOpen()) previous = document.activeElement;
    backdrop.hidden = false;
    input.value = initialQuery;
    search();
    input.focus();
    input.select();
  }

  function close() {
    if (!isOpen()) return;
    revision++;
    clearTimeout(timer);
    backdrop.hidden = true;
    previous?.focus({ preventScroll: true });
    previous = null;
  }

  function execute(item, note = false) {
    if (!item) return;
    close();
    if (item.action) onAction(item.action);
    else navigate(note ? item.note : item.href);
  }

  input.addEventListener("input", search, { signal });
  list.addEventListener("pointermove", event => {
    const row = event.target.closest(".cmd-item");
    if (row && Number(row.dataset.index) !== active) select(Number(row.dataset.index), false);
  }, { signal });
  backdrop.addEventListener("click", event => {
    if (event.target === backdrop) return close();
    const row = event.target.closest(".cmd-item");
    if (row) execute(items[Number(row.dataset.index)], Boolean(event.target.closest(".cmd-note-link")));
  }, { signal });
  document.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) isOpen() ? close() : open();
      return;
    }
    if (!isOpen() || !["Escape", "Enter", "ArrowDown", "ArrowUp", "Tab"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") return close();
    if (event.key === "Enter") return execute(items[active], event.target.matches(".cmd-note-link"));
    if (event.key === "Tab") {
      const note = list.querySelector(".is-active .cmd-note-link");
      (note && document.activeElement === input ? note : input).focus();
      return;
    }
    input.focus();
    select(active + (event.key === "ArrowDown" ? 1 : -1));
  }, { capture: true, signal });

  function dispose() {
    close();
    controller.abort();
    backdrop.remove();
    if (disposePrevious === dispose) disposePrevious = null;
  }
  disposePrevious = dispose;
  return { open, close, isOpen, dispose };
}
