/** 本地笔记库、阅读器与题卡共用同一套文件和标题定位。 */
import * as storage from "./storage.js";
import {
  checkNotesHealth, getNoteFile, getNoteSection, searchLocalNotes, noteAssetUrl, obsidianDeepLink,
} from "./notes-client.js";
import { headingSlug, renderObsidianMarkdown, bindMarkdownInteractions } from "./markdown.js";
import { renderMath } from "./math.js";
import { navigate, notesHash, questionHash, topicHash, queueHash } from "./router.js";
import { getPrefs, saveSettings } from "./settings.js";
import { showToast } from "./toast.js";
import { completedChapters } from "./tiers.js";

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function button(text, cls = "btn small") {
  const node = el("button", cls, text);
  node.type = "button";
  return node;
}

function link(text, href, cls = "btn small") {
  if (!href) {
    const disabled = button(text, cls);
    disabled.disabled = true;
    return disabled;
  }
  const a = el("a", cls, text);
  a.href = href;
  return a;
}

function resolveNote(meta, key) {
  const chapter = meta.chapters.find(c => String(c.id) === String(key) || c.file === key);
  return { chapter, file: chapter?.file || key, id: chapter?.id || key };
}

function decode(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function renderDocument(root, markdown, meta, file, onNavigate) {
  const { html, headings } = renderObsidianMarkdown(markdown, {
    resolveAssetUrl: path => /^https?:\/\//i.test(path) ? path : noteAssetUrl(decode(path)),
    resolveInternalLink(path) {
      const [name, anchor] = path.split("#");
      const noteFile = decode(name).replace(/^\.\//, "") || file;
      const section = anchor ? headingSlug(decode(anchor)) : "";
      return { href: notesHash(resolveNote(meta, noteFile).id, { section }), noteFile, section };
    },
  });
  root.innerHTML = html;
  renderMath(root);
  const dispose = bindMarkdownInteractions(root, { onInternalNav: onNavigate });
  const nodes = root.querySelectorAll(".md-heading");
  return { dispose, entries: headings.map((h, i) => ({ ...h, node: nodes[i] })) };
}

function locate(entries, section, line) {
  const exact = section && (entries.find(h => h.slug === section)
    || entries.find(h => headingSlug(h.title.replace(/（[^）]+）$/, "")) === section));
  if (exact) return exact;
  if (!Number(line)) return null;
  return entries.reduce((best, h) =>
    !best || Math.abs(h.line - line) < Math.abs(best.line - line) ? h : best, null);
}

function scroller(signal, pane) {
  let timer, last;
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  return entry => {
    if (!entry || signal.aborted) return;
    const { node } = entry;
    for (let p = node.parentElement; p; p = p.parentElement) {
      if (p.tagName === "DETAILS") p.open = true;
    }
    clearTimeout(timer);
    last?.classList.remove("is-flash-highlight");
    last = node;
    if (pane) {
      const top = node.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
      pane.scrollTo({ top: Math.max(0, top - 12), behavior: "smooth" });
    } else {
      node.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    node.classList.add("is-flash-highlight");
    timer = setTimeout(() => node.classList.remove("is-flash-highlight"), 1800);
  };
}

function practice(chapter) {
  return link("去刷本章题", "#/ch/" + encodeURIComponent(chapter.id), "btn primary small");
}

function mastered(q) {
  const answer = storage.getAnswer(q.id);
  return answer?.correct === true || answer?.selfAssessment === "got";
}

function offlineCard(message, retry, signal) {
  const card = el("section", "card notes-offline");
  const reconnect = button("重新连接");
  reconnect.addEventListener("click", retry, { signal });
  card.append(el("h3", "", message), el("p", "sub",
    "在项目目录运行 .\\scripts\\start.ps1 启动本机只读服务，或运行 .\\scripts\\install-autostart.ps1 配置登录自启。"), reconnect);
  return card;
}

function overview(container, params, { meta, index }, health, signal, retry) {
  const hero = el("section", "card notes-hero");
  const bar = el("div", "notes-search-bar");
  const input = el("input", "notes-search-input");
  bar.append(input);
  input.type = "search";
  input.placeholder = "搜索笔记标题或全文…";
  input.setAttribute("aria-label", "搜索本地笔记");
  input.value = params.q || "";
  input.disabled = !health.available;
  const results = el("div", "notes-search-results");
  results.setAttribute("aria-live", "polite");
  const header = el("div", "notes-hero-head");
  header.append(el("h1", "", "Obsidian 本地笔记库"), el("span", "badge notes-status " + (health.available ? "online" : "offline"),
    health.available ? `已实时直连 Obsidian · ${health.fileCount} 篇` : "本地服务未连接"));
  hero.append(header, bar, results);
  if (!health.available) {
    const reconnect = button("重新连接");
    reconnect.addEventListener("click", retry, { signal });
    bar.append(reconnect);
  }
  let timer, version = 0;
  function search() {
    const q = input.value.trim(), request = ++version;
    clearTimeout(timer);
    results.replaceChildren();
    results.hidden = !q || !health.available;
    if (!q || !health.available) return;
    results.textContent = "正在搜索…";
    timer = setTimeout(async () => {
      const hits = await searchLocalNotes(q);
      if (signal.aborted || request !== version) return;
      results.textContent = hits.length ? "" : "未找到匹配的笔记";
      for (const hit of hits) {
        const id = resolveNote(meta, hit.file).id;
        const a = link("", notesHash(id, { section: hit.slug, line: hit.headingLine || hit.line }), "notes-search-hit");
        a.append(el("strong", "notes-search-hit-title", hit.heading), el("small", "", " · " + hit.file),
          el("p", "notes-search-hit-snippet", hit.snippet));
        results.append(a);
      }
    }, 180);
  }
  input.addEventListener("input", search, { signal });
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  search();

  const grid = el("div", "notes-grid");
  const completed = completedChapters(meta);
  for (const chapter of meta.chapters) {
    const { id, title, titleZh, file } = chapter;
    const questions = index.questions.filter(q => String(q.ch) === String(id));
    const count = questions.filter(mastered).length;
    const card = el("article", "card note-chapter-card");
    const progress = el("progress", "note-progress");
    progress.max = questions.length || 1;
    progress.value = count;
    progress.setAttribute("aria-label", "已掌握题数");
    const actions = el("div", "actions note-card-actions");
    actions.append(link("在线阅读", health.available && notesHash(id), "btn small primary"),
      link("Obsidian 打开", obsidianDeepLink(file, meta)), practice(chapter));
    card.append(el("span", "badge", `第 ${id} 章${completed.has(String(id)) ? " · 已学" : ""}`),
      el("h2", "", titleZh), el("p", "sub", title), el("small", "note-file", file),
      el("p", "", `关联 ${questions.length} 题 · 已掌握 ${count}/${questions.length}`), progress, actions);
    grid.append(card);
  }
  container.replaceChildren(hero, grid);
}

function attachQuestions(entries, chapter, { topics, index }, signal) {
  if (!chapter) return;
  const byLine = new Map(entries.map(h => [h.line, h]));
  const bySlug = new Map(entries.map(h => [h.slug, h]));
  const byTopic = new Map();
  for (const q of index.questions) {
    for (const id of q.topics) {
      if (!byTopic.has(id)) byTopic.set(id, []);
      byTopic.get(id).push(q);
    }
  }
  for (const topic of topics.values()) {
    if (String(topic.chapterId) !== String(chapter.id) || !byTopic.has(topic.id)) continue;
    const atLine = byLine.get(Number(topic.noteLine)), slug = headingSlug(topic.title);
    const atLineMatches = atLine && (headingSlug(atLine.title) === slug
      || headingSlug(atLine.title.replace(/（[^）]+）$/, "")) === slug);
    const entry = atLineMatches ? atLine
      : bySlug.get(slug) || locate(entries, slug) || atLine;
    if (!entry) continue;
    entry.topicIds ??= [];
    entry.topicIds.push(topic.id);
    entry.questions ??= new Set();
    byTopic.get(topic.id).forEach(q => entry.questions.add(q));
  }
  for (const entry of entries) {
    if (!entry.questions) continue;
    const questions = [...entry.questions];
    const count = questions.length;
    const wrong = questions.filter(q => storage.getAnswer(q.id)?.correct === false);
    const pill = button(`关联 ${count} 题 · 掌握 ${questions.filter(mastered).length}/${count}`
      + (wrong.length ? ` · 错 ${wrong.length} 题` : ""), "note-topic-pill");
    pill.setAttribute("aria-expanded", "false");
    pill.classList.toggle("has-wrong", wrong.length > 0);
    entry.node.append(pill);
    let drawer;
    pill.addEventListener("click", () => {
      if (!drawer) {
        drawer = el("div", "note-topic-drawer");
        drawer.hidden = true;
        const queue = list => queueHash({ mode: "ids", ids: list.map(q => q.id).join(","), title: entry.title });
        const target = entry.topicIds.length === 1 ? topicHash(entry.topicIds[0]) : queue(questions);
        const actions = el("div", "note-topic-drawer-head");
        actions.append(link(`专项刷这 ${count} 道题 →`, target, "btn small primary"),
          link("只刷本节错题", wrong.length && queue(wrong)));
        drawer.append(actions);
        for (const q of questions) {
          const answer = storage.getAnswer(q.id);
          const state = mastered(q) ? "right" : answer?.correct === false ? "wrong" : answer ? "review" : "todo";
          const a = link("", questionHash(q.id), "note-topic-question qitem");
          const dot = el("span", "note-status-dot is-" + state, "●");
          dot.style.color = { right: "var(--ok)", wrong: "var(--bad)", review: "var(--warn)", todo: "var(--text-dim)" }[state];
          dot.title = { right: "已掌握", wrong: "答错", review: "待复习", todo: "未答" }[state];
          a.append(dot, el("span", "txt", q.stem || q.label || q.id));
          drawer.append(a);
        }
        entry.node.after(drawer);
      }
      drawer.hidden = !drawer.hidden;
      pill.setAttribute("aria-expanded", String(!drawer.hidden));
    }, { signal });
  }
}

function reader(container, params, ctx, note, content, refresh, signal) {
  const { meta } = ctx, { chapter, file } = note;
  const shell = el("div", "notes-reader-shell");
  const toolbar = el("div", "notes-toolbar");
  const select = el("select", "notes-chapter-select");
  select.setAttribute("aria-label", "切换章节");
  if (!chapter) select.add(new Option(file, file));
  for (const c of meta.chapters) select.add(new Option(`${c.id} · ${c.titleZh} ${c.title}`, c.id));
  select.value = String(note.id);
  select.addEventListener("change", () => navigate(notesHash(select.value)), { signal });
  const chapters = el("div", "notes-toolbar-group");
  chapters.append(link("返回笔记库", notesHash()), select);
  toolbar.append(chapters);
  const pos = meta.chapters.indexOf(chapter);
  if (chapter) {
    const prev = meta.chapters[pos - 1], next = meta.chapters[pos + 1];
    chapters.append(link("上一章", prev && notesHash(prev.id)), link("下一章", next && notesHash(next.id)));
  }
  const article = el("article", "card notes-article md-content");
  article.dataset.fontSize = getPrefs().notesFontSize;
  const sizes = el("div", "seg notes-font-sizes");
  for (const [size, label] of [["sm", "A-"], ["md", "A"], ["lg", "A+"]]) {
    const btn = button(label, "btn small");
    btn.classList.toggle("is-active", article.dataset.fontSize === size);
    btn.setAttribute("aria-pressed", String(article.dataset.fontSize === size));
    btn.addEventListener("click", () => {
      article.dataset.fontSize = size;
      for (const other of sizes.children) {
        other.classList.toggle("is-active", other === btn);
        other.setAttribute("aria-pressed", String(other === btn));
      }
      saveSettings({ notesFontSize: size });
    }, { signal });
    sizes.append(btn);
  }
  const reload = button("刷新笔记");
  const tools = el("div", "notes-toolbar-group");
  toolbar.append(tools);
  tools.append(sizes, reload);
  if (chapter) tools.append(practice(chapter));
  const open = link("在 Obsidian 中打开", obsidianDeepLink(file, meta));
  tools.append(open);
  const { entries, dispose } = renderDocument(article, content, meta, file, ({ noteFile, section }) => {
    navigate(notesHash(resolveNote(meta, noteFile || file).id, { section }));
  });
  signal.addEventListener("abort", dispose, { once: true });
  attachQuestions(entries, chapter, ctx, signal);
  const toc = el("nav", "card notes-toc-panel");
  const tocList = el("div", "notes-toc-list");
  toc.append(el("h3", "", "本章大纲"), tocList);
  const scroll = scroller(signal);
  let current, active;
  function activate(entry) {
    if (!entry || entry === current) return;
    current = entry;
    if (open.tagName === "A") open.href = obsidianDeepLink(file, meta, current.title);
    const target = entry.toc || entry.parentToc;
    if (active === target) return;
    active?.classList.remove("is-active");
    active?.removeAttribute("aria-current");
    active = target;
    active?.classList.add("is-active");
    active?.setAttribute("aria-current", "location");
    if (active && toc.scrollHeight > toc.clientHeight) {
      const rect = active.getBoundingClientRect(), bounds = toc.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) toc.scrollTop += rect.top - bounds.top - 50;
    }
  }
  let parent;
  for (const h of entries) {
    if (h.level === 1) parent = null;
    if (h.level !== 2 && h.level !== 3) {
      h.parentToc = parent;
      continue;
    }
    const btn = link(h.title, notesHash(note.id, { section: h.slug, line: h.line }), "notes-toc-link lvl-" + h.level);
    btn.dataset.level = h.level;
    btn.dataset.slug = h.slug;
    if (h.questions) btn.append(el("span", "notes-toc-qcount", h.questions.size));
    btn.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      activate(h);
      scroll(h);
    }, { signal });
    tocList.append(btn);
    parent = h.toc = btn;
  }
  shell.append(article, toc);
  container.replaceChildren(toolbar, shell);
  reload.addEventListener("click", async () => {
    reload.disabled = true;
    try { await refresh(current); } finally { reload.disabled = false; }
  }, { signal });
  function sync() {
    const top = Math.max(140, toolbar.getBoundingClientRect().bottom + 20);
    let visible = entries[0];
    for (const entry of entries) {
      if (!entry.node.getClientRects().length) continue;
      if (entry.node.getBoundingClientRect().top > top) break;
      visible = entry;
    }
    activate(visible);
  }
  let frame;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = null; sync(); });
  }
  window.addEventListener("scroll", schedule, { passive: true, capture: true, signal });
  window.addEventListener("resize", schedule, { signal });
  signal.addEventListener("abort", () => cancelAnimationFrame(frame), { once: true });
  const target = locate(entries, params.section, params.line);
  if (target) {
    activate(target);
    frame = requestAnimationFrame(() => { frame = null; scroll(target); });
  } else sync();
}

export async function renderNotesPage(container, params, ctx, isCurrent = () => true) {
  const note = resolveNote(ctx.meta, params.chapterId);
  let view = new AbortController(), revision = 0;
  const dispose = () => { revision++; view.abort(); };
  async function load(force = false, current) {
    const version = ++revision;
    const valid = () => !view.signal.aborted && version === revision && isCurrent();
    const health = await checkNotesHealth(force && !current);
    if (!valid()) return;
    let doc, error;
    if (params.chapterId && health.available) {
      try { doc = await getNoteFile(note.file, { force }); } catch (e) { error = e.message; }
      if (!valid()) return;
      if (!doc && current) return showToast(error);
    }
    view.abort();
    view = new AbortController();
    const { signal } = view;
    const retry = () => load(true);
    if (!params.chapterId) return overview(container, params, ctx, health, signal, retry);
    if (!doc) {
      const card = offlineCard(error || "本机笔记服务未连接", retry, signal);
      card.append(link("Obsidian 打开", obsidianDeepLink(note.file, ctx.meta)), link("返回笔记库", notesHash()));
      if (note.chapter) card.append(practice(note.chapter));
      container.replaceChildren(card);
      return;
    }
    const target = current ? { section: current.slug, line: current.line } : params;
    reader(container, target, ctx, note, doc.content, entry => load(true, entry), signal);
    if (force) showToast("已从本机重新读取笔记");
  }
  await load();
  return dispose;
}

export function mountNotesPane(host, { question, meta, topics, initialTopicId = "", onAskAiSelection } = {}) {
  const related = (question.topicIds || question.topics || []).map(id => topics.get(id)).filter(Boolean);
  const head = el("div", "notes-pane-head");
  const body = el("div", "notes-pane-body md-content");
  const tabs = el("div", "notes-pane-topics");
  const actions = el("div", "notes-pane-controls");
  head.append(tabs, actions);
  host.replaceChildren(head, body);
  const controller = new AbortController();
  const { signal } = controller;
  let view, mode = "section", focus;
  const topicButtons = new Map();
  for (const topic of related) {
    const btn = button(topic.title, "notes-pane-topic-btn");
    btn.addEventListener("click", () => focusTopic(topic.id), { signal });
    tabs.append(btn);
    topicButtons.set(topic.id, btn);
  }
  const modes = el("div", "seg notes-pane-modes");
  const sectionBtn = button("仅看本节"), fullBtn = button("整章原文");
  modes.append(sectionBtn, fullBtn);
  sectionBtn.addEventListener("click", () => { mode = "section"; show(focus); }, { signal });
  fullBtn.addEventListener("click", () => { mode = "full"; show(focus); }, { signal });

  function selectionButton(label, cls, callback) {
    const btn = button(label, "btn small " + cls);
    btn.addEventListener("mousedown", e => e.preventDefault(), { signal });
    btn.addEventListener("click", () => {
      const selection = window.getSelection();
      if (!selection || !body.contains(selection.anchorNode) || !body.contains(selection.focusNode)
        || !selection.toString().trim()) return showToast("请先在笔记正文中选中文字");
      callback(selection.toString().trim());
    }, { signal });
    return btn;
  }
  const save = selectionButton("存选中内容", "notes-pane-save-sel", text => {
    if (text.length > 2000) return showToast("每条收藏最多 2000 字，请缩短选区");
    const result = storage.addQuestionNote(question.id, text);
    if (!result.ok) return showToast(result.reason === "limit" ? "本题收藏已达 50 条上限" : "无法保存选中内容");
    showToast(result.duplicate ? "本题已收藏这段内容" : storage.isPersistent() ? "已存入本题收藏" : "已临时收藏，刷新后将丢失");
  });
  const ask = onAskAiSelection && selectionButton("问 AI", "notes-pane-ask-sel", onAskAiSelection);

  function focusTopic(id) {
    const topic = topics.get(id) || related[0];
    const chapter = resolveNote(meta, topic?.chapterId || question.primaryChapterId || question.ch);
    mode = topic ? "section" : "full";
    show({ file: topic?.noteFile || chapter.file, section: topic ? headingSlug(topic.title) : "",
      line: topic?.noteLine, title: topic?.title, topicId: topic?.id });
  }

  async function show(target, retry = false) {
    if (signal.aborted) return;
    view?.abort();
    view = new AbortController();
    const local = view.signal;
    focus = target;
    const { file, section, line, title, topicId } = target;
    const id = resolveNote(meta, file).id;
    for (const [key, btn] of topicButtons) btn.classList.toggle("is-active", key === topicId);
    sectionBtn.disabled = !(title || line);
    sectionBtn.classList.toggle("is-active", mode === "section");
    fullBtn.classList.toggle("is-active", mode === "full");
    sectionBtn.setAttribute("aria-pressed", String(mode === "section"));
    fullBtn.setAttribute("aria-pressed", String(mode === "full"));
    const open = link("Obsidian 打开", obsidianDeepLink(file, meta, title));
    actions.replaceChildren(modes, open, link("全屏阅读", notesHash(id, { section, line })), save);
    if (ask) actions.append(ask);
    body.textContent = "正在读取本地笔记…";
    body.scrollTop = 0;
    const health = await checkNotesHealth(retry);
    if (local.aborted) return;
    function fallback(message) {
      const card = offlineCard(message, () => show(target, true), local);
      for (const t of related) {
        const href = obsidianDeepLink(t.noteFile, meta, t.title);
        card.append(href ? link(t.title, href, "btn small notes-pane-offline-topic") : el("p", "", t.title));
      }
      body.replaceChildren(card);
    }
    if (!health.available) return fallback("本机笔记服务未连接，可在 Obsidian 中查看本题知识点");
    try {
      const snippet = mode === "section" && await getNoteSection(file, { line, title });
      if (local.aborted) return;
      const partial = Boolean(snippet?.markdown?.trim());
      const content = partial ? snippet.markdown : (await getNoteFile(file, { force: retry })).content;
      if (local.aborted) return;
      const { entries, dispose } = renderDocument(body, content, meta, file, ({ noteFile, section }) => {
        mode = "full";
        show({ file: noteFile || file, section });
      });
      local.addEventListener("abort", dispose, { once: true });
      const entry = partial ? entries[0] : locate(entries, section, line);
      const actualTitle = entry?.title || title || "";
      open.replaceWith(link("Obsidian 打开", obsidianDeepLink(file, meta, actualTitle)));
      if (!partial) {
        fullBtn.classList.add("is-active");
        sectionBtn.classList.remove("is-active");
        fullBtn.setAttribute("aria-pressed", "true");
        sectionBtn.setAttribute("aria-pressed", "false");
        const scroll = scroller(local, body);
        const frame = requestAnimationFrame(() => scroll(entry));
        local.addEventListener("abort", () => cancelAnimationFrame(frame), { once: true });
      } else if (snippet.truncated) {
        body.append(el("p", "sub", "本节内容较长，切换到整章原文可继续阅读。"));
      }
    } catch (error) {
      if (!local.aborted) fallback(error.message);
    }
  }

  host._focusTopic = focusTopic;
  focusTopic(initialTopicId);
  return () => {
    controller.abort();
    view?.abort();
    if (host._focusTopic === focusTopic) delete host._focusTopic;
  };
}
