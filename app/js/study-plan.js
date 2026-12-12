/**
 * 24 天零基础期末冲刺规划引擎 & 艾宾浩斯遗忘曲线复习模块（#/plan）。
 *
 * 设计面向：从零开始系统学完 ZJU OS（OSC 15 章 + 760 题 + 本地 Obsidian 笔记），
 * 在期末周开始前（默认 1 月 5 日）完成主线学练，期末周进入轻量保温与模考，
 * 冲刺期末考试。所有日程均可自定义，每日任务随真实作答进度实时动态重算。
 *
 * 存储隔离：仅在独立的 `os-exercises:ebbinghaus:v1` 中维护可丢弃的本机连续复习连对次数，
 * 绝不修改 `os-exercises:v1` 主记录 schema，确保 GitHub 私有库同步与导入导出 100% 兼容。
 */

import * as storage from "./storage.js";
import { getPrefs, saveSettings, noteLink, isValidIsoDate } from "./settings.js";
import { completedChapters, toggleChapterCompleted, defaultPracticeScope } from "./tiers.js";
import { notesHash, queueHash, examHash } from "./router.js";
import { checkNotesHealth, getNoteFile, noteAssetUrl } from "./notes-client.js";
import { renderObsidianMarkdown, bindMarkdownInteractions, headingSlug } from "./markdown.js";
import { renderMath } from "./math.js";
import { showToast } from "./toast.js";

const MS_PER_DAY = 86400000;
const EBBINGHAUS_KEY = "os-exercises:ebbinghaus:v1";

export const STUDY_PHASES = [
  {
    id: "phase-1",
    title: "阶段一 · 地基速通（概念稳拿满分）",
    daySpan: "Day 1–2",
    goal: "建立操作系统的硬件-中断-特权级-系统调用整体心智图，概念题绝不丢分。",
    chapters: ["1", "2"],
  },
  {
    id: "phase-2",
    title: "阶段二 · 进程、线程与 CPU 调度",
    daySpan: "Day 3–7",
    goal: "吃透 PCB/状态转换、用户态/内核态线程差异，熟练手算 FCFS/SJF/RR/优先级调度甘特图。",
    chapters: ["3", "4", "5"],
  },
  {
    id: "phase-3",
    title: "阶段三 · 并发同步与死锁（必考大题）",
    daySpan: "Day 8–12",
    goal: "掌握临界区、互斥锁、信号量 PV 经典模型（生产者-消费者/读者-写者/哲学家）与银行家算法。",
    chapters: ["6", "7", "8"],
  },
  {
    id: "phase-4",
    title: "阶段四 · 主存与虚拟内存（分值最大头）",
    daySpan: "Day 13–17",
    goal: "打通分页/多级页表/TLB 地址变换、缺页异常、FIFO/OPT/LRU/Clock 页面置换与工作集模型。",
    chapters: ["9", "10"],
  },
  {
    id: "phase-5",
    title: "阶段五 · 存储、I/O 与文件系统",
    daySpan: "Day 18–22",
    goal: "拿下磁盘调度（SCAN/C-SCAN/LOOK）、DMA/中断/假脱机、目录结构与 inode 多级索引计算。",
    chapters: ["11", "12", "13", "14"],
  },
  {
    id: "phase-6",
    title: "阶段六 · 考前串烧与期末周保温",
    daySpan: "Day 23–考前",
    goal: "期末周前完成全库错题清零与仿真摸底；期末周起每天仅花 25 分钟清到期错题 + 隔天一套卷。",
    chapters: [],
  },
];

export const CHAPTER_GUIDES = {
  "1": {
    phaseId: "phase-1",
    weight: 3,
    weightLabel: "★★★ 概念必拿",
    suggestedDays: 0.5,
    daySlot: "Day 1",
    focusTip: "本章笔记已学完，建议先把核心题刷到达标！重点回顾中断向量、内中断（陷阱/故障/中止）vs 外中断、用户态/内核态切换、特权指令与定时器。",
    mustKnow: ["中断与陷阱区别", "双模式与系统调用", "DMA 与 I/O 结构"],
  },
  "2": {
    phaseId: "phase-1",
    weight: 3,
    weightLabel: "★★★ 概念必拿",
    suggestedDays: 1.5,
    daySlot: "Day 1–2",
    focusTip: "理解系统调用传递参数的 3 种方式、宏内核 vs 微内核 vs 模块化结构差异，以及链接/加载与启动流程。",
    mustKnow: ["系统调用 vs API", "宏内核与微内核对比", "链接与重定位概念"],
  },
  "2.1": {
    phaseId: "phase-6",
    weight: 1,
    weightLabel: "★ 实验选读",
    suggestedDays: 0,
    daySlot: "选读",
    optional: true,
    focusTip: "Linux 内核编译实践补充章，当前无笔试对应题；冲刺期跳过，做 Lab 时翻阅即可。",
    mustKnow: ["Linux 内核编译步骤（了解即可）"],
  },
  "3": {
    phaseId: "phase-2",
    weight: 4,
    weightLabel: "★★★★ 核心高频",
    suggestedDays: 2,
    daySlot: "Day 3–4",
    focusTip: "搞清进程五状态转换图、PCB 存什么、fork()/exec()/wait() 返回值与进程树，以及共享内存 vs 消息传递 IPC。",
    mustKnow: ["进程状态转换与队列", "PCB 与上下文切换", "fork/exec/僵尸/孤儿进程"],
  },
  "4": {
    phaseId: "phase-2",
    weight: 3,
    weightLabel: "★★★ 概念必拿",
    suggestedDays: 1,
    daySlot: "Day 5",
    focusTip: "体量小、拿分快！紧抓线程共享什么（代码/数据/文件）vs 独享什么（PC/寄存器/栈），以及多对一/一对一/多对多模型。",
    mustKnow: ["进程 vs 线程资源共享边界", "用户级线程 vs 内核级线程", "多线程映射模型"],
  },
  "5": {
    phaseId: "phase-2",
    weight: 5,
    weightLabel: "★★★★★ 必考计算",
    suggestedDays: 2,
    daySlot: "Day 6–7",
    focusTip: "避坑提示：本章笔记虽长（71KB），但考试重点集中在前 1/3！主攻抢占/非抢占、周转/等待/响应时间，手算 FCFS/SJF/SRTF/RR/优先级/MLFQ，后半多核/实时调度速览即可。",
    mustKnow: ["周转/带权周转/等待/响应时间", "FCFS/SJF/RR/MLFQ 甘特图手算", "护航效应与饥饿"],
  },
  "6": {
    phaseId: "phase-3",
    weight: 5,
    weightLabel: "★★★★★ 必考核心",
    suggestedDays: 2,
    daySlot: "Day 8–9",
    focusTip: "同步底层工具！吃透临界区 3 条件（互斥/前进/有限等待）、Peterson、原子硬件指令（TAS/CAS）、互斥锁与信号量 P/V 语义。",
    mustKnow: ["临界区三大要求", "Peterson 与硬件原语", "信号量 wait/signal 与管程"],
  },
  "7": {
    phaseId: "phase-3",
    weight: 5,
    weightLabel: "★★★★★ 必考大题",
    suggestedDays: 1.5,
    daySlot: "Day 10–11",
    focusTip: "本章 21 题里超过一半是 PV 综合大题！别硬背代码，记住“互斥信号量初值 1 + 资源同步信号量初值按空满位 + 必须先 P 资源再 P 互斥防死锁”万能套路。",
    mustKnow: ["生产者-消费者（有界缓冲）", "读者-写者（读优先/公平）", "哲学家进餐防死锁策略"],
  },
  "8": {
    phaseId: "phase-3",
    weight: 4,
    weightLabel: "★★★★ 必考计算",
    suggestedDays: 1.5,
    daySlot: "Day 11–12",
    focusTip: "背熟死锁 4 必要条件，分清预防/避免/检测/恢复，手算资源分配图化简与银行家算法安全性序列（Need = Max - Allocation）。",
    mustKnow: ["死锁四个必要条件", "资源分配图与死锁定理", "银行家算法安全性检查"],
  },
  "9": {
    phaseId: "phase-4",
    weight: 5,
    weightLabel: "★★★★★ 分值大头",
    suggestedDays: 2.5,
    daySlot: "Day 13–15",
    focusTip: "全库题量第一（94 题）！连续分配（First/Best/Worst Fit 与内外碎片）→ 基本分页（逻辑地址拆页号+页内偏移）→ TLB 有效访问时间 EAT → 多级页表空间计算。",
    mustKnow: ["动态分区分配与碎片", "基本分页与页表大小计算", "TLB 命中率与 EAT 公式", "多级页表（含 Sv39）"],
  },
  "10": {
    phaseId: "phase-4",
    weight: 5,
    weightLabel: "★★★★★ 分值大头",
    suggestedDays: 2.5,
    daySlot: "Day 15–17",
    focusTip: "必考大题重镇！按需分页与缺页中断流程、写时复制 COW、手算 FIFO/OPT/LRU/Clock 缺页次数、Belady 异常、抖动与工作集窗口。",
    mustKnow: ["缺页处理全流程与 EAT", "FIFO/OPT/LRU/Clock 置换手算", "Belady 异常与堆栈算法", "抖动与工作集模型"],
  },
  "11": {
    phaseId: "phase-5",
    weight: 4,
    weightLabel: "★★★★ 高频计算",
    suggestedDays: 1,
    daySlot: "Day 18",
    focusTip: "结构清晰、拿分稳！重点算磁盘读写时间（寻道+旋转延迟+传输）与 FCFS/SSTF/SCAN/C-SCAN/LOOK/C-LOOK 磁头移动总磁道数（注意区分 SCAN 与 LOOK 折返点！）。",
    mustKnow: ["磁盘访问时间构成", "SSTF/SCAN/C-SCAN/LOOK 手算", "RAID 0/1/5 特征"],
  },
  "12": {
    phaseId: "phase-5",
    weight: 4,
    weightLabel: "★★★★ 核心高频",
    suggestedDays: 1.5,
    daySlot: "Day 19–20",
    focusTip: "区分轮询/中断驱动/DMA/通道 4 种 I/O 控制方式与 CPU 开销，掌握单缓冲/双缓冲流水线耗时公式、设备独立性与 SPOOLing 假脱机。",
    mustKnow: ["轮询/中断/DMA 对比", "单缓冲与双缓冲时间计算", "SPOOLing 假脱机原理"],
  },
  "13": {
    phaseId: "phase-5",
    weight: 3,
    weightLabel: "★★★ 概念必拿",
    suggestedDays: 1,
    daySlot: "Day 21",
    focusTip: "理清文件属性、逻辑结构、open()/read() 打开文件表（系统级 vs 进程级两级表）、树形目录解析，以及硬链接 vs 符号链接（软链接）核心区别。",
    mustKnow: ["进程打开文件表 vs 系统打开文件表", "目录树与路径查找", "硬链接 vs 软链接"],
  },
  "14": {
    phaseId: "phase-5",
    weight: 5,
    weightLabel: "★★★★★ 必考计算",
    suggestedDays: 1.5,
    daySlot: "Day 22",
    focusTip: "文件系统压轴计算！吃透连续/链接(FAT)/索引分配优缺点，熟练计算 UNIX inode 直接+一级+二级+三级间接索引支持的最大文件长度与读块访盘次数，以及空闲空间位图/成组链接。",
    mustKnow: ["连续/链接/索引分配对比", "UNIX inode 多级索引最大文件计算", "磁盘块读写次数分析", "空闲块管理（位图/空闲链表）"],
  },
  "15": {
    phaseId: "phase-6",
    weight: 1,
    weightLabel: "★ 选读扩展",
    suggestedDays: 0,
    daySlot: "选读",
    optional: true,
    focusTip: "VFS 与挂载内部实现补充，当前无对应笔试题；时间紧张可跳过。",
    mustKnow: ["VFS 虚拟文件系统思想（了解即可）"],
  },
};

export function getChapterGuide(chapterId) {
  return CHAPTER_GUIDES[String(chapterId)] || {
    phaseId: "phase-6",
    weight: 2,
    weightLabel: "★★ 常规章节",
    suggestedDays: 1,
    daySlot: "灵活安排",
    focusTip: "先通读本章 Obsidian 笔记核心知识，再逐题练习巩固。",
    mustKnow: [],
  };
}

/* ------------------------------------------------------------------ */
/* 本机艾宾浩斯连对状态（独立键，可丢弃，不污染 os-exercises:v1）       */
/* ------------------------------------------------------------------ */
function readEbbinghausMap() {
  try {
    const raw = localStorage.getItem(EBBINGHAUS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeEbbinghausMap(map) {
  try {
    localStorage.setItem(EBBINGHAUS_KEY, JSON.stringify(map));
  } catch {}
}

/** 读取单题当前本机复习连对状态。 */
export function getReviewState(qid) {
  if (!qid) return null;
  const map = readEbbinghausMap();
  const prev = map[qid];
  return prev && typeof prev === "object"
    ? {
      streak: Number(prev.streak) || 0,
      everWrong: Boolean(prev.everWrong),
      lastAttemptCount: Number.isFinite(Number(prev.lastAttemptCount)) ? Number(prev.lastAttemptCount) : null,
      baseStreak: Number(prev.baseStreak) || 0,
      baseEverWrong: Boolean(prev.baseEverWrong),
    }
    : null;
}

/**
 * 记录一次作答或自评结果，用于精准追踪“改对后的连续巩固次数”与“曾经错过的题”。
 * 绑定实际作答次数 `attemptCount`（来自 `storage.getAnswer(qid).attempts`）：
 * 若本次与 `lastAttemptCount` 相同（无论是否刷新页面、切换路由或重复点击自评），
 * 均基于该次作答前保存的 `(baseStreak, baseEverWrong)` 重算，实现跨刷新与跨生命周期的严格幂等。
 */
export function recordReviewOutcome(qid, mastered, opts = null) {
  if (!qid) return;
  const map = readEbbinghausMap();
  const prev = map[qid] && typeof map[qid] === "object" ? map[qid] : null;
  const attemptCount = opts && Number.isFinite(Number(opts.attemptCount)) ? Number(opts.attemptCount) : null;
  const sameAttempt = attemptCount !== null && prev && prev.lastAttemptCount === attemptCount;

  const baseStreak = sameAttempt ? (Number(prev.baseStreak) || 0) : (Number(prev?.streak) || 0);
  const baseEverWrong = sameAttempt ? Boolean(prev.baseEverWrong) : Boolean(prev?.everWrong);

  map[qid] = mastered
    ? {
      streak: baseStreak + 1,
      everWrong: baseEverWrong,
      baseStreak,
      baseEverWrong,
      lastAttemptCount: attemptCount,
      updatedAt: new Date().toISOString(),
    }
    : {
      streak: 0,
      everWrong: true,
      baseStreak,
      baseEverWrong,
      lastAttemptCount: attemptCount,
      updatedAt: new Date().toISOString(),
    };
  writeEbbinghausMap(map);
}

/* ------------------------------------------------------------------ */
/* 日期与轻量倒计时工具                                                */
/* ------------------------------------------------------------------ */
function localMidnight(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function parseDateMidnight(isoDate) {
  if (!isValidIsoDate(isoDate)) return null;
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

function diffDaysSigned(targetIso) {
  const target = parseDateMidnight(targetIso);
  if (target === null) return 0;
  return Math.round((target - localMidnight()) / MS_PER_DAY);
}

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatMonthDay(isoDate) {
  if (!isValidIsoDate(isoDate)) return String(isoDate || "");
  const [, m, d] = isoDate.split("-").map(Number);
  return `${m} 月 ${d} 日`;
}

/** 供侧边栏导航使用的 O(1) 轻量倒计时，不扫描题库。 */
export function getSprintCountdown() {
  const prefs = getPrefs();
  const rawDaysToFinish = diffDaysSigned(prefs.targetFinishDate);
  const rawDaysToFinals = diffDaysSigned(prefs.finalsStartDate);
  const rawDaysToExam = diffDaysSigned(prefs.examDate);
  const daysToFinish = rawDaysToFinish < 0 ? 0 : rawDaysToFinish + 1;
  const daysToFinals = Math.max(0, rawDaysToFinals);
  const daysToExam = Math.max(0, rawDaysToExam);

  let navBadge = `${daysToFinish}天`;
  if (rawDaysToExam < 0) navBadge = "已考";
  else if (rawDaysToExam === 0) navBadge = "今日考";
  else if (rawDaysToFinish < 0) navBadge = `考前${daysToExam}天`;

  return {
    prefs,
    rawDaysToFinish,
    rawDaysToFinals,
    rawDaysToExam,
    daysToFinish,
    daysToFinals,
    daysToExam,
    navBadge,
  };
}

function todayActivityStats(coreIdSet) {
  const today = localDateKey();
  const daily = storage.getDailyActivity();
  let touchCount = daily[today] || 0;
  let lastTodayCount = 0;
  let newCoreCount = 0;

  storage.answeredIds().forEach((id) => {
    const rec = storage.getAnswer(id);
    if (!rec || !(rec.attempts > 0)) return;
    if (rec.lastAt && localDateKey(new Date(rec.lastAt)) === today) lastTodayCount += 1;
    if (coreIdSet.has(id) && rec.firstAt && localDateKey(new Date(rec.firstAt)) === today) newCoreCount += 1;
  });
  if (!touchCount) touchCount = lastTodayCount;
  return { touchCount, newCoreCount };
}

/**
 * 艾宾浩斯遗忘曲线到期复习队列。
 * 结合 os-exercises:v1 真实作答时间与本机独立连对次数，避免首次对后变错遗漏、也避免改错后直跳 14 天。
 */
export function getDueReviewItems(index) {
  const now = Date.now();
  const entryMap = new Map(index.questions.map((q) => [q.id, q]));
  const ebMap = readEbbinghausMap();
  const urgent = [];
  const consolidation = [];
  const refresh = [];

  storage.answeredIds().forEach((id) => {
    const entry = entryMap.get(id);
    const rec = storage.getAnswer(id);
    if (!entry || !rec || !(rec.attempts > 0)) return;
    if (entry.review === "disputed") return;

    const lastMs = Date.parse(rec.lastAt || rec.firstAt || "");
    const daysSince = Number.isFinite(lastMs) ? (now - lastMs) / MS_PER_DAY : 99;
    const eb = ebMap[id] || null;

    if (rec.correct === false || rec.selfAssessment === "review") {
      urgent.push({
        entry,
        rec,
        daysSince,
        reason: rec.correct === false ? "当前错题" : "自评需复习",
        priority: 100 + daysSince,
      });
      return;
    }

    const everWrong = Boolean(eb?.everWrong || rec.firstCorrect === false);
    const isMasteredNow = rec.correct === true || rec.selfAssessment === "got";

    // 曾经做错过（含首次对但后来做错再改对）：按改对后的连对次数 1 / 3 / 7 / 14 天捞回巩固
    if (everWrong && isMasteredNow) {
      const streak = eb ? Number(eb.streak || 1) : 1;
      const interval = streak <= 1 ? 1 : (streak === 2 ? 3 : (streak === 3 ? 7 : 14));
      if (daysSince >= interval) {
        consolidation.push({
          entry,
          rec,
          daysSince,
          reason: `曾错题 · 间隔 ${Math.max(1, Math.floor(daysSince))} 天到期巩固`,
          priority: 50 + (daysSince - interval),
        });
      }
      return;
    }

    // 一次做对但超过 12 天未回看的保温抽检
    if (isMasteredNow && daysSince >= 12) {
      refresh.push({
        entry,
        rec,
        daysSince,
        reason: `已间隔 ${Math.floor(daysSince)} 天 · 保温抽检`,
        priority: 10 + daysSince,
      });
    }
  });

  urgent.sort((a, b) => b.priority - a.priority);
  consolidation.sort((a, b) => b.priority - a.priority);
  refresh.sort((a, b) => b.priority - a.priority);

  const pickedRefresh = refresh.slice(0, 6);
  const all = [...urgent, ...consolidation, ...pickedRefresh];
  return { all, urgent, consolidation, refresh: pickedRefresh };
}

/**
 * 为零基础学习生成单章「由浅入深」精选核心队列：
 * 跳过争议题与课外冷门补充题；顺序为 未做单选 -> 做错单选 -> 未做/需复习大题与多空 -> 已掌握回顾。
 * 当 `unmasteredOnly: true` 时优先只保留未掌握题；若全章已掌握则返回整章排序。
 */
export function getBeginnerChapterQueue(index, chapterId, { unmasteredOnly = false } = {}) {
  const cid = String(chapterId);
  const corePool = index.questions.filter(
    (entry) => String(entry.ch) === cid && entry.review !== "disputed" && entry.tier !== "supplement"
  );
  const isMastered = (entry) => {
    const rec = storage.getAnswer(entry.id);
    return Boolean(rec && rec.attempts > 0 && (rec.correct === true || rec.selfAssessment === "got"));
  };
  const filtered = unmasteredOnly ? corePool.filter((entry) => !isMastered(entry)) : corePool;
  const pool = filtered.length ? filtered : corePool;
  const rank = (entry) => {
    const rec = storage.getAnswer(entry.id);
    const isSC = entry.type === "single_choice";
    const done = Boolean(rec && rec.attempts > 0);
    const wrong = Boolean(rec && (rec.correct === false || rec.selfAssessment === "review"));
    if (!done && isSC) return 1;
    if (wrong && isSC) return 2;
    if (!done && !isSC) return 3;
    if (wrong && !isSC) return 4;
    return isSC ? 5 : 6;
  };
  return pool.slice().sort((a, b) => rank(a) - rank(b));
}

/**
 * 从 Obsidian 笔记头部提取核心知识 `[!abstract]` 与考试范围 `[!warning]` 卡片。
 * 跳过围栏代码块，遇到首个正文 `## ` 二级标题后停止，避免误抓正文示例或总结。
 */
export function extractAbstractFromMarkdown(markdown) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let inFence = false;
  let fenceChar = "";
  let i = 0;
  const limit = Math.min(lines.length, 140);

  while (i < limit) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
      } else if (fenceMatch[1][0] === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      i += 1;
      continue;
    }
    if (inFence) {
      i += 1;
      continue;
    }
    if (/^##\s+/.test(line)) break;

    if (/^\s*>\s*\[!(?:abstract|warning|info)\]/i.test(line)) {
      const group = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        const fixed = group.length === 0 ? lines[i].replace(/(\[![a-z]+\])-/i, "$1+") : lines[i];
        group.push(fixed);
        i += 1;
      }
      blocks.push(group.join("\n"));
      continue;
    }
    i += 1;
  }
  return blocks.join("\n\n");
}

/**
 * 计算完整的动态期末冲刺仪表数据。
 */
export function computeSprintSummary(meta, index) {
  const countdown = getSprintCountdown();
  const { prefs, rawDaysToFinish, rawDaysToFinals, rawDaysToExam, daysToFinish, daysToFinals, daysToExam } = countdown;
  const completed = completedChapters(meta);

  const mainChapterIds = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14"];
  const chaptersById = new Map(meta.chapters.map((c) => [String(c.id), c]));

  const allTotal = index.questions.length;
  const disputedTotal = index.questions.filter((q) => q.review === "disputed").length;
  const supplementTotal = index.questions.filter((q) => q.review !== "disputed" && q.tier === "supplement").length;

  let coreTotal = 0;
  let coreAnswered = 0;
  let coreMastered = 0;
  let passedCount = 0;
  const coreIdSet = new Set();

  const chapters = mainChapterIds.map((cid) => {
    const chapter = chaptersById.get(cid);
    const guide = getChapterGuide(cid);
    const pool = index.questions.filter(
      (q) => String(q.ch) === cid && q.review !== "disputed" && q.tier !== "supplement"
    );
    let answered = 0;
    let mastered = 0;
    let wrong = 0;
    let scTotal = 0;
    let scAutoCount = 0;
    let scCorrect = 0;
    let scScored = 0;
    pool.forEach((q) => {
      coreIdSet.add(q.id);
      if (q.type === "single_choice") {
        scTotal += 1;
        if (q.scoring === "auto") scAutoCount += 1;
      }
      const rec = storage.getAnswer(q.id);
      if (!rec || !(rec.attempts > 0)) return;
      answered += 1;
      if (rec.correct === true) {
        mastered += 1;
        scCorrect += 1;
        scScored += 1;
      } else if (rec.correct === false) {
        wrong += 1;
        scScored += 1;
      } else if (rec.selfAssessment === "got") {
        mastered += 1;
      } else if (rec.selfAssessment === "review") {
        wrong += 1;
      }
    });

    coreTotal += pool.length;
    coreAnswered += answered;
    coreMastered += mastered;

    const coverage = pool.length ? answered / pool.length : 1;
    const scAccuracyRatio = scScored > 0 ? scCorrect / scScored : null;
    const masteryRatio = answered > 0 ? mastered / answered : 0;
    const accuracy = scAccuracyRatio !== null ? Math.round(scAccuracyRatio * 100) : null;
    const isMarkedDone = completed.has(cid);

    // 严格过关标准（已学笔记标记不再绕过正确率）：
    // 核心题覆盖率 >= 75%，且单选真实正确率 >= 75%（若有计分单选），且已答题整体掌握率（含大题自评）>= 75%
    const passed = pool.length > 0
      && coverage >= 0.75
      && (scAccuracyRatio === null || scAccuracyRatio >= 0.75)
      && masteryRatio >= 0.75;
    if (passed) passedCount += 1;

    const quizCount = Math.min(15, scAutoCount);

    return {
      id: cid,
      chapter,
      guide,
      total: pool.length,
      scTotal,
      scAutoCount,
      quizCount,
      answered,
      remaining: Math.max(0, pool.length - answered),
      mastered,
      wrong,
      coveragePct: pool.length ? Math.round(coverage * 100) : 100,
      accuracy,
      isMarkedDone,
      passed,
      fullyCovered: pool.length > 0 && answered === pool.length,
      practiceScope: defaultPracticeScope(chapter, completed),
    };
  });

  const { touchCount: todayCount, newCoreCount: todayNewCount } = todayActivityStats(coreIdSet);

  const coreRemaining = Math.max(0, coreTotal - coreAnswered);
  // 还原今日开始时的待覆盖主线题量，防止当天内每多做几题导致今日目标缩水、把欠账推到明天
  const startOfDayCoreRemaining = coreRemaining + todayNewCount;
  const effectiveStudyDays = Math.max(1, daysToFinish);
  const rawDailyNeeded = startOfDayCoreRemaining === 0 ? 0 : Math.ceil(startOfDayCoreRemaining / effectiveStudyDays);
  const dynamicDailyTarget = startOfDayCoreRemaining === 0 ? 0 : Math.min(60, Math.max(15, rawDailyNeeded));
  const isBehindSchedule = coreRemaining > 0 && (rawDailyNeeded > 45 || rawDaysToFinish < 0);
  const exceedsDailyCap = coreRemaining > 0 && rawDailyNeeded > 60;
  const effectiveDailyGoal = startOfDayCoreRemaining > 0 ? Math.max(prefs.dailyGoal, dynamicDailyTarget) : prefs.dailyGoal;

  // 推荐章节：先推进未过关章 -> 全部达标后补齐剩余未做题 -> 再收尾遗留错题 -> 全清则 null
  const recommendedChapter = chapters.find((c) => !c.passed)
    || chapters.find((c) => c.remaining > 0)
    || chapters.slice().sort((a, b) => b.wrong - a.wrong).find((c) => c.wrong > 0)
    || null;
  const recommendReason = !recommendedChapter
    ? "all_clear"
    : (!recommendedChapter.passed
      ? "sprint"
      : (recommendedChapter.remaining > 0 ? "sweep" : "wrong"));

  const due = getDueReviewItems(index);

  const stageLabel = rawDaysToExam < 0
    ? "考试已结束 · 复盘归档"
    : (rawDaysToExam === 0
      ? "今日考试 · 稳住心态"
      : (rawDaysToFinals <= 0
        ? "期末周轻量化保温期"
        : (rawDaysToFinish < 0 ? "考前冲刺缓冲期" : "主线系统攻坚期")));

  // 一键开工目标路由：优先清艾宾浩斯到期复习 -> 再推推荐章节新题 -> 否则做 40 题仿真模考
  let oneClickHref = examHash({ preset: "mock40" });
  let oneClickText = "⚡ 今日一键开工：40 题仿真模考";
  if (due.all.length > 0) {
    oneClickHref = queueHash({ mode: "due", fresh: "1" });
    oneClickText = `⚡ 今日一键开工：先清 ${due.all.length} 道到期复习`;
  } else if (recommendedChapter) {
    oneClickHref = queueHash({
      mode: "beginner",
      ch: recommendedChapter.id,
      title: `第 ${recommendedChapter.id} 章 · 零基础核心顺序刷`,
      fresh: "1",
    });
    oneClickText = `⚡ 今日一键开工：刷第 ${recommendedChapter.id} 章核心题`;
  }

  return {
    prefs,
    rawDaysToFinish,
    rawDaysToFinals,
    rawDaysToExam,
    daysToFinish,
    daysToFinals,
    daysToExam,
    stageLabel,
    allTotal,
    disputedTotal,
    supplementTotal,
    coreTotal,
    coreAnswered,
    coreMastered,
    coreRemaining,
    startOfDayCoreRemaining,
    overallPct: coreTotal ? Math.round((coreAnswered / coreTotal) * 100) : 0,
    passedCount,
    totalStages: chapters.length,
    rawDailyNeeded,
    dynamicDailyTarget,
    effectiveDailyGoal,
    isBehindSchedule,
    exceedsDailyCap,
    todayCount,
    todayNewCount,
    recommendedChapter,
    recommendReason,
    oneClickHref,
    oneClickText,
    due,
    chapters,
  };
}

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    Object.entries(attrs).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "html") node.innerHTML = value;
      else node.setAttribute(key, value);
    });
  }
  (children || []).forEach((child) => node.appendChild(child));
  return node;
}

function countdownText(prefix, rawDays, suffix = "天") {
  if (rawDays < 0) return `${prefix}已过 ${Math.abs(rawDays)} ${suffix}`;
  if (rawDays === 0) return `${prefix}就在今天`;
  return `${prefix}剩 ${rawDays} ${suffix}`;
}

/**
 * 首页 / 计划页共用的紧凑「今日冲刺 3 件事」任务卡。
 */
export function buildHomeSprintBanner(meta, index, opts = {}) {
  const sprint = opts.sprint || computeSprintSummary(meta, index);
  const rec = sprint.recommendedChapter;
  const dueCount = sprint.due.all.length;
  const todayTarget = sprint.effectiveDailyGoal;
  const inNewCoverageMode = sprint.startOfDayCoreRemaining > 0;
  const todayProgress = inNewCoverageMode ? sprint.todayNewCount : sprint.todayCount;
  const dailyDone = inNewCoverageMode
    ? (sprint.coreRemaining === 0 || sprint.todayNewCount >= todayTarget)
    : sprint.todayCount >= todayTarget;

  const card = el("section", { class: "card sprint-banner", "aria-label": "24 天期末冲刺今日任务" });

  const top = el("div", { class: "sprint-banner-top" });
  const titleWrap = el("div", { class: "sprint-banner-title-wrap" }, [
    el("span", { class: "badge core", text: `🎯 ${sprint.stageLabel}` }),
    el("h2", { class: "sprint-banner-title", text: "零基础期末冲刺 · 今日只要做完这 3 件事" }),
  ]);

  const countdowns = el("div", { class: "sprint-countdowns" }, [
    el("span", {
      class: `sprint-pill ${sprint.isBehindSchedule ? "is-warn" : "is-accent"}`,
      text: sprint.rawDaysToFinish < 0
        ? `目标学完日（${sprint.prefs.targetFinishDate.slice(5)}）已过`
        : `目标学完（${sprint.prefs.targetFinishDate.slice(5)}）剩 ${sprint.daysToFinish} 天`,
    }),
    el("span", { class: "sprint-pill", text: countdownText("期末周", sprint.rawDaysToFinals) }),
    el("span", {
      class: "sprint-pill is-obsidian",
      text: sprint.rawDaysToExam < 0
        ? "OS 考试已结束"
        : (sprint.rawDaysToExam === 0 ? "OS 考试就在今天" : `距 OS 考试 ${sprint.daysToExam} 天`),
    }),
    el("a", { class: "btn small primary sprint-oneclick-btn", href: sprint.oneClickHref, text: sprint.oneClickText }),
    ...(!opts.hidePlanLink ? [el("a", { class: "btn small ghost", href: "#/plan", text: "完整 24 天路线图 →" })] : []),
  ]);
  top.append(titleWrap, countdowns);
  card.appendChild(top);

  if (sprint.isBehindSchedule && sprint.rawDaysToExam >= 0) {
    const lagMsg = sprint.exceedsDailyCap
      ? `⚠️ 进度落后预警：按当前目标日还剩 ${sprint.coreRemaining} 道主线核心题，实际需日刷 ${sprint.rawDailyNeeded} 题/天（超过建议上限 60 题）。建议在「调整考试日期」适当微调目标日，或集中攻克 ★★★★★ 必考大头章节（Ch5/6/7/9/10/14）。`
      : `⚠️ 节奏提醒：当前剩 ${sprint.coreRemaining} 道主线核心题，需保持每天至少新刷 ${sprint.rawDailyNeeded} 题才能在 ${sprint.prefs.targetFinishDate} 前覆盖完毕。`;
    card.appendChild(el("div", { class: "notice warn sprint-lag-alert", text: lagMsg }));
  }

  const steps = el("div", { class: "sprint-today-grid" });

  // Step 1: 学新章笔记（若全库已覆盖则转为总复盘）
  const step1 = rec
    ? el("div", { class: "sprint-task-box" }, [
      el("div", {
        class: "sprint-task-step",
        text: sprint.recommendReason === "sweep"
          ? "STEP 1 · 查漏补缺（已达标，补齐余题）"
          : (sprint.recommendReason === "wrong" ? "STEP 1 · 错题清零章节" : "STEP 1 · 先学概念（15 分钟）"),
      }),
      el("div", { class: "sprint-task-name", text: `第 ${rec.id} 章 · ${rec.chapter.titleZh}` }),
      el("div", { class: "sprint-task-sub", text: `${rec.guide.weightLabel} · ${rec.guide.mustKnow.slice(0, 2).join(" / ")}` }),
      el("div", { class: "sprint-task-actions" }, [
        el("a", { class: "btn small obsidian-btn", href: notesHash(rec.id), text: "📓 读本章笔记" }),
        el("a", { class: "btn small ghost", href: `#/ch/${encodeURIComponent(rec.id)}`, text: "看核心提炼" }),
      ]),
    ])
    : el("div", { class: "sprint-task-box is-done" }, [
      el("div", { class: "sprint-task-step", text: "STEP 1 · 主线概念已通关" }),
      el("div", { class: "sprint-task-name", text: "Ch1–Ch14 全部达标 ✓" }),
      el("div", { class: "sprint-task-sub", text: "进入考前串烧保温：翻阅收藏的知识点笔记墙" }),
      el("div", { class: "sprint-task-actions" }, [
        el("a", { class: "btn small obsidian-btn", href: "#/favorites?tab=notes", text: "📓 知识点笔记墙" }),
        el("a", { class: "btn small ghost", href: "#/notes", text: "笔记库总览" }),
      ]),
    ]);

  // Step 2: 今日定量新题覆盖（区分去重新题与总作答次数，且与首页圆环统一目标和达标条件）
  const step2 = sprint.coreRemaining > 0
    ? el("div", { class: `sprint-task-box${dailyDone ? " is-done" : ""}` }, [
      el("div", {
        class: "sprint-task-step",
        text: `STEP 2 · 新增覆盖核心题（今日起算需 ${sprint.rawDailyNeeded} 题/天）`,
      }),
      el("div", {
        class: "sprint-task-name",
        text: `今日新刷 ${todayProgress} / ${todayTarget} 题${dailyDone ? " ✓" : ""}`,
      }),
      el("div", {
        class: "sprint-task-sub",
        text: `今日总作答 ${sprint.todayCount} 次 · 主线剩 ${sprint.coreRemaining}/${sprint.coreTotal} 题${rec ? ` · 本章剩 ${rec.remaining} 题` : ""}`,
      }),
      el("div", { class: "sprint-task-actions" }, [
        ...(rec ? [
          el("a", {
            class: "btn small primary",
            href: queueHash({ mode: "beginner", ch: rec.id, title: `第 ${rec.id} 章 · 零基础核心顺序刷`, fresh: "1" }),
            text: `▶ 刷第 ${rec.id} 章核心题`,
          }),
          ...(rec.quizCount > 0 ? [
            el("a", {
              class: "btn small ghost",
              href: examHash({ ch: rec.id, count: rec.quizCount }),
              text: `${rec.quizCount} 题验收`,
            }),
          ] : []),
        ] : []),
      ]),
    ])
    : el("div", { class: `sprint-task-box${dailyDone ? " is-done" : ""}` }, [
      el("div", { class: "sprint-task-step", text: "STEP 2 · 主线 691 核心已全覆盖 · 每日保温" }),
      el("div", {
        class: "sprint-task-name",
        text: inNewCoverageMode
          ? `今日完成主线收官（新刷 ${sprint.todayNewCount} 题）✓`
          : `今日保温 ${sprint.todayCount} / ${todayTarget} 题${dailyDone ? " ✓" : ""}`,
      }),
      el("div", {
        class: "sprint-task-sub",
        text: `全库共 ${sprint.allTotal} 题（另有 ${sprint.supplementTotal} 道补充题与 ${sprint.disputedTotal} 道争议题可选读）`,
      }),
      el("div", { class: "sprint-task-actions" }, [
        el("a", { class: "btn small primary", href: examHash({ preset: "mock40" }), text: "⏱ 做 40 题仿真模拟" }),
      ]),
    ]);

  // Step 3: 艾宾浩斯盲答防遗忘
  const step3 = el("div", { class: `sprint-task-box${dueCount === 0 ? " is-done" : ""}` }, [
    el("div", { class: "sprint-task-step", text: "STEP 3 · 艾宾浩斯盲答防遗忘" }),
    el("div", {
      class: "sprint-task-name",
      text: dueCount > 0 ? `今日到期 ${dueCount} 题待巩固` : "今日复习已清零 ✓",
    }),
    el("div", {
      class: "sprint-task-sub",
      text: dueCount > 0
        ? `紧急错题 ${sprint.due.urgent.length} · 遗忘巩固 ${sprint.due.consolidation.length}（盲答模式防剧透）`
        : "保持每天随手清错题，考前不堆债",
    }),
    el("div", { class: "sprint-task-actions" }, [
      dueCount > 0
        ? el("a", { class: "btn small bad-soft-btn", href: queueHash({ mode: "due", fresh: "1" }), text: `⚡ 盲答清这 ${dueCount} 题` })
        : el("a", { class: "btn small ghost", href: "#/exam", text: "去模拟考热身" }),
    ]),
  ]);

  steps.append(step1, step2, step3);
  card.appendChild(steps);

  return card;
}

function decodeSafe(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/**
 * 章节页顶部的「零基础学习引导卡」（返回 { element, dispose }，支持安全异步加载与清理）。
 */
export function buildChapterLearnCard(chapter, meta, index) {
  const guide = getChapterGuide(chapter.id);
  const scAutoCount = index.questions.filter(
    (q) => String(q.ch) === String(chapter.id)
      && q.type === "single_choice"
      && q.scoring === "auto"
      && q.review !== "disputed"
      && q.tier !== "supplement"
  ).length;
  const quizCount = Math.min(15, scAutoCount);

  const card = el("section", { class: "card chapter-guide-card" });
  let disposeMarkdown = null;

  const top = el("div", { class: "chapter-guide-top" }, [
    el("div", { class: "badges" }, [
      el("span", { class: `badge${guide.weight >= 5 ? " bad" : (guide.weight >= 4 ? " core" : "")}`, text: guide.weightLabel }),
      el("span", { class: "badge", text: `建议排期：${guide.daySlot}` }),
      ...(guide.mustKnow || []).map((k) => el("span", { class: "badge is-obsidian", text: k })),
    ]),
    el("div", { class: "actions", style: "margin-top:0" }, [
      ...(chapter.counts.total > 0 ? [
        el("a", {
          class: "btn small primary",
          href: queueHash({ mode: "beginner", ch: chapter.id, title: `第 ${chapter.id} 章 · 零基础核心顺序刷`, fresh: "1" }),
          text: "🎓 零基础由浅入深刷",
        }),
        ...(quizCount > 0 ? [
          el("a", {
            class: "btn small",
            href: examHash({ ch: chapter.id, count: quizCount }),
            text: `🎯 本章 ${quizCount} 题过关小测`,
          }),
        ] : []),
      ] : []),
    ]),
  ]);
  card.appendChild(top);
  card.appendChild(el("p", { class: "chapter-guide-tip", text: `💡 零基础重点与避坑：${guide.focusTip}` }));

  // 异步拉取本地 Obsidian 笔记的 [!abstract] 核心知识卡片作为 2 分钟速览
  if (chapter.file) {
    const details = el("details", { class: "chapter-abstract-box" });
    details.appendChild(el("summary", { text: "📖 展开本章 Obsidian 笔记「核心知识」2 分钟速览" }));
    const body = el("div", { class: "chapter-abstract-body md-content", text: "展开后将读取本地笔记核心提炼…" });
    details.appendChild(body);
    let loaded = false;
    let loading = false;
    let hadFailure = false;

    const resolveTargetChapter = (rawName) => {
      const clean = decodeSafe(rawName).replace(/^\.\//, "");
      if (!clean) return { id: chapter.id, file: chapter.file };
      const match = (meta.chapters || []).find((c) => c.file === clean || c.file === `${clean}.md` || String(c.id) === clean);
      return match ? { id: match.id, file: match.file } : { id: chapter.id, file: clean };
    };

    details.addEventListener("toggle", async () => {
      if (!details.open || loaded || loading) return;
      loading = true;
      body.textContent = "正在读取本地笔记核心提炼…";
      try {
        const health = await checkNotesHealth(hadFailure);
        if (!body.isConnected) return;
        if (!health.available) {
          hadFailure = true;
          body.replaceChildren(
            el("p", { class: "sub", text: "当前未连上本机笔记服务，点击上方「在 Obsidian 打开」即可查看本章核心知识（启动 8765 服务后收起并重新展开即可重试）。" })
          );
          return;
        }
        const doc = await getNoteFile(chapter.file, { force: hadFailure });
        if (!body.isConnected) return;
        const abstractMd = extractAbstractFromMarkdown(doc.content);
        if (!abstractMd) {
          loaded = true;
          hadFailure = false;
          body.replaceChildren(el("p", { class: "sub", text: "本章笔记开头未发现核心知识摘要块，请点「阅读本章笔记」查看全文。" }));
          return;
        }
        const { html } = renderObsidianMarkdown(abstractMd, {
          resolveAssetUrl: (p) => /^https?:\/\//i.test(p) ? p : noteAssetUrl(decodeSafe(p)),
          resolveInternalLink: (p) => {
            const [name, anchor] = p.split("#");
            const target = resolveTargetChapter(name);
            const section = anchor ? headingSlug(decodeSafe(anchor)) : "";
            return { href: notesHash(target.id, { section }), noteFile: target.file, section };
          },
        });
        if (!body.isConnected) return;
        body.innerHTML = html;
        renderMath(body);
        if (disposeMarkdown) {
          try { disposeMarkdown(); } catch {}
        }
        disposeMarkdown = bindMarkdownInteractions(body);
        loaded = true;
        hadFailure = false;
      } catch {
        hadFailure = true;
        if (body.isConnected) {
          body.replaceChildren(el("p", { class: "sub", text: "读取本章笔记失败，请确认本机 8765 服务正常运行后收起并重新展开重试。" }));
        }
      } finally {
        loading = false;
      }
    });
    card.appendChild(details);
  }

  return {
    element: card,
    dispose: () => {
      if (disposeMarkdown) {
        try { disposeMarkdown(); } catch {}
        disposeMarkdown = null;
      }
    },
  };
}

/**
 * 渲染完整的 `#/plan` 24 天零基础期末冲刺路线图页。
 */
export function renderPlanPage(container, { meta, index, onUpdate, preserveScroll = false }) {
  const prevScrollY = preserveScroll ? window.scrollY : 0;
  if (!preserveScroll) window.scrollTo(0, 0);
  container.innerHTML = "";
  const sprint = computeSprintSummary(meta, index);
  const rec = sprint.recommendedChapter;

  // 1. 顶部冲刺倒计时与日程编辑 Hero
  const hero = el("section", { class: "card plan-hero" });
  hero.appendChild(el("div", { class: "crumbs", html: '<a href="#/">首页</a> / 24 天零基础冲刺计划' }));

  const heroHead = el("div", { class: "chapter-hero-row" }, [
    el("div", null, [
      el("h1", { text: "零基础期末冲刺路线图" }),
      el("p", {
        class: "sub",
        style: "margin-bottom:0",
        text: `目标在 ${sprint.prefs.targetFinishDate}（期末周前）系统学完 Ch1–Ch14 全部 ${sprint.coreTotal} 道主线核心题（全库共 ${sprint.allTotal} 题，已隔离 ${sprint.disputedTotal} 道争议题与 ${sprint.supplementTotal} 道课外补充题），之后轻量化保温冲刺 ${sprint.prefs.examDate} 考试。`,
      }),
    ]),
  ]);

  const editToggle = el("button", { type: "button", class: "btn small ghost", text: "⚙ 调整考试日期" });
  heroHead.appendChild(editToggle);
  hero.appendChild(heroHead);

  // 可折叠日期配置面板（严格校验合法日期与先后顺序）
  const dateForm = el("form", { class: "plan-date-form", hidden: true });
  const mkDate = (label, val) => {
    const wrap = el("label", { class: "plan-date-field" });
    wrap.appendChild(el("span", { text: label }));
    const inp = el("input", { type: "date", class: "setting-input", value: val, required: "required" });
    wrap.appendChild(inp);
    dateForm.appendChild(wrap);
    return inp;
  };
  const finishInput = mkDate("目标学完日期（期末周前）", sprint.prefs.targetFinishDate);
  const finalsInput = mkDate("期末周开始日期", sprint.prefs.finalsStartDate);
  const examInput = mkDate("OS 正式考试日期", sprint.prefs.examDate);
  dateForm.appendChild(el("button", { type: "submit", class: "btn small primary", text: "保存并重算计划" }));
  dateForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const finishVal = finishInput.value;
    const finalsVal = finalsInput.value;
    const examVal = examInput.value;
    if (!isValidIsoDate(finishVal) || !isValidIsoDate(finalsVal) || !isValidIsoDate(examVal)) {
      showToast("请输入有效的 YYYY-MM-DD 日期");
      return;
    }
    if (finishVal > finalsVal || finalsVal > examVal) {
      showToast("日期顺序有误：需满足 目标学完日期 ≤ 期末周开始 ≤ OS 考试日期");
      return;
    }
    saveSettings({
      targetFinishDate: finishVal,
      finalsStartDate: finalsVal,
      examDate: examVal,
    });
    showToast("冲刺日程已更新，已动态重算每日建议题量");
    if (typeof onUpdate === "function") onUpdate();
    renderPlanPage(container, { meta, index, onUpdate, preserveScroll: true });
  });
  editToggle.addEventListener("click", () => { dateForm.hidden = !dateForm.hidden; });
  hero.appendChild(dateForm);

  // 4 个核心倒计时与进度仪表卡
  const dailyKpiVal = sprint.coreRemaining === 0
    ? "主线已清"
    : (sprint.exceedsDailyCap ? `${sprint.rawDailyNeeded} 题/天!` : `${sprint.dynamicDailyTarget} 题/天`);
  const dailyKpiSub = sprint.coreRemaining === 0
    ? "切换为错题与模考保温"
    : (sprint.exceedsDailyCap
      ? `进度落后 · 剩 ${sprint.coreRemaining} 题（建议上限 60）`
      : `动态建议日刷（主线剩 ${sprint.coreRemaining} 题）`);

  const kpiRow = el("div", { class: "plan-kpi-grid" }, [
    planKpi(
      sprint.rawDaysToFinish < 0 ? "已到期" : `${sprint.daysToFinish} 天`,
      `目标学完（${sprint.prefs.targetFinishDate.slice(5)}）`,
      sprint.isBehindSchedule ? "warn" : "accent"
    ),
    planKpi(
      sprint.rawDaysToFinals <= 0 ? "已开始" : `${sprint.daysToFinals} 天`,
      `期末周（${sprint.prefs.finalsStartDate.slice(5)}）`,
      ""
    ),
    planKpi(
      sprint.rawDaysToExam < 0 ? "已结束" : (sprint.rawDaysToExam === 0 ? "今天" : `${sprint.daysToExam} 天`),
      `OS 考试（${sprint.prefs.examDate.slice(5)}）`,
      "obsidian"
    ),
    planKpi(dailyKpiVal, dailyKpiSub, sprint.exceedsDailyCap ? "warn" : "ok"),
  ]);
  hero.appendChild(kpiRow);

  // 总进度条（同时透明呈现主线核心 691 与全库 760 题）
  hero.appendChild(el("div", { class: "plan-overall-prog" }, [
    el("div", { class: "plan-overall-meta" }, [
      el("strong", { text: `主线通关进度：${sprint.passedCount} / ${sprint.totalStages} 章已达标（覆盖 ≥75% 且掌握 ≥75%）` }),
      el("span", {
        class: "sub",
        style: "margin:0",
        text: `主线核心 ${sprint.coreAnswered} / ${sprint.coreTotal}（${sprint.overallPct}%）· 已掌握 ${sprint.coreMastered}`,
      }),
    ]),
    el("div", { class: "dual-bar is-tall" }, [
      el("i", { class: "bar-ok", style: `width:${sprint.coreTotal ? (sprint.coreMastered / sprint.coreTotal * 100).toFixed(1) : 0}%` }),
      el("i", { class: "bar-other", style: `width:${sprint.coreTotal ? (Math.max(0, sprint.coreAnswered - sprint.coreMastered) / sprint.coreTotal * 100).toFixed(1) : 0}%` }),
    ]),
  ]));
  container.appendChild(hero);

  // 2. 今日执行卡（隐藏冗余的「完整 24 天路线图 →」自链接）
  container.appendChild(buildHomeSprintBanner(meta, index, { sprint, hidePlanLink: true }));

  // 3. 艾宾浩斯到期队列详情卡
  const dueCard = el("section", { class: "card" });
  const dueHead = el("div", { class: "chapter-hero-row" }, [
    el("div", null, [
      el("h2", { text: `艾宾浩斯防遗忘复习队列（${sprint.due.all.length} 题）` }),
      el("p", {
        class: "sub",
        style: "margin-bottom:0",
        text: "基于真实作答时间与连续掌握次数自动调度：错题立刻回捞，改对后按 1 / 3 / 7 / 14 天节点盲答复查（隐藏旧答案防剧透）。",
      }),
    ]),
    sprint.due.all.length > 0
      ? el("a", { class: "btn primary small", href: queueHash({ mode: "due", fresh: "1" }), text: `⚡ 盲答清这 ${sprint.due.all.length} 题` })
      : el("span", { class: "badge ok", text: "✓ 当前无积压" }),
  ]);
  dueCard.appendChild(dueHead);
  if (sprint.due.all.length > 0) {
    dueCard.appendChild(el("div", { class: "badges", style: "margin-top:10px" }, [
      el("span", { class: "badge bad", text: `紧急错题 / 需复习：${sprint.due.urgent.length}` }),
      el("span", { class: "badge disputed", text: `遗忘节点巩固：${sprint.due.consolidation.length}` }),
      el("span", { class: "badge core", text: `长久保温抽检：${sprint.due.refresh.length}` }),
    ]));
  }
  container.appendChild(dueCard);

  // 4. 6 大阶段 · 14 关零基础通关路线图
  const chapterStateById = new Map(sprint.chapters.map((c) => [c.id, c]));

  STUDY_PHASES.forEach((phase) => {
    const phaseCard = el("section", { class: "card plan-phase-card" });
    const phaseRows = phase.chapters.map((id) => chapterStateById.get(id)).filter(Boolean);
    const phaseDone = phaseRows.length > 0 && phaseRows.every((r) => r.passed);

    phaseCard.appendChild(el("div", { class: "plan-phase-head" }, [
      el("div", null, [
        el("div", { class: "badges", style: "margin-bottom:6px" }, [
          el("span", { class: `badge${phaseDone ? " ok" : " core"}`, text: phase.daySpan }),
          ...(phaseDone ? [el("span", { class: "badge ok", text: "✓ 本阶段已达标" })] : []),
        ]),
        el("h2", { style: "margin:0", text: phase.title }),
        el("p", { class: "sub", style: "margin:4px 0 0", text: phase.goal }),
      ]),
    ]));

    if (!phaseRows.length) {
      const finalsLabel = formatMonthDay(sprint.prefs.finalsStartDate);
      phaseCard.appendChild(el("div", {
        class: "notice",
        style: "margin-top:12px",
        text: `${finalsLabel} 进入期末周后时间会被其他科目切碎，此时不要再啃新长文笔记：每天只需 1）盲答清完当天艾宾浩斯到期错题；2）隔天做一套 40 题仿真模拟卷；3）睡前过一遍从「我的收藏 → 知识点笔记墙」导出的错题 Markdown 汇总。主线计划覆盖核心 ${sprint.coreTotal} 题（全库共 ${sprint.allTotal} 题），时间充裕时可选读 ${sprint.supplementTotal} 道扩展补充题与 ${sprint.disputedTotal} 道争议辨析题（补充题不计入主线通关进度，争议题不参与自动计分）。`,
      }));
      phaseCard.appendChild(el("div", { class: "actions" }, [
        el("a", { class: "btn primary small", href: examHash({ preset: "mock40" }), text: "⏱ 做 40 题 408 仿真模拟考" }),
        el("a", { class: "btn small bad-soft-btn", href: queueHash({ mode: "wrong", fresh: "1" }), text: "⚑ 全库错题清零" }),
        el("a", { class: "btn small obsidian-btn", href: "#/favorites?tab=notes", text: "📓 复习导出错题本" }),
        el("a", { class: "btn small ghost", href: "#/search?tier=supplement", text: `选读补充题（${sprint.supplementTotal}）` }),
        el("a", { class: "btn small ghost", href: "#/search?tier=disputed", text: `争议辨析（${sprint.disputedTotal}）` }),
      ]));
      container.appendChild(phaseCard);
      return;
    }

    const list = el("div", { class: "plan-chapters-list" });
    phaseRows.forEach((row) => {
      const isCurrentTarget = rec && rec.id === row.id;
      const item = el("article", {
        class: `plan-chapter-item${row.passed ? " is-passed" : ""}${isCurrentTarget ? " is-current" : ""}`,
      });

      const header = el("div", { class: "plan-ch-header" }, [
        el("div", { class: "plan-ch-title-group" }, [
          el("span", { class: `chapter-no-pill${row.passed ? " is-ok-pill" : ""}`, text: `Ch ${row.id}` }),
          el("a", { class: "plan-ch-name", href: `#/ch/${encodeURIComponent(row.id)}`, text: `${row.chapter.titleZh} · ${row.chapter.title}` }),
          ...(isCurrentTarget ? [el("span", { class: "badge core", text: sprint.recommendReason === "sweep" ? "✨ 补齐余题" : "🔥 当前主攻" })] : []),
          ...(row.passed ? [el("span", { class: "badge ok", text: "✓ 刷题已过关" })] : []),
          ...(row.isMarkedDone && !row.passed ? [el("span", { class: "badge", text: "笔记已学 · 待刷达标" })] : []),
        ]),
        el("div", { class: "badges" }, [
          el("span", { class: "badge", text: row.guide.daySlot }),
          el("span", { class: `badge${row.guide.weight >= 5 ? " bad" : ""}`, text: row.guide.weightLabel }),
        ]),
      ]);
      item.appendChild(header);

      item.appendChild(el("p", { class: "plan-ch-tip", text: row.guide.focusTip }));

      const okW = row.total ? (row.mastered / row.total) * 100 : 0;
      const badW = row.total ? (row.wrong / row.total) * 100 : 0;
      item.appendChild(el("div", { class: "plan-ch-prog" }, [
        el("div", { class: "dual-bar" }, [
          el("i", { class: "bar-ok", style: `width:${okW.toFixed(1)}%` }),
          el("i", { class: "bar-bad", style: `width:${badW.toFixed(1)}%` }),
        ]),
        el("span", {
          class: "plan-ch-stats",
          text: `核心 ${row.answered}/${row.total} 题（${row.coveragePct}%）· 已掌握 ${row.mastered} · 单选正确率 ${row.accuracy !== null ? `${row.accuracy}%` : "—"}${row.wrong ? ` · 错 ${row.wrong}` : ""}`,
        }),
      ]));

      const actRow = el("div", { class: "actions", style: "margin-top:10px" });
      actRow.appendChild(el("a", {
        class: "btn small obsidian-btn",
        href: notesHash(row.id),
        text: "① 读本章笔记",
      }));
      actRow.appendChild(el("a", {
        class: "btn small primary",
        href: queueHash({ mode: "beginner", ch: row.id, title: `第 ${row.id} 章 · 零基础核心顺序刷`, fresh: "1" }),
        text: row.remaining > 0 ? `② 零基础刷核心（剩 ${row.remaining}）` : "② 再刷核心题",
      }));
      if (row.quizCount > 0) {
        actRow.appendChild(el("a", {
          class: "btn small",
          href: examHash({ ch: row.id, count: row.quizCount }),
          text: `③ ${row.quizCount} 题过关验收`,
        }));
      }

      const uri = row.chapter.file ? noteLink(row.chapter.file, meta) : "";
      if (uri) {
        actRow.appendChild(el("a", { class: "btn small ghost", href: uri, text: "Obsidian 打开" }));
      }

      const confirmed = (meta.studyDefaults.confirmedCompletedChapters || []).map(String).includes(row.id);
      if (!confirmed) {
        const doneBtn = el("button", {
          type: "button",
          class: `btn small ${row.isMarkedDone ? "ok-soft-btn" : "ghost"}`,
          text: row.isMarkedDone ? "✓ 笔记已学" : "标记笔记已学",
        });
        doneBtn.addEventListener("click", () => {
          toggleChapterCompleted(meta, row.id);
          if (typeof onUpdate === "function") onUpdate();
          renderPlanPage(container, { meta, index, onUpdate, preserveScroll: true });
        });
        actRow.appendChild(doneBtn);
      }

      item.appendChild(actRow);
      list.appendChild(item);
    });
    phaseCard.appendChild(list);
    container.appendChild(phaseCard);
  });

  if (preserveScroll) {
    window.scrollTo(0, prevScrollY);
  }
}

function planKpi(value, label, tone) {
  return el("div", { class: `plan-kpi${tone ? ` is-${tone}` : ""}` }, [
    el("b", { text: value }),
    el("span", { text: label }),
  ]);
}
