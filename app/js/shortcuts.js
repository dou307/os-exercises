/** 全局快捷键与帮助弹窗。 */

import { cycleTheme } from "./theme.js";
import { showToast } from "./toast.js";

let helpDialogRef = null;

export function openShortcutsHelp() {
  if (helpDialogRef && typeof helpDialogRef.showModal === "function" && !helpDialogRef.open) {
    helpDialogRef.showModal();
  }
}

export function initShortcuts({ onToggleFocus, onToggleSidebar, onOpenPalette } = {}) {
  if (document.getElementById("helpDialog")) return;

  const dialog = document.createElement("dialog");
  dialog.id = "helpDialog";
  dialog.className = "help-dialog";
  dialog.setAttribute("aria-label", "键盘快捷键");
  dialog.innerHTML = `
    <div class="help-head">
      <div>
        <h2>键盘快捷键</h2>
        <p class="help-sub">全程不离键盘的高效刷题流</p>
      </div>
      <button type="button" class="btn ghost small" id="helpClose">关闭</button>
    </div>
    <div class="help-sections">
      <div class="help-section">
        <h3>全局导航</h3>
        <table class="help-table">
          <tbody>
            <tr><td><kbd>Ctrl</kbd>+<kbd>K</kbd></td><td>打开全局命令面板（搜题 / 搜笔记 / 切章节）</td></tr>
            <tr><td><kbd>/</kbd></td><td>聚焦顶部搜索框</td></tr>
            <tr><td><kbd>z</kbd></td><td>切换沉浸专注模式（隐藏左栏）</td></tr>
            <tr><td><kbd>[</kbd></td><td>折叠 / 展开左侧章节导航</td></tr>
            <tr><td><kbd>t</kbd></td><td>切换主题（跟随系统 / 浅色 / 深色）</td></tr>
            <tr><td><kbd>?</kbd></td><td>打开本快捷键帮助</td></tr>
            <tr><td><kbd>Esc</kbd></td><td>关闭弹窗、抽屉或图片灯箱</td></tr>
          </tbody>
        </table>
      </div>
      <div class="help-section">
        <h3>做题与笔记</h3>
        <table class="help-table">
          <tbody>
            <tr><td><kbd>A</kbd>–<kbd>E</kbd> / <kbd>1</kbd>–<kbd>5</kbd></td><td>选择选项（秒刷模式下直接判分）</td></tr>
            <tr><td><kbd>右键选项</kbd></td><td>排除法：划掉干扰选项</td></tr>
            <tr><td><kbd>Enter</kbd></td><td>提交答案（已提交后再按进入下一题）</td></tr>
            <tr><td><kbd>←</kbd> <kbd>→</kbd> / <kbd>J</kbd> <kbd>K</kbd></td><td>上一题 / 下一题</td></tr>
            <tr><td><kbd>N</kbd></td><td>打开 / 切换本题对应 Obsidian 笔记</td></tr>
            <tr><td><kbd>F</kbd></td><td>收藏 / 取消收藏当前题目</td></tr>
            <tr><td><kbd>E</kbd></td><td>展开解析</td></tr>
            <tr><td><kbd>R</kbd></td><td>重做本题</td></tr>
            <tr><td><kbd>M</kbd></td><td>模拟考试中标记存疑</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
  document.body.appendChild(dialog);
  helpDialogRef = dialog;

  const closeBtn = dialog.querySelector("#helpClose");
  closeBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  const shortcutsBtn = document.getElementById("shortcutsBtn");
  if (shortcutsBtn && !shortcutsBtn.dataset.bound) {
    shortcutsBtn.dataset.bound = "1";
    shortcutsBtn.addEventListener("click", () => openShortcutsHelp());
  }

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector("dialog[open]")) return;
    if (document.querySelector("#cmdPaletteBackdrop:not([hidden])")) return;

    const target = event.target;
    if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;

    if (event.key === "/") {
      const searchInput = document.getElementById("searchInput");
      if (searchInput) {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
      } else if (onOpenPalette) {
        event.preventDefault();
        onOpenPalette("");
      }
      return;
    }

    if (event.key === "?") {
      event.preventDefault();
      openShortcutsHelp();
      return;
    }

    if (!event.shiftKey && event.key === "t") {
      event.preventDefault();
      const label = cycleTheme();
      showToast(`主题：${label}`);
      return;
    }

    if (!event.shiftKey && event.key === "z" && onToggleFocus) {
      event.preventDefault();
      onToggleFocus();
      return;
    }

    if (!event.shiftKey && event.key === "[" && onToggleSidebar) {
      event.preventDefault();
      onToggleSidebar();
    }
  });
}
