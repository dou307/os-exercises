import { openImageLightbox } from "./notes-client.js";

// 与 serve.py 的 heading_slug 保持一致（Python 的 \w 包括 Unicode 字母和数字）。
export function headingSlug(title) {
  return String(title).replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~]/g, "").trim().toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, "")
    .replace(/\s+/g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "") || "section";
}

function escape(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function safeUrl(value, image = false) {
  try {
    const url = new URL(value, "https://local.invalid/");
    return ["http:", "https:"].includes(url.protocol) || (!image && url.protocol === "mailto:");
  } catch {
    return false;
  }
}

const fence = /^\s*(`{3,}|~{3,})\s*(\S*)/;
const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const quote = /^\s*> ?/;
const item = /^([ \t]*)([-+*]|\d+[.)])\s+(.*)$/;
const rule = /^\s*(?:-{3,}|\*{3,})\s*$/;
const icons = { abstract: "☷", info: "ⓘ", tip: "✦", warning: "⚠", note: "✎", example: "☰", question: "?", bug: "⚙" };
const math = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$[^\s$](?:[^$\n]*?[^\s$])?\$(?!\$)/;
const code = /`+[^`\n]+`+/;
const wiki = /!\[\[([^\]\n|]+)(?:\|(\d+))?\]\]/;
const link = /(!?)\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|((?:[^()\n]|\([^()\n]*\))+))\s*\)/;
const allowed = /<\/?(?:u|kbd)>|<br\s*\/?>/i;
const tokens = new RegExp([code, math, wiki, link, allowed].map(re => re.source).join("|"), "gi");

function inlineRenderer(options) {
  function figure(path, alt, width) {
    if (!safeUrl(path, true)) return escape(alt);
    const src = options.resolveAssetUrl ? options.resolveAssetUrl(path) : path;
    if (!src || !safeUrl(src, true)) return escape(alt);
    const style = width ? ` style="width:min(${width}px,100%)"` : "";
    return `<figure class="md-figure"><img class="md-img" src="${escape(src)}" alt="${escape(alt)}" loading="lazy" data-lightbox="true"${style}></figure>`;
  }

  function anchor(path, label) {
    const text = inline(label);
    if (!safeUrl(path)) return text;
    const internal = /^(?![a-z][\w+.-]*:|\/\/)(?:#|[^#]+\.md(?:#|$))/i.test(path);
    const target = internal ? options.resolveInternalLink?.(path) : null;
    const href = target?.href ?? path;
    if (!safeUrl(href)) return text;
    let attrs = "";
    if (internal && !target?.external) {
      const [file, section = ""] = path.split("#");
      attrs = ` data-note-file="${escape(target?.noteFile ?? file)}" data-note-section="${escape(target?.section ?? section)}"`;
    } else {
      attrs = ' target="_blank" rel="noopener noreferrer"';
    }
    return `<a href="${escape(href)}"${attrs}>${text}</a>`;
  }

  // 先取出公式、代码与链接，强调符只处理剩下的转义文本。占位符只替换一次。
  function inline(source) {
    const saved = [];
    const plain = source.replace(tokens, (raw, path, width, image, label, angled, url) => {
      let html;
      if (path !== undefined) html = figure(path, path.split("/").pop(), width);
      else if (label !== undefined) {
        const dest = (angled ?? url).trim();
        html = image ? figure(dest, label) : anchor(dest, label);
      } else if (raw.startsWith("`")) html = "<code>" + escape(raw.replace(/^`+|`+$/g, "")) + "</code>";
      else if (raw.startsWith("<")) html = raw;
      else html = escape(raw);
      return "\0" + (saved.push(html) - 1) + "\0";
    });
    return escape(plain)
      .replace(/\*\*([^\n]+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
      .replace(/~~([^\n]+?)~~/g, "<del>$1</del>")
      .replace(/==([^\n]+?)==/g, "<mark>$1</mark>")
      .replace(/ {2,}\n/g, "<br>")
      .replace(/\0(\d+)\0/g, (_, i) => saved[i]);
  }
  return inline;
}

// 表格中的公式、图片宽度、代码和转义竖线不分列。
function cells(row) {
  const protectedParts = [];
  const pattern = new RegExp([code, math, wiki, /\\\|/].map(re => re.source).join("|"), "g");
  return row.trim().replace(pattern, raw => "\0" + (protectedParts.push(raw === "\\|" ? "|" : raw) - 1) + "\0")
    .replace(/^\||\|$/g, "").split("|")
    .map(cell => cell.trim().replace(/\0(\d+)\0/g, (_, i) => protectedParts[i]));
}

function sourceLines(markdown) {
  let comment = false, marker = "";
  return String(markdown).replaceAll("\0", "�").split(/\r\n?|\n/).map((text, i) => {
    if (!comment && fence.test(text)) {
      const char = text.trim()[0];
      marker = marker === char ? "" : marker || char;
    }
    if (!marker) {
      let rest = text;
      text = "";
      while (rest) {
        const at = rest.indexOf(comment ? "-->" : "<!--");
        if (at < 0) {
          if (!comment) text += rest;
          break;
        }
        if (!comment) text += rest.slice(0, at);
        rest = rest.slice(at + (comment ? 3 : 4));
        comment = !comment;
      }
    }
    return { text, line: i + 1 };
  });
}

export function renderObsidianMarkdown(markdown, options = {}) {
  const inline = inlineRenderer(options);
  const headings = [];
  const counts = new Map();

  function blocks(rows, depth = 0) {
    if (depth > 64) return escape(rows.map(r => r.text).join("\n"));
    const output = [];
    let i = 0;
    const nested = group => blocks(group, depth + 1);
    function isTable(n) {
      const sep = rows[n + 1]?.text;
      return rows[n].text.includes("|") && sep?.includes("|") && cells(sep).every(c => /^:?-+:?$/.test(c));
    }
    function startsBlock(n) {
      const { text } = rows[n];
      return !text.trim() || fence.test(text) || heading.test(text) || quote.test(text)
        || rule.test(text) || item.test(text) || isTable(n) || /^\s*(?:\$\$|\\\[)/.test(text);
    }

    while (i < rows.length) {
      const { text, line } = rows[i++];
      if (!text.trim()) continue;
      const start = text.match(fence);
      if (start) {
        const end = new RegExp("^\\s*" + start[1][0] + "{" + start[1].length + ",}\\s*$");
        const body = [];
        while (i < rows.length && !end.test(rows[i].text)) body.push(rows[i++].text);
        if (i < rows.length) i++;
        output.push(`<div class="md-code-block"><div class="md-code-head"><span class="md-code-lang">${escape(start[2] || "代码")}</span><button type="button" class="md-copy-btn">复制</button></div><pre><code>${escape(body.join("\n"))}</code></pre></div>`);
        continue;
      }
      if (quote.test(text)) {
        const group = [];
        i--;
        while (i < rows.length && quote.test(rows[i].text)) {
          const row = rows[i++];
          group.push({ ...row, text: row.text.replace(quote, "") });
        }
        const callout = group[0].text.match(/^\[!([a-z][a-z0-9-]*)\]([+-]?)\s*(.*)$/i);
        if (!callout) {
          output.push(`<blockquote>${nested(group)}</blockquote>`);
          continue;
        }
        const type = callout[1].toLowerCase(), toggle = callout[2];
        const tag = toggle ? "details" : "div", head = toggle ? "summary" : "div";
        const icon = Object.hasOwn(icons, type) ? icons[type] : "✦";
        output.push(`<${tag} class="md-callout is-${type}"${toggle === "+" ? " open" : ""}><${head} class="md-callout-title"><span class="md-callout-icon">${icon}</span><span>${inline(callout[3] || type)}</span></${head}><div class="md-callout-body">${nested(group.slice(1))}</div></${tag}>`);
        continue;
      }
      const h = text.match(heading);
      if (h) {
        const level = h[1].length, title = h[2].trim(), base = headingSlug(title);
        const seen = counts.get(base) || 0;
        counts.set(base, seen + 1);
        const slug = seen ? base + "-" + seen : base;
        headings.push({ level, title, slug, line });
        output.push(`<h${level} id="md-h-${slug}" class="md-heading" data-slug="${slug}" data-line="${line}" data-level="${level}"><span class="md-heading-text">${inline(title)}</span></h${level}>`);
        continue;
      }
      if (rule.test(text)) {
        output.push("<hr>");
        continue;
      }
      if (isTable(i - 1)) {
        const columns = cells(rows[i++].text);
        function tr(row, tag) {
          const values = cells(row);
          return "<tr>" + columns.map((col, n) => {
            const align = col.endsWith(":") ? (col.startsWith(":") ? "center" : "right") : "left";
            return `<${tag} style="text-align:${align}">${inline(values[n] || "")}</${tag}>`;
          }).join("") + "</tr>";
        }
        const body = [];
        while (i < rows.length && rows[i].text.includes("|") && !startsBlock(i)) body.push(tr(rows[i++].text, "td"));
        output.push(`<div class="md-table-wrap"><table class="md-table"><thead>${tr(text, "th")}</thead><tbody>${body.join("")}</tbody></table></div>`);
        continue;
      }

      const first = text.match(item);
      if (first) {
        const indent = first[1].length, ordered = /^\d/.test(first[2]);
        const tag = ordered ? "ol" : "ul";
        const number = parseInt(first[2], 10);
        output.push(ordered && number !== 1 ? `<ol start="${number}">` : `<${tag}>`);
        i--;
        while (i < rows.length) {
          const entry = rows[i].text.match(item);
          if (!entry || entry[1].length !== indent || /^\d/.test(entry[2]) !== ordered) break;
          const task = entry[3].match(/^\[([ xX])\]\s*/);
          const group = [{ line: rows[i++].line, text: entry[3].slice(task?.[0].length || 0) }];
          const padding = indent + entry[2].length + 1;
          while (i < rows.length) {
            const row = rows[i];
            const spaces = row.text.match(/^[ \t]*/)[0].length;
            if (row.text.trim() && spaces <= indent) break;
            group.push({ ...row, text: row.text.slice(Math.min(spaces, padding)) });
            i++;
          }
          const box = task ? `<input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}> ` : "";
          const body = nested(group);
          output.push("<li>" + (body.startsWith("<p>") ? body.replace("<p>", "<p>" + box) : box + body) + "</li>");
        }
        output.push(`</${tag}>`);
        continue;
      }
      const paragraph = [text];
      const delimiter = text.trimStart().startsWith("$$") ? "$$" : text.trimStart().startsWith("\\[") ? "\\]" : "";
      if (delimiter && !text.trimStart().slice(2).includes(delimiter)) {
        const end = rows.findIndex((row, n) => n >= i && row.text.includes(delimiter));
        if (end >= i) while (i <= end) paragraph.push(rows[i++].text);
      } else if (!delimiter) {
        while (i < rows.length && !startsBlock(i)) paragraph.push(rows[i++].text);
      }
      const html = inline(paragraph.join("\n"));
      // figure 不能放入 p，否则浏览器会补出空段落。
      output.push(html.includes("<figure") ? `<div class="md-paragraph">${html}</div>` : `<p>${html}</p>`);
    }
    return output.join("\n");
  }
  return { html: blocks(sourceLines(markdown)), headings };
}

const bindings = new WeakMap();

export function bindMarkdownInteractions(root, { onInternalNav, onImageClick = openImageLightbox } = {}) {
  bindings.get(root)?.();
  const controller = new AbortController();
  const timers = new Map();
  let closeImage;
  root.addEventListener("click", async event => {
    const button = event.target.closest(".md-copy-btn");
    if (button) {
      const text = button.closest(".md-code-block").querySelector("code").textContent;
      let message = "已复制";
      try { await navigator.clipboard.writeText(text); } catch { message = "复制失败，请手动复制"; }
      if (controller.signal.aborted) return;
      button.textContent = message;
      clearTimeout(timers.get(button));
      timers.set(button, setTimeout(() => {
        button.textContent = "复制";
        timers.delete(button);
      }, 1600));
      return;
    }
    const img = event.target.closest('.md-img[data-lightbox="true"]');
    if (img) {
      const result = onImageClick(img.src, img.alt);
      if (typeof result === "function") closeImage = result;
      return;
    }
    const a = event.target.closest("a[data-note-file], a[data-note-section]");
    if (a && onInternalNav && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      onInternalNav({ noteFile: a.dataset.noteFile || "", section: a.dataset.noteSection || "" });
    }
  }, { signal: controller.signal });
  function dispose() {
    if (controller.signal.aborted) return;
    controller.abort();
    timers.forEach(clearTimeout);
    closeImage?.();
    bindings.delete(root);
  }
  bindings.set(root, dispose);
  return dispose;
}
