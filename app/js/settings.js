/** 本机设置与令牌不随公开构建发布；GitHub 同步令牌默认持久存在本机，也可设为仅本次会话。 */
const KEY = "os-exercises:settings:v1";
const TOKEN = "os-exercises:github-token";
const DEFAULT_AI_BASE = "/api/ai";
const DEFAULT_LOCAL_AI_BASE = "http://127.0.0.1:8765/api/ai";
const DEFAULT_AI_MODEL = "auto/gpt-6-luna";
let current = {};
let token = "";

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
  try { localStorage.setItem(KEY, JSON.stringify(current)); return true; } catch { return false; }
}

export function setToken(value, sessionOnly = Boolean(current.syncTokenSessionOnly)) {
  token = writeSecret(TOKEN, value, sessionOnly);
}

export function getToken() { return token; }

function defaultAiBase() {
  if (typeof location !== "undefined" && (location.hostname === "127.0.0.1" || location.hostname === "localhost")) {
    return DEFAULT_AI_BASE;
  }
  return DEFAULT_LOCAL_AI_BASE;
}

export function getAiConfig() {
  return {
    baseUrl: String(current.aiBaseUrl || defaultAiBase()).trim(),
    model: String(current.aiModel || DEFAULT_AI_MODEL).trim(),
  };
}

export function noteLink(noteFile, meta) {
  const vault = current.notesVault || (meta.notes && meta.notes.vault) || "";
  const prefix = (current.notesPrefix || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!vault || !noteFile || noteFile.split(/[\\/]/).includes("..")) return "";
  return "obsidian://open?vault=" + encodeURIComponent(vault)
    + "&file=" + encodeURIComponent((prefix ? prefix + "/" : "") + noteFile);
}
