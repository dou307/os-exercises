/** 模拟考试 / 随机组卷（#/exam）：设置、答题与计时、交卷与成绩分析。 */

import * as storage from "./storage.js";
import { getChapterQuestions } from "./questions.js";
import { renderMath } from "./math.js";
import { setQuestionProgress, showToast } from "./practice.js";
import { questionHash } from "./router.js";
import { completedChapters } from "./tiers.js";

const ACTIVE_KEY = "os-exercises:exam-active";
const LAST_KEY = "os-exercises:exam-last";
const HISTORY_KEY = "os-exercises:exam-history:v1";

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

export async function renderExam(main, { meta, index }, isCurrent = () => true) {
  let timerId = null;
  let keyHandler = null;

  const cleanup = () => {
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
  index.questions.forEach((entry) => {
    entryById.set(entry.id, entry);
    if (!isEligible(entry)) return;
    const ch = String(entry.ch);
    if (!eligibleByChapter.has(ch)) eligibleByChapter.set(ch, []);
    eligibleByChapter.get(ch).push(entry);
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
      text: "从可自动判分的单选题中随机组卷；交卷后计入学习记录，答错题自动收藏。待核对题与综合题不参与。",
    }));

    const completed = completedChapters(meta);
    const defaultSelected = new Set(
      chaptersWithPool.filter((ch) => completed.has(String(ch.id))).map((ch) => String(ch.id))
    );
    if (!defaultSelected.size && chaptersWithPool.length) {
      const ch1 = chaptersWithPool.find((ch) => String(ch.id) === "1") || chaptersWithPool[0];
      defaultSelected.add(String(ch1.id));
    }

    const chSection = el("div", { class: "exam-section" });
    const chHead = el("div", { class: "exam-section-head" }, [
      el("strong", { text: "选择章节" }),
      el("div", { class: "exam-mini-actions" }),
    ]);
    const allBtn = el("button", { type: "button", class: "btn ghost small", text: "全选" });
    const clearBtn = el("button", { type: "button", class: "btn ghost small", text: "清空" });
    chHead.querySelector(".exam-mini-actions").append(allBtn, clearBtn);
    chSection.appendChild(chHead);

    const chList = el("div", { class: "exam-chapters" });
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
    allBtn.addEventListener("click", () => boxes.forEach((b) => { b.checked = true; }));
    clearBtn.addEventListener("click", () => boxes.forEach((b) => { b.checked = false; }));
    chSection.appendChild(chList);
    card.appendChild(chSection);

    const countSection = el("div", { class: "exam-section" });
    countSection.appendChild(el("strong", { text: "题量" }));
    const countRow = el("div", { class: "exam-radios" });
    [10, 20, 40].forEach((n) => {
      const input = el("input", { type: "radio", name: "examCount", value: String(n) });
      if (n === 20) input.checked = true;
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
    const timedRow = el("div", { class: "exam-section" }, [
      el("label", { class: "exam-check", for: "examTimed" }, [
        timedInput,
        el("span", { text: "限时（每题 1.5 分钟）" }),
      ]),
    ]);
    card.appendChild(timedRow);

    const startBtn = el("button", { type: "button", class: "btn primary", text: "开始考试" });
    startBtn.addEventListener("click", () => {
      const selectedChapters = boxes.filter((b) => b.checked).map((b) => b.value);
      if (!selectedChapters.length) {
        showToast("请至少选择一个章节");
        return;
      }
      const count = Number(card.querySelector('input[name="examCount"]:checked')?.value || 20);
      const source = card.querySelector('input[name="examSource"]:checked')?.value || "all";
      const timed = timedInput.checked;

      let pool = [];
      selectedChapters.forEach((ch) => {
        pool = pool.concat(eligibleByChapter.get(ch) || []);
      });

      if (source === "unanswered") {
        pool = shuffle(pool.filter((entry) => !storage.getAnswer(entry.id)));
      } else if (source === "wrong_fav") {
        const prio = [];
        const rest = [];
        pool.forEach((entry) => {
          const rec = storage.getAnswer(entry.id);
          if ((rec && rec.correct === false) || storage.isFavorite(entry.id)) prio.push(entry);
          else rest.push(entry);
        });
        pool = shuffle(prio).concat(shuffle(rest));
      } else {
        pool = shuffle(pool);
      }

      const picked = pool.slice(0, count);
      if (!picked.length) {
        showToast("所选范围和题源下暂无可用题目");
        return;
      }

      const active = {
        v: 1,
        ids: picked.map((e) => e.id),
        answers: {},
        current: 0,
        startedAt: new Date().toISOString(),
        deadline: timed ? Date.now() + picked.length * 90000 : null,
        chapters: selectedChapters,
      };
      writeJsonStore(sessionStorage, ACTIVE_KEY, active);
      writeJsonStore(sessionStorage, LAST_KEY, null);
      renderActive(active);
    });

    card.appendChild(el("div", { class: "actions" }, [startBtn]));
    main.appendChild(card);
  };

  const renderResult = (result) => {
    cleanup();
    setQuestionProgress();
    window.scrollTo(0, 0);
    main.innerHTML = "";

    const pct = result.total ? Math.round((result.correct / result.total) * 100) : 0;
    const summaryCard = el("div", { class: "card" });
    summaryCard.appendChild(el("h1", { text: "考试结果" }));
    summaryCard.appendChild(el("div", { class: "exam-score", text: `答对 ${result.correct} / ${result.total}（${pct}%）` }));
    summaryCard.appendChild(el("p", {
      class: "sub",
      text: `已答 ${result.answered} 题 · 未答 ${result.unanswered} 题 · 用时 ${formatDuration(result.durationSec)}`,
    }));

    const actions = el("div", { class: "actions" }, [
      el("a", { class: "btn primary", href: "#/review", text: "错题回顾" }),
    ]);
    const retryBtn = el("button", { type: "button", class: "btn", text: "再来一套" });
    retryBtn.addEventListener("click", () => {
      writeJsonStore(sessionStorage, LAST_KEY, null);
      renderSetup();
    });
    actions.appendChild(retryBtn);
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
        el("td", { text: rate }),
      ]);
      tbody.appendChild(tr);
    });
    tableCard.appendChild(el("div", { class: "table-wrap" }, [table]));
    main.appendChild(tableCard);

    // 逐题列表
    const listCard = el("div", { class: "card" });
    listCard.appendChild(el("h2", { text: "逐题明细" }));
    const list = el("ul", { class: "qlist" });
    (result.items || []).forEach((item, idx) => {
      const entry = entryById.get(item.id);
      const stemText = entry ? entry.stem : item.id;
      const statusBadge = item.sel
        ? (item.correct ? el("span", { class: "badge ok", text: "✓ 正确" }) : el("span", { class: "badge bad", text: "✗ 错误" }))
        : el("span", { class: "badge", text: "未答" });
      const answerInfo = el("span", { class: "badge", text: `你选 ${item.sel || "—"} · 答案 ${item.ans || "—"}` });
      const link = el("a", { class: "qitem", href: questionHash(item.id) }, [
        el("span", { class: "no", text: String(idx + 1) }),
        el("span", { class: "txt", text: stemText }),
        el("span", { class: "meta" }, [statusBadge, answerInfo]),
      ]);
      list.appendChild(el("li", {}, [link]));
    });
    listCard.appendChild(list);
    main.appendChild(listCard);
  };

  const renderActive = async (active) => {
    cleanup();
    main.innerHTML = '<p class="loading">正在加载考试题目…</p>';
    const neededChapters = [...new Set(active.ids.map((id) => entryById.get(id)?.ch).filter(Boolean).map(String))];
    const lists = await Promise.all(neededChapters.map((ch) => getChapterQuestions(ch)));
    if (!isCurrent()) return;

    const qMap = new Map();
    lists.flat().forEach((q) => qMap.set(q.id, q));

    const finishExam = (skipConfirm = false) => {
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
        const ch = q ? String(q.primaryChapterId) : String(entryById.get(id)?.ch || "");
        const ans = q ? q.originalAnswer : "";
        let correct = null;
        if (sel && q) {
          correct = sel === ans;
          storage.recordAnswer(id, sel, correct, q.scoring);
          if (correct) correctCount += 1;
          else wrongCount += 1;
        }
        return { id, ch, sel, ans, correct };
      });

      const startedMs = Date.parse(active.startedAt);
      const durationSec = Number.isFinite(startedMs) ? Math.max(0, Math.round((Date.now() - startedMs) / 1000)) : 0;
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

    if (active.deadline && Date.now() >= active.deadline) {
      finishExam(true);
      return;
    }

    const paintQuestion = () => {
      if (!isCurrent()) return;
      const n = active.ids.length;
      const idx = Math.min(Math.max(0, active.current || 0), n - 1);
      active.current = idx;
      writeJsonStore(sessionStorage, ACTIVE_KEY, active);
      setQuestionProgress(idx, n);

      const qid = active.ids[idx];
      const q = qMap.get(qid);
      const answeredCount = active.ids.filter((id) => Boolean(active.answers[id])).length;

      main.innerHTML = "";
      window.scrollTo(0, 0);

      const head = el("div", { class: "card" });
      const topRow = el("div", { class: "exam-head-row" });
      topRow.appendChild(el("h1", { text: `模拟考试 · 第 ${idx + 1} / ${n} 题` }));
      if (active.deadline) {
        const rem = Math.max(0, Math.ceil((active.deadline - Date.now()) / 1000));
        const timerEl = el("span", {
          class: `exam-timer${rem < 60 ? " is-urgent" : ""}`,
          id: "examTimer",
          text: formatTimer(rem),
        });
        topRow.appendChild(timerEl);
      }
      head.appendChild(topRow);
      const statusText = el("p", { class: "sub", id: "examAnsweredStatus", text: `已答 ${answeredCount} / ${n}` });
      head.appendChild(statusText);

      const grid = el("div", { class: "exam-grid", role: "navigation", "aria-label": "题目序号" });
      const gridBtns = [];
      active.ids.forEach((id, i) => {
        const btn = el("button", {
          type: "button",
          class: `exam-grid-btn${active.answers[id] ? " is-answered" : ""}`,
          text: String(i + 1),
        });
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
      if (q) {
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
            active.answers[qid] = opt.key;
            writeJsonStore(sessionStorage, ACTIVE_KEY, active);
            optNodes.forEach((node, k) => node.setAttribute("aria-pressed", String(k === opt.key)));
            gridBtns[idx].classList.add("is-answered");
            const nowAnswered = active.ids.filter((id) => Boolean(active.answers[id])).length;
            statusText.textContent = `已答 ${nowAnswered} / ${n}`;
          });
          optNodes.set(opt.key, btn);
          optList.appendChild(btn);
        });
        card.appendChild(optList);
        renderMath(card);
      } else {
        card.appendChild(el("p", { class: "notice bad", text: "未能加载该题目数据。" }));
      }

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
      card.appendChild(el("p", { class: "kbd-hint", text: "键盘：A–E 选选项 · ← → 切题" }));
      main.appendChild(card);
    };

    keyHandler = (event) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector("dialog[open]")) return;
      const target = event.target;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      const card = main.querySelector(".exam-card");
      if (!card || !card.isConnected) return;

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

    if (active.deadline) {
      timerId = setInterval(() => {
        const rem = Math.max(0, Math.ceil((active.deadline - Date.now()) / 1000));
        const timerEl = document.getElementById("examTimer");
        if (timerEl) {
          timerEl.textContent = formatTimer(rem);
          timerEl.classList.toggle("is-urgent", rem < 60);
        }
        if (rem <= 0) finishExam(true);
      }, 1000);
    }

    paintQuestion();
  };

  const active = readJsonStore(sessionStorage, ACTIVE_KEY, null);
  if (active && active.v === 1 && Array.isArray(active.ids) && active.ids.length) {
    await renderActive(active);
    return cleanup;
  }

  const last = readJsonStore(sessionStorage, LAST_KEY, null);
  if (last && Array.isArray(last.items)) {
    renderResult(last);
    return cleanup;
  }

  renderSetup();
  return cleanup;
}
