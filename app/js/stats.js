/** 学习统计面板（#/stats）：顶部总览指标 + 24 周作答热力图、章节进度、考试记录。 */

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
      else if (key === "html") node.innerHTML = value;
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
      el("span", { class: `heatmap-kpi${todayCount > 0 ? " is-active" : ""}`, text: `今日 ${todayCount} 次` }),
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

export function renderStats(main, { meta, index }) {
  window.scrollTo(0, 0);
  main.innerHTML = "";
  const stats = storage.stats();
  const dayCounts = buildDayCounts();
  const streak = calcStreak(dayCounts);
  const scoredTotal = stats.correct + stats.wrong;
  const accuracy = scoredTotal > 0 ? `${Math.round((stats.correct / scoredTotal) * 100)}%` : "—";

  // 1. 顶部总览与作答热力图（左：2×3 指标；右：近 24 周热力图）
  const hero = el("div", { class: "card stats-hero" });
  hero.appendChild(el("div", { class: "stats-hero-head" }, [
    el("h1", { text: "学习统计" }),
    el("p", {
      class: "sub",
      text: `基于本机保存的 ${meta.counts.total} 道题作答记录汇总。`,
    }),
  ]));

  const metricsGrid = el("div", { class: "stats-metrics-grid" }, [
    statBox(stats.answered, "已作答"),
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
    const pct = Math.round((answered / ids.length) * 100);
    const chScored = correct + wrong;
    const chAcc = chScored > 0 ? `${Math.round((correct / chScored) * 100)}%` : "—";
    const name = chapter.kind === "supplement" ? `补充 · ${chapter.titleZh}` : `第 ${chapter.id} 章 · ${chapter.titleZh}`;

    const item = el("div", { class: "stat-chapter", "data-ch": String(chapter.id) });
    item.appendChild(el("a", { class: "stat-ch-name", href: `#/ch/${encodeURIComponent(chapter.id)}`, text: name }));

    const fill = el("i", { style: `width:${pct}%` });
    const bar = el("span", { class: "stat-bar", "aria-label": `已作答 ${answered}/${ids.length}` }, [fill]);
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
    if (Array.isArray(parsed)) history = parsed;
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
      const rate = row.total ? `${Math.round((row.correct / row.total) * 100)}%` : "—";
      tbody.appendChild(el("tr", {}, [
        el("td", { text: formatTime(row.at) }),
        el("td", { text: String(row.total || 0) }),
        el("td", { text: String(row.correct || 0) }),
        el("td", { text: rate }),
        el("td", { text: formatDuration(row.durationSec) }),
      ]));
    });
    historyCard.appendChild(el("div", { class: "table-wrap" }, [table]));
  }
  main.appendChild(historyCard);
}
