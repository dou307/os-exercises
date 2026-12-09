/** 手动主题切换：跟随系统 -> 浅色 -> 深色 -> 跟随系统。 */

const THEME_KEY = "os-exercises:theme";
const MODES = [
  { mode: "system", icon: "◐", label: "跟随系统" },
  { mode: "light", icon: "☀", label: "浅色模式" },
  { mode: "dark", icon: "☾", label: "深色模式" },
];

function readTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

function writeTheme(mode) {
  try {
    if (mode === "light" || mode === "dark") localStorage.setItem(THEME_KEY, mode);
    else localStorage.removeItem(THEME_KEY);
  } catch {}
}

function applyTheme(mode) {
  if (mode === "light" || mode === "dark") {
    document.documentElement.dataset.theme = mode;
  } else {
    delete document.documentElement.dataset.theme;
  }
  const info = MODES.find((m) => m.mode === mode) || MODES[0];
  const btn = document.getElementById("themeToggle");
  if (btn) {
    const iconSpan = btn.querySelector('[aria-hidden="true"]');
    const srSpan = btn.querySelector(".sr-only");
    const tip = `主题：${info.label}（点击切换）`;
    if (iconSpan) iconSpan.textContent = info.icon;
    if (srSpan) srSpan.textContent = tip;
    btn.title = tip;
    btn.setAttribute("aria-label", tip);
  }
  return info.label;
}

export function cycleTheme() {
  const current = readTheme();
  const idx = MODES.findIndex((m) => m.mode === current);
  const next = MODES[(idx + 1) % MODES.length].mode;
  writeTheme(next);
  return applyTheme(next);
}

export function initTheme() {
  applyTheme(readTheme());
  const btn = document.getElementById("themeToggle");
  if (btn && !btn.dataset.themeBound) {
    btn.dataset.themeBound = "1";
    btn.addEventListener("click", () => {
      cycleTheme();
    });
  }
}
