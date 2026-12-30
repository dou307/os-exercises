(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SprintFloatingTimer = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const STORAGE_KEY = "final-sprint-timer-v1";
  const UI_KEY_PREFIX = "final-sprint-timer-ui-v1";
  const COMPANION_KEY = "final-sprint-companion-url";
  const CHANNEL_NAME = "final-sprint-timer-v1";
  const MAX_SECONDS = 28800;
  const MAX_MINUTES = 480;
  const SOURCES = new Set(["hub", "cn", "os", "py", "toc", "subsite"]);
  const MODES = new Set(["task", "preset", "custom", "break"]);
  const TIMER_FIELDS = [
    "version", "updatedAt", "revision", "source", "mode", "preset", "totalSeconds",
    "seconds", "running", "taskId", "taskTitle", "taskMinutes", "subject",
    "subjectShort", "subjectColor", "logDate", "accumulatedSeconds",
    "committedMinutes", "segmentStartMs", "endAtMs", "soundEnabled",
  ];

  const finite = (value, fallback = 0, min = -Infinity, max = Infinity) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  };
  const integer = (value, fallback = 0, min = -Infinity, max = Infinity) => (
    Math.round(finite(value, fallback, min, max))
  );
  const text = (value, fallback = "", max = 240) => (
    String(value == null ? fallback : value).trim().slice(0, max)
  );
  const clone = (value) => JSON.parse(JSON.stringify(value));

  function shanghaiToday(now = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(now);
      const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
      if (values.year && values.month && values.day) return `${values.year}-${values.month}-${values.day}`;
    } catch {}
    return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  }

  function formatClock(seconds) {
    const value = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const secs = value % 60;
    if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function clampPosition(position, viewport, size, margin = 8) {
    const width = Math.max(0, finite(viewport?.width, 0));
    const height = Math.max(0, finite(viewport?.height, 0));
    const panelWidth = Math.max(0, finite(size?.width, 0));
    const panelHeight = Math.max(0, finite(size?.height, 0));
    return {
      x: Math.min(Math.max(finite(position?.x, width - panelWidth - 18), margin), Math.max(margin, width - panelWidth - margin)),
      y: Math.min(Math.max(finite(position?.y, height - panelHeight - 18), margin), Math.max(margin, height - panelHeight - margin)),
    };
  }

  function cleanTask(item) {
    if (!item || typeof item !== "object") return null;
    const result = {
      id: text(item.id, "", 180),
      time: text(item.time, "", 80),
      title: text(item.title, "", 240),
      subject: text(item.subject, "", 80),
      subjectShort: text(item.subjectShort, "", 80),
      subjectColor: text(item.subjectColor, "", 32),
      minutes: integer(item.minutes, 25, 1, MAX_MINUTES),
      completed: Boolean(item.completed),
    };
    return result.id ? result : null;
  }

  function cleanEvent(item, completion = false) {
    if (!item || typeof item !== "object") return null;
    const result = {
      id: text(item.id, "", 220),
      at: integer(item.at, 0, 0, 4102444800000),
    };
    if (completion) {
      result.taskId = text(item.taskId, "", 180);
      result.completed = Boolean(item.completed);
    } else {
      result.subject = text(item.subject, "", 80);
      result.date = text(item.date, "", 32);
      result.minutes = integer(item.minutes, 0, 0, MAX_MINUTES);
      result.taskId = text(item.taskId, "", 180);
    }
    return result.id ? result : null;
  }

  function normalizeSnapshot(raw, defaults = {}) {
    const value = raw && typeof raw === "object" ? raw : {};
    const source = SOURCES.has(value.source) ? value.source : (SOURCES.has(defaults.source) ? defaults.source : "subsite");
    const mode = MODES.has(value.mode) ? value.mode : "preset";
    const totalSeconds = integer(value.totalSeconds, 25 * 60, 60, MAX_SECONDS);
    const seconds = integer(value.seconds, totalSeconds, 0, MAX_SECONDS);
    const tasks = Array.isArray(value.dayTasks)
      ? value.dayTasks.slice(0, 40).map(cleanTask).filter(Boolean)
      : (Array.isArray(defaults.dayTasks) ? defaults.dayTasks.slice(0, 40).map(cleanTask).filter(Boolean) : []);
    const focusEvents = Array.isArray(value.focusEvents)
      ? value.focusEvents.slice(0, 64).map((item) => cleanEvent(item)).filter(Boolean)
      : [];
    const taskCompletions = Array.isArray(value.taskCompletions)
      ? value.taskCompletions.slice(0, 64).map((item) => cleanEvent(item, true)).filter(Boolean)
      : [];
    return {
      version: 2,
      updatedAt: integer(value.updatedAt, integer(defaults.updatedAt, 0), 0, 4102444800000),
      revision: integer(value.revision, integer(defaults.revision, 0), 0, 2147483647),
      source,
      mode,
      preset: integer(value.preset, 25, 1, MAX_MINUTES),
      totalSeconds,
      seconds,
      running: Boolean(value.running),
      taskId: text(value.taskId, "", 180),
      taskTitle: text(value.taskTitle, "", 240),
      taskMinutes: integer(value.taskMinutes, 25, 1, MAX_MINUTES),
      subject: text(value.subject, "", 80),
      subjectShort: text(value.subjectShort, "", 80),
      subjectColor: text(value.subjectColor, "", 32),
      logDate: text(value.logDate, "", 32),
      accumulatedSeconds: integer(value.accumulatedSeconds, 0, 0, MAX_SECONDS),
      committedMinutes: integer(value.committedMinutes, 0, 0, MAX_MINUTES),
      segmentStartMs: integer(value.segmentStartMs, 0, 0, 4102444800000),
      endAtMs: integer(value.endAtMs, 0, 0, 4102444800000),
      soundEnabled: value.soundEnabled !== false,
      customOpen: Boolean(value.customOpen),
      todayFocusMinutes: integer(value.todayFocusMinutes, integer(defaults.todayFocusMinutes, 0), 0, 28800),
      dayTasks: tasks,
      focusEvents,
      taskCompletions,
    };
  }

  function isNewer(left, right) {
    const leftTime = integer(left?.updatedAt, 0);
    const rightTime = integer(right?.updatedAt, 0);
    return leftTime > rightTime || (leftTime === rightTime && integer(left?.revision, 0) >= integer(right?.revision, 0));
  }

  function mergeById(left, right, limit = 64) {
    const byId = new Map();
    [...(left || []), ...(right || [])].forEach((item) => {
      if (!item?.id) return;
      const current = byId.get(item.id);
      if (!current || integer(item.at, 0) >= integer(current.at, 0)) byId.set(item.id, item);
    });
    return [...byId.values()]
      .sort((a, b) => integer(b.at, 0) - integer(a.at, 0) || String(b.id).localeCompare(String(a.id)))
      .slice(0, limit);
  }

  function mergeSnapshots(local, remote) {
    const left = normalizeSnapshot(local);
    const right = normalizeSnapshot(remote);
    const newer = isNewer(right, left) ? right : left;
    const merged = { ...left };
    TIMER_FIELDS.forEach((field) => {
      if (Object.prototype.hasOwnProperty.call(newer, field)) merged[field] = newer[field];
    });
    merged.version = 2;
    const remoteHasTasks = Array.isArray(remote?.dayTasks);
    if (right.source === "hub" || !Array.isArray(local?.dayTasks)) {
      if (remoteHasTasks) merged.dayTasks = right.dayTasks;
    } else {
      merged.dayTasks = left.dayTasks;
    }
    merged.focusEvents = mergeById(left.focusEvents, right.focusEvents);
    merged.taskCompletions = mergeById(left.taskCompletions, right.taskCompletions);
    const leftFocusIds = new Set(left.focusEvents.map((item) => item.id));
    const hasNewFocusEvent = right.focusEvents.some((item) => !leftFocusIds.has(item.id));
    if (right.source !== "hub" && hasNewFocusEvent) {
      merged.todayFocusMinutes = Math.max(left.todayFocusMinutes, right.todayFocusMinutes);
    } else {
      merged.todayFocusMinutes = newer.todayFocusMinutes;
    }
    return normalizeSnapshot(merged);
  }

  function completionEventId(snapshot, endAtMs = snapshot?.endAtMs) {
    return `focus:${text(snapshot?.taskId || snapshot?.subject || "focus", "focus", 180)}:${integer(endAtMs, 0)}`;
  }

  function makeCompletionEvents(snapshot, now = Date.now(), options = {}) {
    const current = normalizeSnapshot(snapshot);
    const due = Boolean(current.running && current.endAtMs > 0 && current.endAtMs <= now);
    if (!due) return { focusEvent: null, taskCompletion: null };
    if (current.mode === "break") return { focusEvent: null, taskCompletion: null };
    const minutes = Math.max(1, integer(options.minutes, Math.round(current.totalSeconds / 60), 1, MAX_MINUTES));
    const at = current.endAtMs;
    return {
      focusEvent: {
        id: completionEventId(current, at),
        subject: current.subject,
        date: current.logDate,
        minutes,
        taskId: current.taskId,
        at,
      },
      taskCompletion: current.taskId
        ? { id: `completion:${current.taskId}:${at}`, taskId: current.taskId, completed: true, at }
        : null,
    };
  }

  function getCompanionUrl(explicit) {
    const value = explicit || (typeof localStorage !== "undefined" && localStorage.getItem(COMPANION_KEY)) || "http://127.0.0.1:8768";
    return String(value).replace(/\/+$/, "");
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[char]));
  }

  const STYLE = `
    :host { all: initial; color-scheme: light dark; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    *, *::before, *::after { box-sizing: border-box; }
    .fs-shell { position: absolute; width: 308px; max-width: calc(100vw - 16px); pointer-events: auto; color: #172033; }
    .fs-pill, .fs-panel { border: 1px solid rgba(148,163,184,.28); background: rgba(255,255,255,.9); box-shadow: 0 18px 45px rgba(15,23,42,.18), 0 4px 14px rgba(15,23,42,.08); backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px); }
    .fs-pill { display: flex; align-items: center; gap: 9px; width: max-content; min-width: 218px; max-width: calc(100vw - 16px); padding: 8px 9px 8px 11px; border-radius: 999px; user-select: none; }
    .fs-panel { overflow: hidden; border-radius: 18px; }
    .fs-dark .fs-pill, .fs-dark .fs-panel { color: #e5edf8; border-color: rgba(148,163,184,.24); background: rgba(15,23,42,.9); box-shadow: 0 18px 50px rgba(2,6,23,.5), 0 4px 16px rgba(2,6,23,.32); }
    .fs-dot { width: 9px; height: 9px; flex: 0 0 auto; border-radius: 50%; background: var(--subject-color, #7c3aed); box-shadow: 0 0 0 0 color-mix(in srgb, var(--subject-color, #7c3aed) 50%, transparent); animation: fs-breathe 1.8s ease-in-out infinite; }
    .fs-pill-main { min-width: 0; display: flex; align-items: baseline; gap: 8px; cursor: grab; }
    .fs-pill-main:active, .fs-drag-region:active { cursor: grabbing; }
    .fs-clock { font: 750 16px/1 var(--fs-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); letter-spacing: -.04em; white-space: nowrap; }
    .fs-title { max-width: 11em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; color: #64748b; }
    .fs-dark .fs-title { color: #a7b5c8; }
    button, select, input { font: inherit; }
    button { border: 0; cursor: pointer; }
    .fs-icon, .fs-action, .fs-tool, .fs-preset { color: inherit; border: 1px solid rgba(148,163,184,.26); background: rgba(248,250,252,.82); }
    .fs-dark .fs-icon, .fs-dark .fs-action, .fs-dark .fs-tool, .fs-dark .fs-preset { border-color: rgba(148,163,184,.24); background: rgba(30,41,59,.82); color: #e5edf8; }
    .fs-icon { display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; font-size: 13px; }
    .fs-pill .fs-icon { flex: 0 0 auto; }
    .fs-expand { color: #64748b; font-size: 16px; }
    .fs-dark .fs-expand { color: #cbd5e1; }
    .fs-panel-head { display: flex; align-items: center; gap: 7px; padding: 10px 11px; border-bottom: 1px solid rgba(148,163,184,.2); }
    .fs-drag-region { min-width: 0; display: flex; align-items: center; gap: 7px; flex: 1; cursor: grab; user-select: none; }
    .fs-grip { color: #94a3b8; font-size: 15px; letter-spacing: -3px; }
    .fs-status { padding: 4px 7px; border-radius: 999px; background: rgba(148,163,184,.14); color: #64748b; font-size: 10px; font-weight: 700; white-space: nowrap; }
    .fs-status.running { color: #15803d; background: rgba(34,197,94,.14); }
    .fs-status.break { color: #0284c7; background: rgba(14,165,233,.14); }
    .fs-status.paused { color: #b45309; background: rgba(245,158,11,.16); }
    .fs-dark .fs-status { color: #a7b5c8; }
    .fs-sync-dot { width: 7px; height: 7px; border-radius: 50%; background: #94a3b8; flex: 0 0 auto; }
    .fs-sync-dot.online { background: #22c55e; }
    .fs-panel-body { padding: 12px; }
    .fs-hero { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 12px; align-items: center; }
    .fs-ring { position: relative; width: 92px; height: 92px; }
    .fs-ring svg { width: 92px; height: 92px; transform: rotate(-90deg); }
    .fs-ring circle { fill: none; stroke-width: 7; }
    .fs-ring-track { stroke: rgba(148,163,184,.2); }
    .fs-ring-fill { stroke: var(--subject-color, #7c3aed); stroke-linecap: round; transition: stroke-dashoffset .24s linear; }
    .fs-ring.running .fs-ring-fill { stroke: #22c55e; }
    .fs-ring.break .fs-ring-fill { stroke: #0ea5e9; }
    .fs-ring-center { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; }
    .fs-ring-clock { font: 750 17px/1 var(--fs-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); letter-spacing: -.04em; }
    .fs-ring-mode { margin-top: 5px; color: #64748b; font-size: 9px; }
    .fs-dark .fs-ring-mode { color: #a7b5c8; }
    .fs-today { color: #64748b; font: 11px var(--fs-mono, ui-monospace, monospace); }
    .fs-dark .fs-today { color: #a7b5c8; }
    .fs-hero-meta { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
    .fs-hero-task { font-size: 12.5px; font-weight: 650; line-height: 1.38; color: inherit; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }
    .fs-hero-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
    .fs-subj-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px; border-radius: 999px; font-size: 10px; font-weight: 700; color: var(--subject-color, #7c3aed); background: color-mix(in srgb, var(--subject-color, #7c3aed) 13%, transparent); }
    .fs-subj-chip::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--subject-color, #7c3aed); }
    .fs-icon svg { display: block; width: 14px; height: 14px; }
    .fs-label { display: block; margin: 12px 0 5px; color: #64748b; font-size: 10px; }
    .fs-dark .fs-label { color: #a7b5c8; }
    .fs-select { width: 100%; min-width: 0; padding: 8px 9px; border: 1px solid rgba(148,163,184,.28); border-radius: 9px; outline: 0; color: inherit; background: rgba(248,250,252,.8); font-size: 11px; }
    .fs-dark .fs-select, .fs-dark .fs-input { border-color: rgba(148,163,184,.24); background: rgba(30,41,59,.82); color: #e5edf8; }
    .fs-row { display: flex; gap: 5px; margin-top: 8px; }
    .fs-row > * { min-width: 0; flex: 1; }
    .fs-preset, .fs-tool { padding: 7px 4px; border-radius: 8px; font-size: 10px; white-space: nowrap; }
    .fs-preset.active, .fs-tool.active { border-color: color-mix(in srgb, var(--subject-color, #7c3aed) 55%, transparent); color: var(--subject-color, #7c3aed); background: color-mix(in srgb, var(--subject-color, #7c3aed) 12%, transparent); }
    .fs-custom { display: flex; gap: 5px; margin-top: 7px; }
    .fs-input { width: 100%; min-width: 0; padding: 7px 8px; border: 1px solid rgba(148,163,184,.28); border-radius: 8px; outline: 0; color: inherit; background: rgba(248,250,252,.8); font-size: 11px; }
    .fs-custom button { flex: 0 0 auto; padding: 7px 10px; border-radius: 8px; color: #fff; background: #7c3aed; font-size: 10px; font-weight: 700; }
    .fs-main { display: flex; gap: 6px; margin-top: 10px; }
    .fs-main button { min-width: 0; padding: 9px 7px; border-radius: 9px; font-size: 11px; font-weight: 750; }
    .fs-start { flex: 1; color: #fff; background: #0891b2; }
    .fs-start.running { background: #d97706; }
    .fs-finish { color: #15803d; background: rgba(34,197,94,.14); }
    .fs-reset { color: #64748b; background: rgba(148,163,184,.12); }
    .fs-subsite-link { color: #7c3aed; font-size: 11px; text-decoration: none; white-space: nowrap; }
    @keyframes fs-breathe { 50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--subject-color, #7c3aed) 18%, transparent); } }
    @media (max-width: 519px) { .fs-title { display: none; } .fs-pill { min-width: 0; padding-left: 10px; } .fs-shell { width: min(308px, calc(100vw - 16px)); } }
    @media (prefers-color-scheme: dark) { :host([theme="auto-dark"]) .fs-pill, :host([theme="auto-dark"]) .fs-panel { color: #e5edf8; border-color: rgba(148,163,184,.24); background: rgba(15,23,42,.9); } }
  `;

  function createController(options = {}) {
    const browser = typeof document !== "undefined";
    const role = options.role === "hub" ? "hub" : "subsite";
    const subject = text(options.subject, "", 80);
    const source = SOURCES.has(options.source)
      ? options.source
      : (role === "hub" ? "hub" : (SOURCES.has(subject) ? subject : "subsite"));
    const uiKey = `${UI_KEY_PREFIX}-${role}-${subject || "hub"}`;
    const companionUrl = () => getCompanionUrl(options.companionUrl);
    let destroyed = false;
    let expanded = false;
    let snapshot = normalizeSnapshot(null, {
      source,
      dayTasks: options.dayTasks,
      todayFocusMinutes: options.todayFocusMinutes,
    });
    let host = null;
    let shadow = null;
    let channel = null;
    let pollHandle = null;
    let pollDelay = 2500;
    let companionOnline = false;
    let suppressClickUntil = 0;
    let drag = null;
    let uiPosition = null;
    let lastDelivered = new Set();
    let tickHandle = null;
    const baseTitle = browser ? document.title : "";

    const defaultTask = () => ({
      id: `free:${subject || "focus"}`,
      title: `${text(options.subjectShort || options.siteName || subject || "自由")} 自由专注`,
      subject,
      subjectShort: text(options.subjectShort || options.siteName || subject || "自由", "", 80),
      subjectColor: text(options.subjectColor || "#7c3aed", "#7c3aed", 32),
      minutes: 25,
      completed: false,
      time: "机动",
    });

    function loadUi() {
      try {
        const raw = JSON.parse(localStorage.getItem(uiKey) || "null");
        if (raw && Number.isFinite(raw.x) && Number.isFinite(raw.y)) uiPosition = { x: raw.x, y: raw.y };
        expanded = Boolean(raw?.expanded);
      } catch {}
    }

    function saveUi() {
      try { localStorage.setItem(uiKey, JSON.stringify({ x: uiPosition?.x, y: uiPosition?.y, expanded })); } catch {}
    }

    function sourceSnapshot() {
      return normalizeSnapshot(snapshot, {
        source,
        dayTasks: options.dayTasks,
        todayFocusMinutes: options.todayFocusMinutes,
      });
    }

    function persist(next, shouldPost = true) {
      snapshot = normalizeSnapshot({
        ...next,
        version: 2,
        source,
        updatedAt: Date.now(),
        revision: integer(snapshot?.revision, 0) + 1,
      });
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot)); } catch {}
      try { channel?.postMessage(snapshot); } catch {}
      if (shouldPost) postCompanion(snapshot);
      deliverEvents(snapshot);
      render();
      options.onStateChange?.(clone(snapshot));
    }

    function mergeRemote(remote, shouldPost = false) {
      if (!remote || typeof remote !== "object") return;
      const merged = mergeSnapshots(snapshot, remote);
      if (JSON.stringify(merged) === JSON.stringify(snapshot)) return;
      snapshot = merged;
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot)); } catch {}
      deliverEvents(snapshot);
      render();
      options.onStateChange?.(clone(snapshot));
      if (shouldPost) postCompanion(snapshot);
    }

    function deliverEvents(value) {
      const events = value.focusEvents || [];
      const completions = value.taskCompletions || [];
      const freshFocus = events.filter((item) => !lastDelivered.has(item.id));
      const freshCompletions = completions.filter((item) => !lastDelivered.has(item.id));
      [...freshFocus, ...freshCompletions].forEach((item) => lastDelivered.add(item.id));
      if (freshFocus.length || freshCompletions.length) {
        options.onConsumeEvents?.({ focusEvents: clone(freshFocus), taskCompletions: clone(freshCompletions) });
      }
    }

    async function postCompanion(value) {
      if (!browser || typeof fetch !== "function") return;
      try {
        const response = await fetch(`${companionUrl()}/api/timer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        });
        companionOnline = response.ok;
        pollDelay = 2500;
        if (response.ok) {
          const payload = await response.json();
          if (payload?.timer) mergeRemote(payload.timer);
        }
      } catch {
        companionOnline = false;
        pollDelay = 30000;
      }
      renderSyncDot();
      schedulePoll();
    }

    async function pullCompanion() {
      if (!browser || typeof fetch !== "function" || document.visibilityState !== "visible") return;
      try {
        const response = await fetch(`${companionUrl()}/api/timer`, { cache: "no-store" });
        if (!response.ok) throw new Error("offline");
        const payload = await response.json();
        companionOnline = true;
        pollDelay = 2500;
        if (payload?.timer) mergeRemote(payload.timer);
      } catch {
        companionOnline = false;
        pollDelay = 30000;
      }
      renderSyncDot();
      schedulePoll();
    }

    function schedulePoll() {
      if (pollHandle) clearTimeout(pollHandle);
      if (destroyed || !browser || document.visibilityState !== "visible") return;
      pollHandle = setTimeout(pullCompanion, pollDelay);
    }

    function visibleSeconds(value = snapshot, now = Date.now()) {
      if (value?.running && value.endAtMs > 0) return Math.max(0, Math.ceil((value.endAtMs - now) / 1000));
      return integer(value?.seconds, 0, 0, MAX_SECONDS);
    }

    function notifyChanged() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot)); } catch {}
      try { channel?.postMessage(snapshot); } catch {}
      postCompanion(snapshot);
      deliverEvents(snapshot);
      render();
      options.onStateChange?.(clone(snapshot));
    }

    function settleIfDue(now = Date.now()) {
      if (!snapshot?.running || !snapshot.endAtMs || snapshot.endAtMs > now) return false;
      const generated = makeCompletionEvents(snapshot, now);
      const wasBreak = snapshot.mode === "break";
      const next = {
        ...snapshot,
        running: false,
        seconds: snapshot.totalSeconds,
        segmentStartMs: 0,
        endAtMs: 0,
        accumulatedSeconds: 0,
        committedMinutes: 0,
      };
      if (generated.focusEvent && !wasBreak) {
        next.focusEvents = [...(snapshot.focusEvents || []), generated.focusEvent];
        if (generated.taskCompletion) next.taskCompletions = [...(snapshot.taskCompletions || []), generated.taskCompletion];
        next.todayFocusMinutes = snapshot.todayFocusMinutes + generated.focusEvent.minutes;
      }
      persist(next);
      if (snapshot.soundEnabled && browser && document.visibilityState === "visible") playChime();
      return true;
    }

    function playChime() {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const context = new AudioCtx();
        [523.25, 659.25].forEach((frequency, index) => {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          oscillator.type = "sine";
          oscillator.frequency.value = frequency;
          const start = context.currentTime + index * 0.16;
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(0.11, start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
          oscillator.connect(gain);
          gain.connect(context.destination);
          oscillator.start(start);
          oscillator.stop(start + 0.34);
        });
        setTimeout(() => context.close().catch(() => {}), 850);
      } catch {}
    }

    function currentTask() {
      return (snapshot.dayTasks || []).find((item) => item.id === snapshot.taskId) || defaultTask();
    }

    function setTimer(partial, shouldStart = false) {
      let next = { ...snapshot, ...partial };
      if (shouldStart) {
        const now = Date.now();
        next.running = true;
        next.segmentStartMs = now;
        next.endAtMs = now + visibleSeconds(next) * 1000;
      }
      persist(next);
    }

    function start() {
      settleIfDue();
      let next = { ...snapshot };
      if (next.mode !== "break" && !next.taskId) {
        const task = (next.dayTasks || []).find((item) => !item.completed) || next.dayTasks?.[0] || defaultTask();
        next = { ...next, taskId: task.id, taskTitle: task.title, taskMinutes: task.minutes, subject: task.subject, subjectShort: task.subjectShort, subjectColor: task.subjectColor, logDate: next.logDate || shanghaiToday() };
      }
      if (visibleSeconds(next) <= 0) {
        next.seconds = next.totalSeconds || next.preset * 60;
        next.accumulatedSeconds = 0;
      }
      const now = Date.now();
      persist({ ...next, running: true, segmentStartMs: now, endAtMs: now + visibleSeconds(next) * 1000 });
    }

    function pause() {
      if (!snapshot.running) return;
      const now = Date.now();
      const remaining = visibleSeconds(snapshot, now);
      const segElapsed = Math.max(0, integer(snapshot.seconds, remaining, 0, MAX_SECONDS) - remaining);
      const elapsed = Math.max(0, snapshot.accumulatedSeconds + segElapsed);
      persist({ ...snapshot, running: false, seconds: remaining, accumulatedSeconds: elapsed, segmentStartMs: 0, endAtMs: 0 });
    }

    function focusTask(task, settings = {}) {
      const item = cleanTask({ ...task, minutes: task.minutes || task.taskMinutes || 25 });
      if (!item) return;
      if (settings.toggle && snapshot.taskId === item.id && snapshot.mode !== "break") {
        if (snapshot.running) pause();
        else start();
        expanded = true;
        saveUi();
        render();
        return;
      }
      const next = {
        ...snapshot,
        mode: "task",
        taskId: item.id,
        taskTitle: item.title,
        taskMinutes: item.minutes,
        subject: item.subject,
        subjectShort: item.subjectShort,
        subjectColor: item.subjectColor,
        logDate: text(task.logDate || snapshot.logDate || shanghaiToday(), "", 32),
        totalSeconds: item.minutes * 60,
        seconds: item.minutes * 60,
        accumulatedSeconds: 0,
        committedMinutes: 0,
        segmentStartMs: 0,
        endAtMs: 0,
        running: false,
        customOpen: false,
      };
      expanded = true;
      saveUi();
      persist(next);
      start();
    }

    function finish() {
      if (snapshot.mode === "break" || !snapshot.taskId) return;
      const now = Date.now();
      const remaining = visibleSeconds(snapshot, now);
      const segElapsed = snapshot.running
        ? Math.max(0, integer(snapshot.seconds, remaining, 0, MAX_SECONDS) - remaining)
        : 0;
      const elapsed = Math.max(0, snapshot.accumulatedSeconds + segElapsed);
      const minutes = Math.max(1, Math.min(MAX_MINUTES, integer(elapsed / 60, 1)));
      const at = snapshot.endAtMs || now;
      const focusEvent = {
        id: `focus:${text(snapshot.taskId || snapshot.subject || "focus", "focus", 180)}:${at}`,
        subject: snapshot.subject,
        date: snapshot.logDate,
        minutes,
        taskId: snapshot.taskId,
        at,
      };
      const completion = { id: `completion:${snapshot.taskId}:${at}`, taskId: snapshot.taskId, completed: true, at };
      persist({
        ...snapshot,
        running: false,
        seconds: snapshot.totalSeconds,
        accumulatedSeconds: 0,
        committedMinutes: 0,
        segmentStartMs: 0,
        endAtMs: 0,
        focusEvents: [...(snapshot.focusEvents || []), focusEvent],
        taskCompletions: [...(snapshot.taskCompletions || []), completion],
        todayFocusMinutes: snapshot.todayFocusMinutes + minutes,
      });
    }

    function adjust(deltaMinutes) {
      const delta = integer(deltaMinutes, 0, -MAX_MINUTES, MAX_MINUTES) * 60;
      if (!delta) return;
      const now = Date.now();
      if (snapshot.running) {
        const before = visibleSeconds(snapshot, now);
        const segElapsed = Math.max(0, integer(snapshot.seconds, before, 0, MAX_SECONDS) - before);
        const remaining = Math.max(60, Math.min(MAX_SECONDS, before + delta));
        persist({
          ...snapshot,
          seconds: remaining,
          accumulatedSeconds: Math.min(MAX_SECONDS, snapshot.accumulatedSeconds + segElapsed),
          totalSeconds: Math.max(remaining, Math.min(MAX_SECONDS, snapshot.totalSeconds + delta)),
          segmentStartMs: now,
          endAtMs: now + remaining * 1000,
        });
      } else {
        const total = Math.max(60, Math.min(MAX_SECONDS, snapshot.totalSeconds + delta));
        persist({ ...snapshot, totalSeconds: total, seconds: Math.max(60, Math.min(total, snapshot.seconds + delta)), mode: snapshot.mode === "task" || snapshot.mode === "preset" ? "custom" : snapshot.mode });
      }
    }

    function reset() {
      persist({ ...snapshot, running: false, seconds: snapshot.totalSeconds, accumulatedSeconds: 0, committedMinutes: 0, segmentStartMs: 0, endAtMs: 0 });
    }

    function useTask() {
      const task = currentTask();
      focusTask(task, { toggle: false });
    }

    function renderSyncDot() {
      const dot = shadow?.querySelector(".fs-sync-dot");
      if (dot) {
        dot.classList.toggle("online", companionOnline);
        dot.title = companionOnline ? "同源+本机伴侣" : "同源同步";
      }
    }

    function statusInfo(value = snapshot) {
      const remaining = visibleSeconds(value);
      const elapsed = value.accumulatedSeconds > 0 || remaining < value.totalSeconds;
      if (value.mode === "break") return { label: value.running ? "短休中" : elapsed ? "已暂停" : "待机", className: value.running ? "break" : elapsed ? "paused" : "" };
      return { label: value.running ? "专注中" : elapsed ? "已暂停" : "待机", className: value.running ? "running" : elapsed ? "paused" : "" };
    }

    function tasksForUi() {
      const tasks = [...(snapshot.dayTasks || [])];
      if (!tasks.length) tasks.push(defaultTask());
      if (snapshot.taskId && !tasks.some((item) => item.id === snapshot.taskId)) {
        tasks.unshift(cleanTask({
          id: snapshot.taskId,
          title: snapshot.taskTitle || snapshot.taskId,
          subject: snapshot.subject,
          subjectShort: snapshot.subjectShort,
          subjectColor: snapshot.subjectColor,
          minutes: snapshot.taskMinutes,
          time: snapshot.logDate,
        }));
      }
      return tasks;
    }

    function render() {
      if (!shadow || destroyed) return;
      const value = snapshot;
      const remaining = visibleSeconds(value);
      const status = statusInfo(value);
      const total = Math.max(60, value.totalSeconds || value.preset * 60);
      const progress = Math.min(1, Math.max(0, (total - remaining) / total));
      const circumference = 2 * Math.PI * 40;
      const subjectColor = escapeHtml(value.subjectColor || tasksForUi()[0]?.subjectColor || "#7c3aed");
      const tasks = tasksForUi();
      const taskOptions = tasks.map((task) => `<option value="${escapeHtml(task.id)}" ${task.id === value.taskId ? "selected" : ""}>${escapeHtml(task.time || "机动")} · ${escapeHtml(task.title)} (${task.minutes}m)</option>`).join("");
      const modeLabel = value.mode === "break" ? `短休 ${Math.round(total / 60)}m` : value.mode === "task" ? `本项 ${Math.round(total / 60)}m` : value.mode === "custom" ? `自定 ${Math.round(total / 60)}m` : `${Math.round(total / 60)}m 模式`;
      const title = value.taskTitle || tasks.find((task) => task.id === value.taskId)?.title || "自由专注";
      const subjShort = value.subjectShort || tasks.find((task) => task.id === value.taskId)?.subjectShort || "专注";
      const syncTitle = companionOnline ? "同源+本机伴侣" : "同源同步";
      const customOpen = Boolean(value.customOpen);
      const finishVisible = value.mode !== "break" && value.taskId && (value.running || value.accumulatedSeconds > 0 || remaining < total);
      const chevronDown = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5l4 4 4-4"/></svg>';
      const minusIcon = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M3.5 8h9"/></svg>';
      shadow.innerHTML = `<style>${STYLE}</style><div class="fs-shell ${expanded ? "is-expanded" : "is-pill"}" style="--subject-color:${subjectColor}">
        ${expanded ? `<section class="fs-panel">
          <header class="fs-panel-head">
            <div class="fs-drag-region" data-drag><span class="fs-grip">⋮⋮</span><span class="fs-status ${status.className}">${status.label}</span><span class="fs-sync-dot ${companionOnline ? "online" : ""}" title="${syncTitle}"></span></div>
            ${role === "subsite" && options.hubUrl ? `<a class="fs-subsite-link" href="${escapeHtml(options.hubUrl)}" target="_blank" rel="noopener" title="打开总控台">↗ 总控</a>` : ""}
            <button class="fs-icon" data-action="sound" aria-label="${value.soundEnabled ? "关闭提示音" : "开启提示音"}" title="${value.soundEnabled ? "提示音：开" : "提示音：关"}">${value.soundEnabled ? "🔔" : "🔕"}</button>
            <button class="fs-icon" data-action="collapse" aria-label="收起计时器" title="收起为悬浮胶囊">${minusIcon}</button>
          </header>
          <div class="fs-panel-body">
            <div class="fs-hero"><div class="fs-ring ${value.running ? "running" : ""} ${value.mode === "break" ? "break" : ""}"><svg viewBox="0 0 96 96" aria-label="专注进度"><circle class="fs-ring-track" cx="48" cy="48" r="40"></circle><circle class="fs-ring-fill" cx="48" cy="48" r="40" stroke-dasharray="${circumference}" stroke-dashoffset="${circumference * (1 - progress)}"></circle></svg><div class="fs-ring-center"><span class="fs-ring-clock">${formatClock(remaining)}</span><span class="fs-ring-mode">${escapeHtml(modeLabel)}</span></div></div><div class="fs-hero-meta"><div class="fs-hero-task" title="${escapeHtml(title)}">${escapeHtml(title)}</div><div class="fs-hero-foot"><span class="fs-subj-chip">${escapeHtml(subjShort)}</span><span class="fs-today">今日 ${value.todayFocusMinutes}m</span></div></div></div>
            <label class="fs-label" for="fsTimerTaskSelect">今日任务</label><select id="fsTimerTaskSelect" class="fs-select" aria-label="选择今日专注任务">${taskOptions}</select>
            <div class="fs-row"><button class="fs-preset ${value.mode === "task" ? "active" : ""}" data-action="use-task">本项 ${value.taskMinutes || 25}m</button>${[25, 45, 50].map((minutes) => `<button class="fs-preset ${value.mode === "preset" && value.preset === minutes ? "active" : ""}" data-preset="${minutes}">${minutes}m</button>`).join("")}</div>
            <div class="fs-row"><button class="fs-tool ${value.mode === "break" ? "active" : ""}" data-action="break">短休 5m</button><button class="fs-tool" data-action="adjust" data-delta="-5">−5m</button><button class="fs-tool" data-action="adjust" data-delta="5">+5m</button><button class="fs-tool ${customOpen || value.mode === "custom" ? "active" : ""}" data-action="custom">自定</button></div>
            ${customOpen ? `<div class="fs-custom"><input class="fs-input" id="fsTimerCustomInput" type="number" min="1" max="480" value="${Math.round(total / 60)}" aria-label="自定义专注分钟数"><button data-action="apply-custom">设定</button></div>` : ""}
            <div class="fs-main"><button class="fs-start ${value.running ? "running" : ""}" data-action="start">${value.running ? "⏸ 暂停" : "▶ 开始"}</button>${finishVisible ? '<button class="fs-finish" data-action="finish">✓ 完成</button>' : ""}<button class="fs-reset" data-action="reset">重置</button></div>
          </div>
        </section>` : `<div class="fs-pill"><div class="fs-pill-main fs-drag-region" data-drag><span class="fs-dot"></span><span class="fs-clock">${formatClock(remaining)}</span><span class="fs-title">${escapeHtml(title)}</span></div><button class="fs-icon" data-action="start" aria-label="${value.running ? "暂停" : "开始"}">${value.running ? "⏸" : "▶"}</button><button class="fs-icon fs-expand" data-action="expand" aria-label="展开计时器" title="展开专注面板">${chevronDown}</button></div>`}
      </div>`;
      updateTheme();
      bindUiEvents();
      clampShell();
      options.onRender?.(clone(snapshot));
    }

    function bindUiEvents() {
      const rootElement = shadow.querySelector(".fs-shell");
      if (!rootElement) return;
      rootElement.addEventListener("pointerdown", onPointerDown);
      rootElement.addEventListener("pointermove", onPointerMove);
      rootElement.addEventListener("pointerup", onPointerUp);
      rootElement.addEventListener("pointercancel", onPointerUp);
      rootElement.addEventListener("click", onClick);
      rootElement.addEventListener("change", onChange);
      rootElement.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && event.target?.id === "fsTimerCustomInput") applyCustom();
      });
    }

    function onPointerDown(event) {
      if (!event.target.closest("[data-drag]") || event.target.closest("button, a, input, select")) return;
      const shell = shadow.querySelector(".fs-shell");
      if (!shell) return;
      const rect = shell.getBoundingClientRect();
      drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, baseX: rect.left, baseY: rect.top, active: false };
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    }

    function onPointerMove(event) {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.active && Math.hypot(dx, dy) < 5) return;
      drag.active = true;
      uiPosition = clampPosition({ x: drag.baseX + dx, y: drag.baseY + dy }, { width: innerWidth, height: innerHeight }, shellSize(), 8);
      applyPosition();
    }

    function onPointerUp(event) {
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (drag.active) {
        suppressClickUntil = Date.now() + 180;
        saveUi();
      }
      drag = null;
    }

    function onClick(event) {
      if (Date.now() < suppressClickUntil) return;
      const actionElement = event.target.closest("[data-action], [data-preset]");
      if (!actionElement) return;
      const action = actionElement.dataset.action;
      if (action === "expand") { expanded = true; saveUi(); render(); return; }
      if (action === "collapse") { expanded = false; saveUi(); render(); return; }
      if (action === "start") { snapshot.running ? pause() : start(); return; }
      if (action === "sound") { persist({ ...snapshot, soundEnabled: !snapshot.soundEnabled }); return; }
      if (action === "use-task") { useTask(); return; }
      if (action === "break") { persist({ ...snapshot, mode: "break", totalSeconds: 5 * 60, seconds: 5 * 60, running: false, accumulatedSeconds: 0, committedMinutes: 0, segmentStartMs: 0, endAtMs: 0 }); return; }
      if (action === "adjust") { adjust(actionElement.dataset.delta); return; }
      if (action === "custom") { persist({ ...snapshot, customOpen: !snapshot.customOpen }); return; }
      if (action === "apply-custom") { applyCustom(); return; }
      if (action === "finish") { finish(); return; }
      if (action === "reset") { reset(); return; }
      if (actionElement.dataset.preset) {
        const minutes = integer(actionElement.dataset.preset, 25, 1, MAX_MINUTES);
        persist({ ...snapshot, mode: "preset", preset: minutes, totalSeconds: minutes * 60, seconds: minutes * 60, running: false, accumulatedSeconds: 0, committedMinutes: 0, segmentStartMs: 0, endAtMs: 0, customOpen: false });
      }
    }

    function onChange(event) {
      if (event.target?.id !== "fsTimerTaskSelect") return;
      const task = tasksForUi().find((item) => item.id === event.target.value);
      if (task) focusTask(task);
    }

    function applyCustom() {
      const input = shadow?.querySelector("#fsTimerCustomInput");
      const minutes = integer(input?.value, 0, 0, MAX_MINUTES);
      if (minutes < 1) return;
      persist({ ...snapshot, mode: "custom", totalSeconds: minutes * 60, seconds: minutes * 60, running: false, accumulatedSeconds: 0, committedMinutes: 0, segmentStartMs: 0, endAtMs: 0, customOpen: false });
    }

    function shellSize() {
      const shell = shadow?.querySelector(".fs-shell");
      if (!shell) return { width: expanded ? 308 : 260, height: expanded ? 350 : 46 };
      const rect = shell.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }

    function applyPosition() {
      const shell = shadow?.querySelector(".fs-shell");
      if (!shell || !uiPosition) return;
      shell.style.left = `${uiPosition.x}px`;
      shell.style.top = `${uiPosition.y}px`;
    }

    function clampShell() {
      if (!shadow) return;
      const size = shellSize();
      const defaultBottom = innerWidth < 640 ? 76 : 18;
      uiPosition = clampPosition(uiPosition || { x: innerWidth - size.width - 18, y: innerHeight - size.height - defaultBottom }, { width: innerWidth, height: innerHeight }, size, 8);
      applyPosition();
      saveUi();
    }

    function updateTheme() {
      if (!host) return;
      const rootElement = document.documentElement;
      const dark = rootElement.dataset.theme === "dark" || rootElement.classList.contains("dark")
        || (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches && !rootElement.dataset.theme);
      host.setAttribute("theme", dark ? "dark" : "light");
      shadow?.querySelector(".fs-shell")?.classList.toggle("fs-dark", dark);
    }

    function tick() {
      if (destroyed) return;
      if (snapshot.running && settleIfDue(Date.now())) return;
      const remaining = visibleSeconds(snapshot);
      const clockNodes = shadow?.querySelectorAll(".fs-clock, .fs-ring-clock");
      clockNodes?.forEach((node) => { node.textContent = formatClock(remaining); });
      const ring = shadow?.querySelector(".fs-ring-fill");
      if (ring) ring.setAttribute("stroke-dashoffset", String(2 * Math.PI * 40 * (1 - Math.min(1, Math.max(0, (snapshot.totalSeconds - remaining) / Math.max(60, snapshot.totalSeconds))))));
      const status = shadow?.querySelector(".fs-status");
      if (status) {
        const info = statusInfo(snapshot);
        status.className = `fs-status ${info.className}`;
        status.textContent = info.label;
      }
      if (role === "hub" && browser) {
        if (snapshot.running) {
          const prefix = snapshot.mode === "break" ? `休 ${formatClock(remaining)}` : formatClock(remaining);
          document.title = `[${prefix}] ${baseTitle || "期末冲刺总控台"}`;
        } else if (baseTitle && document.title !== baseTitle) {
          document.title = baseTitle;
        }
      }
    }

    function onStorage(event) {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      try { mergeRemote(JSON.parse(event.newValue)); } catch {}
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") { pullCompanion(); schedulePoll(); }
      else if (pollHandle) clearTimeout(pollHandle);
    }

    function bindDefaultIdleTaskIfNeeded(tasks) {
      if (role !== "hub" || !Array.isArray(tasks) || !tasks.length) return false;
      if (snapshot.taskId || snapshot.running || snapshot.accumulatedSeconds > 0 || snapshot.mode === "break") return false;
      const pick = tasks.find((item) => !item.completed) || tasks[0];
      if (!pick) return false;
      snapshot = normalizeSnapshot({
        ...snapshot,
        mode: "task",
        taskId: pick.id,
        taskTitle: pick.title,
        taskMinutes: pick.minutes,
        subject: pick.subject,
        subjectShort: pick.subjectShort,
        subjectColor: pick.subjectColor,
        totalSeconds: pick.minutes * 60,
        seconds: pick.minutes * 60,
      });
      return true;
    }

    function attach() {
      if (!browser) return;
      loadUi();
      try {
        snapshot = normalizeSnapshot(JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"), {
          source,
          dayTasks: options.dayTasks,
          todayFocusMinutes: options.todayFocusMinutes,
        });
      } catch {
        snapshot = normalizeSnapshot(null, { source, dayTasks: options.dayTasks, todayFocusMinutes: options.todayFocusMinutes });
      }
      bindDefaultIdleTaskIfNeeded(snapshot.dayTasks);
      host = document.createElement("sprint-floating-timer");
      host.id = "sprintFloatingTimer";
      host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483000;display:block;overflow:visible;";
      shadow = host.attachShadow({ mode: "open" });
      document.body.appendChild(host);
      try { channel = new BroadcastChannel(CHANNEL_NAME); channel.addEventListener("message", (event) => mergeRemote(event.data)); } catch { channel = null; }
      window.addEventListener("storage", onStorage);
      window.addEventListener("resize", clampShell);
      window.addEventListener("focus", pullCompanion);
      document.addEventListener("visibilitychange", onVisibilityChange);
      const observer = new MutationObserver(updateTheme);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
      host._themeObserver = observer;
      updateTheme();
      render();
      deliverEvents(snapshot);
      pullCompanion();
      tickHandle = setInterval(tick, 500);
    }

    function setData(data = {}) {
      const nextTasks = Array.isArray(data.dayTasks) ? data.dayTasks.slice(0, 40).map(cleanTask).filter(Boolean) : null;
      const nextFocus = data.todayFocusMinutes == null ? null : integer(data.todayFocusMinutes, snapshot.todayFocusMinutes, 0, 28800);
      const changed = (nextTasks && JSON.stringify(nextTasks) !== JSON.stringify(snapshot.dayTasks))
        || (nextFocus != null && nextFocus !== snapshot.todayFocusMinutes)
        || (data.companionUrl && data.companionUrl !== options.companionUrl);
      if (data.companionUrl) options.companionUrl = data.companionUrl;
      if (!changed) return;
      snapshot = normalizeSnapshot({ ...snapshot, ...(nextTasks ? { dayTasks: nextTasks } : {}), ...(nextFocus != null ? { todayFocusMinutes: nextFocus } : {}) });
      bindDefaultIdleTaskIfNeeded(snapshot.dayTasks);
      if (role === "hub") persist(snapshot);
      else render();
    }

    function destroy() {
      destroyed = true;
      if (pollHandle) clearTimeout(pollHandle);
      if (tickHandle) clearInterval(tickHandle);
      if (browser) {
        window.removeEventListener("storage", onStorage);
        window.removeEventListener("resize", clampShell);
        window.removeEventListener("focus", pullCompanion);
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      try { channel?.close(); } catch {}
      host?._themeObserver?.disconnect();
      host?.remove();
    }

    function getSnapshot() {
      const result = clone(snapshot);
      result.seconds = visibleSeconds(snapshot);
      return result;
    }

    if (browser) attach();
    return {
      setData,
      focusTask,
      start,
      pause,
      finish,
      reset,
      expand() { expanded = true; saveUi(); render(); },
      collapse() { expanded = false; saveUi(); render(); },
      getSnapshot,
      destroy,
    };
  }

  let explicitMountCalled = false;
  let activeController = null;
  const api = {
    shanghaiToday,
    formatClock,
    clampPosition,
    normalizeSnapshot,
    mergeSnapshots,
    completionEventId,
    makeCompletionEvents,
    mount(options = {}) {
      explicitMountCalled = true;
      activeController?.destroy();
      activeController = createController(options);
      return activeController;
    },
  };

  if (typeof document !== "undefined") {
    const autoMount = () => {
      if (explicitMountCalled || document.querySelector("sprint-floating-timer")) return;
      const script = [...document.scripts].find((item) => item.dataset.subject && /floating-timer\.js(?:$|\?)/.test(item.src));
      if (!script) return;
      activeController = createController({
        role: "subsite",
        subject: script.dataset.subject,
        subjectShort: script.dataset.subjectShort || script.dataset.siteName || script.dataset.subject,
        subjectColor: script.dataset.subjectColor,
        siteName: script.dataset.siteName,
        hubUrl: script.dataset.hubUrl,
        companionUrl: script.dataset.companionUrl,
      });
    };
    document.addEventListener("DOMContentLoaded", autoMount, { once: true });
    if (document.readyState !== "loading") setTimeout(autoMount, 0);
  }

  return api;
});
