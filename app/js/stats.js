/** 学习统计面板（#/stats）：顶部总览指标 + 24 周作答热力图、章节进度、考试记录。 */

import { getPrefs } from "./settings.js";
import { getTopics } from "./questions.js";
import { notesHash, topicHash } from "./router.js";
import { headingSlug } from "./markdown.js";
import { completedChapters, defaultPracticeScope } from "./tiers.js";
import * as storage from "./storage.js";

const HISTORY_KEY = "os-exercises:exam-history:v1";
const HEATMAP_WEEKS = 24;
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const MS_PER_DAY = 86400000;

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

function statBox(value, label, { tone = "", unit = "" } = {}) {
  const valNode = el("b", { text: String(value) });
  if (unit) valNode.appendChild(el("small", { text: unit }));
  return el("div", { class: `stat${tone ? ` is-${tone}` : ""}` }, [
    valNode,
    el("span", { text: label }),
  ]);
}

function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDays(base, delta) {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  d.setDate(d.getDate() + delta);
  return d;
}

function utcDayNumber(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

function buildDayCounts() {
  const counts = new Map();
  const bump = (key) => counts.set(key, (counts.get(key) || 0) + 1);
  storage.answeredIds().forEach((id) => {
    const rec = storage.getAnswer(id);
    if (!rec) return;
    const t1 = Date.parse(rec.firstAt);
    const k1 = Number.isFinite(t1) ? localDateKey(new Date(t1)) : null;
    if (k1) bump(k1);
    const t2 = Date.parse(rec.lastAt);
    const k2 = Number.isFinite(t2) ? localDateKey(new Date(t2)) : null;
    if (k2 && k2 !== k1) bump(k2);
  });
  Object.entries(storage.getDailyActivity()).forEach(([day, count]) => {
    if (count > (counts.get(day) || 0)) counts.set(day, count);
  });
  return counts;
}

function calcStreak(dayCounts) {
  const today = new Date();
  let offset = (dayCounts.get(localDateKey(today)) || 0) > 0 ? 0 : 1;
  let streak = 0;
  while (streak < 3650) {
    const key = localDateKey(addDays(today, -offset));
    if ((dayCounts.get(key) || 0) > 0) {
      streak += 1;
      offset += 1;
    } else {
      break;
    }
  }
  return streak;
}

function calcLongestStreak(dayCounts) {
  const days = [];
  dayCounts.forEach((count, key) => {
    if (count > 0 && /^\d{4}-\d{2}-\d{2}$/.test(key)) {
      days.push(utcDayNumber(key));
    }
  });
  if (!days.length) return 0;
  days.sort((a, b) => a - b);
  let longest = 1;
  let run = 1;
  for (let i = 1; i < days.length; i++) {
    if (days[i] === days[i - 1]) continue;
    if (days[i] === days[i - 1] + 1) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }
  return longest;
}

function heatLevel(count) {
  if (!count) return "0";
  if (count <= 2) return "1";
  if (count <= 5) return "2";
  if (count <= 9) return "3";
  return "4";
}

function formatMonthLabel(date) {
  const m = date.getMonth() + 1;
  if (m === 1) return `${String(date.getFullYear()).slice(-2)}年1月`;
  return `${m}月`;
}

function computeMonthLabels(startDay, todayEnd, weeks) {
  const transitions = [];
  for (let col = 0; col < weeks; col++) {
    for (let row = 0; row < 7; row++) {
      const day = addDays(startDay, col * 7 + row);
      if (day > todayEnd) break;
      if (day.getDate() === 1) {
        transitions.push({ col, text: formatMonthLabel(day) });
        break;
      }
    }
  }
  const labels = [];
  const firstTransition = transitions[0];
  if (!firstTransition || firstTransition.col >= 3) {
    labels.push({ col: 0, text: formatMonthLabel(startDay) });
  }
  transitions.forEach((item) => {
    const prev = labels[labels.length - 1];
    if (!prev || item.col - prev.col >= 3) {
      labels.push(item);
    }
  });
  return labels;
}

function buildHeatmapPanel(dayCounts) {
  const today = new Date();
  const todayEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const todayKey = localDateKey(todayEnd);
  const todayDow = (todayEnd.getDay() + 6) % 7;
  const startDay = addDays(todayEnd, -(todayDow + (HEATMAP_WEEKS - 1) * 7));

  let totalInRange = 0;
  let activeDays = 0;
  const todayCount = dayCounts.get(todayKey) || 0;
  const { dailyGoal } = getPrefs();
  const longestStreak = calcLongestStreak(dayCounts);

  const heatmap = el("div", { class: "heatmap", role: "group", "aria-label": "近 24 周每日作答热力图" });

  for (let col = 0; col < HEATMAP_WEEKS; col++) {
    for (let row = 0; row < 7; row++) {
      const day = addDays(startDay, col * 7 + row);
      if (day > todayEnd) {
        heatmap.appendChild(el("span", { class: "heat-cell-pad", "aria-hidden": "true" }));
        continue;
      }
      const key = localDateKey(day);
      const count = dayCounts.get(key) || 0;
      totalInRange += count;
      if (count > 0) activeDays += 1;
      const weekday = WEEKDAYS[row];
      const summary = `${key} 周${weekday} · ${count > 0 ? `作答 ${count} 次` : "暂无作答"}`;
      heatmap.appendChild(el("button", {
        type: "button",
        class: "heat-cell",
        "data-date": key,
        "data-count": String(count),
        "data-level": heatLevel(count),
        "data-weekday": weekday,
        "data-today": key === todayKey ? "true" : false,
        "aria-label": summary,
      }));
    }
  }

  const panel = el("section", { class: "heatmap-panel", "aria-label": "近 24 周作答热力图" });

  const head = el("div", { class: "heatmap-head" }, [
    el("div", { class: "heatmap-title-wrap" }, [
      el("h2", { class: "heatmap-title", text: "作答热力图" }),
      el("span", { class: "badge", text: `近 ${HEATMAP_WEEKS} 周` }),
    ]),
    el("div", { class: "heatmap-kpis" }, [
      el("span", { class: "heatmap-kpi", text: `总计 ${totalInRange} 次` }),
      el("span", { class: "heatmap-kpi", text: `活跃 ${activeDays} 天` }),
      el("span", {
        class: `heatmap-kpi${todayCount >= dailyGoal ? " is-active" : ""}`,
        text: `今日作答 ${todayCount} 次（目标 ${dailyGoal}）${todayCount >= dailyGoal ? " ✓" : ""}`,
      }),
      el("span", { class: "heatmap-kpi", text: `最长连续 ${longestStreak} 天` }),
    ]),
  ]);

  const monthsRow = el("div", { class: "heatmap-months", "aria-hidden": "true" });
  computeMonthLabels(startDay, todayEnd, HEATMAP_WEEKS).forEach(({ col, text }) => {
    const label = el("span", { text });
    label.style.gridColumn = String(col + 1);
    monthsRow.appendChild(label);
  });

  const weekdaysCol = el("div", { class: "heatmap-weekdays", "aria-hidden": "true" }, [
    el("span", { text: "一" }),
    el("span", {}),
    el("span", { text: "三" }),
    el("span", {}),
    el("span", { text: "五" }),
    el("span", {}),
    el("span", { text: "日" }),
  ]);

  const cal = el("div", { class: "heatmap-cal" }, [
    el("div", { class: "heatmap-months-wrap" }, [
      el("span", { class: "heatmap-corner", "aria-hidden": "true" }),
      monthsRow,
    ]),
    el("div", { class: "heatmap-grid-wrap" }, [weekdaysCol, heatmap]),
  ]);

  const scrollEl = el("div", { class: "heatmap-scroll" }, [cal]);

  const legend = el("div", { class: "heatmap-legend", "aria-label": "作答次数图例" }, [
    el("span", { text: "少" }),
    el("i", { class: "heat-legend-swatch", "data-level": "0" }),
    el("i", { class: "heat-legend-swatch", "data-level": "1" }),
    el("i", { class: "heat-legend-swatch", "data-level": "2" }),
    el("i", { class: "heat-legend-swatch", "data-level": "3" }),
    el("i", { class: "heat-legend-swatch", "data-level": "4" }),
    el("span", { text: "多" }),
  ]);

  const foot = el("div", { class: "heatmap-foot" }, [
    el("span", { class: "heatmap-hint", text: "悬停或点击格子查看当日作答" }),
    legend,
  ]);

  const tooltip = el("div", { class: "heatmap-tooltip", role: "status", hidden: true });

  const showTip = (cell) => {
    const date = cell.dataset.date || "";
    const weekday = cell.dataset.weekday || "";
    const count = Number(cell.dataset.count || 0);
    tooltip.textContent = `${date} 周${weekday} · ${count > 0 ? `作答 ${count} 次` : "暂无作答"}`;
    tooltip.hidden = false;

    const panelRect = panel.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    const rawCenter = cellRect.left - panelRect.left + cellRect.width / 2;
    const tipWidth = tooltip.offsetWidth || 140;
    const minLeft = tipWidth / 2 + 8;
    const maxLeft = Math.max(minLeft, panelRect.width - tipWidth / 2 - 8);
    const clampedLeft = Math.min(maxLeft, Math.max(minLeft, rawCenter));
    const topPos = cellRect.top - panelRect.top - 8;

    if (topPos < 34) {
      tooltip.dataset.placement = "bottom";
      tooltip.style.top = `${cellRect.bottom - panelRect.top + 8}px`;
    } else {
      tooltip.dataset.placement = "top";
      tooltip.style.top = `${topPos}px`;
    }
    tooltip.style.left = `${clampedLeft}px`;
  };

  const hideTip = () => {
    tooltip.hidden = true;
  };

  heatmap.addEventListener("mouseover", (e) => {
    const cell = e.target.closest(".heat-cell");
    if (cell) showTip(cell);
  });
  heatmap.addEventListener("focusin", (e) => {
    const cell = e.target.closest(".heat-cell");
    if (cell) showTip(cell);
  });
  heatmap.addEventListener("click", (e) => {
    const cell = e.target.closest(".heat-cell");
    if (cell) showTip(cell);
  });
  heatmap.addEventListener("mouseleave", hideTip);
  heatmap.addEventListener("focusout", (e) => {
    if (!heatmap.contains(e.relatedTarget)) hideTip();
  });

  panel.append(head, scrollEl, foot, tooltip);

  requestAnimationFrame(() => {
    scrollEl.scrollLeft = scrollEl.scrollWidth;
  });

  return panel;
}

function formatTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t);
  return `${localDateKey(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}分${r}秒` : `${r}秒`;
}

function weakTopics(questions) {
  const rows = new Map();
  for (const q of questions) {
    const record = storage.getAnswer(q.id);
    if (!record) continue;
    for (const id of new Set(q.topics)) {
      if (!rows.has(id)) rows.set(id, { id, answered: 0, wrong: 0, review: 0, mastered: 0 });
      const row = rows.get(id);
      row.answered++;
      if (record.correct === false) row.wrong++;
      else if (record.selfAssessment === "review") row.review++;
      else if (record.correct === true || record.selfAssessment === "got") row.mastered++;
    }
  }
  // 仅查看的题目计入作答量，掌握率只统计有判分或自评的题目。
  for (const row of rows.values()) {
    row.misses = row.wrong + row.review;
    row.rate = row.mastered / (row.mastered + row.misses || 1);
  }
  return [...rows.values()].filter((row) => row.misses > 0)
    .sort((a, b) => b.misses - a.misses || a.rate - b.rate || b.wrong - a.wrong);
}

function rateTone(rate) {
  return rate >= 0.8 ? "ok" : rate >= 0.6 ? "warn" : "bad";
}

async function renderWeakTopics(card, questions, topics) {
  const head = el("div", { class: "exam-section-head" }, [el("h2", { text: "薄弱知识点诊断" })]);
  card.appendChild(head);
  const rows = weakTopics(questions);
  if (!rows.length) {
    card.append(
      el("p", { class: "sub", text: "暂无明显薄弱知识点，去刷几道题或做一套模拟考吧！" }),
      el("div", { class: "actions" }, [
        el("a", { class: "btn", href: "#/practice/1?scope=core&i=0", text: "开始练习" }),
        el("a", { class: "btn ghost", href: "#/exam", text: "模拟考试" }),
      ]),
    );
    return;
  }
  head.appendChild(el("a", { class: "btn primary small", href: "#/queue?mode=weak", text: "突击全部薄弱题" }));
  const hint = el("p", { class: "sub", text: "正在读取知识点…" });
  card.appendChild(hint);
  try {
    topics ??= await getTopics();
  } catch {
    hint.textContent = "知识点目录加载失败，请刷新重试。";
    return;
  }
  if (!card.parentNode) return;
  hint.textContent = "按错题和自评需复习的题数排序，最多显示 12 项。掌握率统计自动判分和已自评的题目。";
  const list = el("div", { class: "weak-topics-list" });
  for (const row of rows.filter((item) => topics.has(item.id)).slice(0, 12)) {
    const topic = topics.get(row.id);
    const pct = Math.round(row.rate * 100);
    const item = el("div", { class: "weak-topic-row weak-topic-item", "data-topic": row.id });
    const info = el("div", { style: "overflow-wrap:anywhere" }, [
      el("span", { class: "badge", text: `第 ${topic.chapterId} 章` }),
      el("strong", { class: "weak-topic-title", text: ` ${topic.title}` }),
      el("div", { class: "weak-topic-sub", text: `错题 ${row.wrong} / 已答 ${row.answered} · 需复习 ${row.review}` }),
    ]);
    const meter = el("div", {}, [
      el("div", { class: "weak-topic-sub", text: `掌握率 ${pct}%` }),
      el("div", { class: "stat-bar", "aria-hidden": "true" }, [
        el("i", { style: `width:${pct}%;background:var(--${rateTone(row.rate)})` }),
      ]),
    ]);
    item.append(info, meter, el("div", { class: "weak-topic-actions" }, [
      el("a", { class: "btn ghost small", text: "看笔记",
        href: notesHash(topic.chapterId, { section: headingSlug(topic.title), line: topic.noteLine }) }),
      el("a", { class: "btn small", text: "专项刷题", href: topicHash(topic.id) }),
    ]));
    list.appendChild(item);
  }
  card.appendChild(list);
}

export async function renderStats(main, { meta, index, topics } = {}) {
  window.scrollTo(0, 0);
  main.innerHTML = "";
  const stats = storage.stats();
  const dayCounts = buildDayCounts();
  const streak = calcStreak(dayCounts);
  const scoredTotal = stats.correct + stats.wrong;
  const accuracy = scoredTotal > 0 ? `${Math.round((stats.correct / scoredTotal) * 100)}%` : "—";
  const totalPool = meta.counts.total || index.questions.length || 1;
  const zjuTotal = meta.counts.zjuTotal || 0;
  const baseTotal = meta.counts.baseTotal || (totalPool - zjuTotal);

  // 1. 顶部总览与作答热力图（左：2×3 指标；右：近 24 周热力图）
  const hero = el("div", { class: "card stats-hero" });
  hero.appendChild(el("div", { class: "stats-hero-head" }, [
    el("h1", { text: "学习统计" }),
    el("p", {
      class: "sub",
      text: zjuTotal
        ? `基于本机保存的 ${totalPool} 道题作答记录汇总（408 基准 ${baseTotal} 题 + 浙大真题 ${zjuTotal} 题，已按章融合）。`
        : `基于本机保存的 ${totalPool} 道题作答记录汇总。`,
    }),
  ]));

  const metricsGrid = el("div", { class: "stats-metrics-grid" }, [
    statBox(stats.answered, `已作答 · 覆盖率 ${Math.round(stats.answered * 100 / totalPool)}%`),
    statBox(stats.correct, "答对", { tone: "ok" }),
    statBox(stats.wrong, "答错", { tone: stats.wrong > 0 ? "bad" : "" }),
    statBox(accuracy, "自动判分正确率", { tone: "accent" }),
    statBox(storage.favoriteIds().length, "收藏数"),
    statBox(streak, "连续学习天数", { unit: "天" }),
  ]);

  hero.appendChild(el("div", { class: "stats-hero-body" }, [
    metricsGrid,
    buildHeatmapPanel(dayCounts),
  ]));
  main.appendChild(hero);

  const weakCard = el("div", { class: "card weak-topics-card" });
  main.appendChild(weakCard);

  // 2. 章节进度卡片
  const byChapter = new Map();
  index.questions.forEach((q) => {
    const ch = String(q.ch);
    if (!byChapter.has(ch)) byChapter.set(ch, []);
    byChapter.get(ch).push(q.id);
  });

  const chCard = el("div", { class: "card" });
  chCard.appendChild(el("h2", { text: "章节进度" }));
  const chList = el("div", { class: "stat-chapters" });

  const completed = completedChapters(meta);
  meta.chapters.forEach((chapter) => {
    const ids = byChapter.get(String(chapter.id)) || [];
    if (!ids.length) return;
    let answered = 0;
    let correct = 0;
    let wrong = 0;
    ids.forEach((id) => {
      const rec = storage.getAnswer(id);
      if (!rec) return;
      answered += 1;
      if (rec.correct === true) correct += 1;
      else if (rec.correct === false) wrong += 1;
    });
    const chScored = correct + wrong;
    const chAcc = chScored > 0 ? `${Math.round((correct / chScored) * 100)}%` : "—";
    const name = chapter.kind === "supplement" ? `补充 · ${chapter.titleZh}` : `第 ${chapter.id} 章 · ${chapter.titleZh}`;

    const item = el("div", { class: "stat-chapter", "data-ch": String(chapter.id) });
    item.appendChild(el("a", { class: "stat-ch-name", href: `#/ch/${encodeURIComponent(chapter.id)}`, text: name }));

    const other = answered - correct - wrong;
    const bar = el("span", { class: "stat-bar",
      title: `答对 ${correct} · 答错 ${wrong} · 自评或查看 ${other}` });
    for (const [kind, count] of [["ok", correct], ["bad", wrong], ["other", other]]) {
      bar.appendChild(el("i", { class: `stat-bar-${kind}`,
        style: `width:${count / ids.length * 100}%${kind === "other" ? ";background:#95c5f7" : ""}` }));
    }
    item.appendChild(bar);

    const metaSpan = el("span", { class: "stat-ch-meta" });
    metaSpan.appendChild(el("span", { text: `已答 ${answered}/${ids.length} · 正确率 ${chAcc}` }));
    if (wrong > 0) {
      metaSpan.appendChild(el("a", {
        class: "badge bad",
        href: `#/review?ch=${encodeURIComponent(chapter.id)}`,
        text: `错题 ${wrong}`,
      }));
    }
    const practiceScope = defaultPracticeScope(chapter, completed);
    metaSpan.style.flexWrap = "wrap";
    metaSpan.append(
      el("a", { class: "btn ghost small", href: `#/practice/${encodeURIComponent(chapter.id)}?scope=${encodeURIComponent(practiceScope)}&i=0`, text: "练" }),
      el("a", { class: "btn ghost small", href: notesHash(chapter.id), text: "笔记" }),
    );
    item.appendChild(metaSpan);
    chList.appendChild(item);
  });
  chCard.appendChild(chList);
  main.appendChild(chCard);

  // 3. 考试记录卡片
  const historyCard = el("div", { class: "card" });
  historyCard.appendChild(el("h2", { text: "模拟考试记录" }));
  let history = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    if (Array.isArray(parsed)) history = parsed.filter((row) => row && typeof row === "object");
  } catch {}

  if (!history.length) {
    historyCard.appendChild(el("p", { class: "sub", text: "还没有考试记录。" }));
    historyCard.appendChild(el("a", { class: "btn", href: "#/exam", text: "去参加一次模拟考试" }));
  } else {
    const recent = history.slice(-10).reverse();
    const table = el("table", { class: "exam-table" });
    table.innerHTML = "<thead><tr><th>时间</th><th>题数</th><th>答对</th><th>正确率</th><th>用时</th></tr></thead><tbody></tbody>";
    const tbody = table.querySelector("tbody");
    recent.forEach((row) => {
      const ratio = row.total > 0 ? row.correct / row.total : 0;
      const rate = row.total ? `${Math.round(ratio * 100)}%` : "—";
      const tone = rateTone(ratio);
      tbody.appendChild(el("tr", {}, [
        el("td", { text: formatTime(row.at) }),
        el("td", { text: String(row.total || 0) }),
        el("td", { text: String(row.correct || 0) }),
        el("td", {}, [el("span", {
          class: `badge ${tone}`, text: rate,
          style: tone === "warn" ? "color:var(--warn);background:var(--warn-soft)" : "",
        })]),
        el("td", { text: formatDuration(row.durationSec) }),
      ]));
    });
    historyCard.appendChild(el("div", { class: "table-wrap" }, [table]));
  }
  main.appendChild(historyCard);
  await renderWeakTopics(weakCard, index.questions, topics);
}
