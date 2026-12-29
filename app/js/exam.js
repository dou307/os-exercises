/** 模拟考试 / 随机组卷（#/exam）：设置、答题与计时、交卷与成绩分析。 */

import * as storage from "./storage.js";
import { getChapterQuestions, getQuestion } from "./questions.js";
import { renderMath } from "./math.js";
import { setQuestionProgress, showToast } from "./practice.js";
import { questionHash, queueHash } from "./router.js";
import { completedChapters } from "./tiers.js";
import { recordReviewOutcome } from "./study-plan.js";

const ACTIVE_KEY = "os-exercises:exam-active";
const LAST_KEY = "os-exercises:exam-last";
const HISTORY_KEY = "os-exercises:exam-history:v1";

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    Object.entries(attrs).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "html") appendQuestionHtml(node, value);
      else if (key === "text") node.textContent = value;
      else node.setAttribute(key, value);
    });
  }
  (children || []).forEach((child) => node.appendChild(child));
  return node;
}

// 题库有代码、公式、插图和表格。仅重建安全排版节点，不转移事件或外站资源。
function appendQuestionHtml(target, html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const ALLOWED_TAGS = /^(P|BR|STRONG|EM|B|I|PRE|CODE|SUP|SUB|TABLE|THEAD|TBODY|TR|TH|TD|CAPTION|UL|OL|LI|SPAN|DIV|IMG)$/;
  const ALLOWED_CLASSES = new Set(["mono", "callout", "callout-title"]);
  function copy(parent, source) {
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        parent.append(child.data);
      } else if (child.nodeType === Node.ELEMENT_NODE && ALLOWED_TAGS.test(child.tagName)) {
        const node = document.createElement(child.localName);
        if (child.tagName === "IMG") {
          const src = (child.getAttribute("src") || "").trim();
          if (!src || /^(?:javascript|data):/i.test(src)) continue;
          node.setAttribute("src", src);
          if (child.hasAttribute("alt")) node.setAttribute("alt", child.getAttribute("alt"));
          node.setAttribute("loading", "lazy");
          parent.appendChild(node);
          continue;
        }
        const safeClasses = [...child.classList].filter((c) => ALLOWED_CLASSES.has(c));
        if (safeClasses.length) node.className = safeClasses.join(" ");
        if (child.tagName === "TD" || child.tagName === "TH") {
          const cs = child.getAttribute("colspan");
          const rs = child.getAttribute("rowspan");
          if (cs && /^\d+$/.test(cs)) node.setAttribute("colspan", cs);
          if (rs && /^\d+$/.test(rs)) node.setAttribute("rowspan", rs);
        }
        copy(node, child);
        parent.appendChild(node);
      }
    }
  }
  copy(target, template.content);
}

function renderSolution(q, item) {
  const content = el("div", { class: "exam-solution exam-inline-detail", style: "overflow:auto" });
  const options = el("div", { class: "options" });
  for (const opt of q.options || []) {
    const right = opt.key === q.originalAnswer;
    const selected = opt.key === item.sel;
    const row = el("div", { class: `opt${right ? " is-right" : selected ? " is-wrong" : ""}`, style: "cursor:default" }, [
      el("span", { class: "key", text: opt.key }),
      el("span", { class: "opt-text", html: opt.html }),
    ]);
    if (selected || right) row.appendChild(el("span", {
      class: `badge ${right ? "ok" : "bad"}`, text: selected ? (right ? "选对" : "错选") : "正确答案",
    }));
    options.appendChild(row);
  }
  const explainBox = el("div", { class: "explain" }, [
    el("strong", { class: "answer-line", text: `参考答案：${q.originalAnswer}` }),
  ]);
  if (q.zjuScopeNote) {
    explainBox.appendChild(el("div", { class: "zju-scope-note" }, [
      el("span", { class: "zju-scope-note-label", text: "浙大口径提醒" }),
      el("p", { text: q.zjuScopeNote }),
    ]));
  }
  explainBox.append(
    el("h4", { text: "参考解析" }),
    el("div", { class: "explain-body", html: q.originalExplanationHtml || "暂无解析" }),
  );
  const errEntries = (q.errata || []).filter((e) => e && String(e.issue || "").trim());
  const followupSummary = q.disputeFollowup
    ? [q.disputeFollowup.resolution, q.disputeFollowup.conclusion].filter(Boolean).join("。")
    : "";
  const hasFollowup = Boolean(followupSummary);
  if (errEntries.length || hasFollowup) {
    const isDisputed = q.reviewStatus === "disputed"
      || hasFollowup
      || errEntries.some((e) => e.scoring === "excluded" || e.kind === "disputed_answer");
    const hasSubstantive = isDisputed
      || errEntries.some((e) => e.scoring === "excluded" || !["assumption", "wording"].includes(e.kind));
    if (!hasSubstantive) {
      const noteBox = el("div", { class: "explain-footnote" });
      for (const entry of errEntries) {
        const prefix = entry.kind === "assumption" ? "补充前提：" : "补充说明：";
        const p = el("p", { text: `${prefix}${[entry.issue, entry.detail, entry.fix].filter(Boolean).join(" ")}` });
        if (entry.suggestedCorrection) p.appendChild(el("span", { text: `（${entry.suggestedCorrection}）` }));
        for (const source of entry.evidenceLinks || []) {
          if (/^https:\/\//i.test(source.url)) p.appendChild(el("a", {
            href: source.url, target: "_blank", rel: "noopener noreferrer", text: ` 依据：${source.title}`,
          }));
        }
        noteBox.appendChild(p);
      }
      explainBox.appendChild(noteBox);
    } else {
      const errata = el("div", { class: `errata${isDisputed ? " is-disputed" : " is-note"}` }, [
        el("h4", { text: isDisputed ? "答案争议与说明" : "解析补充" }),
      ]);
      for (const entry of errEntries) {
        errata.appendChild(el("p", { text: [entry.issue, entry.detail, entry.fix].filter(Boolean).join(" ") }));
        if (entry.suggestedCorrection) errata.appendChild(el("p", { text: `建议：${entry.suggestedCorrection}` }));
        for (const source of entry.evidenceLinks || []) {
          if (/^https:\/\//i.test(source.url)) errata.appendChild(el("a", {
            href: source.url, target: "_blank", rel: "noopener noreferrer", text: `依据：${source.title} `,
          }));
        }
      }
      if (hasFollowup) {
        errata.appendChild(el("p", { class: "dispute-followup", text: `结论：${followupSummary}` }));
      }
      if (errEntries.some((e) => e.scoring === "excluded")) {
        errata.appendChild(el("p", { class: "errata-scoring-note", text: "本题不计入自动得分，仅用于阅读与自评。" }));
      }
      explainBox.appendChild(errata);
    }
  }
  if (q.yearAuditNotice) {
    explainBox.appendChild(el("p", { class: "explain-footnote year-audit", text: q.yearAuditNotice }));
  }
  content.append(el("div", { class: "stem", html: q.stemHtml }), options, explainBox);
  renderMath(content);
  return content;
}

function readJsonStore(store, key, fallback) {
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStore(store, key, val) {
  try {
    if (val === null || val === undefined) store.removeItem(key);
    else store.setItem(key, JSON.stringify(val));
  } catch {}
}

function isEligible(entry) {
  return entry.type === "single_choice" && entry.scoring === "auto" && entry.review !== "disputed";
}

function shuffle(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatTimer(sec) {
  const s = Math.max(0, sec);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m} 分 ${r} 秒` : `${r} 秒`;
}

function chapterShortName(chapter) {
  if (!chapter) return "未知章节";
  return chapter.kind === "supplement" ? `补充 · ${chapter.titleZh}` : `第 ${chapter.id} 章 · ${chapter.titleZh}`;
}

export async function renderExam(main, { meta, index, params = {} }, isCurrent = () => true) {
  let view = 0;
  let timerId = null;
  let keyHandler = null;

  const cleanup = () => {
    view++;
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
    if (keyHandler) {
      document.removeEventListener("keydown", keyHandler);
      keyHandler = null;
    }
  };

  const eligibleByChapter = new Map();
  const entryById = new Map();
  const zjuEligible = [];
  index.questions.forEach((entry) => {
    entryById.set(entry.id, entry);
    if (!isEligible(entry)) return;
    const ch = String(entry.ch);
    if (!eligibleByChapter.has(ch)) eligibleByChapter.set(ch, []);
    eligibleByChapter.get(ch).push(entry);
    if (entry.bank === "zju") zjuEligible.push(entry);
  });

  const chaptersWithPool = meta.chapters.filter((ch) => (eligibleByChapter.get(String(ch.id)) || []).length > 0);
  const chapterById = new Map(meta.chapters.map((ch) => [String(ch.id), ch]));

  const renderSetup = () => {
    cleanup();
    setQuestionProgress();
    window.scrollTo(0, 0);
    main.innerHTML = "";

    const card = el("div", { class: "card" });
    card.appendChild(el("h1", { text: "模拟考试" }));
    card.appendChild(el("p", {
      class: "sub",
      text: "单选题随机组卷 · 交卷计入学习记录，错题自动收藏。",
    }));

    const completed = completedChapters(meta);
    const isMock40Preset = params && params.preset === "mock40";
    const isZjuPreset = params && params.preset === "zju" && zjuEligible.length > 0;
    const paramCh = params && params.ch ? String(params.ch) : "";
    const hasParamCh = Boolean(paramCh && (eligibleByChapter.get(paramCh) || []).length > 0);
    const defaultSelected = isMock40Preset
      ? new Set(chaptersWithPool.map((ch) => String(ch.id)))
      : (hasParamCh
        ? new Set([paramCh])
        : new Set(chaptersWithPool.filter((ch) => completed.has(String(ch.id))).map((ch) => String(ch.id))));
    if (!defaultSelected.size && chaptersWithPool.length) {
      const ch1 = chaptersWithPool.find((ch) => String(ch.id) === "1") || chaptersWithPool[0];
      defaultSelected.add(String(ch1.id));
    }
    const rawParamCount = Number.parseInt(params && params.count, 10);
    const hasCustomCount = Number.isFinite(rawParamCount) && rawParamCount >= 1 && rawParamCount <= 40;
    const countChoices = [10, 15, 20, 40];
    if (hasCustomCount && !countChoices.includes(rawParamCount)) {
      countChoices.push(rawParamCount);
      countChoices.sort((a, b) => a - b);
    }
    const defaultCount = isMock40Preset ? 40 : (hasCustomCount ? rawParamCount : 20);

    const presets = el("div", { class: "exam-presets" });
    card.appendChild(presets);

    let bankSection = null;
    if (zjuEligible.length > 0) {
      bankSection = el("div", { class: "exam-section" });
      bankSection.appendChild(el("strong", { text: "题库" }));
      const bankRow = el("div", { class: "exam-radios" });
      [
        { value: "all", label: "全部题库（408 + 浙大）" },
        { value: "408", label: "仅 408 基准" },
        { value: "zju", label: `仅浙大校内真题（${zjuEligible.length} 道单选）` },
      ].forEach((opt) => {
        const input = el("input", { type: "radio", name: "examBank", value: opt.value });
        if ((isZjuPreset ? "zju" : "all") === opt.value) input.checked = true;
        bankRow.appendChild(el("label", { class: "exam-radio" }, [input, el("span", { text: opt.label })]));
      });
      bankSection.appendChild(bankRow);
      card.appendChild(bankSection);
    }

    const chSection = el("div", { class: "exam-section" });
    const chHead = el("div", { class: "exam-section-head" }, [
      el("strong", { text: "选择章节" }),
      el("div", { class: "exam-mini-actions" }),
    ]);
    const allBtn = el("button", { type: "button", class: "btn ghost small", text: "全选" });
    const clearBtn = el("button", { type: "button", class: "btn ghost small", text: "清空" });
    const learnedBtn = el("button", { type: "button", class: "btn ghost small", text: "仅选已学章节" });
    chHead.querySelector(".exam-mini-actions").append(learnedBtn, allBtn, clearBtn);
    chSection.appendChild(chHead);

    const chList = el("div", { class: "exam-chapters", style: "grid-template-columns:repeat(auto-fill,minmax(min(188px,100%),1fr));gap:6px" });
    const boxes = [];
    chaptersWithPool.forEach((ch) => {
      const id = String(ch.id);
      const count = (eligibleByChapter.get(id) || []).length;
      const input = el("input", { type: "checkbox", value: id });
      input.checked = defaultSelected.has(id);
      boxes.push(input);
      const label = el("label", { class: "exam-check" }, [
        input,
        el("span", { text: `${chapterShortName(ch)}（${count} 题）` }),
      ]);
      chList.appendChild(label);
    });
    chSection.appendChild(chList);
    card.appendChild(chSection);

    const countSection = el("div", { class: "exam-section" });
    countSection.appendChild(el("strong", { text: "题量" }));
    const countRow = el("div", { class: "exam-radios" });
    countChoices.forEach((n) => {
      const input = el("input", { type: "radio", name: "examCount", value: String(n) });
      if (n === defaultCount) input.checked = true;
      countRow.appendChild(el("label", { class: "exam-radio" }, [input, el("span", { text: `${n} 题` })]));
    });
    countSection.appendChild(countRow);
    card.appendChild(countSection);

    const sourceSection = el("div", { class: "exam-section" });
    sourceSection.appendChild(el("strong", { text: "题源" }));
    const sourceRow = el("div", { class: "exam-radios" });
    [
      { value: "all", label: "全部" },
      { value: "unanswered", label: "只出未做过的" },
      { value: "wrong_fav", label: "优先错题与收藏" },
    ].forEach((opt, i) => {
      const input = el("input", { type: "radio", name: "examSource", value: opt.value });
      if (i === 0) input.checked = true;
      sourceRow.appendChild(el("label", { class: "exam-radio" }, [input, el("span", { text: opt.label })]));
    });
    sourceSection.appendChild(sourceRow);
    card.appendChild(sourceSection);

    const timedInput = el("input", { type: "checkbox", id: "examTimed" });
    timedInput.checked = isMock40Preset || isZjuPreset;
    const coreOnlyInput = el("input", { type: "checkbox", id: "examCoreOnly" });
    coreOnlyInput.checked = hasParamCh;
    const coreOnlyLabel = el("label", { class: "exam-check", for: "examCoreOnly" }, [
      coreOnlyInput,
      el("span", { text: "仅限主线核心题（排除课外补充题）" }),
    ]);
    const timedRow = el("div", { class: "exam-section exam-toggle-row" }, [
      el("label", { class: "exam-check", for: "examTimed" }, [
        timedInput,
        el("span", { text: "限时（每题 1.5 分钟）" }),
      ]),
      coreOnlyLabel,
    ]);
    card.appendChild(timedRow);

    const startBtn = el("button", { type: "button", class: "btn primary", text: "开始考试" });
    const hint = el("span", { class: "exam-pool-hint", role: "status" });
    const currentBank = () => card.querySelector('input[name="examBank"]:checked')?.value || "all";
    const selection = () => {
      const bank = currentBank();
      const selectedChapters = boxes.filter((b) => b.checked).map((b) => b.value);
      const count = Number(card.querySelector('input[name="examCount"]:checked').value);
      const source = card.querySelector('input[name="examSource"]:checked').value;
      const coreOnly = coreOnlyInput.checked;
      const rawPool = selectedChapters.flatMap((ch) => eligibleByChapter.get(ch) || [])
        .filter((entry) => (bank === "all" || (entry.bank || "408") === bank))
        .filter((entry) => (!coreOnly || entry.tier !== "supplement"));
      const pool = rawPool.filter((entry) => source !== "unanswered" || !storage.getAnswer(entry.id));
      return { bank, selectedChapters, count, source, pool };
    };
    function updatePool(selectedPreset = null) {
      const bank = currentBank();
      coreOnlyLabel.hidden = bank === "zju";
      const { pool, count } = selection();
      const size = Math.min(pool.length, count);
      startBtn.disabled = !size;
      hint.textContent = `当前题池可用：${pool.length} 题 · ` + (size
        ? `本卷 ${size} 题 · ${timedInput.checked ? `限时 ${size * 1.5} 分钟` : "不限时"}`
        : "请调整章节或题源");
      for (const btn of presets.children) {
        btn.setAttribute("aria-pressed", String(btn === selectedPreset));
        btn.classList.toggle("is-active", btn === selectedPreset);
      }
    }
    function selectChapters(ids) {
      boxes.forEach((b) => { b.checked = ids.has(b.value); });
    }
    function setBank(bank) {
      const radio = card.querySelector(`input[name="examBank"][value="${bank}"]`);
      if (radio) radio.checked = true;
    }
    const all = new Set(boxes.map((b) => b.value));
    if (isZjuPreset) selectChapters(all);
    const last = String(storage.getUI().lastChapter);
    const single = new Set([all.has(last) ? last : [...defaultSelected].at(-1)]);
    const presetDefs = [
      ["快速热身", "已学章节 · 10 题 · 不限时", "all", completed, 10, false, "all"],
      ["单章精练", "最近章节 · 20 题 · 不限时", "all", single, 20, false, "all"],
      ["全库仿真模拟", "全库 · 40 题 · 限时 60 分钟", "all", all, 40, true, "all"],
      ["错题攻坚卷", "全库 · 20 题 · 优先错题与收藏", "all", all, 20, false, "wrong_fav"],
    ];
    if (zjuEligible.length > 0) {
      presetDefs.push(["浙大真题模拟", "浙大校内单选 · 20 题 · 限时 30 分钟", "zju", all, 20, true, "all"]);
    }
    for (const [name, detail, bank, ids, count, timed, source] of presetDefs) {
      const btn = el("button", { type: "button", class: "btn exam-preset", style: "display:block;white-space:normal" }, [
        el("strong", { text: name }), el("span", { text: detail }),
      ]);
      btn.addEventListener("click", () => {
        setBank(bank);
        selectChapters(ids);
        card.querySelector(`input[name="examCount"][value="${count}"]`).checked = true;
        card.querySelector(`input[name="examSource"][value="${source}"]`).checked = true;
        timedInput.checked = timed;
        updatePool(btn);
      });
      presets.appendChild(btn);
    }
    for (const [btn, ids] of [[learnedBtn, completed], [allBtn, all], [clearBtn, new Set()]]) {
      btn.addEventListener("click", () => { selectChapters(ids); updatePool(); });
    }
    card.addEventListener("change", () => updatePool());
    updatePool();

    startBtn.addEventListener("click", () => {
      const { selectedChapters, count, source, pool } = selection();
      const timed = timedInput.checked;
      const picked = shuffle(pool);
      if (source === "wrong_fav") {
        const priority = (entry) => Number(storage.getAnswer(entry.id)?.correct === false || storage.isFavorite(entry.id));
        picked.sort((a, b) => priority(b) - priority(a));
      }
      picked.splice(count);
      if (!picked.length) {
        showToast("所选范围和题源下暂无可用题目");
        return;
      }

      const active = {
        v: 1,
        ids: picked.map((e) => e.id),
        answers: {},
        flagged: {},
        current: 0,
        startedAt: new Date().toISOString(),
        deadline: timed ? Date.now() + picked.length * 90000 : null,
        chapters: selectedChapters,
      };
      writeJsonStore(sessionStorage, ACTIVE_KEY, active);
      writeJsonStore(sessionStorage, LAST_KEY, null);
      renderActive(active);
    });

    card.appendChild(el("div", { class: "actions" }, [startBtn, hint]));
    main.appendChild(card);
  };

  const renderResult = (result) => {
    cleanup();
    setQuestionProgress();
    window.scrollTo(0, 0);
    main.innerHTML = "";

    const pct = result.total ? Math.round((result.correct / result.total) * 100) : 0;
    const resultView = view;
    const isWrong = (item) => Boolean(item.sel) && item.correct === false;
    const wrongIds = result.items.filter(isWrong).map((item) => item.id);
    const summaryCard = el("div", { class: "card exam-result-hero" }, [
      el("h1", { text: "考试结果" }),
      el("div", { class: "exam-score" }, [
        el("span", { text: `${pct}% ` }),
        el("span", { style: "font-size:0.6em;color:var(--ok)", text: `答对 ${result.correct} / ${result.total}` }),
      ]),
      el("div", { class: "badges" }, [
        el("span", { class: `badge ${pct >= 75 ? "ok" : "disputed"}`, text: pct >= 75 ? "🎉 达到 75% 过关线" : "建议复盘错题后二刷" }),
        el("span", { class: "badge bad", text: `答错 ${wrongIds.length} 题` }),
        el("span", { class: "badge", text: `未答 ${result.unanswered} 题` }),
        el("span", { class: "badge", text: `用时 ${formatDuration(result.durationSec)}` }),
      ]),
    ]);
    const actions = el("div", { class: "actions" });
    if (wrongIds.length) actions.appendChild(el("a", {
      class: "btn primary", text: `重刷本卷错题（${wrongIds.length} 题）`,
      href: queueHash({ mode: "ids", ids: wrongIds.join(","), title: "模拟考错题重刷" }),
    }));
    const retryBtn = el("button", { type: "button", class: "btn", text: "再来一套" });
    retryBtn.addEventListener("click", () => {
      writeJsonStore(sessionStorage, LAST_KEY, null);
      renderSetup();
    });
    actions.append(retryBtn, el("a", { class: "btn ghost", href: "#/plan", text: "返回冲刺路线图" }));
    actions.append(el("a", { class: "btn ghost", href: "#/review", text: "错题回顾" }));
    actions.appendChild(el("a", { class: "btn ghost", href: "#/stats", text: "学习统计" }));
    summaryCard.appendChild(actions);
    main.appendChild(summaryCard);

    // 按章节统计表
    const byChapter = new Map();
    (result.items || []).forEach((item) => {
      const ch = String(item.ch || "");
      if (!byChapter.has(ch)) byChapter.set(ch, { total: 0, correct: 0 });
      const row = byChapter.get(ch);
      row.total += 1;
      if (item.correct === true) row.correct += 1;
    });
    const tableCard = el("div", { class: "card" });
    tableCard.appendChild(el("h2", { text: "分章统计" }));
    const table = el("table", { class: "exam-table" });
    table.innerHTML = "<thead><tr><th>章节</th><th>题数</th><th>答对</th><th>正确率</th></tr></thead><tbody></tbody>";
    const tbody = table.querySelector("tbody");
    byChapter.forEach((row, ch) => {
      const rate = row.total ? `${Math.round((row.correct / row.total) * 100)}%` : "—";
      const tr = el("tr", {}, [
        el("td", { text: chapterShortName(chapterById.get(ch)) }),
        el("td", { text: String(row.total) }),
        el("td", { text: String(row.correct) }),
        el("td", { text: rate }, [el("progress", {
          class: "exam-rate-bar", max: row.total, value: row.correct, "aria-label": "章节正确率",
          style: "width:72px;height:10px;margin-left:8px;accent-color:var(--ok)",
        })]),
      ]);
      tbody.appendChild(tr);
    });
    tableCard.appendChild(el("div", { class: "table-wrap" }, [table]));
    main.appendChild(tableCard);

    // 逐题列表
    const listCard = el("div", { class: "card" });
    listCard.appendChild(el("h2", { text: "逐题明细" }));
    const filters = el("div", { class: "exam-filters actions" });
    const list = el("ul", { class: "qlist" });
    const empty = el("p", { class: "sub", hidden: true, text: "没有符合条件的题目。" });
    const rows = result.items.map((item, idx) => {
      const entry = entryById.get(item.id);
      const status = !item.sel ? ["", "未答"] : item.correct ? ["ok", "✓ 正确"] : ["bad", "✗ 错误"];
      const expand = el("button", { type: "button", class: "btn small exam-expand", text: "展开解析", "aria-expanded": "false" });
      const badges = el("span", { class: "meta", style: "flex-wrap:wrap" }, [
        el("span", { class: `badge ${status[0]}`, text: status[1] }),
        el("span", { class: "badge", text: `你选 ${item.sel || "—"} · 答案 ${item.ans || "—"}` }),
      ]);
      if (item.flagged) badges.appendChild(el("span", { class: "badge", text: "⚑ 存疑", style: "color:var(--warn)" }));
      badges.append(el("a", { class: "btn ghost small", href: questionHash(item.id), text: "去单题页" }), expand);
      const li = el("li", {}, [el("div", { class: "qitem" }, [
        el("span", { class: "no", text: String(idx + 1) }),
        el("span", { class: "txt", text: entry?.stem || item.id }),
        badges,
      ])]);
      let detail;
      expand.addEventListener("click", async () => {
        if (!detail) {
          expand.disabled = true;
          expand.textContent = "加载中…";
          try {
            const q = await getQuestion(item.id);
            if (!isCurrent() || view !== resultView) return;
            if (!q) throw new Error("缺少题目");
            detail = renderSolution(q, item);
            li.appendChild(detail);
          } catch {
            if (view === resultView && isCurrent()) showToast("解析加载失败，请重试");
          } finally {
            expand.disabled = false;
          }
        } else {
          detail.hidden = !detail.hidden;
        }
        const open = Boolean(detail && !detail.hidden);
        expand.setAttribute("aria-expanded", String(open));
        expand.textContent = open ? "收起解析" : "展开解析";
      });
      return { li, item };
    });
    const choices = [
      ["全部", () => true], ["只看错题", isWrong], ["未答", (item) => !item.sel], ["标记存疑", (item) => item.flagged],
    ];
    for (const [label, match] of choices) {
      const btn = el("button", { type: "button", class: "btn small exam-filter", text: label });
      btn.addEventListener("click", () => {
        for (const chip of filters.children) {
          chip.setAttribute("aria-pressed", String(chip === btn));
          chip.classList.toggle("primary", chip === btn);
        }
        const selected = rows.filter(({ item }) => match(item));
        list.replaceChildren(...selected.map(({ li }) => li));
        empty.hidden = selected.length > 0;
      });
      filters.appendChild(btn);
    }
    filters.firstElementChild.click();
    listCard.append(filters, list, empty);
    main.appendChild(listCard);
  };

  const renderActive = async (active) => {
    cleanup();
    const activeView = view;
    active.flagged ??= {};
    active.answers ??= {};
    main.innerHTML = '<p class="loading">正在加载考试题目…</p>';
    const neededChapters = [...new Set(active.ids.map((id) => entryById.get(id)?.ch).filter(Boolean).map(String))];
    const qMap = new Map();
    try {
      const lists = await Promise.all(neededChapters.map((ch) => getChapterQuestions(ch)));
      if (!isCurrent() || view !== activeView) return;
      lists.flat().forEach((q) => qMap.set(q.id, q));
      if (active.ids.some((id) => !qMap.has(id) || !isEligible(entryById.get(id)))) throw new Error("题目不可用");
    } catch {
      if (!isCurrent() || view !== activeView) return;
      const retry = el("button", { type: "button", class: "btn", text: "重试" });
      retry.onclick = () => renderActive(active);
      main.replaceChildren(el("div", { class: "card" }, [
        el("p", { text: "考试题目加载失败，进度已保留。请检查网络或重新组卷。" }), retry, abandonButton(),
      ]));
      return;
    }

    function abandonButton() {
      const btn = el("button", { type: "button", class: "btn ghost small", text: "放弃本次考试" });
      btn.addEventListener("click", () => {
        if (!window.confirm("确定放弃本次考试？本次作答和标记将清除，不计入学习记录。")) return;
        writeJsonStore(sessionStorage, ACTIVE_KEY, null);
        renderSetup();
      });
      return btn;
    }

    const finishExam = (skipConfirm = false) => {
      if (!isCurrent() || view !== activeView) return;
      const answeredCount = active.ids.filter((id) => Boolean(active.answers[id])).length;
      const unansweredCount = active.ids.length - answeredCount;
      if (!skipConfirm && unansweredCount > 0) {
        if (!window.confirm(`还有 ${unansweredCount} 题未作答，确定交卷？`)) return;
      }

      let correctCount = 0;
      let wrongCount = 0;
      const items = active.ids.map((id) => {
        const q = qMap.get(id);
        const sel = active.answers[id] || "";
        const ch = String(q.primaryChapterId);
        const ans = q.originalAnswer;
        let correct = null;
        if (sel) {
          correct = sel === ans;
          const savedRec = storage.recordAnswer(id, sel, correct, q.scoring);
          recordReviewOutcome(id, correct, { attemptCount: savedRec?.attempts });
          if (correct) correctCount += 1;
          else wrongCount += 1;
        }
        return { id, ch, sel, ans, correct, flagged: Boolean(active.flagged[id]) };
      });

      const startedMs = Date.parse(active.startedAt);
      const durationSec = Number.isFinite(startedMs) ? Math.max(0, Math.round((Math.min(Date.now(), active.deadline || Infinity) - startedMs) / 1000)) : 0;
      const result = {
        at: new Date().toISOString(),
        total: active.ids.length,
        answered: answeredCount,
        correct: correctCount,
        wrong: wrongCount,
        unanswered: unansweredCount,
        durationSec,
        chapters: active.chapters || neededChapters,
        items,
      };

      const history = readJsonStore(localStorage, HISTORY_KEY, []);
      const nextHistory = (Array.isArray(history) ? history : []).concat([{
        at: result.at,
        total: result.total,
        answered: result.answered,
        correct: result.correct,
        wrong: result.wrong,
        unanswered: result.unanswered,
        durationSec: result.durationSec,
        chapters: result.chapters,
      }]).slice(-50);
      writeJsonStore(localStorage, HISTORY_KEY, nextHistory);
      writeJsonStore(sessionStorage, LAST_KEY, result);
      writeJsonStore(sessionStorage, ACTIVE_KEY, null);
      renderResult(result);
    };

    const timerEl = el("span", { class: "exam-timer", id: "examTimer", role: "timer" });
    const started = Date.parse(active.startedAt);
    const expired = () => active.deadline && Date.now() >= active.deadline;
    const tick = () => {
      if (!isCurrent() || view !== activeView) return;
      if (expired()) return finishExam(true);
      const sec = active.deadline ? Math.ceil((active.deadline - Date.now()) / 1000)
        : Math.max(0, Math.floor((Date.now() - started) / 1000));
      timerEl.textContent = `${active.deadline ? "剩余" : "用时"} ${formatTimer(sec)}`;
      timerEl.classList.toggle("is-urgent", Boolean(active.deadline) && sec < 60);
    };
    if (expired()) return finishExam(true);
    tick();
    timerId = setInterval(tick, 1000);

    const paintQuestion = () => {
      if (!isCurrent() || view !== activeView) return;
      const n = active.ids.length;
      const idx = Math.min(Math.max(0, active.current || 0), n - 1);
      active.current = idx;
      writeJsonStore(sessionStorage, ACTIVE_KEY, active);
      setQuestionProgress(idx, n);

      const qid = active.ids[idx];
      const q = qMap.get(qid);

      main.innerHTML = "";
      window.scrollTo(0, 0);

      const head = el("div", { class: "card" });
      const topRow = el("div", { class: "exam-head-row" });
      topRow.appendChild(el("h1", { text: `模拟考试 · 第 ${idx + 1} / ${n} 题` }));
      topRow.append(timerEl, abandonButton());
      const statusText = el("p", { class: "sub", id: "examAnsweredStatus", role: "status" });
      function updateStatus() {
        const answered = active.ids.filter((id) => active.answers[id]).length;
        const flagged = active.ids.filter((id) => active.flagged[id]).length;
        statusText.textContent = `已答 ${answered} / ${n} · 存疑 ${flagged}`;
      }
      updateStatus();
      head.append(topRow, el("progress", { class: "exam-progress", max: n, value: idx + 1,
        "aria-label": "当前题目进度", style: "width:100%;height:10px;accent-color:var(--accent)" }), statusText);

      const grid = el("div", { class: "exam-grid", role: "navigation", "aria-label": "题目序号" });
      const gridBtns = [];
      function paintFlag(btn, id) {
        const flagged = Boolean(active.flagged[id]);
        btn.classList.toggle("is-flagged", flagged);
        btn.title = flagged ? "已标记存疑" : "";
      }
      active.ids.forEach((id, i) => {
        const btn = el("button", {
          type: "button",
          class: `exam-grid-btn${active.answers[id] ? " is-answered" : ""}`,
          text: String(i + 1),
        });
        paintFlag(btn, id);
        if (i === idx) btn.setAttribute("aria-current", "true");
        btn.addEventListener("click", () => {
          active.current = i;
          paintQuestion();
        });
        gridBtns.push(btn);
        grid.appendChild(btn);
      });
      head.appendChild(grid);
      main.appendChild(head);

      const card = el("article", { class: "card exam-card", "data-qid": qid });
      const flag = el("button", { type: "button", class: "btn small exam-flag exam-flag-btn", "aria-keyshortcuts": "M" });
      function updateFlag() {
        const marked = Boolean(active.flagged[qid]);
        flag.setAttribute("aria-pressed", String(marked));
        flag.textContent = marked ? "⚑ 取消存疑" : "⚑ 标记存疑";
        flag.classList.toggle("is-flagged", marked);
      }
      flag.addEventListener("click", () => {
        if (active.flagged[qid]) delete active.flagged[qid];
        else active.flagged[qid] = true;
        writeJsonStore(sessionStorage, ACTIVE_KEY, active);
        updateFlag();
        paintFlag(gridBtns[idx], qid);
        updateStatus();
      });
      updateFlag();
      card.appendChild(el("div", { class: "exam-section-head" }, [
        el("strong", { text: `第 ${idx + 1} 题 · 单选` }), flag,
      ]));
      card.appendChild(el("div", { class: "stem", html: q.stemHtml }));
      const optList = el("ul", { class: "options" });
      const optNodes = new Map();
      (q.options || []).forEach((opt) => {
        const btn = el("button", {
          type: "button",
          class: "opt",
          "aria-pressed": String(active.answers[qid] === opt.key),
        }, [
          el("span", { class: "key", text: opt.key }),
          el("span", { class: "opt-text", html: opt.html }),
        ]);
        btn.addEventListener("click", () => {
          if (expired()) return finishExam(true);
          active.answers[qid] = opt.key;
          writeJsonStore(sessionStorage, ACTIVE_KEY, active);
          optNodes.forEach((node, k) => node.setAttribute("aria-pressed", String(k === opt.key)));
          gridBtns[idx].classList.add("is-answered");
          updateStatus();
        });
        optNodes.set(opt.key, btn);
        optList.appendChild(btn);
      });
      card.appendChild(optList);
      renderMath(card);

      const controls = el("div", { class: "pager-bar" });
      const prevBtn = el("button", { type: "button", class: "btn", text: "← 上一题", disabled: idx === 0 });
      const nextBtn = el("button", { type: "button", class: "btn", text: "下一题 →", disabled: idx === n - 1 });
      const submitBtn = el("button", { type: "button", class: "btn primary", text: "交卷" });
      prevBtn.addEventListener("click", () => {
        if (idx > 0) { active.current = idx - 1; paintQuestion(); }
      });
      nextBtn.addEventListener("click", () => {
        if (idx < n - 1) { active.current = idx + 1; paintQuestion(); }
      });
      submitBtn.addEventListener("click", () => finishExam(false));
      controls.append(el("div", { class: "pager-buttons" }, [prevBtn, nextBtn]), submitBtn);
      card.appendChild(controls);
      card.appendChild(el("p", { class: "kbd-hint", text: "A–E 选择 · ← → 切题 · M 存疑" }));
      main.appendChild(card);
    };

    keyHandler = (event) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector("dialog[open]")) return;
      const target = event.target;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      const card = main.querySelector(".exam-card");
      if (!card || !card.isConnected) return;

      if (event.key.toUpperCase() === "M") {
        event.preventDefault();
        if (!event.repeat) card.querySelector(".exam-flag").click();
        return;
      }
      if (event.key === "ArrowLeft") {
        if (active.current > 0) {
          event.preventDefault();
          active.current -= 1;
          paintQuestion();
        }
        return;
      }
      if (event.key === "ArrowRight") {
        if (active.current + 1 < active.ids.length) {
          event.preventDefault();
          active.current += 1;
          paintQuestion();
        }
        return;
      }

      const keys = ["A", "B", "C", "D", "E"];
      const upper = event.key.toUpperCase();
      const picked = keys.includes(upper)
        ? upper
        : (["1", "2", "3", "4", "5"].includes(event.key) ? keys[Number(event.key) - 1] : null);
      if (picked) {
        const btn = card.querySelector(`.options .opt:nth-child(${keys.indexOf(picked) + 1})`);
        if (btn && !btn.disabled) {
          event.preventDefault();
          btn.click();
        }
      }
    };
    document.addEventListener("keydown", keyHandler);

    paintQuestion();
  };

  const active = readJsonStore(sessionStorage, ACTIVE_KEY, null);
  if (active && active.v === 1 && Array.isArray(active.ids) && active.ids.length) {
    const reqCh = params && params.ch ? String(params.ch) : "";
    const reqPreset = params && params.preset ? String(params.preset) : "";
    const sameChapterQuiz = reqCh
      && Array.isArray(active.chapters)
      && active.chapters.length === 1
      && String(active.chapters[0]) === reqCh;
    const isExpired = Boolean(active.deadline && Date.now() >= active.deadline);
    // 显式通过 mock40 / zju 预设进入，或与当前单章不同（含已超时旧卷），一律先弹出确认卡，绝不静默覆盖或自动交卷
    const hasConflict = reqPreset === "mock40" || reqPreset === "zju" || (reqCh && (!sameChapterQuiz || isExpired));
    if (hasConflict) {
      cleanup();
      setQuestionProgress();
      window.scrollTo(0, 0);
      main.innerHTML = "";
      const answeredCount = Object.keys(active.answers || {}).length;
      const targetChapter = reqCh ? chapterById.get(reqCh) : null;
      const targetLabel = reqCh
        ? (targetChapter ? chapterShortName(targetChapter) : `第 ${reqCh} 章`) + "过关小测"
        : (reqPreset === "zju" ? "浙大真题模拟考" : "40 题 408 仿真模拟考");
      const conflictCard = el("section", { class: "card exam-conflict-card" }, [
        el("div", { class: "badges" }, [
          el("span", { class: "badge disputed", text: "检测到未完成的模拟卷" }),
          ...(isExpired ? [el("span", { class: "badge bad", text: "原试卷计时已到" })] : []),
        ]),
        el("h1", { style: "margin-top:10px", text: "是否先处理未完成的考试？" }),
        el("p", {
          class: "sub",
          text: `当前有一套进行中的模拟考（共 ${active.ids.length} 题，已答 ${answeredCount} 题）。为防止误丢答题进度或自动交卷，请选择继续原卷，或放弃原卷后开始${targetLabel}。`,
        }),
      ]);
      const resumeBtn = el("button", { type: "button", class: "btn primary", text: "继续原考试" });
      resumeBtn.addEventListener("click", () => { renderActive(active); });
      const switchBtn = el("button", {
        type: "button",
        class: "btn bad-soft-btn",
        text: reqCh ? `放弃旧卷，改做第 ${reqCh} 章小测` : (reqPreset === "zju" ? "放弃旧卷，改做浙大真题模拟" : "放弃旧卷，改做 40 题仿真模拟"),
      });
      switchBtn.addEventListener("click", () => {
        writeJsonStore(sessionStorage, ACTIVE_KEY, null);
        renderSetup();
      });
      const backBtn = el("a", { class: "btn ghost", href: "#/plan", text: "返回冲刺路线图" });
      conflictCard.appendChild(el("div", { class: "actions" }, [resumeBtn, switchBtn, backBtn]));
      main.appendChild(conflictCard);
      return cleanup;
    }
    await renderActive(active);
    return cleanup;
  }

  // 若 URL 明确指定了某章过关测验或 40 题仿真预设，优先直达预填好的组卷页，而不是停留在上次旧成绩单
  const last = readJsonStore(sessionStorage, LAST_KEY, null);
  if (!params?.ch && !params?.preset && last && Array.isArray(last.items)) {
    renderResult(last);
    return cleanup;
  }

  renderSetup();
  return cleanup;
}
