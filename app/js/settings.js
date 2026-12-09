/** 本机设置与密钥不随公开构建发布；令牌与 AI Key 默认持久存在本机，也可设为仅本次会话。 */
const KEY = "os-exercises:settings:v1";
const TOKEN = "os-exercises:github-token";
const AI_KEY = "os-exercises:ai-key";
let current = {};
let token = "";
let aiKey = "";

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
  aiKey = readSecret(AI_KEY);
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

export function setAiKey(value, sessionOnly = Boolean(current.aiKeySessionOnly)) {
  aiKey = writeSecret(AI_KEY, value, sessionOnly);
}

export function getAiKey() { return aiKey; }

export function getAiConfig() {
  return {
    baseUrl: String(current.aiBaseUrl || "").trim(),
    model: String(current.aiModel || "").trim(),
    apiKey: aiKey,
    sessionOnly: Boolean(current.aiKeySessionOnly),
  };
}

export function noteLink(noteFile, meta) {
  const vault = current.notesVault || (meta.notes && meta.notes.vault) || "";
  const prefix = (current.notesPrefix || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!vault || !noteFile || noteFile.split(/[\\/]/).includes("..")) return "";
  return "obsidian://open?vault=" + encodeURIComponent(vault)
    + "&file=" + encodeURIComponent((prefix ? prefix + "/" : "") + noteFile);
}
