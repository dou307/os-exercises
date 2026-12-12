/** 本机设置与令牌不随公开构建发布；GitHub 同步令牌默认持久存在本机，也可设为仅本次会话。 */
const KEY = "os-exercises:settings:v1";
const TOKEN = "os-exercises:github-token";
const DEFAULT_AI_BASE = "/api/ai";
const DEFAULT_LOCAL_AI_BASE = "http://127.0.0.1:8765/api/ai";
const DEFAULT_NOTES_BASE = "/api/notes";
const DEFAULT_LOCAL_NOTES_BASE = "http://127.0.0.1:8765/api/notes";
const DEFAULT_AI_MODEL = "auto/gpt-6-luna";

let current = {};
let token = "";
let detectedNotes = { available: false, vault: "", prefix: "", fileCount: 0 };

function readSecret(key) {
  try {
    const persistent = localStorage.getItem(key);
    if (persistent) return persistent;
  } catch {}
  try {
    return sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeSecret(key, value, sessionOnly) {
  const clean = String(value || "").trim();
  try { localStorage.removeItem(key); } catch {}
  try { sessionStorage.removeItem(key); } catch {}
  if (!clean) return "";
  try {
    (sessionOnly ? sessionStorage : localStorage).setItem(key, clean);
  } catch { /* 隐私模式仍允许当前页内存使用 */ }
  return clean;
}

export function loadSettings() {
  try { current = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { current = {}; }
  if (!current || typeof current !== "object" || Array.isArray(current)) current = {};
  token = readSecret(TOKEN);
  return { ...current };
}

export function getSettings() { return { ...current }; }

export function saveSettings(patch) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
    window.dispatchEvent(new Event("os-exercises:settings-changed"));
    return true;
  } catch {
    return false;
  }
}

export function getPrefs() {
  const goal = Number.parseInt(current.dailyGoal, 10);
  return {
    instantSubmit: Boolean(current.instantSubmit),
    autoNext: Boolean(current.autoNext),
    dailyGoal: Number.isFinite(goal) && goal >= 1 && goal <= 300 ? goal : 20,
    aiUseNotes: current.aiUseNotes !== false,
    focusMode: Boolean(current.focusMode),
    sidebarCollapsed: Boolean(current.sidebarCollapsed),
    notesFontSize: ["sm", "md", "lg"].includes(current.notesFontSize) ? current.notesFontSize : "md",
  };
}

export function setToken(value, sessionOnly = Boolean(current.syncTokenSessionOnly)) {
  token = writeSecret(TOKEN, value, sessionOnly);
}

export function getToken() { return token; }

function isLocalHost() {
  return typeof location !== "undefined"
    && (location.hostname === "127.0.0.1" || location.hostname === "localhost");
}

function defaultAiBase() {
  return isLocalHost() ? DEFAULT_AI_BASE : DEFAULT_LOCAL_AI_BASE;
}

export function getNotesApiBase() {
  return isLocalHost() ? DEFAULT_NOTES_BASE : DEFAULT_LOCAL_NOTES_BASE;
}

export function getAiConfig() {
  return {
    baseUrl: String(current.aiBaseUrl || defaultAiBase()).trim(),
    model: String(current.aiModel || DEFAULT_AI_MODEL).trim(),
  };
}

export function setDetectedNotesConfig(info) {
  if (!info || typeof info !== "object") return;
  detectedNotes = {
    available: Boolean(info.available),
    vault: String(info.vault || "").trim(),
    prefix: String(info.prefix || "").trim(),
    fileCount: Number(info.fileCount) || 0,
  };
}

export function getDetectedNotesConfig() {
  return { ...detectedNotes };
}

export function noteLink(noteFile, meta, heading = "") {
  const vault = (current.notesVault || "").trim()
    || detectedNotes.vault
    || (meta && meta.notes && meta.notes.vault)
    || "";
  const rawPrefix = (current.notesPrefix || "").trim() || detectedNotes.prefix || "";
  const prefix = rawPrefix.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!vault || !noteFile || noteFile.split(/[\\/]/).includes("..")) return "";
  const baseFile = (prefix ? `${prefix}/` : "") + noteFile;
  const target = baseFile;
  return "obsidian://open?vault=" + encodeURIComponent(vault)
    + "&file=" + encodeURIComponent(target);
}
