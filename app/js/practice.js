/**
 * 题目卡与高效练习引擎。
 *
 * 判分规则：
 * - `single_choice` 且 `scoring === "auto"`：提交后自动判分，保存实际选择与首次结果。
 * - `multi_blank`：只展示原始选项块与答案，不生成自动判分。
 * - `constructed_response`：先自答，再看参考答案并自评。
 * - `reviewStatus === "disputed"`：显示原答案与勘误，明确标注不计分。
 *
 * 实用增强：
 * - 秒刷模式（点选即判）与答对自动下一题
 * - 选项排除法（右键选项或点击排除图标划掉干扰项）
 * - 知识点胶囊一键联动右侧 Obsidian 本地笔记并精准定位小节
 * - 划词悬浮气泡（一键存入本题收藏 / 问 AI 这句）
 * - 可折叠演算草稿纸（计算题利器）
 * - 通用自定义队列连续练习（错题 / 收藏 / 薄弱点 / 知识点专项 / 筛选队列）
 */

import * as storage from "./storage.js";
import { getMeta, getTopics, getChapterQuestions, getZjuQuestion, getZjuSetQuestions, getZjuExams, isZjuQuestionId } from "./questions.js";
import { completedChapters, filterByScope, SCOPE_TEXT, withEffectiveTier, toggleChapterCompleted } from "./tiers.js";
import { renderMath } from "./math.js";
import { questionNumber } from "./numbering.js";
import { noteLink, getPrefs, saveSettings } from "./settings.js";
import { showChapterQuestionToc, openRightPanel } from "./question-toc.js";
import { notesHash, navigate } from "./router.js";
import { headingSlug } from "./markdown.js";
import { recordReviewOutcome } from "./study-plan.js";
import { showToast } from "./toast.js";
export { showToast };

const TYPE_TEXT = {
  multi_blank: "多空/复合",
  constructed_response: "综合题",
};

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

function badge(text, cls) {
  return el("span", { class: `badge${cls ? ` ${cls}` : ""}`, text });
}

function autoScored(q) {
  return q.scoring === "auto" && q.type === "single_choice";
}

/* ------------------------------------------------------------------ */
/* 全局划词悬浮气泡（存为本题笔记 / 问 AI 这句）                         */
/* ------------------------------------------------------------------ */
let popoverEl = null;
let popoverActiveQid = null;

function hideSelectionPopover() {
  if (popoverEl) popoverEl.hidden = true;
}

function ensureSelectionPopover() {
  if (popoverEl) return popoverEl;
  popoverEl = el("div", { class: "selection-popover", role: "toolbar", "aria-label": "划词快捷操作", hidden: true });
  const saveBtn = el("button", { type: "button", class: "sel-pop-btn", text: "+ 存为本题笔记" });
  const askBtn = el("button", { type: "button", class: "sel-pop-btn is-ai", text: "✨ 问 AI 这句" });

  saveBtn.addEventListener("mousedown", (e) => e.preventDefault());
  askBtn.addEventListener("mousedown", (e) => e.preventDefault());

  saveBtn.addEventListener("click", () => {
    const text = (window.getSelection ? window.getSelection().toString() : "").trim();
    if (!text || !popoverActiveQid) {
      hideSelectionPopover();
      return;
    }
    const res = storage.addQuestionNote(popoverActiveQid, text);
    if (res.ok) showToast(res.duplicate ? "该内容已在收藏中" : "已存入本题收藏");
    else if (res.reason === "limit") showToast("单题最多收藏 50 条知识点");
    hideSelectionPopover();
  });

  askBtn.addEventListener("click", () => {
    const text = (window.getSelection ? window.getSelection().toString() : "").trim();
    hideSelectionPopover();
    if (!text) return;
    openRightPanel("ai", { askText: `请结合本题通俗解释下面这句话的含义与易错点：\n「${text.slice(0, 400)}」` });
  });

  popoverEl.append(saveBtn, askBtn);
  document.body.appendChild(popoverEl);

  document.addEventListener("mouseup", () => {
    setTimeout(() => {
      if (!popoverActiveQid) {
        hideSelectionPopover();
        return;
      }
      const sel = window.getSelection ? window.getSelection() : null;
      const text = sel ? sel.toString().trim() : "";
      if (!text || text.length < 2 || !sel.rangeCount) {
        hideSelectionPopover();
        return;
      }
      const anchorEl = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      if (!anchorEl || !anchorEl.closest(".stem, .explain, .ai-output, .notes-pane-body")) {
        hideSelectionPopover();
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideSelectionPopover();
        return;
      }
      popoverEl.hidden = false;
      const popW = popoverEl.offsetWidth || 210;
      const left = Math.min(window.innerWidth - popW / 2 - 12, Math.max(popW / 2 + 12, rect.left + rect.width / 2));
      const top = rect.top > 56 ? rect.top - 42 : rect.bottom + 10;
      popoverEl.style.left = `${left}px`;
      popoverEl.style.top = `${top}px`;
    }, 10);
  });

  document.addEventListener("mousedown", (e) => {
    if (popoverEl && !popoverEl.hidden && !popoverEl.contains(e.target)) {
      hideSelectionPopover();
    }
  });
  window.addEventListener("scroll", hideSelectionPopover, { passive: true });
  return popoverEl;
}

export function setSelectionPopoverQuestion(qid) {
  popoverActiveQid = qid || null;
  if (qid) ensureSelectionPopover();
  else hideSelectionPopover();
}

/* ------------------------------------------------------------------ */
/* 题目解析与勘误                                                       */
/* ------------------------------------------------------------------ */
function isMinorErrataEntry(entry) {
  return entry.scoring !== "excluded" && (entry.kind === "assumption" || entry.kind === "wording");
}

function formatNoteGapText(gap) {
  const raw = String(gap || "").trim();
  const emptySection = raw.match(/笔记该部分只有HTML注释中的标题、没有正文[：:]\s*([^。]+)/);
  if (emptySection) {
    return `当前笔记中「${emptySection[1].trim()}」小节暂无展开正文，建议结合课件或教材补读。`;
  }
  if (raw.includes("9-Main Memory.md") && raw.includes("209行")) {
    return "「分段」内容收在 9-Main Memory.md 第 209 行补充提示中，建议重点核对段号、基址、段长与越界检查。";
  }
  return raw;
}

function explainDetails(q) {
  const wrap = el("div", { class: "explain" });
  wrap.appendChild(el("div", { class: "answer-line", text: `参考答案：${q.originalAnswer || "—"}` }));
  if (q.zjuScopeNote) {
    const scopeBox = el("div", { class: "zju-scope-note" });
    scopeBox.appendChild(el("span", { class: "zju-scope-note-label", text: "浙大口径提醒" }));
    scopeBox.appendChild(el("p", { text: q.zjuScopeNote }));
    wrap.appendChild(scopeBox);
  }
  if (q.type === "multi_blank" && q.optionBlocks && q.optionBlocks.length) {
    wrap.appendChild(el("p", {
      class: "answer-hint",
      text: "多空题按题干中括号的顺序对应：独立空位会标 ①、②……；“依次对应Ⅰ～Ⅵ”表示答案按 Ⅰ、Ⅱ、Ⅲ… 的顺序排列。",
    }));
  }
  const body = el("div", { class: "explain-body", html: q.originalExplanationHtml || "<p>（暂无解析）</p>" });
  wrap.appendChild(body);
  const supplement = errataBlock(q);
  if (supplement) wrap.appendChild(supplement);
  if (q.yearAuditNotice) {
    wrap.appendChild(el("p", { class: "explain-footnote year-audit", text: q.yearAuditNotice }));
  }
  const saveSel = el("button", { type: "button", class: "btn ghost small explain-save-sel", text: "+ 存选中解析到收藏" });
  saveSel.addEventListener("click", () => {
    const text = (window.getSelection ? window.getSelection().toString() : "").trim();
    if (!text) {
      showToast("请先划选解析中的文字");
      return;
    }
    const res = storage.addQuestionNote(q.id, text);
    if (res.ok) showToast(res.duplicate ? "该内容已在收藏中" : "已存入本题收藏");
  });
  const askExplainBtn = el("button", { type: "button", class: "btn ghost small", text: "✨ 让 AI 进一步讲解" });
  askExplainBtn.addEventListener("click", () => {
    openRightPanel("ai", { askText: "结合参考解析，用更直白易懂的方式把这道题的核心机制和最容易踩的坑讲透。" });
  });
  wrap.appendChild(el("div", { class: "actions explain-actions" }, [saveSel, askExplainBtn]));
  return wrap;
}

function errataBlock(q) {
  const entries = (q.errata || []).filter((e) => e && String(e.issue || "").trim());
  const followupSummary = q.disputeFollowup
    ? [q.disputeFollowup.resolution, q.disputeFollowup.conclusion].filter(Boolean).join("。")
    : "";
  const hasFollowup = Boolean(followupSummary);
  if (!entries.length && !hasFollowup) return null;

  const isDisputed = q.reviewStatus === "disputed"
    || hasFollowup
    || entries.some((e) => e.scoring === "excluded" || e.kind === "disputed_answer");
  const hasSubstantive = isDisputed || entries.some((e) => !isMinorErrataEntry(e));

  // 仅含前提说明 / 措辞备注的常规题：自然并入解析末尾作为轻量附注，不弹刺眼黄框
  if (!hasSubstantive) {
    const noteBox = el("div", { class: "explain-footnote" });
    entries.forEach((entry) => {
      const prefix = entry.kind === "assumption" ? "补充前提：" : "补充说明：";
      const text = [entry.issue, entry.detail, entry.fix].filter(Boolean).join(" ");
      const p = el("p", { text: `${prefix}${text}` });
      if (entry.suggestedCorrection) p.appendChild(el("span", { text: `（${entry.suggestedCorrection}）` }));
      (entry.evidenceLinks || []).forEach((source) => {
        if (!/^https:\/\//.test(source.url)) return;
        p.appendChild(el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer", text: ` 依据：${source.title}` }));
      });
      noteBox.appendChild(p);
    });
    return noteBox;
  }

  const box = el("div", { class: `errata${isDisputed ? " is-disputed" : " is-note"}` });
  box.appendChild(el("h4", { text: isDisputed ? "答案争议与说明" : "解析补充" }));
  if (entries.length) {
    const list = el("ul");
    entries.forEach((entry) => {
      const parts = [entry.issue, entry.detail, entry.fix].filter(Boolean).join(" ");
      const item = el("li", { text: parts });
      if (entry.suggestedCorrection) item.appendChild(el("p", { text: `建议：${entry.suggestedCorrection}` }));
      (entry.evidenceLinks || []).forEach((source) => {
        if (!/^https:\/\//.test(source.url)) return;
        item.appendChild(el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer", text: ` 依据：${source.title}` }));
      });
      list.appendChild(item);
    });
    box.appendChild(list);
  }
  if (hasFollowup) {
    box.appendChild(el("p", {
      class: "dispute-followup",
      text: `结论：${followupSummary}`,
    }));
  }
  if (entries.some((e) => e.scoring === "excluded")) {
    box.appendChild(el("p", { class: "errata-scoring-note", text: "本题不计入自动得分，仅用于阅读与自评。" }));
  }
  return box;
}

/* ------------------------------------------------------------------ */
/* 题目卡                                                              */
/* ------------------------------------------------------------------ */
/**
 * 构建题目卡。
 * @param {object} q 题目
 * @param {{onChange?: Function, onAutoNext?: Function, topics?: Map, meta?: object, questionNumber?: number, sourceContext?: "chapter"|"set"}} ctx
 */
export function buildCard(q, ctx = {}) {
  const topics = ctx.topics || new Map();
  setSelectionPopoverQuestion(q.id);

  const card = el("article", { class: "card qcard", "data-qid": q.id });

  const head = el("div", { class: "qhead" });
  if (ctx.questionNumber > 0) head.appendChild(badge("第" + ctx.questionNumber + "题", "question-number"));
  if (q.source?.bank === "zju" || isZjuQuestionId(q.id)) head.appendChild(badge("浙大真题", "is-zju"));
  if (TYPE_TEXT[q.type]) head.appendChild(badge(TYPE_TEXT[q.type]));
  if (q.reviewStatus === "disputed") head.appendChild(badge("待核对 · 不计分", "disputed"));

  const historyRec = storage.getAnswer(q.id);
  const blindActive = Boolean(
    ctx.blindReview
    && historyRec
    && (historyRec.attempts || 0) > 0
  );
  if (blindActive) {
    head.appendChild(badge("🧠 盲答复查", "core"));
    if (ctx.dueReason) head.appendChild(badge(ctx.dueReason, "disputed"));
  } else if (historyRec && historyRec.attempts > 0) {
    const attemptsText = historyRec.attempts > 1 ? `做过 ${historyRec.attempts} 次` : "已作答";
    const tone = historyRec.correct === true || historyRec.selfAssessment === "got"
      ? "ok"
      : (historyRec.correct === false || historyRec.selfAssessment === "review" ? "bad" : "");
    head.appendChild(badge(attemptsText, tone));
  }

  const headRight = el("div", { class: "qhead-actions" });
  if (q.topicIds && q.topicIds.length) {
    const firstTopicId = q.topicIds[0];
    const quickNoteBtn = el("button", {
      type: "button",
      class: "btn ghost small q-note-btn",
      text: "📓 对照笔记",
      title: "在右侧打开本题对应 Obsidian 笔记（快捷键 N）",
    });
    quickNoteBtn.addEventListener("click", () => openRightPanel("notes", { topicId: firstTopicId }));
    headRight.appendChild(quickNoteBtn);
  }

  const favoriteButton = el("button", {
    type: "button",
    class: "btn ghost small favorite-toggle",
    title: "收藏 / 取消收藏（快捷键 F）",
  });
  const paintFavorite = () => {
    const saved = storage.isFavorite(q.id);
    favoriteButton.textContent = saved ? "★ 已收藏" : "☆ 收藏";
    favoriteButton.setAttribute("aria-pressed", String(saved));
    favoriteButton.classList.toggle("is-favorite", saved);
  };
  paintFavorite();
  favoriteButton.addEventListener("click", () => {
    const saved = !storage.isFavorite(q.id);
    storage.setFavorite(q.id, saved);
    paintFavorite();
    showToast((saved ? "已加入收藏" : "已取消收藏") + (storage.isPersistent() ? "" : "，仅保留在本页内存中"));
  });
  headRight.appendChild(favoriteButton);
  head.appendChild(headRight);
  card.appendChild(head);

  const isZju = q.source?.bank === "zju" || isZjuQuestionId(q.id);
  const zjuSetLabel = q.source?.setTitle || q.setTitle || "浙大校内题库";
  const sourceLine = isZju
    ? (ctx.sourceContext === "chapter"
      ? [
        `浙大题库 · ${zjuSetLabel}`,
        q.source?.originalLabel,
        q.source?.teacher,
        q.source?.year,
      ].filter(Boolean).join(" · ")
      : [
        q.source?.sectionTitle || zjuSetLabel,
        q.source?.originalLabel,
        q.source?.teacher,
        q.source?.year,
      ].filter(Boolean).join(" · "))
    : `${q.source.sectionTitle}${q.source.subsectionTitle ? ` / ${q.source.subsectionTitle}` : ""}${q.source.title ? ` · ${q.source.title}` : ""}`;
  card.appendChild(el("p", { class: "qmeta", text: sourceLine }));

  const stem = el("div", { class: "stem", html: q.stemHtml });
  card.appendChild(stem);

  const recorded = (storage.isRetrying(q.id) || blindActive) ? null : storage.getAnswer(q.id);
  const pending = blindActive ? "" : storage.getPending(q.id);
  let selected = recorded && recorded.selected ? recorded.selected : (pending || "");
  let submitted = Boolean(
    recorded
    && (recorded.attempts || 0) > 0
    && (recorded.correct !== null || recorded.selfAssessment || recorded.scoring === "excluded")
  );
  let autoNextTimer = null;

  const cancelAutoNext = () => {
    if (autoNextTimer) {
      clearTimeout(autoNextTimer);
      autoNextTimer = null;
    }
  };

  // ---- 选项 ----
  const optionNodes = new Map();
  const eliminated = new Set();

  if (q.type === "single_choice") {
    const list = el("ul", { class: "options" });
    q.options.forEach((option) => {
      const btn = el("button", {
        type: "button",
        class: "opt",
        "aria-pressed": String(selected === option.key),
      });
      btn.appendChild(el("span", { class: "key", text: option.key }));
      btn.appendChild(el("span", { class: "opt-text", html: option.html }));

      const elimBtn = el("span", {
        class: "opt-elim-btn",
        role: "button",
        tabindex: "-1",
        title: "排除此项（或右键选项）",
        "aria-label": `排除选项 ${option.key}`,
        text: "✕",
      });
      const toggleElim = (e) => {
        if (submitted) return;
        e.preventDefault();
        e.stopPropagation();
        if (eliminated.has(option.key)) eliminated.delete(option.key);
        else eliminated.add(option.key);
        btn.classList.toggle("is-eliminated", eliminated.has(option.key));
      };
      elimBtn.addEventListener("click", toggleElim);
      btn.addEventListener("contextmenu", toggleElim);
      btn.appendChild(elimBtn);

      btn.addEventListener("click", () => {
        if (submitted) return;
        if (eliminated.has(option.key)) {
          eliminated.delete(option.key);
          btn.classList.remove("is-eliminated");
        }
        selected = option.key;
        storage.setPending(q.id, selected);
        optionNodes.forEach((node, key) => node.setAttribute("aria-pressed", String(key === selected)));
        if (getPrefs().instantSubmit && autoScored(q)) {
          submit();
        }
      });
      optionNodes.set(option.key, btn);
      list.appendChild(btn);
    });
    card.appendChild(list);
  } else if (q.type === "multi_blank") {
    const wrap = el("div", { class: "opt-blocks" });
    q.optionBlocks.forEach((block) => wrap.appendChild(el("div", { html: block.rawHtml })));
    card.appendChild(wrap);
    card.appendChild(el("div", {
      class: "notice",
      text: "本题是多个空位的复合题，不能自动判分：做完后展开解析，对照参考答案逐空核对自己写下的选项。",
    }));
  } else {
    const box = el("div", { class: "self-answer" });
    const id = `draft-${q.id}`;
    const existingDraft = storage.getDraft(q.id);
    box.appendChild(el("label", {
      for: id,
      text: blindActive
        ? (existingDraft ? "盲答草稿（输入将覆盖旧草稿）" : "盲答草稿")
        : "自答草稿",
    }));
    const area = el("textarea", {
      id,
      placeholder: blindActive ? "先独立写下思路…" : "写下思路或关键结论…",
    });
    area.value = blindActive ? "" : existingDraft;
    area.addEventListener("input", () => {
      if (!blindActive || area.value.length > 0) storage.saveDraft(q.id, area.value);
    });
    area.addEventListener("keydown", (event) => event.stopPropagation());
    box.appendChild(area);
    if (blindActive && existingDraft) {
      const oldBox = el("details", { class: "blind-old-box" }, [
        el("summary", { text: "👁 展开上次自答草稿" }),
        el("pre", { class: "blind-old-draft", text: existingDraft }),
      ]);
      box.appendChild(oldBox);
    }
    card.appendChild(box);
  }

  // ---- 操作区 ----
  const actions = el("div", { class: "actions q-primary-actions" });
  const submitBtn = el("button", { type: "button", class: "btn primary", text: "提交答案" });
  const revealBtn = el("button", { type: "button", class: "btn ghost", text: "查看解析" });
  actions.append(submitBtn, revealBtn);
  let peekHistoryBtn = null;
  if (blindActive && historyRec) {
    peekHistoryBtn = el("button", {
      type: "button",
      class: "btn ghost small",
      text: "👁 上次结果",
      title: "提示上一次作答情况",
    });
    peekHistoryBtn.addEventListener("click", () => {
      const prevSummary = historyRec.correct === true
        ? `上次答对（选 ${historyRec.selected}，共做 ${historyRec.attempts} 次）`
        : (historyRec.correct === false
          ? `上次答错（选 ${historyRec.selected}，共做 ${historyRec.attempts} 次）`
          : (historyRec.selfAssessment === "got"
            ? `上次自评「会做」（共做 ${historyRec.attempts} 次）`
            : `上次自评「还需复习」（共做 ${historyRec.attempts} 次）`));
      showToast(prevSummary);
    });
    actions.appendChild(peekHistoryBtn);
  }

  // 非综合题也提供可折叠演草纸（做调度/内存/寻道计算题超顺手；盲答时默认收起并折叠旧演算防剧透）
  let scratchWrap = null;
  if (q.type !== "constructed_response") {
    const existingDraft = storage.getDraft(q.id);
    const hasDraft = Boolean(existingDraft);
    const autoOpenScratch = hasDraft && !blindActive;
    const scratchToggle = el("button", {
      type: "button",
      class: `btn ghost small${autoOpenScratch ? " is-active" : ""}`,
      text: autoOpenScratch ? "✎ 演草纸（有内容）" : "✎ 演草纸",
    });
    scratchWrap = el("div", { class: "scratchpad", hidden: !autoOpenScratch });
    const area = el("textarea", {
      class: "scratchpad-input",
      placeholder: blindActive && existingDraft ? "输入将覆盖旧演草记录…" : "随手演算…",
    });
    area.value = blindActive ? "" : existingDraft;
    area.addEventListener("input", () => {
      if (!blindActive || area.value.length > 0) storage.saveDraft(q.id, area.value);
      scratchToggle.textContent = area.value.trim() ? "✎ 演草纸（有内容）" : "✎ 演草纸";
    });
    area.addEventListener("keydown", (event) => event.stopPropagation());
    scratchWrap.appendChild(area);
    if (blindActive && existingDraft) {
      scratchWrap.appendChild(el("details", { class: "blind-old-box" }, [
        el("summary", { text: "👁 展开上次演算记录" }),
        el("pre", { class: "blind-old-draft", text: existingDraft }),
      ]));
    }
    scratchToggle.addEventListener("click", () => {
      scratchWrap.hidden = !scratchWrap.hidden;
      scratchToggle.classList.toggle("is-active", !scratchWrap.hidden);
      if (!scratchWrap.hidden) area.focus();
    });
    actions.appendChild(scratchToggle);
  }
  card.appendChild(actions);
  if (scratchWrap) card.appendChild(scratchWrap);

  const resultBox = el("div", { class: "result", hidden: "hidden", role: "status", "aria-live": "polite" });
  card.appendChild(resultBox);
  const explainBox = explainDetails(q);
  explainBox.hidden = true;
  card.appendChild(explainBox);

  const savedNotesBox = el("div", { class: "saved-notes", hidden: true });
  card.appendChild(savedNotesBox);
  let revealSavedNotesInBlind = !blindActive;

  const renderSavedNotes = () => {
    const items = storage.getQuestionNotes(q.id);
    savedNotesBox.replaceChildren();
    if (!items.length) {
      savedNotesBox.hidden = true;
      return;
    }
    savedNotesBox.hidden = false;
    if (blindActive && !revealSavedNotesInBlind) {
      const revealNotesBtn = el("button", {
        type: "button",
        class: "btn ghost small blind-notes-reveal-btn",
        text: `👁 已收藏 ${items.length} 条笔记（点此查看）`,
      });
      revealNotesBtn.addEventListener("click", () => {
        revealSavedNotesInBlind = true;
        renderSavedNotes();
      });
      savedNotesBox.appendChild(revealNotesBtn);
      return;
    }
    savedNotesBox.appendChild(el("div", { class: "saved-notes-title", text: `已收藏的知识点（${items.length}）` }));
    const ul = el("ul", { class: "saved-notes-list" });
    items.forEach((item) => {
      const del = el("button", {
        type: "button",
        class: "btn ghost small saved-note-del",
        text: "×",
        title: "删除此条知识点",
        "aria-label": "删除此条知识点",
      });
      del.addEventListener("click", () => {
        storage.removeQuestionNote(q.id, item.id);
        renderSavedNotes();
      });
      ul.appendChild(el("li", { class: "saved-note-item" }, [
        el("span", { class: "saved-note-text", text: item.text }),
        del,
      ]));
    });
    savedNotesBox.appendChild(ul);
  };
  renderSavedNotes();

  const onNotesChanged = () => {
    if (!card.isConnected) {
      window.removeEventListener("os-exercises:changed", onNotesChanged);
      cancelAutoNext();
      return;
    }
    paintFavorite();
    renderSavedNotes();
  };
  window.addEventListener("os-exercises:changed", onNotesChanged);

  // ---- 知识点胶囊（单行紧凑；保留唯一 Obsidian 直达链接）----
  if (q.topicIds?.length) {
    const topicSection = el("div", { class: "q-topics-bar" });
    const pillRow = el("div", { class: "q-topics-pills" });
    q.topicIds.forEach((tid) => {
      const topic = topics.get(tid);
      const pill = el("button", {
        type: "button",
        class: "topic-pill",
        text: topic ? topic.title : tid,
        title: topic ? `在右侧查看《${topic.noteFile}》· ${topic.title}` : tid,
      });
      pill.addEventListener("click", () => {
        if (!openRightPanel("notes", { topicId: tid }) && topic) {
          location.hash = notesHash(topic.chapterId, { section: headingSlug(topic.title), line: topic.noteLine });
        }
      });
      pillRow.appendChild(pill);
    });
    const firstTopic = topics.get(q.topicIds[0]) || null;
    if (firstTopic) {
      const uri = noteLink(firstTopic.noteFile, ctx.meta || {}, firstTopic.title);
      if (uri) {
        pillRow.appendChild(el("a", {
          class: "topic-obsidian-link",
          href: uri,
          text: "↗ Obsidian",
          title: `在 Obsidian 打开 ${firstTopic.noteFile}`,
        }));
      }
    }
    topicSection.appendChild(pillRow);
    if (q.prerequisiteGaps && q.prerequisiteGaps.length) {
      const gapDetails = el("details", { class: "q-note-gap" }, [
        el("summary", { text: "笔记补充提示" }),
      ]);
      const gapList = el("ul");
      q.prerequisiteGaps.forEach((gap) => gapList.appendChild(el("li", { text: formatNoteGapText(gap) })));
      gapDetails.appendChild(gapList);
      topicSection.appendChild(gapDetails);
    }
    card.appendChild(topicSection);
  } else if (q.prerequisiteGaps && q.prerequisiteGaps.length) {
    const gapDetails = el("details", { class: "q-note-gap" }, [
      el("summary", { text: "笔记补充提示" }),
    ]);
    const gapList = el("ul");
    q.prerequisiteGaps.forEach((gap) => gapList.appendChild(el("li", { text: formatNoteGapText(gap) })));
    gapDetails.appendChild(gapList);
    card.appendChild(gapDetails);
  }

  function paintSubmitted(record) {
    submitted = true;
    optionNodes.forEach((node, key) => {
      node.disabled = true;
      node.classList.remove("is-eliminated");
      node.setAttribute("aria-pressed", String(record.selected === key));
      if (autoScored(q)) {
        if (key === q.originalAnswer) node.classList.add("is-right");
        else if (record.selected === key) node.classList.add("is-wrong");
      }
    });
    submitBtn.disabled = true;
    submitBtn.textContent = "已提交";
    if (peekHistoryBtn) peekHistoryBtn.hidden = true;
  }

  function showResult(kind, text) {
    resultBox.hidden = false;
    resultBox.className = `result ${kind}`;
    resultBox.textContent = text;
    const rect = resultBox.getBoundingClientRect();
    if (rect.top > window.innerHeight - 80) {
      resultBox.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  function reveal() {
    explainBox.hidden = false;
    revealBtn.disabled = true;
    revealBtn.textContent = "解析已展开";
    if (!revealSavedNotesInBlind) {
      revealSavedNotesInBlind = true;
      renderSavedNotes();
    }
  }

  const selfAssess = buildSelfAssess(q, card, explainBox, showResult, { ...ctx, blindActive, getSelected: () => selected });

  if (submitted) {
    paintSubmitted(recorded);
    if (recorded.scoringRetired) {
      showResult("neutral", `本题现已列为争议，旧自动判分退出当前统计；原选 ${recorded.selected}、首次时间与次数仍保留。`);
    } else if (recorded.selfAssessment) {
      showResult("neutral", recorded.selfAssessment === "got" ? "自评：已掌握" : "自评：仍需复习");
    } else if (recorded.correct === true) {
      showResult("ok", `回答正确，选 ${recorded.selected}`);
    } else if (recorded.correct === false) {
      showResult("bad", `回答错误，你选了 ${recorded.selected}，参考答案 ${q.originalAnswer}`);
    } else {
      showResult("neutral", "本题不自动计分，答案与解析见下");
    }
    reveal();
    if (!autoScored(q)) selfAssess.show();
  }

  function submit() {
    if (submitted) return;
    if (q.reviewStatus === "disputed") {
      showResult("neutral", `本题为待核对题，不计分。参考答案：${q.originalAnswer}`);
      if (blindActive) {
        submitBtn.disabled = true;
        submitBtn.textContent = "请点击下方自评";
        reveal();
        selfAssess.show();
        return;
      }
      storage.recordAnswer(q.id, selected, null, "excluded");
      storage.clearPending(q.id);
      paintSubmitted({ selected });
      reveal();
      selfAssess.show();
      onChange();
      return;
    }
    if (autoScored(q)) {
      if (!selected) {
        showResult("neutral", "请先选择一个选项。");
        return;
      }
      const correct = selected === q.originalAnswer;
      const savedRec = storage.recordAnswer(q.id, selected, correct, q.scoring);
      recordReviewOutcome(q.id, correct, { attemptCount: savedRec?.attempts });
      storage.clearPending(q.id);
      paintSubmitted({ selected });
      showResult(
        correct ? "ok" : "bad",
        correct
          ? `回答正确，选 ${selected}`
          : `回答错误，你选了 ${selected}，参考答案 ${q.originalAnswer}${savedRec?.autoStarred ? "，已自动收藏" : ""}`
      );
      reveal();
      if (typeof ctx.onRoundResult === "function") ctx.onRoundResult(q.id, correct);
      onChange();
      if (savedRec?.autoStarred) showToast("已自动收藏");
      if (correct && getPrefs().autoNext && typeof ctx.onAutoNext === "function") {
        cancelAutoNext();
        autoNextTimer = setTimeout(() => {
          autoNextTimer = null;
          if (card.isConnected) ctx.onAutoNext();
        }, 780);
      }
      return;
    }
    reveal();
    if (blindActive) {
      // 盲答非自动判分题：先展开参考答案与自评按钮，不提前覆写原记录，防止未点自评就离开导致“还需复习”丢失
      submitBtn.disabled = true;
      submitBtn.textContent = "请点击下方自评";
      showResult("neutral", "盲答复查：请对照参考答案点击下方「自评：会做」或「自评：还需复习」记录本次结果（未点前保留原复习状态）。");
      selfAssess.show();
      return;
    }
    storage.recordAnswer(q.id, "", null, "excluded");
    paintSubmitted({ selected: "" });
    submitBtn.textContent = "已查看答案";
    showResult("neutral", "本题不自动判分，请对照参考答案自评。");
    selfAssess.show();
    onChange();
  }

  function onChange() {
    paintFavorite();
    if (ctx.onChange) ctx.onChange(q.id);
  }

  submitBtn.addEventListener("click", submit);
  revealBtn.addEventListener("click", () => {
    reveal();
    if (q.type !== "single_choice") selfAssess.show();
  });

  // 供键盘快捷键调用的方法挂在卡片节点上
  card._qActions = {
    isSubmitted: () => submitted,
    submit,
    reveal: () => {
      reveal();
      if (q.type !== "single_choice") selfAssess.show();
    },
    toggleFavorite: () => favoriteButton.click(),
    openNotes: () => {
      const firstId = q.topicIds && q.topicIds.length ? q.topicIds[0] : "";
      openRightPanel("notes", { topicId: firstId });
    },
    cancelAutoNext,
  };

  renderMath(card);
  return card;
}

function buildSelfAssess(q, card, explainBox, showResult, ctx) {
  let box = null;
  let blindAttemptCommitted = false;
  const show = () => {
    if (box) return;
    box = el("div", { class: "actions self-assess" });
    const ok = el("button", { type: "button", class: "btn ok-soft-btn", text: "自评：会做" });
    const no = el("button", { type: "button", class: "btn bad-soft-btn", text: "自评：还需复习" });
    const mark = (value, text, kind) => {
      if (ctx.blindActive && !blindAttemptCommitted) {
        const scoring = q.reviewStatus === "disputed" ? "excluded" : "self_assess";
        const sel = q.reviewStatus === "disputed" && typeof ctx.getSelected === "function" ? ctx.getSelected() : "";
        storage.recordAnswer(q.id, sel, null, scoring);
        storage.clearPending(q.id);
        blindAttemptCommitted = true;
      }
      const savedRec = storage.recordSelfAssessment(q.id, value);
      const rec = storage.getAnswer(q.id);
      recordReviewOutcome(q.id, value === "got", { attemptCount: rec?.attempts });
      const submit = card.querySelector(".q-primary-actions .btn.primary");
      if (submit) {
        submit.disabled = true;
        submit.textContent = "已自评";
      }
      showResult(kind, text);
      if (typeof ctx.onRoundResult === "function") ctx.onRoundResult(q.id, value === "got");
      if (ctx.onChange) ctx.onChange(q.id);
      if (savedRec?.autoStarred) showToast("已自动收藏");
    };
    ok.addEventListener("click", () => mark("got", "已记为“会做”。", "ok"));
    no.addEventListener("click", () => mark("review", "已记为“还需复习”，会出现在错题回顾里。", "neutral"));
    box.append(ok, no);
    explainBox.after(box);
    renderMath(card);
  };
  return { show };
}

export function setQuestionProgress(index = 0, count = 0) {
  const progress = document.getElementById("questionProgress");
  if (!progress) return;
  progress.hidden = count === 0;
  if (progress.hidden) return;

  const position = index + 1;
  progress.setAttribute("aria-valuemax", String(count));
  progress.setAttribute("aria-valuenow", String(position));
  progress.setAttribute("aria-valuetext", `第 ${position} / ${count} 题`);
  progress.firstElementChild.style.width = `${(position / count) * 100}%`;
}

export function buildPager(placement, index, count, go) {
  const bar = el("div", {
    class: `pager-bar pager-${placement}`,
    role: "group",
    "aria-label": placement === "bottom" ? "底部题目导航" : "顶部题目导航",
  });
  const prev = el("button", { type: "button", class: "btn small", text: "← 上一题" });
  prev.disabled = index === 0;
  prev.addEventListener("click", () => go(index - 1));
  const next = el("button", { type: "button", class: "btn small primary", text: "下一题 →" });
  next.disabled = index === count - 1;
  next.addEventListener("click", () => go(index + 1));
  const nav = el("div", { class: "pager-buttons" });
  nav.append(prev, next);
  const pos = el("span", { class: "pos", text: `第 ${index + 1} / ${count} 题` });

  const jump = el("label", { class: "jump" });
  jump.appendChild(el("span", { class: "sr-only", text: "跳到第几题" }));
  const jumpInput = el("input", {
    type: "number",
    class: "jump-input",
    min: "1",
    max: String(count),
    value: String(index + 1),
    inputmode: "numeric",
    "aria-label": `跳到第几题（1 到 ${count}）`,
  });
  const jumpBtn = el("button", { type: "button", class: "btn small", text: "跳转" });
  const doJump = () => {
    const parsed = Number.parseInt(jumpInput.value, 10);
    if (!Number.isFinite(parsed)) { jumpInput.value = String(index + 1); return; }
    const target = Math.min(Math.max(parsed, 1), count) - 1;
    if (target === index) { jumpInput.value = String(index + 1); return; }
    go(target);
  };
  jumpBtn.addEventListener("click", doJump);
  jumpInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    doJump();
  });
  jump.append(jumpInput, jumpBtn);

  bar.append(pos, jump, nav);
  return bar;
}

/** 紧凑练习开关组（秒刷模式 + 答对自动切题） */
export function buildPracticeToggles() {
  const prefs = getPrefs();
  const wrap = el("div", { class: "practice-toggles" });

  const instantBtn = el("button", {
    type: "button",
    class: `toggle-chip${prefs.instantSubmit ? " is-on" : ""}`,
    "aria-pressed": String(prefs.instantSubmit),
    title: "开启后点击或按键选择选项即立刻判分展开解析",
    text: "⚡ 秒刷模式",
  });
  instantBtn.addEventListener("click", () => {
    const next = !getPrefs().instantSubmit;
    saveSettings({ instantSubmit: next });
    instantBtn.classList.toggle("is-on", next);
    instantBtn.setAttribute("aria-pressed", String(next));
    showToast(next ? "已开启秒刷模式：点选即刻判分" : "已关闭秒刷模式：先选后交");
  });

  const autoNextBtn = el("button", {
    type: "button",
    class: `toggle-chip${prefs.autoNext ? " is-on" : ""}`,
    "aria-pressed": String(prefs.autoNext),
    title: "开启后答对单选题时短暂停顿自动切入下一题",
    text: "➔ 对后自切",
  });
  autoNextBtn.addEventListener("click", () => {
    const next = !getPrefs().autoNext;
    saveSettings({ autoNext: next });
    autoNextBtn.classList.toggle("is-on", next);
    autoNextBtn.setAttribute("aria-pressed", String(next));
    showToast(next ? "已开启答对自动下一题" : "已关闭答对自动下一题");
  });

  wrap.append(instantBtn, autoNextBtn);
  return wrap;
}

/** 按章节和范围逐题练习，并返回用于离开页面时清理按键监听的函数。 */
export async function renderPlayer(main, params, isCurrent = () => true) {
  const chapterId = params.chapterId;
  const scope = params.scope || "core";
  const [topics, meta] = await Promise.all([getTopics(), getMeta()]);
  const completed = completedChapters(meta);
  const chapterQuestions = await getChapterQuestions(chapterId);
  let effectiveScope = scope;
  let list = filterByScope(chapterQuestions, scope, completed);
  let fellBackToLater = false;
  let fellBackToCore = false;
  if (!list.length && scope === "core") {
    const laterList = filterByScope(chapterQuestions, "later", completed);
    if (laterList.length) {
      list = laterList;
      effectiveScope = "later";
      fellBackToLater = true;
    }
  } else if (!list.length && scope === "later") {
    const coreList = filterByScope(chapterQuestions, "core", completed);
    if (coreList.length) {
      list = coreList;
      effectiveScope = "core";
      fellBackToCore = true;
    }
  }
  if (!isCurrent()) return () => {};
  if (!list.length) {
    main.innerHTML = "";
    main.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "这个范围暂时没有题目" }),
      el("p", { class: "sub", text: "换一个范围，或回到章节页查看全部题目。" }),
      el("a", { class: "btn primary", href: `#/ch/${encodeURIComponent(chapterId)}`, text: "返回章节" }),
    ]));
    return () => {};
  }
  let index = Number.parseInt(params.i, 10);
  if (params.qid) {
    const stableIndex = list.findIndex((q) => q.id === params.qid);
    if (stableIndex >= 0) index = stableIndex;
  }
  if (!Number.isFinite(index) || index < 0) index = 0;
  if (index >= list.length) index = list.length - 1;

  const chapter = meta.chapters.find((c) => String(c.id) === String(chapterId));
  const chapterTitle = chapter
    ? (chapter.kind === "supplement" ? `补充 · ${chapter.titleZh}` : `第 ${chapterId} 章`)
    : `第 ${chapterId} 章`;
  const scopeText = fellBackToLater
    ? "主线练习"
    : (fellBackToCore ? "核心练习" : (SCOPE_TEXT[effectiveScope] || effectiveScope));

  const go = (nextIndex) => {
    if (nextIndex < 0 || nextIndex >= list.length) return;
    location.hash = `#/practice/${encodeURIComponent(chapterId)}?scope=${encodeURIComponent(effectiveScope)}&i=${nextIndex}&qid=${encodeURIComponent(list[nextIndex].id)}`;
  };

  const render = () => {
    const q = list[index];
    storage.setUI({ lastChapter: chapterId, lastQuestionId: q.id });
    showChapterQuestionToc({
      chapterId,
      chapterTitle: chapter ? `第 ${chapterId} 章 · ${chapter.titleZh}` : chapterTitle,
      questions: chapterQuestions,
      completed,
      currentId: q.id,
      currentQuestion: q,
      topics,
      meta,
    });
    main.innerHTML = "";

    const calcSummary = () => {
      const answered = list.filter((item) => {
        const record = storage.getAnswer(item.id);
        return Boolean(record && (record.attempts || 0) > 0);
      }).length;
      const correct = list.filter((item) => storage.getAnswer(item.id)?.correct === true).length;
      return `本范围 ${list.length} 道 · 已答 ${answered} · 答对 ${correct}`;
    };

    const head = el("div", { class: "card practice-head-card" });
    const headTop = el("div", { class: "practice-head-top" });
    const crumbs = el("div", { class: "crumbs" });
    crumbs.append(
      el("a", { href: "#/", text: "首页" }),
      document.createTextNode(" / "),
      el("a", { href: `#/ch/${encodeURIComponent(chapterId)}`, text: chapterTitle }),
      document.createTextNode(` / ${scopeText}`)
    );
    const titleBlock = el("div", { class: "practice-title-block" }, [
      crumbs,
      el("h1", { class: "practice-title", text: `${chapterTitle} · ${scopeText}` }),
    ]);
    headTop.append(titleBlock, buildPracticeToggles());
    head.appendChild(headTop);

    const summary = el("p", { class: "sub practice-summary", text: calcSummary() });
    head.appendChild(summary);
    const showUncompletedNotice = effectiveScope === "later" && !completed.has(String(chapterId));
    if (showUncompletedNotice) {
      const noticeText = fellBackToLater
        ? `${chapterTitle}尚未标记学完，已自动展开 ${list.length} 道主线题`
        : `${chapterTitle}尚未标记学完`;
      const noticeRow = el("div", { class: "notice fallback-scope-notice" }, [
        el("span", { text: noticeText }),
      ]);
      const markBtn = el("button", { type: "button", class: "btn small ok-soft-btn", text: "标记本章已学完" });
      markBtn.addEventListener("click", () => {
        noticeRow.remove();
        toggleChapterCompleted(meta, chapterId);
        showToast(`已标记${chapterTitle}学完`);
        navigate(`#/practice/${encodeURIComponent(chapterId)}?scope=core&i=${index}&qid=${encodeURIComponent(q.id)}`);
      });
      noticeRow.appendChild(markBtn);
      head.appendChild(noticeRow);
    } else if (fellBackToCore) {
      head.appendChild(el("div", {
        class: "notice fallback-scope-notice",
        text: `${chapterTitle}已标记为“已学完”，已切回核心练习`,
      }));
    }
    head.appendChild(buildPager("top", index, list.length, go));
    main.appendChild(head);

    const questionCard = buildCard(q, {
      topics,
      meta,
      questionNumber: questionNumber(chapterQuestions, q, completed),
      sourceContext: "chapter",
      onAutoNext: () => {
        if (index + 1 < list.length) go(index + 1);
      },
      onChange: () => {
        summary.textContent = calcSummary();
        if (!storage.isPersistent()) showToast("本地存储不可用，本次作答未持久保存");
      },
    });
    questionCard.appendChild(buildPager("bottom", index, list.length, go));
    main.appendChild(questionCard);

    const foot = el("div", { class: "practice-foot" });
    const footLeft = el("div", { class: "actions", style: "margin-top:0" });
    const reset = el("button", { type: "button", class: "btn ghost small q-redo-btn", text: "重做本题" });
    reset.addEventListener("click", () => {
      storage.resetQuestion(q.id);
      render();
    });
    footLeft.append(
      reset,
      el("a", { class: "btn ghost small", href: `#/ch/${encodeURIComponent(chapterId)}`, text: "回到章节题单" }),
    );
    foot.appendChild(footLeft);
    main.appendChild(foot);
    setQuestionProgress(index, list.length);
    main.focus({ preventScroll: true });
  };

  render();

  const unbindKeys = bindQuestionKeys(main, () => go(index - 1), () => go(index + 1), true);
  return () => {
    unbindKeys();
    setSelectionPopoverQuestion(null);
  };
}

/**
 * 通用自定义队列连续刷题（支持错题攻坚、收藏连刷、知识点专项、薄弱点突击、筛选题单、模拟考错题重刷）。
 */
export async function renderQueuePlayer(
  main,
  {
    title,
    subtitle,
    backHref,
    backLabel,
    ids,
    currentIndex = 0,
    currentQid = "",
    onNavigate,
    blindReview = false,
    reasonById = null,
    roundState = null,
    onRoundRecord = null,
    onRestartFresh = null,
    refreshLabel = "🔄 完成本轮并刷新剩余队列",
    tocMode = "chapter",
  },
  isCurrent = () => true
) {
  const [topics, meta] = await Promise.all([getTopics(), getMeta()]);
  if (!isCurrent()) return () => {};
  const completed = completedChapters(meta);

  if (!ids || !ids.length) {
    main.innerHTML = "";
    main.appendChild(el("div", { class: "card" }, [
      el("h1", { text: title || "专项连续练习" }),
      el("p", { class: "empty", text: "当前队列中没有符合条件的题目。" }),
      el("div", { class: "actions" }, [
        el("a", { class: "btn primary", href: backHref || "#/", text: backLabel || "返回" }),
      ]),
    ]));
    return () => {};
  }

  let index = Number.parseInt(currentIndex, 10);
  if (currentQid) {
    const found = ids.findIndex((item) => item.id === currentQid);
    if (found >= 0) index = found;
  }
  if (!Number.isFinite(index) || index < 0) index = 0;
  if (index >= ids.length) index = ids.length - 1;

  const targetEntry = ids[index];
  const useSetToc = tocMode === "set" && isZjuQuestionId(targetEntry.id);
  let chapterId = String(targetEntry.ch);
  let chapterQuestions = [];
  let question = null;
  let zjuSetTitle = "";
  if (useSetToc) {
    question = await getZjuQuestion(targetEntry.id);
    if (!isCurrent()) return () => {};
    if (question) {
      chapterId = String(question.primaryChapterId || targetEntry.ch || "1");
      chapterQuestions = await getZjuSetQuestions(question.setId);
      const zjuDoc = await getZjuExams();
      if (!isCurrent()) return () => {};
      zjuSetTitle = (zjuDoc.sets || []).find((s) => s.id === question.setId)?.title || question.setId;
    }
  } else {
    chapterQuestions = await getChapterQuestions(chapterId);
    if (!isCurrent()) return () => {};
    question = chapterQuestions.find((q) => q.id === targetEntry.id);
  }
  if (!question) {
    main.innerHTML = "";
    main.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "题目加载失败" }),
      el("a", { class: "btn", href: backHref || "#/", text: backLabel || "返回" }),
    ]));
    return () => {};
  }

  const chapter = meta.chapters.find((c) => String(c.id) === chapterId);
  const go = (nextIndex) => {
    if (nextIndex < 0 || nextIndex >= ids.length) return;
    onNavigate(nextIndex, ids[nextIndex].id);
  };

  const render = () => {
    storage.setUI({ lastChapter: chapterId, lastQuestionId: question.id });
    showChapterQuestionToc({
      chapterId,
      chapterTitle: useSetToc
        ? zjuSetTitle
        : (chapter ? `第 ${chapterId} 章 · ${chapter.titleZh}` : `第 ${chapterId} 章`),
      questions: chapterQuestions,
      completed,
      currentId: question.id,
      currentQuestion: question,
      topics,
      meta,
      sequential: useSetToc,
      tocTitle: useSetToc ? "套卷题目目录" : "",
      linkParams: useSetToc ? { from: "zju", set: question.setId } : {},
    });
    main.innerHTML = "";

    const calcSummary = () => {
      if (roundState) {
        return `${subtitle ? `${subtitle} · ` : ""}队列 ${ids.length} 题 · 本轮已答 ${roundState.answered.size} · 本轮答对 ${roundState.correct.size}`;
      }
      const answered = ids.filter((item) => (storage.getAnswer(item.id)?.attempts || 0) > 0).length;
      const correct = ids.filter((item) => storage.getAnswer(item.id)?.correct === true).length;
      return `${subtitle ? `${subtitle} · ` : ""}队列 ${ids.length} 题 · 已答 ${answered} · 答对 ${correct}`;
    };

    const head = el("div", { class: "card practice-head-card" });
    const headTop = el("div", { class: "practice-head-top" });
    const safeBackHref = typeof backHref === "string" && backHref.startsWith("#/") ? backHref : "#/";
    const qCrumbs = el("div", { class: "crumbs" });
    qCrumbs.append(
      el("a", { href: "#/", text: "首页" }),
      document.createTextNode(" / "),
      el("a", { href: safeBackHref, text: backLabel || "返回" }),
      document.createTextNode(" / 连续刷题")
    );
    const titleBlock = el("div", { class: "practice-title-block" }, [
      qCrumbs,
      el("h1", { class: "practice-title", text: title || "专项连续练习" }),
    ]);
    headTop.append(titleBlock, buildPracticeToggles());
    head.appendChild(headTop);

    const summary = el("p", { class: "sub practice-summary", text: calcSummary() });
    head.appendChild(summary);
    head.appendChild(buildPager("top", index, ids.length, go));
    main.appendChild(head);

    const dueReason = reasonById && typeof reasonById.get === "function" ? reasonById.get(question.id) : "";
    const effectiveBlind = Boolean(blindReview && !(roundState && roundState.answered.has(question.id)));
    const qNum = useSetToc
      ? (chapterQuestions.findIndex((item) => item.id === question.id) + 1)
      : questionNumber(chapterQuestions, question, completed);
    const questionCard = buildCard(withEffectiveTier(question, completed), {
      topics,
      meta,
      questionNumber: qNum,
      sourceContext: useSetToc ? "set" : "chapter",
      blindReview: effectiveBlind,
      dueReason,
      onRoundResult: (qid, isCorrect) => {
        if (roundState) {
          roundState.answered.add(qid);
          if (isCorrect) roundState.correct.add(qid);
          else roundState.correct.delete(qid);
        }
        if (typeof onRoundRecord === "function") onRoundRecord(qid, isCorrect);
      },
      onAutoNext: () => {
        if (index + 1 < ids.length) go(index + 1);
      },
      onChange: () => {
        summary.textContent = calcSummary();
      },
    });
    questionCard.appendChild(buildPager("bottom", index, ids.length, go));
    main.appendChild(questionCard);

    if (index === ids.length - 1) {
      const endBar = el("div", { class: "card queue-end-bar" }, [
        el("strong", { text: "已到本轮最后一题" }),
      ]);
      const endActs = el("div", { class: "actions", style: "margin-top:0" });
      if (typeof onRestartFresh === "function") {
        const refreshBtn = el("button", { type: "button", class: "btn small primary", text: refreshLabel });
        refreshBtn.addEventListener("click", () => onRestartFresh());
        endActs.appendChild(refreshBtn);
      }
      if (safeBackHref !== "#/plan") {
        endActs.appendChild(el("a", { class: "btn small ghost", href: "#/plan", text: "冲刺路线图" }));
      }
      endBar.appendChild(endActs);
      main.appendChild(endBar);
    }

    const foot = el("div", { class: "practice-foot" });
    const footLeft = el("div", { class: "actions", style: "margin-top:0" });
    const reset = el("button", { type: "button", class: "btn ghost small q-redo-btn", text: "重做本题" });
    reset.addEventListener("click", () => {
      if (roundState && blindReview) {
        roundState.answered.delete(question.id);
        roundState.correct.delete(question.id);
        if (typeof onRoundRecord === "function") onRoundRecord(question.id, false);
      }
      storage.resetQuestion(question.id);
      render();
    });
    footLeft.append(
      reset,
      el("a", { class: "btn ghost small", href: backHref || "#/", text: backLabel || "返回" }),
    );
    foot.appendChild(footLeft);
    main.appendChild(foot);
    setQuestionProgress(index, ids.length);
    main.focus({ preventScroll: true });
  };

  render();

  const unbindKeys = bindQuestionKeys(main, () => go(index - 1), () => go(index + 1), true);
  return () => {
    unbindKeys();
    setSelectionPopoverQuestion(null);
  };
}

export function bindQuestionKeys(main, previous, next, answerKeys = false) {
  const keyHandler = (event) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector("dialog[open]")) return;
    if (document.querySelector("#cmdPaletteBackdrop:not([hidden])")) return;
    const target = event.target;
    if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;

    const card = main.querySelector(".qcard");
    if (!card || !card.isConnected) return;
    const lower = event.key.toLowerCase();

    if (event.key === "ArrowRight" || lower === "j") {
      event.preventDefault();
      card._qActions?.cancelAutoNext?.();
      next();
      return;
    }
    if (event.key === "ArrowLeft" || lower === "k") {
      event.preventDefault();
      card._qActions?.cancelAutoNext?.();
      previous();
      return;
    }
    if (lower === "n") {
      event.preventDefault();
      card._qActions?.openNotes?.();
      return;
    }
    if (lower === "f") {
      event.preventDefault();
      card._qActions?.toggleFavorite?.();
      return;
    }
    if (lower === "r") {
      const redoBtn = main.querySelector(".q-redo-btn");
      if (redoBtn) {
        event.preventDefault();
        redoBtn.click();
      }
      return;
    }

    if (!answerKeys) return;

    const key = event.key.toUpperCase();
    const keys = ["A", "B", "C", "D", "E"];
    const picked = keys.includes(key)
      ? key
      : (["1", "2", "3", "4", "5"].includes(event.key) ? keys[Number(event.key) - 1] : null);
    if (picked) {
      const btn = card.querySelector(`.options .opt:nth-child(${keys.indexOf(picked) + 1})`);
      if (btn && !btn.disabled) {
        event.preventDefault();
        btn.click();
        return;
      }
    }

    if (lower === "e") {
      event.preventDefault();
      card._qActions?.reveal?.();
      return;
    }

    if (event.key === "Enter" && !event.shiftKey && !target?.closest("button,a")) {
      const submitBtn = card.querySelector(".q-primary-actions .btn.primary");
      if (submitBtn && !submitBtn.disabled) {
        event.preventDefault();
        submitBtn.click();
      } else if (card._qActions?.isSubmitted?.()) {
        event.preventDefault();
        card._qActions?.cancelAutoNext?.();
        next();
      }
    }
  };
  document.addEventListener("keydown", keyHandler);

  return () => document.removeEventListener("keydown", keyHandler);
}
