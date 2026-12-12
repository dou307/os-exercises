/** 本机只读接口。缓存进行中的请求，避免同时打开面板时重复读盘。 */
import { getNotesApiBase, setDetectedNotesConfig, getDetectedNotesConfig, noteLink } from "./settings.js";

let health, listing;
const files = new Map();
const sections = new Map();
class NoteReadError extends Error {}

async function read(path, timeout = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(getNotesApiBase() + path, { signal: controller.signal, cache: "no-store" });
    if (!response.ok) throw new NoteReadError(response.status === 404
      ? "未找到这篇笔记，请检查文件名。" : "本机笔记服务暂时无法读取笔记。");
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export function checkNotesHealth(force = false) {
  if (health && !force) return health;
  const offline = { available: false, vault: "", prefix: "", fileCount: 0 };
  const request = read("/health", 2500).then(data => {
    if (!data.ok) return offline;
    if (request === health) setDetectedNotesConfig(data);
    return {
      available: Boolean(data.available), vault: data.vault || "",
      prefix: data.prefix || "", fileCount: Number(data.fileCount) || 0,
    };
  }).catch(() => offline);
  health = request;
  return health;
}

export function listNotes(force = false) {
  if (listing && !force) return listing;
  const offline = { available: false, files: [] };
  listing = read("/list").then(data => {
    if (!data.available || !Array.isArray(data.files)) return offline;
    const { vault, prefix } = getDetectedNotesConfig();
    return { available: true, vault: data.vault ?? vault, prefix: data.prefix ?? prefix, files: data.files };
  }).catch(() => offline);
  return listing;
}

export function getNoteFile(fileName, { force = false } = {}) {
  if (!force && files.has(fileName)) return files.get(fileName);
  const request = read("/file?name=" + encodeURIComponent(fileName)).then(data => {
    if (typeof data.content !== "string") throw new NoteReadError("笔记内容格式异常，请重试。");
    if (force && request === files.get(fileName)) {
      listing = null;
      for (const key of sections.keys()) {
        if (key.startsWith(fileName + "|")) sections.delete(key);
      }
    }
    return data;
  }).catch(error => {
    if (request === files.get(fileName)) files.delete(fileName);
    if (error.name === "AbortError") throw new Error("读取笔记超时，请重试。");
    if (error instanceof NoteReadError) throw error;
    throw new Error("无法读取笔记，请确认本机笔记服务已启动。");
  });
  files.set(fileName, request);
  return request;
}

export function getNoteSection(fileName, { line, title } = {}) {
  const key = [fileName, line || "", title || ""].join("|");
  if (sections.has(key)) return sections.get(key);
  const params = new URLSearchParams({ name: fileName });
  if (line) params.set("line", line);
  if (title) params.set("title", title);
  const request = read("/section?" + params).then(data =>
    typeof data.markdown === "string" ? data : null
  ).catch(() => null).then(section => {
    if (!section && sections.get(key) === request) sections.delete(key);
    return section;
  });
  sections.set(key, request);
  return request;
}

export async function searchLocalNotes(query, limit = 25) {
  try {
    const data = await read("/search?" + new URLSearchParams({ q: query, limit }));
    return Array.isArray(data.results) ? data.results : [];
  } catch {
    return [];
  }
}

export function noteAssetUrl(relPath) {
  const parts = String(relPath).replace(/\\/g, "/").replace(/^\.\/|^\/+/, "").split("/");
  if (parts.includes("..")) return "";
  return getNotesApiBase() + "/asset/" + parts.map(encodeURIComponent).join("/");
}

export function obsidianDeepLink(fileName, meta, heading = "") {
  return noteLink(fileName, meta, heading);
}

let closeLightbox;
export function openImageLightbox(src, alt = "") {
  if (!src || !/^https?:$/.test(new URL(src, document.baseURI).protocol)) return;
  closeLightbox?.();
  const previous = document.activeElement;
  const box = document.createElement("div");
  box.className = "lightbox-backdrop";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "图片预览");
  box.innerHTML = `<button type="button" class="lightbox-close" aria-label="关闭预览">×</button>
    <img class="lightbox-img" alt="" title="点击切换原图大小">`;
  const img = box.querySelector("img");
  img.alt = alt;
  img.src = src;
  const controller = new AbortController();
  const { signal } = controller;
  const close = () => {
    if (signal.aborted) return;
    controller.abort();
    box.remove();
    closeLightbox = null;
    previous?.focus({ preventScroll: true });
  };
  closeLightbox = close;
  box.addEventListener("click", event => {
    if (event.target !== img) return close();
    const full = img.classList.toggle("is-original");
    img.style.maxWidth = img.style.maxHeight = full ? "none" : "";
    img.style.width = img.style.height = full ? "auto" : "";
    box.style.overflow = full ? "auto" : "";
    box.style.display = full ? "block" : "";
  }, { signal });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  }, { capture: true, signal });
  window.addEventListener("hashchange", close, { signal });
  document.body.append(box);
  box.querySelector("button").focus();
  return close;
}
