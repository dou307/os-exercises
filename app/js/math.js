/**
 * 公式渲染：把题干、解析、AI 讲解与本地笔记里的 `\( … \)`、`\[ … \]`、`$$ … $$`、`$ … $` 交给本地 KaTeX。
 *
 * 仅处理文本节点，跳过 code/pre/script/style/textarea/.katex，不破坏既有 HTML 结构。
 */

const PATTERN = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|(?<!\\)\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\$)/;

function shouldSkip(node) {
  let parent = node.parentNode;
  while (parent && parent.nodeType === 1) {
    const tag = parent.tagName;
    if (tag === "CODE" || tag === "PRE" || tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA" || tag === "NOSCRIPT") {
      return true;
    }
    if (parent.classList && parent.classList.contains("katex")) {
      return true;
    }
    parent = parent.parentNode;
  }
  return false;
}

export function renderMath(root) {
  if (!root || !window.katex) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  const targets = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const val = node.nodeValue;
    if (!val) continue;
    if (val.indexOf("\\(") === -1 && val.indexOf("\\[") === -1 && val.indexOf("$") === -1) continue;
    if (shouldSkip(node)) continue;
    targets.push(node);
  }
  targets.forEach(replaceNode);
}

function replaceNode(node) {
  const text = node.nodeValue;
  if (!PATTERN.test(text)) return;
  const fragment = document.createDocumentFragment();
  let rest = text;
  let guard = 0;
  while (rest && guard < 300) {
    guard += 1;
    const match = PATTERN.exec(rest);
    if (!match) break;
    if (match.index > 0) fragment.appendChild(document.createTextNode(rest.slice(0, match.index)));
    const display = match[2] !== undefined || match[3] !== undefined;
    const tex = match[1] !== undefined
      ? match[1]
      : (match[2] !== undefined ? match[2] : (match[3] !== undefined ? match[3] : match[4]));
    const span = document.createElement("span");
    span.className = display ? "math-display" : "math-inline";
    try {
      window.katex.render(tex, span, { throwOnError: false, displayMode: display });
    } catch {
      span.textContent = match[0];
    }
    fragment.appendChild(span);
    rest = rest.slice(match.index + match[0].length);
  }
  if (rest) fragment.appendChild(document.createTextNode(rest));
  node.parentNode.replaceChild(fragment, node);
}
