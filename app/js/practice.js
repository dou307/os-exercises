/**
 * 题目卡与练习流程。
 *
 * 判分规则：
 * - `single_choice` 且 `scoring === "auto"`：提交后自动判分，保存实际选择与首次结果。
 * - `multi_blank`：只展示原始选项块与答案，不生成自动判分。
 * - `constructed_response`：先自答，再看参考答案并自评。
 * - `reviewStatus === "disputed"`：显示原答案与勘误，明确标注不计分。
 *
 * 事件一律挂在这一张卡自己的 DOM 上，不往 document 上加监听：
 * 练习页用 hash 直接跳题时不会重新加载文档，留在 document 上的监听会叠加，
 * 导致键盘选中的选项同时落到看不见的旧题卡上。
 */

import * as storage from "./storage.js";
import { getMeta, getTopics, getChapterQuestions, topicTitle } from "./questions.js";
import { completedChapters, filterByScope, SCOPE_TEXT } from "./tiers.js";
import { renderMath } from "./math.js";
import { questionNumber } from "./numbering.js";
import { noteLink } from "./settings.js";
import { showChapterQuestionToc } from "./question-toc.js";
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

function explainDetails(q) {
  const wrap = el("div", { class: "explain" });
  wrap.appendChild(el("div", { class: "answer-line", text: `参考答案：${q.originalAnswer || "—"}` }));
  if (q.answerReview) wrap.appendChild(el("p", { class: "qmeta", text: `复核（${q.answerReview.reviewedAt}）：${q.answerReview.conclusion}` }));
  const errata = errataBlock(q);
  if (errata) wrap.appendChild(errata);
  if (q.disputeFollowup) {
    wrap.appendChild(el("p", { class: "dispute-followup qmeta", text:
      `争议复审（${q.disputeFollowup.reviewedAt}）：${q.disputeFollowup.resolution}。${q.disputeFollowup.conclusion}` }));
  }
  // 多空题：题干用（ ）占位，答案用 ①②③ 或“依次对应”编号；这里把两者对应关系写清楚，
  // 否则读者要在长题干里自己数第几个空。
  if (q.type === "multi_blank" && q.optionBlocks && q.optionBlocks.length) {
    wrap.appendChild(el("p", {
      class: "answer-hint",
      text: "多空题按题干中括号的顺序对应：独立空位会标 ①、②……；“依次对应Ⅰ～Ⅵ”表示答案按 Ⅰ、Ⅱ、Ⅲ… 的顺序排列。",
    }));
  }
  const body = el("div", { class: "explain-body", html: q.originalExplanationHtml || "<p>（暂无解析）</p>" });
  wrap.appendChild(body);
  const saveSel = el("button", { type: "button", class: "btn ghost small explain-save-sel", text: "存选中解析到收藏" });
  saveSel.addEventListener("click", () => {
    const text = (window.getSelection ? window.getSelection().toString() : "").trim();
    if (!text) {
      showToast("请先划选解析中的文字");
      return;
    }
    const res = storage.addQuestionNote(q.id, text);
    if (res.ok) showToast(res.duplicate ? "该内容已在收藏中" : "已存入本题收藏");
  });
  wrap.appendChild(el("div", { class: "actions explain-actions" }, [saveSel]));
  return wrap;
}

function errataBlock(q) {
  if (!q.errata || !q.errata.length) return null;
  const box = el("div", { class: "errata" });
  box.appendChild(el("h4", { text: "本地审核备注" }));
  const list = el("ul");
  q.errata.forEach((entry) => {
      const kind = entry.kind === "disputed_answer" ? "答案存疑" : (entry.kind === "assumption" ? "前提说明" : (entry.kind === "explanation" ? "解析勘误" : "措辞备注"));
      const item = el("li", { text: `${kind}：${entry.issue}${entry.detail ? ` ${entry.detail}` : ""}` });
      if (entry.suggestedCorrection) item.appendChild(el("p", { text: `修正建议：${entry.suggestedCorrection}` }));
      (entry.evidenceLinks || []).forEach((source) => {
        if (!/^https:\/\//.test(source.url)) return;
        item.appendChild(el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer", text: ` 依据：${source.title}` }));
      });
      list.appendChild(item);
  });
  box.appendChild(list);
  if (q.errata.some((e) => e.scoring === "excluded")) {
    box.appendChild(el("p", { text: "本题不进入自动计分，只用于阅读与自评。", style: "margin:8px 0 0" }));
  }
  return box;
}

/**
 * 构建题目卡。
 * @param {object} q 题目
 * @param {{onChange?: Function, topics?: Map, meta?: object, chapterLabel?: Function}} ctx
 */
export function buildCard(q, ctx) {
  const topics = ctx.topics || new Map();
  const card = el("article", { class: "card qcard", "data-qid": q.id });
  if (q.yearAuditNotice) card.appendChild(el("p", { class: "notice warn year-audit", text: q.yearAuditNotice }));

  const head = el("div", { class: "qhead" });
  if (ctx.questionNumber > 0) head.appendChild(badge("第" + ctx.questionNumber + "题", "question-number"));
  if (TYPE_TEXT[q.type]) head.appendChild(badge(TYPE_TEXT[q.type]));
  if (q.reviewStatus === "disputed") head.appendChild(badge("待核对 · 不计分", "disputed"));
  const favoriteButton = el("button", { type: "button", class: "btn ghost small favorite-toggle" });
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
  head.appendChild(favoriteButton);
  card.appendChild(head);

  card.appendChild(el("p", {
    class: "qmeta",
    text: `${q.source.sectionTitle}${q.source.subsectionTitle ? ` / ${q.source.subsectionTitle}` : ""}`,
  }));
  if (q.source.title) card.appendChild(el("p", { class: "qmeta", text: `原题标题：${q.source.title}` }));
  const needed = (q.prerequisiteTopicIds || []).filter((id) => {
    const topic = topics.get(id);
    return topic && !(ctx.meta ? completedChapters(ctx.meta) : new Set()).has(String(topic.chapterId));
  });
  if (needed.length) card.appendChild(el("div", { class: "notice", text: `涉及尚未标记学完的知识点：${needed.map((id) => topicTitle(topics, id)).join("、")}。可先阅读相关笔记，再练习本题。` }));
  (q.prerequisiteGaps || []).forEach((gap) => card.appendChild(el("div", { class: "notice warn", text: `前置缺口：${gap}` })));

  const stem = el("div", { class: "stem", html: q.stemHtml });
  card.appendChild(stem);

  const recorded = storage.isRetrying(q.id) ? null : storage.getAnswer(q.id);
  const pending = storage.getPending(q.id);
  let selected = recorded && recorded.selected ? recorded.selected : (pending || "");
  let submitted = Boolean(
    recorded
    && (recorded.attempts || 0) > 0
    && (recorded.correct !== null || recorded.selfAssessment || recorded.scoring === "excluded")
  );

  // ---- 选项 ----
  const optionNodes = new Map();
  if (q.type === "single_choice") {
    const list = el("ul", { class: "options" });
    q.options.forEach((option) => {
      const btn = el("button", { type: "button", class: "opt", "aria-pressed": String(selected === option.key) });
      btn.appendChild(el("span", { class: "key", text: option.key }));
      btn.appendChild(el("span", { class: "opt-text", html: option.html }));
      btn.addEventListener("click", () => {
        if (submitted) return;
        selected = option.key;
        storage.setPending(q.id, selected);
        optionNodes.forEach((node, key) => node.setAttribute("aria-pressed", String(key === selected)));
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
    box.appendChild(el("label", { for: id, text: "自答草稿" }));
    const area = el("textarea", { id, placeholder: "写下思路、时序表或关键结论…" });
    area.value = storage.getDraft(q.id);
    area.addEventListener("input", () => storage.saveDraft(q.id, area.value));
    area.addEventListener("keydown", (event) => event.stopPropagation());
    box.appendChild(area);
    card.appendChild(box);
  }

  // ---- 操作区 ----
  const actions = el("div", { class: "actions" });
  const submitBtn = el("button", { type: "button", class: "btn primary", text: "提交答案" });
  const revealBtn = el("button", { type: "button", class: "btn ghost", text: "查看解析" });
  actions.appendChild(submitBtn);
  actions.appendChild(revealBtn);
  card.appendChild(actions);

  // 判分结果要能被读屏软件播报：只改 textContent 不会触发朗读，必须有 aria-live 容器
  const resultBox = el("div", { class: "result", hidden: "hidden", role: "status", "aria-live": "polite" });
  card.appendChild(resultBox);
  const explainBox = explainDetails(q);
  explainBox.hidden = true;
  card.appendChild(explainBox);

  const savedNotesBox = el("div", { class: "saved-notes", hidden: true });
  card.appendChild(savedNotesBox);

  const renderSavedNotes = () => {
    const items = storage.getQuestionNotes(q.id);
    savedNotesBox.replaceChildren();
    if (!items.length) {
      savedNotesBox.hidden = true;
      return;
    }
    savedNotesBox.hidden = false;
    savedNotesBox.appendChild(el("div", { class: "saved-notes-title", text: "已收藏的知识点" }));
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
      return;
    }
    paintFavorite();
    renderSavedNotes();
  };
  window.addEventListener("os-exercises:changed", onNotesChanged);

  if (q.topicIds?.length) {
    card.appendChild(el("p", {
      class: "qmeta qdetails",
      text: "知识点：" + q.topicIds.map((tid) => topicTitle(topics, tid)).join("、"),
    }));
  }

  const firstTopic = q.topicIds && q.topicIds.length ? topics.get(q.topicIds[0]) : null;
  const uri = firstTopic && noteLink(firstTopic.noteFile, ctx.meta || {});
  if (uri) {
    const row = el("div", { class: "actions" });
    row.appendChild(el("a", {
      class: "btn ghost small",
      href: uri,
      text: `在笔记中打开 ${firstTopic.noteFile}`,
    }));
    card.appendChild(row);
  }

  function paintSubmitted(record) {
    submitted = true;
    optionNodes.forEach((node, key) => {
      node.disabled = true;
      node.setAttribute("aria-pressed", String(record.selected === key));
      if (autoScored(q)) {
        if (key === q.originalAnswer) node.classList.add("is-right");
        else if (record.selected === key) node.classList.add("is-wrong");
      }
    });
    submitBtn.disabled = true;
    submitBtn.textContent = "已提交";
  }

  function showResult(kind, text) {
    resultBox.hidden = false;
    resultBox.className = `result ${kind}`;
    resultBox.textContent = text;
    // 手机上一道题常常超过一屏，判分结果在折叠线以下；只有真的看不见时才滚动，
    // 桌面上结果本来就可见，强行滚动会打断阅读解析。
    const rect = resultBox.getBoundingClientRect();
    if (rect.top > window.innerHeight - 80) {
      resultBox.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  function reveal() {
    explainBox.hidden = false;
    revealBtn.disabled = true;
    revealBtn.textContent = "解析已展开";
  }

  const selfAssess = buildSelfAssess(q, card, explainBox, showResult, ctx);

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
      storage.recordAnswer(q.id, selected, correct, q.scoring);
      storage.clearPending(q.id);
      paintSubmitted({ selected });
      showResult(correct ? "ok" : "bad", correct
        ? `回答正确，选 ${selected}`
        : `回答错误，你选了 ${selected}，参考答案 ${q.originalAnswer}，已加入收藏`);
      reveal();
      onChange();
      return;
    }
    // 多空题与综合题：不自动判分，展开参考答案后自评
    reveal();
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

  renderMath(card);
  return card;
}

/**
 * 自评区：判断题与综合题用。做成“懒创建”，重复点击不会往卡里追加多份按钮。
 */
function buildSelfAssess(q, card, explainBox, showResult, ctx) {
  let box = null;
  const show = () => {
    if (box) return;
    box = el("div", { class: "actions self-assess" });
    const ok = el("button", { type: "button", class: "btn", text: "自评：会做" });
    const no = el("button", { type: "button", class: "btn", text: "自评：还需复习" });
    const mark = (value, text, kind) => {
      storage.recordSelfAssessment(q.id, value);
      const submit = card.querySelector(".actions .btn.primary");
      submit.disabled = true;
      submit.textContent = "已自评";
      showResult(kind, text);
      if (ctx.onChange) ctx.onChange(q.id);
    };
    ok.addEventListener("click", () => mark("got", "已记为“会做”。", "ok"));
    no.addEventListener("click", () => mark("review", "已记为“还需复习”，会出现在错题回顾里。", "neutral"));
    box.appendChild(ok);
    box.appendChild(no);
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
  progress.firstElementChild.style.width = `${position / count * 100}%`;
}

export function buildPager(placement, index, count, go) {
  const bar = el("div", { class: `pager-bar pager-${placement}`, role: "group", "aria-label": placement === "bottom" ? "底部题目导航" : "顶部题目导航" });
  const prev = el("button", { type: "button", class: "btn small", text: "← 上一题" });
  prev.disabled = index === 0;
  prev.addEventListener("click", () => go(index - 1));
  const next = el("button", { type: "button", class: "btn small primary", text: "下一题 →" });
  next.disabled = index === count - 1;
  next.addEventListener("click", () => go(index + 1));
  const nav = el("div", { class: "pager-buttons" });
  nav.appendChild(prev);
  nav.appendChild(next);
  const pos = el("span", { class: "pos", text: `第 ${index + 1} / ${count} 题` });

  // 题号直达：276 道题的章节靠“下一题”翻页不现实，输入题号即可跳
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
    // 回车在这里是“跳题”，不能让全局监听把它当成“提交答案”
    event.preventDefault();
    event.stopPropagation();
    doJump();
  });
  jump.appendChild(jumpInput);
  jump.appendChild(jumpBtn);

  bar.appendChild(pos);
  bar.appendChild(jump);
  bar.appendChild(nav);
  return bar;
}

/** 按章节和范围逐题练习，并返回用于离开页面时清理按键监听的函数。 */
export async function renderPlayer(main, params, isCurrent = () => true) {
  const chapterId = params.chapterId;
  const scope = params.scope || "core";
  const [topics, meta] = await Promise.all([getTopics(), getMeta()]);
  const completed = completedChapters(meta);
  const chapterQuestions = await getChapterQuestions(chapterId);
  const list = filterByScope(chapterQuestions, scope, completed);
  if (!isCurrent()) return () => {};
  if (!list.length) {
    main.innerHTML = "";
    main.appendChild(el("div", { class: "card" }, [
      el("h1", { text: "这个范围暂时没有题目" }),
      el("p", { class: "sub", text: "换一个范围，或回到章节页查看全部题目。" }),
      el("a", { class: "btn", href: `#/ch/${chapterId}`, text: "返回章节" }),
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
  const chapterTitle = chapter ? (chapter.kind === "supplement" ? `补充 · ${chapter.titleZh}` : `第 ${chapterId} 章`) : `第 ${chapterId} 章`;
  const scopeText = SCOPE_TEXT[scope] || scope;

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
    });
    main.innerHTML = "";

    // 当前范围内的整体进度：只统计本范围，避免“第 3 章 276 道题”这种与练习无关的数字
    const answeredCount = list.filter((item) => {
      const record = storage.getAnswer(item.id);
      return Boolean(record && (record.attempts || 0) > 0);
    }).length;
    const correctCount = list.filter((item) => {
      const record = storage.getAnswer(item.id);
      return Boolean(record && record.correct === true);
    }).length;

    const head = el("div", { class: "card" });
    head.appendChild(el("div", { class: "crumbs", html: `<a href="#/">首页</a> / <a href="#/ch/${encodeURIComponent(chapterId)}">${chapterTitle}</a> / 练习` }));
    head.appendChild(el("h1", { text: `${chapterTitle}练习 · ${scopeText}` }));
    const summary = el("p", {
      class: "sub",
      text: `本范围 ${list.length} 道，已作答 ${answeredCount} 道、答对 ${correctCount} 道`,
    });
    head.appendChild(summary);

    head.appendChild(buildPager("top", index, list.length, go));
    head.appendChild(el("p", { class: "kbd-hint", text: "键盘：A–E 选选项 · Enter 提交 · ← → 切题" }));
    main.appendChild(head);

    const questionCard = buildCard(q, {
      topics,
      meta,
      questionNumber: questionNumber(chapterQuestions, q, completed),
      onChange: () => {
        const answered = list.filter((item) => storage.getAnswer(item.id)).length;
        const correct = list.filter((item) => storage.getAnswer(item.id)?.correct === true).length;
        summary.textContent = `本范围 ${list.length} 道，已作答 ${answered} 道、答对 ${correct} 道`;
        if (!storage.isPersistent()) showToast("本地存储不可用，本次作答未持久保存");
      },
    });
    questionCard.appendChild(buildPager("bottom", index, list.length, go));
    main.appendChild(questionCard);

    const foot = el("div", { class: "actions" });
    const reset = el("button", { type: "button", class: "btn ghost small", text: "重做本题" });
    reset.addEventListener("click", () => {
      storage.resetQuestion(q.id);
      render();
    });
    foot.appendChild(reset);
    foot.appendChild(el("a", { class: "btn ghost small", href: `#/ch/${encodeURIComponent(chapterId)}`, text: "回到章节题单" }));
    main.appendChild(foot);
    setQuestionProgress(index, list.length);
    main.focus({ preventScroll: true });
  };

  const go = (nextIndex) => {
    if (nextIndex < 0 || nextIndex >= list.length) return;
    // 错题答对后会退出范围，重排后的数组下标已变化；用目标 ID 保证不跳过下一题。
    location.hash = `#/practice/${encodeURIComponent(chapterId)}?scope=${encodeURIComponent(scope)}&i=${nextIndex}&qid=${encodeURIComponent(list[nextIndex].id)}`;
  };

  render();

  return bindQuestionKeys(main, () => go(index - 1), () => go(index + 1), true);
}

export function bindQuestionKeys(main, previous, next, answerKeys = false) {
  const keyHandler = (event) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
    // 只认当前可见的这张卡，防止把按键作用到已移除的旧卡上
    const card = main.querySelector(".qcard");
    if (!card || !card.isConnected) return;
    if (event.key === "ArrowRight") { event.preventDefault(); next(); return; }
    if (event.key === "ArrowLeft") { event.preventDefault(); previous(); return; }
    if (!answerKeys) return;
    const key = event.key.toUpperCase();
    const keys = ["A", "B", "C", "D", "E"];
    const picked = keys.includes(key) ? key : (["1", "2", "3", "4", "5"].includes(event.key) ? keys[Number(event.key) - 1] : null);
    if (picked) {
      const btn = card.querySelector(`.options .opt:nth-child(${keys.indexOf(picked) + 1})`);
      if (btn && !btn.disabled) { event.preventDefault(); btn.click(); }
    }
    if (event.key === "Enter" && !event.shiftKey && !target?.closest("button,a")) {
      const submitBtn = card.querySelector(".actions .btn.primary");
      if (submitBtn && !submitBtn.disabled) { event.preventDefault(); submitBtn.click(); }
    }
  };
  document.addEventListener("keydown", keyHandler);

  return () => document.removeEventListener("keydown", keyHandler);
}
