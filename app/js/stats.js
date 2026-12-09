/** 学习统计面板（#/stats）：总览、章节进度、作答日历、考试记录。 */

import * as storage from "./storage.js";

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

function statBox(value, label) {
  return el("div", { class: "stat" }, [
    el("b", { text: String(value) }),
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

function heatLevel(count) {
  if (!count) return "0";
  if (count <= 2) return "1";
  if (count <= 5) return "2";
  if (count <= 9) return "3";
  return "4";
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

  // 1. 总览卡片
  const overview = el("div", { class: "card" });
  overview.appendChild(el("h1", { text: "学习统计" }));
  overview.appendChild(el("p", {
    class: "sub",
    text: `基于本机保存的 ${meta.counts.total} 道题作答记录汇总。`,
  }));
  const row = el("div", { class: "stat-row" }, [
    statBox(stats.answered, "已作答"),
    statBox(stats.correct, "答对"),
    statBox(stats.wrong, "答错"),
    statBox(accuracy, "自动判分正确率"),
    statBox(storage.favoriteIds().length, "收藏数"),
    statBox(streak, "连续学习天数"),
  ]);
  overview.appendChild(row);
  main.appendChild(overview);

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

  // 3. 最近 12 周作答日历（84 格）
  const calCard = el("div", { class: "card" });
  calCard.appendChild(el("h2", { text: "最近 12 周作答热力图" }));
  const heatmap = el("div", { class: "heatmap", role: "img", "aria-label": "最近 12 周每日作答热力图" });
  const today = new Date();
  for (let offset = 83; offset >= 0; offset--) {
    const day = addDays(today, -offset);
    const key = localDateKey(day);
    const count = dayCounts.get(key) || 0;
    heatmap.appendChild(el("span", {
      class: "heat-cell",
      "data-level": heatLevel(count),
      title: `${key}：${count} 次`,
    }));
  }
  calCard.appendChild(heatmap);
  main.appendChild(calCard);

  // 4. 考试记录卡片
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
