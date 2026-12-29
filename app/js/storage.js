/**
 * 学习记录存储。
 *
 * 只使用独立命名空间 `os-exercises:v1`，不读写原站的 `os408-*` 键。
 * 记录按稳定题目 ID 保存，包含实际选择、首次结果与最近结果。
 * localStorage 不可用时退回内存并显式告警，不让用户误以为已保存。
 */

import { getPrefs } from "./settings.js";

const KEY = "os-exercises:v1";
const SCHEMA_VERSION = 1;

let datasetVersion = "unknown";
let state = null;
let memoryOnly = false;
let failureReason = "";
let onFailure = null;
let questionPolicies = new Map();

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validId = (id) => /^(?:c\d+-s\d+-\d+-q\d+(?:-\d+)?|zju-[a-z0-9-]+)$/.test(id);
const validDate = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
const validFavorite = (value) => isObject(value) && typeof value.saved === "boolean" && validDate(value.updatedAt);
const validNoteItem = (item) => isObject(item)
  && typeof item.id === "string" && item.id.length > 0 && item.id.length <= 64
  && typeof item.text === "string" && item.text.trim().length > 0 && item.text.length <= 2000
  && validDate(item.createdAt);
const validSavedNotesEntry = (value) => isObject(value)
  && validDate(value.updatedAt)
  && Array.isArray(value.items) && value.items.length <= 50
  && value.items.every(validNoteItem);
const validDateKey = (key) => /^\d{4}-\d{2}-\d{2}$/.test(key);
const localDateKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

function normalizeRecord(record, entry) {
  if (!isObject(record) || typeof record.selected !== "string" || !/^[A-H]?$/.test(record.selected)) return null;
  if (![true, false, null].includes(record.correct) || !["auto", "self_assess", "excluded"].includes(record.scoring)) return null;
  if (!Number.isSafeInteger(record.attempts) || record.attempts < 1) return null;
  if (!validDate(record.firstAt) || !validDate(record.lastAt) || Date.parse(record.firstAt) > Date.parse(record.lastAt)) return null;
  if (record.firstCorrect !== undefined && ![true, false, null].includes(record.firstCorrect)) return null;
  if (record.selfAssessment !== undefined && !["got", "review"].includes(record.selfAssessment)) return null;
  if (record.scoring === "auto" && (!record.selected || typeof record.correct !== "boolean")) return null;
  if (record.scoring !== "auto" && record.correct !== null) return null;
  if (entry && record.scoring === "auto"
    && (entry.type !== "single_choice" || ((entry.scoring !== "auto" || entry.review === "disputed") && !entry.legacyAutoAllowed))) return null;
  return {
    selected: record.selected, correct: record.correct, scoring: record.scoring,
    firstCorrect: record.firstCorrect === undefined ? record.correct : record.firstCorrect, attempts: record.attempts,
    firstAt: record.firstAt, lastAt: record.lastAt,
    ...(record.selfAssessment ? { selfAssessment: record.selfAssessment } : {}),
  };
}

function blank() {
  return {
    schemaVersion: SCHEMA_VERSION,
    datasetVersion,
    answers: {},
    drafts: {},
    favorites: {},
    savedNotes: {},
    dailyActivity: {},
    draftChanges: {},
    chapterChanges: {},
    ui: { completedChapters: [], pending: {}, retrying: {} },
  };
}

function detectStorage() {
  try {
    const probe = "__os_exercises_probe__";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    return true;
  } catch (error) {
    failureReason = error && error.name === "SecurityError"
      ? "浏览器禁止了本站点的本地存储（可能是隐私模式或站点设置）。"
      : "浏览器本地存储不可用，可能是空间已满或处于隐私模式。";
    return false;
  }
}

export function init(version, failureCallback, entries = []) {
  datasetVersion = version || "unknown";
  questionPolicies = new Map(entries.map((entry) => [entry.id, entry]));
  onFailure = failureCallback || null;
  memoryOnly = false;
  failureReason = "";
  if (!detectStorage()) {
    memoryOnly = true;
    state = blank();
    if (onFailure) onFailure(failureReason);
    return;
  }
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : blank();
    if (!isObject(parsed) || parsed.schemaVersion !== SCHEMA_VERSION || !isObject(parsed.answers)
      || !isObject(parsed.drafts || {})
      || (parsed.favorites !== undefined && !isObject(parsed.favorites))
      || (parsed.savedNotes !== undefined && !isObject(parsed.savedNotes))
      || (parsed.dailyActivity !== undefined && !isObject(parsed.dailyActivity))) throw new Error("记录结构或版本不受支持");
    const answers = {};
    for (const [id, record] of Object.entries(parsed.answers)) {
      const normalized = validId(id) && normalizeRecord(record);
      if (!normalized) throw new Error("作答字段无效");
      answers[id] = normalized;
    }
    const favorites = {};
    for (const [id, value] of Object.entries(parsed.favorites || {})) {
      if (!validId(id) || !validFavorite(value)) throw new Error("收藏字段无效");
      favorites[id] = { saved: value.saved, updatedAt: new Date(value.updatedAt).toISOString() };
    }
    const savedNotes = {};
    for (const [id, value] of Object.entries(parsed.savedNotes || {})) {
      if (!validId(id) || !validSavedNotesEntry(value)) throw new Error("知识点收藏字段无效");
      savedNotes[id] = {
        updatedAt: new Date(value.updatedAt).toISOString(),
        items: value.items.map((item) => ({ id: item.id, text: item.text, createdAt: item.createdAt })),
      };
    }
    const dailyActivity = {};
    for (const [day, count] of Object.entries(parsed.dailyActivity || {})) {
      if (!validDateKey(day) || !Number.isSafeInteger(count) || count < 0) throw new Error("每日作答统计无效");
      dailyActivity[day] = count;
    }
    for (const name of ['draftChanges','chapterChanges']) {
      if (parsed[name] !== undefined && !isObject(parsed[name])) throw new Error("同步字段无效");
      for (const [id, value] of Object.entries(parsed[name] || {})) {
        if (!isObject(value) || !validDate(value.updatedAt)
          || (name === 'chapterChanges' && (typeof value.completed !== 'boolean' || !/^(?:[1-9]|1[0-5]|2\.1)$/.test(id)))
          || (name === 'draftChanges' && !validId(id))) throw new Error("同步时间或状态无效");
      }
    }
    state = { ...blank(), answers, drafts: Object.fromEntries(Object.entries(parsed.drafts || {})
      .filter(([id, text]) => validId(id) && typeof text === "string")), favorites, savedNotes, dailyActivity, ui: normalizeUI(parsed.ui || {}) };
    state.datasetVersion = datasetVersion;
    state.draftChanges = parsed.draftChanges || {};
    state.chapterChanges = parsed.chapterChanges || {};
    // 只在首次升级旧记录时补入当前错题；显式取消收藏的标记不会在刷新时被覆盖。
    if (parsed.favorites === undefined) {
      Object.keys(answers).forEach((id) => {
        if (questionPolicies.has(id) && getAnswer(id).correct === false) {
          state.favorites[id] = { saved: true, updatedAt: answers[id].lastAt };
        }
      });
      if (raw) persist();
    }
  } catch (error) {
    memoryOnly = true;
    state = blank();
    failureReason = "读取本地记录失败或版本不受支持；原记录未覆盖，当前临时使用内存记录。";
    if (onFailure) onFailure(failureReason);
  }
}

function persist() {
  window.dispatchEvent(new Event("os-exercises:changed"));
  if (memoryOnly) return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(state));
  } catch (error) {
    memoryOnly = true;
    failureReason = "保存学习记录失败（存储空间可能已满），当前进度只保留在本页内存中。";
    if (onFailure) onFailure(failureReason);
  }
}

export function isPersistent() {
  return !memoryOnly;
}

export function storageFailure() {
  return failureReason;
}

export function getAnswer(id) {
  const record = state.answers[id];
  if (!record) return null;
  const policy = questionPolicies.get(id);
  if (record.scoring === "auto" && policy && (policy.scoring !== "auto" || policy.review === "disputed")) {
    // 原作答不覆盖、不删除；所有当前统计读取投影，导出仍保留真实旧选项、结果和次数。
    return { ...record, correct: null, scoring: "excluded", scoringRetired: true };
  }
  return record;
}

/**
 * 记录一次作答。
 * @param {string} id 题目 ID
 * @param {string} selected 实际选择的选项键；综合题传空字符串
 * @param {boolean|null} correct 判定结果；不判分时传 null
 * @param {string} scoring auto | self_assess | excluded
 */
export function recordAnswer(id, selected, correct, scoring) {
  const prev = state.answers[id];
  const now = new Date().toISOString();
  const attempts = (prev && prev.attempts ? prev.attempts : 0) + 1;
  state.answers[id] = {
    selected,
    correct,
    scoring,
    firstCorrect: prev ? prev.firstCorrect : correct,
    attempts,
    firstAt: prev ? prev.firstAt : now,
    lastAt: now,
  };
  delete state.ui.retrying[id];
  if (state.ui.pending) delete state.ui.pending[id];
  const policy = questionPolicies.get(id);
  const autoStarred = correct === false
    && scoring === "auto"
    && policy?.scoring === "auto"
    && policy.review !== "disputed"
    && autoFavorite(id);
  const day = localDateKey(new Date());
  state.dailyActivity[day] = (state.dailyActivity[day] || 0) + 1;
  persist();
  return { ...state.answers[id], autoStarred };
}

export function recordSelfAssessment(id, value) {
  const prev = state.answers[id];
  if (!prev || isRetrying(id)) recordAnswer(id, "", null, "self_assess");
  const now = new Date().toISOString();
  Object.assign(state.answers[id], { selfAssessment: value, lastAt: now });
  const autoStarred = value === "review" && autoFavorite(id);
  persist();
  return { ...state.answers[id], autoStarred };
}

/**
 * 只清掉某一题的“自评”结果，不删整条记录里的作答事实。
 * 判断题/综合题再次点“提交答案”时用它重置旧的自评，避免旧结论被静默保留。
 */
export function clearSelfAssessment(id) {
  const prev = state.answers[id];
  if (!prev || !prev.selfAssessment) return;
  delete prev.selfAssessment;
  persist();
}

export function resetQuestion(id) {
  // 重做只开启新一轮；首次结果、次数、自答草稿保留，提交后更新最近结果。
  if (state.answers[id]) state.ui.retrying[id] = true;
  if (state.ui.pending) delete state.ui.pending[id];
  persist();
}

export function isRetrying(id) { return state.ui.retrying[id] === true; }

export function getDraft(id) {
  return state.drafts[id] || "";
}

export function saveDraft(id, text) {
  if (text) state.drafts[id] = text;
  else delete state.drafts[id];
  state.draftChanges[id] = { updatedAt: nextTimestamp(state.draftChanges[id]) };
  persist();
}

/** 未提交前的临时选择，用于刷新后恢复“实际选项”。 */
export function getPending(id) {
  return (state.ui.pending && state.ui.pending[id]) || "";
}

export function setPending(id, key) {
  state.ui.pending = Object.assign({}, state.ui.pending, { [id]: key });
  persist();
}

export function clearPending(id) {
  if (state.ui.pending && state.ui.pending[id]) {
    delete state.ui.pending[id];
    persist();
  }
}

export function getUI() {
  return Object.assign({}, state.ui);
}

/**
 * `ui` 里既有标量也有数组（completedChapters）。历史版本用 Object.assign 合并，
 * 数组会被展开成 {"0":"3"} 这样的对象，导致“标记已学”实际上从未生效；
 * 读取时把这种形状还原成数组，旧记录不用手动清理也能正确识别。
 */
function normalizeUI(ui) {
  const merged = isObject(ui) ? Object.assign({}, ui) : {};
  if (merged.completedChapters && typeof merged.completedChapters === "object" && !Array.isArray(merged.completedChapters)) {
    merged.completedChapters = Object.values(merged.completedChapters);
  }
  if (!Array.isArray(merged.completedChapters)) merged.completedChapters = [];
  merged.completedChapters = merged.completedChapters.map(String);
  merged.pending = isObject(merged.pending) ? merged.pending : {};
  merged.retrying = isObject(merged.retrying) ? merged.retrying : {};
  return merged;
}

export function setUI(patch) {
  if (patch.completedChapters) {
    const previous = new Set(state.ui.completedChapters);
    const next = new Set(patch.completedChapters);
    new Set([...previous,...next]).forEach(id => {
      if (previous.has(id) !== next.has(id)) state.chapterChanges[id] = {
        completed: next.has(id), updatedAt: nextTimestamp(state.chapterChanges[id]),
      };
    });
  }
  state.ui = normalizeUI(Object.assign({}, state.ui, patch));
  persist();
}

export function stats() {
  const values = Object.keys(state.answers).map(getAnswer);
  return {
    answered: values.length,
    correct: values.filter((a) => a.correct === true).length,
    wrong: values.filter((a) => a.correct === false).length,
    selfAssessed: values.filter((a) => a.selfAssessment).length,
  };
}

export function wrongIds() {
  return Object.keys(state.answers).filter((id) => getAnswer(id).correct === false);
}

/** 错题回顾用的记录：答错，或综合题自评“还需复习”。按最近一次时间倒序。 */
export function reviewEntries() {
  return Object.entries(state.answers)
    .map(([id]) => [id, getAnswer(id)])
    .filter(([, record]) => record.correct === false || record.selfAssessment === "review")
    .map(([id, record]) => ({ id, record: Object.assign({}, record) }))
    .sort((a, b) => String(b.record.lastAt || "").localeCompare(String(a.record.lastAt || "")));
}

/** 某一章的作答统计，题单顶部用它显示“本章进度”。 */
export function chapterStats(ids) {
  let answered = 0;
  let correct = 0;
  ids.forEach((id) => {
    const record = getAnswer(id);
    if (!record) return;
    answered += 1;
    if (record.correct === true) correct += 1;
  });
  return { answered, correct, total: ids.length };
}

export function answeredIds() {
  return Object.keys(state.answers);
}

export function isFavorite(id) {
  return state.favorites[id]?.saved === true;
}

export function favoriteIds() {
  return Object.keys(state.favorites).filter(isFavorite)
    .sort((a, b) => Date.parse(state.favorites[b].updatedAt) - Date.parse(state.favorites[a].updatedAt));
}

function updateFavorite(id, saved) {
  state.favorites[id] = { saved, updatedAt: nextTimestamp(state.favorites[id]) };
}

function autoFavorite(id) {
  if (!getPrefs().autoStarWrong) return false;
  const previous = state.favorites[id];
  if (previous?.saved === false || previous?.saved === true) return false;
  updateFavorite(id, true);
  return true;
}

function nextTimestamp(previous) {
  const time = Math.max(Date.now(), previous ? Date.parse(previous.updatedAt) + 1 : 0);
  return new Date(time).toISOString();
}

export function setFavorite(id, saved) {
  if (!validId(id) || !questionPolicies.has(id) || typeof saved !== "boolean") return false;
  updateFavorite(id, saved);
  persist();
  return true;
}

export function getQuestionNotes(id) {
  const entry = state.savedNotes[id];
  return entry && Array.isArray(entry.items) ? entry.items.map((item) => ({ ...item })) : [];
}

export function addQuestionNote(id, text) {
  if (!validId(id) || !questionPolicies.has(id)) return { ok: false, reason: "invalid" };
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 2000);
  if (!clean) return { ok: false, reason: "empty" };
  const prev = state.savedNotes[id];
  const existing = prev && Array.isArray(prev.items) ? prev.items : [];
  if (existing.some((item) => item.text === clean)) {
    updateFavorite(id, true);
    persist();
    return { ok: true, duplicate: true };
  }
  if (existing.length >= 50) return { ok: false, reason: "limit" };
  const now = new Date().toISOString();
  const item = {
    id: "n-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
    text: clean,
    createdAt: now,
  };
  state.savedNotes[id] = {
    items: existing.concat([item]),
    updatedAt: nextTimestamp(prev),
  };
  updateFavorite(id, true);
  persist();
  return { ok: true, item: { ...item } };
}

export function removeQuestionNote(id, noteId) {
  const prev = state.savedNotes[id];
  if (!prev || !Array.isArray(prev.items)) return false;
  const nextItems = prev.items.filter((item) => item.id !== noteId);
  if (nextItems.length === prev.items.length) return false;
  state.savedNotes[id] = {
    items: nextItems,
    updatedAt: nextTimestamp(prev),
  };
  persist();
  return true;
}

export function getDailyActivity() {
  return { ...state.dailyActivity };
}

/** 导出学习记录（跨浏览器备份用），含版本与时间，不含页面 UI 状态。 */
export function exportData() {
  return {
    schemaVersion: SCHEMA_VERSION,
    datasetVersion,
    exportedAt: new Date().toISOString(),
    answers: state.answers,
    drafts: state.drafts,
    favorites: state.favorites,
    savedNotes: state.savedNotes,
    dailyActivity: state.dailyActivity,
    draftChanges: state.draftChanges,
    chapterChanges: state.chapterChanges,
    completedChapters: state.ui.completedChapters,
  };
}

/**
 * 导入学习记录：先校验格式与版本，再按题目 ID 合并。
 * 同一题保留 lastAt 较新的一份，未知 ID 跳过并计数，不直接清空现有记录。
 */
export function importData(text, knownIds) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, message: "不是合法的 JSON 文件。" };
  }
  if (!isObject(data)) return { ok: false, message: "文件内容不是对象。" };
  if (data.schemaVersion !== SCHEMA_VERSION) {
    return { ok: false, message: `记录格式版本 ${data.schemaVersion ?? "缺失"} 与当前版本 ${SCHEMA_VERSION} 不一致。` };
  }
  if (!isObject(data.answers) || (data.drafts !== undefined && !isObject(data.drafts))) {
    return { ok: false, message: "文件里没有 answers 记录。" };
  }
  if (data.completedChapters !== undefined && (!Array.isArray(data.completedChapters)
    || data.completedChapters.some((id) => typeof id !== "string" || !/^(?:[1-9]|1[0-5]|2\.1)$/.test(id)))) {
    return { ok: false, message: "已学章节标记格式无效；未导入任何记录。" };
  }
  if (data.favorites !== undefined && !isObject(data.favorites)) {
    return { ok: false, message: "收藏记录格式无效；未导入任何记录。" };
  }
  if (data.savedNotes !== undefined && !isObject(data.savedNotes)) {
    return { ok: false, message: "知识点收藏格式无效；未导入任何记录。" };
  }
  if (data.dailyActivity !== undefined && !isObject(data.dailyActivity)) {
    return { ok: false, message: "每日作答统计格式无效；未导入任何记录。" };
  }
  for (const name of ["draftChanges", "chapterChanges"]) {
    if (data[name] !== undefined && !isObject(data[name])) return { ok:false, message:"同步状态字段无效；未导入任何记录。" };
    for (const [id,value] of Object.entries(data[name] || {})) {
      if (name === "draftChanges" && !knownIds.has(id)) continue;
      if (!isObject(value) || !validDate(value.updatedAt)
        || (name === "chapterChanges" && (typeof value.completed !== "boolean" || !/^(?:[1-9]|1[0-5]|2\.1)$/.test(id)))) {
        return { ok:false, message:"同步状态时间或标记无效；未导入任何记录。" };
      }
    }
  }

  // 先完整验证，再变更内存或 localStorage，不能导入半份后才报错。
  const normalized = {};
  for (const [id, record] of Object.entries(data.answers)) {
    if (!knownIds.has(id)) continue;
    const clean = normalizeRecord(record, knownIds instanceof Map ? knownIds.get(id) : null);
    if (!clean) return { ok: false, message: `题目 ${id} 的作答字段、时间或计分方式无效；未导入任何记录。` };
    normalized[id] = clean;
  }
  for (const [id, draft] of Object.entries(data.drafts || {})) {
    if (knownIds.has(id) && typeof draft !== "string") return { ok: false, message: `题目 ${id} 的自答草稿不是文本；未导入任何记录。` };
  }
  const favoriteUpdates = {};
  for (const [id, value] of Object.entries(data.favorites || {})) {
    if (!knownIds.has(id)) continue;
    if (!validFavorite(value)) return { ok: false, message: "收藏字段或时间无效；未导入任何记录。" };
    favoriteUpdates[id] = { saved: value.saved, updatedAt: new Date(value.updatedAt).toISOString() };
  }
  const savedNotesUpdates = {};
  for (const [id, value] of Object.entries(data.savedNotes || {})) {
    if (!knownIds.has(id)) continue;
    if (!validSavedNotesEntry(value)) return { ok: false, message: "知识点收藏字段或时间无效；未导入任何记录。" };
    savedNotesUpdates[id] = {
      updatedAt: new Date(value.updatedAt).toISOString(),
      items: value.items.map((item) => ({ id: item.id, text: item.text, createdAt: item.createdAt })),
    };
  }
  const activityUpdates = {};
  for (const [day, count] of Object.entries(data.dailyActivity || {})) {
    if (!validDateKey(day) || !Number.isSafeInteger(count) || count < 0) {
      return { ok: false, message: "每日作答统计无效；未导入任何记录。" };
    }
    activityUpdates[day] = count;
  }
  if (data.favorites === undefined) {
    // 兼容旧备份，只补没有收藏决策的当前错题；不撤销用户已经明确取消的收藏。
    Object.entries(normalized).forEach(([id, record]) => {
      const policy = questionPolicies.get(id);
      const previous = state.answers[id];
      if (record.correct === false && policy?.scoring === "auto" && policy.review !== "disputed"
        && !Object.hasOwn(state.favorites, id)
        && (!previous || Date.parse(record.lastAt) > Date.parse(previous.lastAt))) {
        favoriteUpdates[id] = { saved: true, updatedAt: record.lastAt };
      }
    });
  }

  let added = 0;
  let replaced = 0;
  let skippedUnknown = 0;
  let skippedOlder = 0;

  Object.entries(data.answers).forEach(([id, record]) => {
    if (!knownIds.has(id)) {
      skippedUnknown += 1;
      return;
    }
    const prev = state.answers[id];
    if (!prev) {
      state.answers[id] = normalized[id];
      added += 1;
      return;
    }
    const prevTime = prev.lastAt ? Date.parse(prev.lastAt) : 0;
    const nextTime = record.lastAt ? Date.parse(record.lastAt) : 0;
    if (nextTime > prevTime) {
      const next = normalized[id];
      if (Date.parse(prev.firstAt) < Date.parse(next.firstAt)) {
        next.firstAt = prev.firstAt;
        next.firstCorrect = prev.firstCorrect;
      }
      next.attempts = Math.max(next.attempts, prev.attempts);
      state.answers[id] = next;
      delete state.ui.retrying[id];
      delete state.ui.pending[id];
      replaced += 1;
    } else {
      skippedOlder += 1;
    }
  });

  let draftsAdded = 0;
  Object.entries(data.drafts || {}).forEach(([id, text]) => {
    if (!knownIds.has(id) || typeof text !== "string" || !text) return;
    if (!state.drafts[id] && !state.draftChanges[id] && !data.draftChanges?.[id]) {
      state.drafts[id] = text;
      draftsAdded += 1;
    }
  });
  state.ui.completedChapters = [...new Set([...state.ui.completedChapters, ...(data.completedChapters || [])])];
  Object.entries(data.draftChanges || {}).forEach(([id,value]) => {
    if (!knownIds.has(id)) return;
    const previous=state.draftChanges[id];
    if (!previous || Date.parse(value.updatedAt)>Date.parse(previous.updatedAt)) {
      state.draftChanges[id]={ updatedAt:value.updatedAt };
      if (data.drafts?.[id]) state.drafts[id]=data.drafts[id]; else delete state.drafts[id];
    }
  });
  Object.entries(data.chapterChanges || {}).forEach(([id,value]) => {
    const previous=state.chapterChanges[id];
    if (!previous || Date.parse(value.updatedAt)>Date.parse(previous.updatedAt)) state.chapterChanges[id]={...value};
  });
  // 在旧备份的并集合并之后重新应用独立修改时间，取消已学不会被旧备份恢复。
  Object.entries(state.chapterChanges).forEach(([id,value]) => {
    const set=new Set(state.ui.completedChapters);
    if (value.completed) set.add(id); else set.delete(id);
    state.ui.completedChapters=[...set];
  });
  let favoritesUpdated = 0;
  Object.entries(favoriteUpdates).forEach(([id, value]) => {
    const previous = state.favorites[id];
    if (!previous || Date.parse(value.updatedAt) > Date.parse(previous.updatedAt)) {
      state.favorites[id] = value;
      favoritesUpdated += 1;
    }
  });
  let notesUpdated = 0;
  Object.entries(savedNotesUpdates).forEach(([id, value]) => {
    const previous = state.savedNotes[id];
    if (!previous || Date.parse(value.updatedAt) > Date.parse(previous.updatedAt)) {
      state.savedNotes[id] = value;
      notesUpdated += 1;
    }
  });
  Object.entries(activityUpdates).forEach(([day, count]) => {
    state.dailyActivity[day] = Math.max(state.dailyActivity[day] || 0, count);
  });

  persist();
  return {
    ok: true,
    added,
    replaced,
    skippedUnknown,
    skippedOlder,
    draftsAdded,
    favoritesUpdated,
    notesUpdated,
    datasetVersion: data.datasetVersion || "unknown",
    persistent: !memoryOnly,
  };
}
