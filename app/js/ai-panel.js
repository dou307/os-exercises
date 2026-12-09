/** 右侧极简 AI 快捷讲解窗口：OpenAI 兼容流式接口 + 知识点提取与划词收藏。 */

import * as storage from "./storage.js";
import { getAiConfig, getAiKey, saveSettings, setAiKey } from "./settings.js";
import { renderMath } from "./math.js";
import { showToast } from "./toast.js";

const CACHE_KEY = "os-exercises:ai-cache:v1";
const MAX_CACHE = 30;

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

function esc(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function htmlToPlain(html) {
  if (!html) return "";
  const div = document.createElement("div");
  div.innerHTML = html;
  return (div.textContent || "").replace(/\s+/g, " ").trim();
}

function readCache() {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function getCached(key) {
  const cache = readCache();
  return cache[key] && typeof cache[key].text === "string" ? cache[key].text : "";
}

function setCached(key, text) {
  try {
    const cache = readCache();
    cache[key] = { text, ts: Date.now() };
    const entries = Object.entries(cache).sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0)).slice(0, MAX_CACHE);
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

function normalizeInlineMath(raw) {
  // 兼容模型偶尔输出的单 $...$ 行内公式，转为 KaTeX 认识的 \(...\)
  return raw.replace(/(^|[^\\$])\$([^\s$][^$\n]*?[^\s$]|[^\s$])\$(?!\$)/g, "$1\\($2\\)");
}

function renderInline(text) {
  const parts = String(text).split(/(`[^`\n]+`)/g);
  return parts.map((part, idx) => {
    if (idx % 2 === 1) return `<code>${esc(part.slice(1, -1))}</code>`;
    return esc(normalizeInlineMath(part)).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  }).join("");
}

function renderMarkdown(raw) {
  const normalized = String(raw || "").replace(/\r\n/g, "\n");
  const blocks = normalized.split(/(```[\s\S]*?```)/g);
  const out = [];

  blocks.forEach((block, bIdx) => {
    if (bIdx % 2 === 1) {
      const inner = block.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
      out.push(`<pre><code>${esc(inner)}</code></pre>`);
      return;
    }
    const lines = block.split("\n");
    let listType = null;
    const closeList = () => {
      if (listType) {
        out.push(`</${listType}>`);
        listType = null;
      }
    };
    lines.forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        closeList();
        return;
      }
      const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        closeList();
        const tag = heading[1].length <= 2 ? "h3" : "h4";
        out.push(`<${tag}>${renderInline(heading[2])}</${tag}>`);
        return;
      }
      const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (listType !== "ul") { closeList(); listType = "ul"; out.push("<ul>"); }
        out.push(`<li>${renderInline(ulMatch[1])}</li>`);
        return;
      }
      const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (olMatch) {
        if (listType !== "ol") { closeList(); listType = "ol"; out.push("<ol>"); }
        out.push(`<li>${renderInline(olMatch[1])}</li>`);
        return;
      }
      closeList();
      out.push(`<p>${renderInline(trimmed)}</p>`);
    });
    closeList();
  });

  return out.join("");
}

function extractKeyPoints(raw) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  let active = false;
  const points = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!active) {
      if (/^(?:#{1,4}\s*)?(?:\*\*)?核心知识点(?:\*\*)?[：:]?\s*$/.test(trimmed)) {
        active = true;
      }
      continue;
    }
    if (/^#{1,4}\s+/.test(trimmed)) break;
    const item = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (item) {
      const clean = item[1].replace(/\*\*/g, "").replace(/`/g, "").trim();
      if (clean) points.push(clean);
    }
  }
  return points.slice(0, 5);
}

function buildMessages(question, mode, topics) {
  const topicNames = (question.topicIds || [])
    .map((id) => topics?.get(id)?.title || id)
    .filter(Boolean);
  const optionsText = (question.options || [])
    .map((opt) => `${opt.key}. ${htmlToPlain(opt.html)}`)
    .join("\n");
  const errataText = (question.errata || [])
    .map((e) => `${e.issue}${e.suggestedCorrection ? `（建议：${e.suggestedCorrection}）` : ""}`)
    .join("；");
  const record = storage.getAnswer(question.id);
  const userChoice = record?.selected ? `用户当前选择：${record.selected}` : "";

  const context = [
    `题型：${question.type}`,
    topicNames.length ? `关联知识点：${topicNames.join("、")}` : "",
    `题干：${htmlToPlain(question.stemHtml)}`,
    optionsText ? `选项：\n${optionsText}` : "",
    question.originalAnswer ? `参考答案：${question.originalAnswer}` : "",
    userChoice,
    question.originalExplanationHtml ? `参考解析：${htmlToPlain(question.originalExplanationHtml)}` : "",
    errataText ? `审核勘误：${errataText}` : "",
  ].filter(Boolean).join("\n\n");

  const systemPrompt = [
    "你是操作系统（408 / Operating System Concepts）辅导老师，用简体中文直接、准确、精炼地讲解题目。",
    "公式请使用 \\(...\\) 或 $$...$$ 表示，不要输出寒暄。",
    "回答末尾必须单独输出一节 `### 核心知识点`，下面用 `- ` 列出 2 到 4 条简洁完整、适合作为复习卡片收藏的核心要点（每条不超过 60 字）。",
  ].join("\n");

  const taskPrompt = mode === "options"
    ? "请先逐项拆解每个选项为何正确或为何错误（若无单选选项则逐条拆解各空或得分点），最后列出 `### 核心知识点`。"
    : "请直接讲清本题的核心原理、解题思路与结论，最后列出 `### 核心知识点`。";

  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: `${taskPrompt}\n\n${context}` },
  ];
}

function endpointUrl(baseUrl) {
  const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return "";
  return clean.endsWith("/chat/completions") ? clean : `${clean}/chat/completions`;
}

export function mountAiPanel(host, { question, topics }) {
  host.replaceChildren();
  if (!question) return () => {};

  let controller = null;
  let currentMode = null;
  let currentText = "";
  let disposed = false;

  const head = el("div", { class: "ai-head" });
  head.appendChild(el("h3", { text: "AI 快捷讲解" }));
  const headBtns = el("div", { class: "ai-head-btns" });
  const regenBtn = el("button", { type: "button", class: "btn ghost small", text: "↻", title: "重新生成", "aria-label": "重新生成", hidden: true });
  const stopBtn = el("button", { type: "button", class: "btn ghost small", text: "停止", hidden: true });
  const cfgBtn = el("button", { type: "button", class: "btn ghost small", text: "⚙", title: "接口配置", "aria-label": "配置 AI 接口", "aria-expanded": "false" });
  headBtns.append(regenBtn, stopBtn, cfgBtn);
  head.appendChild(headBtns);
  host.appendChild(head);

  // 内嵌配置表单
  const cfgForm = el("form", { class: "ai-config-inline", hidden: true });
  const cfg = getAiConfig();
  const baseInput = el("input", { class: "setting-input", type: "url", placeholder: "Base URL，如 https://api.deepseek.com/v1", value: cfg.baseUrl, "aria-label": "AI 接口地址" });
  const modelInput = el("input", { class: "setting-input", type: "text", placeholder: "模型名，如 deepseek-chat", value: cfg.model, "aria-label": "AI 模型名称" });
  const keyInput = el("input", { class: "setting-input", type: "password", autocomplete: "off", placeholder: cfg.apiKey ? "已保存 Key（留空保留）" : "API Key（本地模型可留空）", "aria-label": "AI API Key" });
  const sessionCheck = el("input", { type: "checkbox" });
  sessionCheck.checked = cfg.sessionOnly;
  const sessionLabel = el("label", { class: "ai-session-check" }, [sessionCheck, el("span", { text: "仅本次会话保存 Key" })]);
  const saveCfgBtn = el("button", { type: "submit", class: "btn primary small", text: "保存" });
  const settingLink = el("a", { class: "btn ghost small", href: "#/settings", text: "设置页" });
  cfgForm.append(baseInput, modelInput, keyInput, sessionLabel, el("div", { class: "ai-cfg-actions" }, [saveCfgBtn, settingLink]));
  host.appendChild(cfgForm);

  // 快捷按钮区
  const actions = el("div", { class: "ai-actions" });
  const explainBtn = el("button", { type: "button", class: "btn small", text: "快捷讲解" });
  const optionsBtn = el("button", { type: "button", class: "btn small", text: "逐项排错" });
  const saveSelBtn = el("button", { type: "button", class: "btn ghost small ai-save-selection", text: "存选中内容" });
  actions.append(explainBtn, optionsBtn, saveSelBtn);
  host.appendChild(actions);

  const body = el("div", { class: "ai-body" });
  const statusEl = el("p", { class: "ai-hint" });
  const outputEl = el("div", { class: "ai-output" });
  const pointsEl = el("div", { class: "ai-points", hidden: true });
  body.append(statusEl, outputEl, pointsEl);
  host.appendChild(body);

  const syncModeButtons = () => {
    explainBtn.classList.toggle("is-active", currentMode === "explain");
    optionsBtn.classList.toggle("is-active", currentMode === "options");
  };

  const renderPoints = () => {
    const points = extractKeyPoints(currentText);
    pointsEl.replaceChildren();
    if (!points.length) {
      pointsEl.hidden = true;
      return;
    }
    pointsEl.hidden = false;
    pointsEl.appendChild(el("div", { class: "ai-points-title", text: "核心知识点（点击存入本题收藏）" }));
    const savedSet = new Set(storage.getQuestionNotes(question.id).map((n) => n.text));
    points.forEach((pt) => {
      const normalized = pt.replace(/\s+/g, " ").trim();
      const isSaved = savedSet.has(normalized);
      const btn = el("button", {
        type: "button",
        class: `btn small ${isSaved ? "ghost" : ""}`,
        text: isSaved ? "✓ 已存入" : "+ 存到本题",
        disabled: isSaved,
      });
      btn.addEventListener("click", () => {
        const res = storage.addQuestionNote(question.id, normalized);
        if (res.ok) {
          showToast(res.duplicate ? "该知识点已在收藏中" : "已存入本题收藏");
          renderPoints();
        }
      });
      pointsEl.appendChild(el("div", { class: "ai-point-item" }, [
        el("span", { class: "ai-point-text", text: pt }),
        btn,
      ]));
    });
  };

  const paintOutput = (finalize = false) => {
    outputEl.innerHTML = renderMarkdown(currentText);
    if (finalize) {
      renderMath(outputEl);
      renderPoints();
      regenBtn.hidden = !currentText;
    }
  };

  const showIdleHint = () => {
    const cur = getAiConfig();
    if (!cur.baseUrl || !cur.model) {
      statusEl.className = "ai-hint";
      statusEl.hidden = false;
      statusEl.textContent = "请先点击右上角 ⚙ 或前往设置页填写 OpenAI 兼容接口信息。";
    } else {
      statusEl.className = "ai-hint";
      statusEl.hidden = false;
      statusEl.textContent = "点击上方「快捷讲解」或「逐项排错」，可直接将核心知识点存入本题收藏。";
    }
  };

  const restoreCached = () => {
    const explainCached = getCached(`${question.id}:explain`);
    const optionsCached = getCached(`${question.id}:options`);
    if (explainCached) {
      currentMode = "explain";
      currentText = explainCached;
    } else if (optionsCached) {
      currentMode = "options";
      currentText = optionsCached;
    } else {
      currentMode = null;
      currentText = "";
    }
    syncModeButtons();
    if (currentText) {
      statusEl.hidden = true;
      paintOutput(true);
    } else {
      outputEl.replaceChildren();
      pointsEl.hidden = true;
      regenBtn.hidden = true;
      showIdleHint();
    }
  };

  const runMode = async (mode, forceRefresh = false) => {
    const cacheKey = `${question.id}:${mode}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        currentMode = mode;
        currentText = cached;
        syncModeButtons();
        statusEl.hidden = true;
        paintOutput(true);
        return;
      }
    }

    const cur = getAiConfig();
    const url = endpointUrl(cur.baseUrl);
    if (!url || !cur.model) {
      cfgForm.hidden = false;
      cfgBtn.setAttribute("aria-expanded", "true");
      showToast("请先配置 AI 接口地址与模型名");
      return;
    }

    if (controller) {
      controller.abort();
      controller = null;
    }
    controller = new AbortController();
    const activeController = controller;

    currentMode = mode;
    currentText = "";
    syncModeButtons();
    outputEl.replaceChildren();
    pointsEl.hidden = true;
    regenBtn.hidden = true;
    stopBtn.hidden = false;
    explainBtn.disabled = true;
    optionsBtn.disabled = true;
    statusEl.className = "ai-hint ai-streaming";
    statusEl.hidden = false;
    statusEl.textContent = "正在生成讲解…";

    let rafId = null;
    const schedulePaint = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (!disposed) paintOutput(false);
      });
    };

    try {
      const headers = { "Content-Type": "application/json" };
      if (cur.apiKey) headers.Authorization = `Bearer ${cur.apiKey}`;
      const res = await fetch(url, {
        method: "POST",
        headers,
        signal: activeController.signal,
        body: JSON.stringify({
          model: cur.model,
          stream: true,
          messages: buildMessages(question, mode, topics),
        }),
      });

      if (!res.ok) {
        const errBody = (await res.text().catch(() => "")).slice(0, 200);
        throw new Error(`接口返回 ${res.status}${errBody ? `：${errBody}` : ""}`);
      }

      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            try {
              const parsed = JSON.parse(payload);
              const delta = parsed.choices?.[0]?.delta?.content;
              if (typeof delta === "string" && delta) {
                currentText += delta;
                schedulePaint();
              }
            } catch {}
          }
        }
      } else {
        const json = await res.json();
        currentText = json.choices?.[0]?.message?.content || "";
      }

      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (disposed) return;

      if (!currentText.trim()) {
        throw new Error("模型未返回文本内容");
      }
      statusEl.hidden = true;
      setCached(cacheKey, currentText);
      paintOutput(true);
    } catch (error) {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (disposed) return;
      if (error.name === "AbortError") {
        statusEl.className = "ai-hint";
        statusEl.hidden = false;
        statusEl.textContent = currentText ? "已停止生成（保留已输出内容）。" : "已停止生成。";
        if (currentText) paintOutput(true);
      } else {
        statusEl.className = "ai-error";
        statusEl.hidden = false;
        const msg = error.message === "Failed to fetch"
          ? "请求失败，请检查接口地址、网络或服务端的 CORS 跨域设置。"
          : error.message;
        statusEl.textContent = `请求出错：${msg}`;
      }
    } finally {
      if (controller === activeController) controller = null;
      if (!disposed) {
        stopBtn.hidden = true;
        explainBtn.disabled = false;
        optionsBtn.disabled = false;
      }
    }
  };

  cfgBtn.addEventListener("click", () => {
    const nextHidden = !cfgForm.hidden;
    cfgForm.hidden = nextHidden;
    cfgBtn.setAttribute("aria-expanded", String(!nextHidden));
  });

  cfgForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const baseUrl = baseInput.value.trim();
    const model = modelInput.value.trim();
    const sessionOnly = sessionCheck.checked;
    saveSettings({ aiBaseUrl: baseUrl, aiModel: model, aiKeySessionOnly: sessionOnly });
    if (keyInput.value.trim()) setAiKey(keyInput.value, sessionOnly);
    else if (getAiKey()) setAiKey(getAiKey(), sessionOnly);
    keyInput.value = "";
    keyInput.placeholder = getAiKey() ? "已保存 Key（留空保留）" : "API Key（本地模型可不填）";
    cfgForm.hidden = true;
    cfgBtn.setAttribute("aria-expanded", "false");
    showToast("AI 配置已保存");
    if (!currentText) showIdleHint();
  });

  explainBtn.addEventListener("click", () => runMode("explain", false));
  optionsBtn.addEventListener("click", () => runMode("options", false));
  regenBtn.addEventListener("click", () => {
    if (currentMode) runMode(currentMode, true);
  });
  stopBtn.addEventListener("click", () => {
    if (controller) controller.abort();
  });

  saveSelBtn.addEventListener("click", () => {
    const selected = (window.getSelection ? window.getSelection().toString() : "").trim();
    if (!selected) {
      showToast("请先划选 AI 讲解或解析中的文字");
      return;
    }
    const res = storage.addQuestionNote(question.id, selected);
    if (res.ok) {
      showToast(res.duplicate ? "该内容已在收藏中" : "已存入本题收藏");
      renderPoints();
    } else if (res.reason === "limit") {
      showToast("单题最多收藏 50 条知识点");
    }
  });

  const onStorageChange = () => {
    if (!disposed && currentText) renderPoints();
  };
  window.addEventListener("os-exercises:changed", onStorageChange);

  restoreCached();

  return () => {
    disposed = true;
    if (controller) {
      controller.abort();
      controller = null;
    }
    window.removeEventListener("os-exercises:changed", onStorageChange);
  };
}
