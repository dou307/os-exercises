/** 全局快捷键与帮助弹窗。 */

import { cycleTheme } from "./theme.js";
import { showToast } from "./practice.js";

export function initShortcuts() {
  if (document.getElementById("helpDialog")) return;

  const dialog = document.createElement("dialog");
  dialog.id = "helpDialog";
  dialog.className = "help-dialog";
  dialog.setAttribute("aria-label", "键盘快捷键");
  dialog.innerHTML = `
    <div class="help-head">
      <h2>键盘快捷键</h2>
      <button type="button" class="btn ghost small" id="helpClose">关闭</button>
    </div>
    <table class="help-table">
      <tbody>
        <tr><td><kbd>/</kbd></td><td>搜索题目</td></tr>
        <tr><td><kbd>A</kbd>–<kbd>E</kbd> / <kbd>1</kbd>–<kbd>5</kbd></td><td>选择选项</td></tr>
        <tr><td><kbd>Enter</kbd></td><td>提交答案</td></tr>
        <tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>上一题 / 下一题</td></tr>
        <tr><td><kbd>t</kbd></td><td>切换主题（跟随系统 / 浅色 / 深色）</td></tr>
        <tr><td><kbd>?</kbd></td><td>打开本快捷键帮助</td></tr>
        <tr><td><kbd>Esc</kbd></td><td>关闭抽屉或弹窗</td></tr>
      </tbody>
    </table>
  `;
  document.body.appendChild(dialog);

  const closeBtn = dialog.querySelector("#helpClose");
  closeBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector("dialog[open]")) return;

    const target = event.target;
    if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;

    if (event.key === "/") {
      const searchInput = document.getElementById("searchInput");
      if (searchInput) {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      return;
    }

    if (event.key === "?") {
      event.preventDefault();
      if (typeof dialog.showModal === "function") dialog.showModal();
      return;
    }

    if (!event.shiftKey && event.key === "t") {
      event.preventDefault();
      const label = cycleTheme();
      showToast(`主题：${label}`);
    }
  });
}
