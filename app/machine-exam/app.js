/* Main Application for OS Machine Exam Progressive Trainer */
(function () {
  'use strict';

  const STORAGE_KEY = 'os-machine-progress-v1';
  const ASSET_VERSION = '20261225-3';
  const MACHINE_API_HEADERS = { 'X-Machine-Exam-Client': '1' };
  const THEME_KEY = 'os-exercises:theme';
  const LEGACY_THEME_KEY = 'os-machine-theme';
  const BACKEND = {
    base: null,
    reachable: false,
    gccReady: false,
    gcc: ''
  };
  let BUNDLE = null;
  let STATE = {
    route: 'home',
    stageTabs: { 'stage-2': 'learn', 'stage-4': 'learn', 'stage-6': 'mock' },
    activeProblem: { 'stage-3': 'sa-m1-lab2', 'stage-5': 'sa-m2-walk' },
    quizFilter: { 'p-m1': 'all', 'p-m2': 'all' },
    mockMode: 'core', // core (17 items) | timed (12 random core items)
    mockIds: null,
    mockSubmitted: false,
    mockStartedAt: null,
    mockTimerId: null,
    judgeResults: {}
  };

  let PROGRESS = {
    stage1Done: false,
    practiceAnswers: {},   // { qid: { value, correct } }
    mockAnswers: {},       // { qid: value }
    codingDrafts: {},      // { "pid:sidx": code }
    codingPassed: {},      // { "pid:sidx": true }
    stepFillPassed: {},    // { "pid:sidx": true }
    trapsChecked: {},      // { trapId: true }
    mockBestScore: null
  };

  let saveTimer = null;

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ==================== Backend Discovery & Persistence ==================== */
  function isLocalHost() {
    return location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  }

  async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...(options || {}), signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function sanitizeProgress(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    if (typeof raw.stage1Done === 'boolean') out.stage1Done = raw.stage1Done;
    if (raw.mockBestScore === null) {
      out.mockBestScore = null;
    } else if (typeof raw.mockBestScore === 'number' && Number.isInteger(raw.mockBestScore) && raw.mockBestScore >= 0 && raw.mockBestScore <= 100) {
      out.mockBestScore = raw.mockBestScore;
    }
    if (raw.practiceAnswers && typeof raw.practiceAnswers === 'object' && !Array.isArray(raw.practiceAnswers)) {
      const pa = {};
      for (const [k, v] of Object.entries(raw.practiceAnswers)) {
        if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
        if (typeof v.correct !== 'boolean') continue;
        const val = v.value;
        const validVal =
          typeof val === 'string' ||
          (typeof val === 'number' && Number.isInteger(val)) ||
          (Array.isArray(val) && val.every(x => typeof x === 'number' && Number.isInteger(x)));
        if (validVal) pa[k] = { value: val, correct: v.correct };
      }
      out.practiceAnswers = pa;
    }
    if (raw.mockAnswers && typeof raw.mockAnswers === 'object' && !Array.isArray(raw.mockAnswers)) {
      const ma = {};
      for (const [k, v] of Object.entries(raw.mockAnswers)) {
        if (typeof v === 'string' || (typeof v === 'number' && Number.isInteger(v))) {
          ma[k] = v;
        }
      }
      out.mockAnswers = ma;
    }
    if (raw.codingDrafts && typeof raw.codingDrafts === 'object' && !Array.isArray(raw.codingDrafts)) {
      const cd = {};
      for (const [k, v] of Object.entries(raw.codingDrafts)) {
        if (typeof v === 'string' && v.length <= 32768) cd[k] = v;
      }
      out.codingDrafts = cd;
    }
    for (const boolMapKey of ['codingPassed', 'stepFillPassed', 'trapsChecked']) {
      const src = raw[boolMapKey];
      if (src && typeof src === 'object' && !Array.isArray(src)) {
        const cleaned = {};
        for (const [k, v] of Object.entries(src)) {
          if (typeof v === 'boolean') cleaned[k] = v;
        }
        out[boolMapKey] = cleaned;
      }
    }
    return out;
  }

  function loadLocalProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const clean = sanitizeProgress(JSON.parse(raw));
      if (clean) Object.assign(PROGRESS, clean);
    } catch (_) {}
  }

  async function syncProgressFromServer() {
    if (!BACKEND.reachable || BACKEND.base === null) return false;
    try {
      const res = await fetchWithTimeout(`${BACKEND.base}/api/machine-exam/progress`, {
        cache: 'no-store',
        headers: MACHINE_API_HEADERS
      }, 2000);
      if (!res.ok) return false;
      const data = sanitizeProgress(await res.json());
      if (data && Object.keys(data).length > 0) {
        const before = JSON.stringify(PROGRESS);
        const bestScores = [PROGRESS.mockBestScore, data.mockBestScore].filter(v => typeof v === 'number');
        PROGRESS = {
          ...PROGRESS,
          stage1Done: Boolean(PROGRESS.stage1Done === true || data.stage1Done === true),
          mockBestScore: bestScores.length ? Math.max(...bestScores) : null,
          practiceAnswers: { ...(data.practiceAnswers || {}), ...PROGRESS.practiceAnswers },
          mockAnswers: { ...(data.mockAnswers || {}), ...PROGRESS.mockAnswers },
          codingDrafts: { ...(data.codingDrafts || {}), ...PROGRESS.codingDrafts },
          codingPassed: { ...(data.codingPassed || {}), ...PROGRESS.codingPassed },
          stepFillPassed: { ...(data.stepFillPassed || {}), ...PROGRESS.stepFillPassed },
          trapsChecked: { ...(data.trapsChecked || {}), ...PROGRESS.trapsChecked }
        };
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(PROGRESS)); } catch (_) {}
        return JSON.stringify(PROGRESS) !== before;
      }
    } catch (_) {}
    return false;
  }

  function saveProgress() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(PROGRESS)); } catch (_) {}
    if (BACKEND.reachable && BACKEND.base !== null) {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        fetch(`${BACKEND.base}/api/machine-exam/progress`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...MACHINE_API_HEADERS },
          body: JSON.stringify(PROGRESS)
        }).catch(() => {});
      }, 350);
    }
    updateSidebarProgress();
  }

  /* ==================== Lightweight Clean Markdown Renderer ==================== */
  function formatMathText(tex) {
    return escHtml(
      tex
        .replace(/\\text\{([^}]*)\}/g, '$1')
        .replace(/\\texttt\{([^}]*)\}/g, '$1')
        .replace(/\\overline\{([^}]*)\}/g, 'avg($1)')
        .replace(/\\quad/g, '   ')
        .replace(/\\times/g, '×')
        .replace(/\\sim/g, ' ~ ')
        .replace(/\\gg/g, '>>')
        .replace(/\\ll/g, '<<')
        .replace(/\\equiv/g, '≡')
        .replace(/\\log_2/g, 'log₂')
        .replace(/\\&/g, '&')
        .replace(/\^\{([^}]*)\}/g, '^$1')
        .replace(/_\{([^}]*)\}/g, '_$1')
    );
  }

  function renderInline(str) {
    // Protect inline code and inline math BEFORE escHtml so generated <code> tags are never double-escaped
    const tokens = [];
    const stash = (htmlFrag) => {
      const idx = tokens.length;
      tokens.push(htmlFrag);
      return `\u0000TOK${idx}\u0000`;
    };
    let s = str.replace(/`([^`]+)`/g, (_, code) => stash('<code>' + escHtml(code) + '</code>'));
    s = s.replace(/\$([^$\n]+)\$/g, (_, m) => stash('<code>' + formatMathText(m) + '</code>'));
    s = escHtml(s);
    // Bold & italic
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    // Links
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, txt, href) => {
      if (href.startsWith('./') || href.startsWith('#')) {
        return `<a href="#" class="md-internal-link" data-href="${escHtml(href)}">${txt}</a>`;
      }
      return `<a href="${escHtml(href)}" target="_blank" rel="noopener">${txt}</a>`;
    });
    s = s.replace(/\u0000TOK(\d+)\u0000/g, (_, idx) => tokens[Number(idx)]);
    return s;
  }

  function renderMermaidFallback(code) {
    const lines = code.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('stateDiagram') && !l.startsWith('flowchart') && !l.startsWith('subgraph') && l !== 'end');
    return `
      <div class="mermaid-card">
        <div class="mermaid-card-title">状态 / 流程关系图</div>
        <div class="mermaid-flow">
          ${lines.map(l => `<span class="mermaid-step">${escHtml(l.replace(/\[|\]|"/g, ''))}</span>`).join('')}
        </div>
      </div>
    `;
  }

  function renderMarkdown(md) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Preserve inline SVG diagram block (<div class="dia">...</div>)
      if (line.trim().startsWith('<div class="dia">')) {
        const buf = [line];
        i++;
        while (i < lines.length) {
          buf.push(lines[i]);
          if (lines[i].trim() === '</div>') { i++; break; }
          i++;
        }
        out.push(buf.join('\n'));
        continue;
      }

      // Fenced code block
      const fence = line.match(/^```(\w*)/);
      if (fence) {
        const lang = fence[1] || '';
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) {
          buf.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        if (lang === 'mermaid') {
          out.push(renderMermaidFallback(buf.join('\n')));
        } else {
          out.push(`<pre><code class="lang-${escHtml(lang)}">${escHtml(buf.join('\n'))}</code></pre>`);
        }
        continue;
      }

      // Display math $$...$$
      if (line.trim().startsWith('$$') && line.trim().endsWith('$$') && line.trim().length > 4) {
        out.push(`<div class="math-block">${formatMathText(line.trim().slice(2, -2))}</div>`);
        i++;
        continue;
      }

      // Horizontal rule
      if (/^---+\s*$/.test(line.trim())) {
        out.push('<hr>');
        i++;
        continue;
      }

      // Headings
      const hm = line.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        const lvl = hm[1].length;
        out.push(`<h${lvl}>${renderInline(hm[2])}</h${lvl}>`);
        i++;
        continue;
      }

      // Blockquote / Callout
      if (line.startsWith('>')) {
        const qLines = [];
        while (i < lines.length && lines[i].startsWith('>')) {
          qLines.push(lines[i].replace(/^>\s?/, ''));
          i++;
        }
        const first = qLines[0] || '';
        let cls = 'callout';
        let title = '';
        const cm = first.match(/^\*\*\[(INFO|WARNING|DANGER|TIP)\]\s*(.+?)\*\*$/);
        if (cm) {
          const kind = cm[1];
          if (kind === 'WARNING') cls += ' warn';
          else if (kind === 'DANGER') cls += ' danger';
          else if (kind === 'TIP') cls += ' tip';
          title = `<div class="callout-title">${renderInline(cm[2])}</div>`;
          qLines.shift();
        }
        const inner = qLines.filter(l => l.trim() !== '').map(l => `<p style="margin:4px 0;">${renderInline(l.replace(/^>\s?/, ''))}</p>`).join('');
        out.push(`<div class="${cls}">${title}${inner}</div>`);
        continue;
      }

      // Table
      if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
        const headerCells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
          const cells = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
          rows.push(cells);
          i++;
        }
        const thead = '<thead><tr>' + headerCells.map(c => `<th>${renderInline(c)}</th>`).join('') + '</tr></thead>';
        const tbody = '<tbody>' + rows.map(r => '<tr>' + r.map(c => `<td>${renderInline(c).replace(/&lt;br&gt;/gi, '<br>')}</td>`).join('') + '</tr>').join('') + '</tbody>';
        out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push('<li>' + renderInline(lines[i].replace(/^\s*[-*]\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push('<li>' + renderInline(lines[i].replace(/^\s*\d+\.\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ol>' + items.join('') + '</ol>');
        continue;
      }

      // Empty line
      if (!line.trim()) {
        i++;
        continue;
      }

      // Paragraph
      const pBuf = [line];
      i++;
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].startsWith('#') &&
        !lines[i].startsWith('>') &&
        !lines[i].startsWith('```') &&
        !lines[i].trim().startsWith('<div class="dia">') &&
        !/^\s*[-*]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !/^---+\s*$/.test(lines[i].trim())
      ) {
        pBuf.push(lines[i]);
        i++;
      }
      out.push('<p>' + renderInline(pBuf.join(' ')) + '</p>');
    }
    return out.join('\n');
  }

  /* ==================== Stage Completion Metrics ==================== */
  function countPracticeDone(groupId) {
    const items = BUNDLE.practice.items.filter(x => x.g === groupId);
    const correct = items.filter(x => PROGRESS.practiceAnswers[x.id] && PROGRESS.practiceAnswers[x.id].correct).length;
    return { correct, total: items.length };
  }

  function isProblemSolved(pid) {
    const p = BUNDLE.codingProblems.find(x => x.id === pid);
    if (!p) return false;
    return p.steps.every((st, idx) => {
      const k = `${pid}:${idx}`;
      return st.code ? !!PROGRESS.codingPassed[k] : !!PROGRESS.stepFillPassed[k];
    });
  }

  function countCodingDone(groupIds) {
    const list = BUNDLE.codingProblems.filter(p => groupIds.includes(p.id));
    const done = list.filter(p => isProblemSolved(p.id)).length;
    return { done, total: list.length };
  }

  function getStageStatus(stageId) {
    if (stageId === 'stage-1') {
      return { done: !!PROGRESS.stage1Done, label: PROGRESS.stage1Done ? '已完成热身' : '约 15 分钟' };
    }
    if (stageId === 'stage-2') {
      const c = countPracticeDone('p-m1');
      return { done: c.correct >= Math.ceil(c.total * 0.75), label: `随堂 ${c.correct}/${c.total} 题` };
    }
    if (stageId === 'stage-3') {
      const c = countCodingDone(['sa-m1-lab2', 'sa-m1-lab2-real', 'sa-m1-rr-hook', 'sa-m1-ppt-sjf', 'sa-m1-rr']);
      return { done: c.done >= 3, label: `实测 ${c.done}/${c.total} 题` };
    }
    if (stageId === 'stage-4') {
      const c = countPracticeDone('p-m2');
      return { done: c.correct >= Math.ceil(c.total * 0.75), label: `随堂 ${c.correct}/${c.total} 题` };
    }
    if (stageId === 'stage-5') {
      const c = countCodingDone(['sa-m2-walk', 'sa-m2-map', 'sa-m2-ppt-trans']);
      return { done: c.done >= 2, label: `实测 ${c.done}/${c.total} 题` };
    }
    if (stageId === 'stage-6') {
      const trapsDone = BUNDLE.traps.filter(t => PROGRESS.trapsChecked[t.id]).length;
      const done = PROGRESS.mockBestScore !== null || trapsDone >= 10;
      const label = PROGRESS.mockBestScore !== null
        ? `模拟最高 ${PROGRESS.mockBestScore}%`
        : `避坑 ${trapsDone}/${BUNDLE.traps.length}`;
      return { done, label };
    }
    return { done: false, label: '' };
  }

  function getNextUnfinishedStage() {
    for (const s of BUNDLE.stages) {
      if (!getStageStatus(s.id).done) return s.id;
    }
    return 'stage-6';
  }

  /* ==================== Sidebar & Theme ==================== */
  function updateSidebarProgress() {
    if (!BUNDLE) return;
    let doneCount = 0;
    BUNDLE.stages.forEach(s => { if (getStageStatus(s.id).done) doneCount++; });
    const pct = Math.round((doneCount / BUNDLE.stages.length) * 100);
    document.getElementById('sidebarProgressText').textContent = `${doneCount} / ${BUNDLE.stages.length} 关`;
    document.getElementById('sidebarProgressBar').style.width = `${pct}%`;
    renderSidebar();
  }

  function renderSidebar() {
    const nav = document.getElementById('navList');
    const items = [
      { id: 'home', badge: '⌂', title: '路线总览', sub: '12-26 考情与 6 关进度', done: false }
    ].concat(BUNDLE.stages.map(s => {
      const st = getStageStatus(s.id);
      return {
        id: s.id,
        badge: st.done ? '✓' : String(s.num),
        title: `第 ${s.num} 关 · ${s.title.split('·')[0].trim()}`,
        sub: st.label,
        done: st.done
      };
    }));

    nav.innerHTML = items.map(it => `
      <button type="button" class="nav-item ${STATE.route === it.id ? 'active' : ''} ${it.done ? 'done' : ''}" data-route="${it.id}">
        <span class="nav-badge">${it.badge}</span>
        <span class="nav-text">
          <span>${escHtml(it.title)}</span>
          <span class="nav-sub">${escHtml(it.sub)}</span>
        </span>
      </button>
    `).join('');

    nav.querySelectorAll('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => navigate(btn.dataset.route));
    });
  }

  function closeMobileDrawer() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebarBackdrop').classList.remove('open');
  }

  function navigate(route) {
    STATE.route = route;
    closeMobileDrawer();
    renderSidebar();
    renderMain();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function initTheme() {
    const btn = document.getElementById('themeToggleBtn');
    const mBtn = document.getElementById('mobileThemeBtn');
    function updateLabel() {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      btn.textContent = dark ? '切换亮色' : '切换暗色';
    }
    function toggle() {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      const next = dark ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem(THEME_KEY, next);
        localStorage.setItem(LEGACY_THEME_KEY, next);
      } catch (_) {}
      updateLabel();
    }
    btn.addEventListener('click', toggle);
    mBtn.addEventListener('click', toggle);
    updateLabel();
  }

  async function checkGccHealth() {
    const pill = document.getElementById('gccStatus');
    const txt = pill.querySelector('.gcc-text');
    pill.classList.remove('ready', 'static-mode', 'offline');
    if (!isLocalHost()) {
      BACKEND.base = null;
      BACKEND.reachable = false;
      BACKEND.gccReady = false;
      BACKEND.gcc = '';
      pill.classList.add('static-mode');
      txt.textContent = '静态浏览模式';
      pill.title = '当前为 GitHub Pages 静态模式（全部动画、随堂题、三层提示可用）；如需本机 GCC 实测请在本机打开 http://127.0.0.1:8765/machine-exam/';
      return false;
    }
    try {
      const res = await fetchWithTimeout('/api/machine-exam/health', {
        cache: 'no-store',
        headers: MACHINE_API_HEADERS
      }, 1800);
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.ok === 'boolean') {
          BACKEND.base = '';
          BACKEND.reachable = true;
          BACKEND.gccReady = !!data.ok;
          BACKEND.gcc = data.gcc || '';
          if (data.ok) {
            pill.classList.add('ready');
            txt.textContent = '本机 GCC 就绪';
            pill.title = data.gcc || 'GCC 就绪';
          } else {
            pill.classList.add('offline');
            txt.textContent = '本机未装 GCC';
            pill.title = data.gcc || '本机服务在线但未检测到 gcc';
          }
          return true;
        }
      }
    } catch (_) {}
    BACKEND.base = null;
    BACKEND.reachable = false;
    BACKEND.gccReady = false;
    BACKEND.gcc = '';
    pill.classList.add('static-mode');
    txt.textContent = '静态浏览模式';
    pill.title = '未检测到同源本机 GCC 评测接口；当前可使用全部动画、随堂题、模拟卷与三层提示';
    return false;
  }

  /* ==================== Page Renderers ==================== */
  function renderHome(root) {
    const nextId = getNextUnfinishedStage();
    const nextStage = BUNDLE.stages.find(s => s.id === nextId);

    root.innerHTML = `
      <div class="page-head">
        <div class="page-kicker">2026-12-26 操作系统首次上机考 · 伍赛班定制</div>
        <h1 class="page-title">${escHtml(BUNDLE.meta.title)}</h1>
        <p class="page-desc">${escHtml(BUNDLE.meta.strategy)}</p>
      </div>

      <div class="exam-brief">
        <div class="brief-cell">
          <div class="brief-label">考试时间（12-24 确认）</div>
          <div class="brief-val">12-26 10:00–11:30（90 分钟）</div>
        </div>
        <div class="brief-cell">
          <div class="brief-label">伍赛班考场</div>
          <div class="brief-val">紫金港计算中心 1-2 机房</div>
        </div>
        <div class="brief-cell">
          <div class="brief-label">实战方式</div>
          <div class="brief-val">纯 C 10 行框架填空 · 网页内 GCC 实测</div>
        </div>
      </div>

      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;">
        <div>
          <div style="font-size:12.5px;color:var(--accent);font-weight:700;">推荐当前进入</div>
          <div style="font-size:16.5px;font-weight:700;margin-top:2px;">第 ${nextStage.num} 关 · ${escHtml(nextStage.title)}</div>
          <div style="font-size:13.5px;color:var(--text-2);margin-top:2px;">${escHtml(nextStage.desc)}</div>
        </div>
        <button type="button" class="btn" id="homeContinueBtn">进入第 ${nextStage.num} 关 →</button>
      </div>

      <div class="roadmap-grid">
        ${BUNDLE.stages.map(s => {
          const st = getStageStatus(s.id);
          return `
            <button type="button" class="stage-card ${st.done ? 'done' : ''}" data-go="${s.id}">
              <div>
                <div class="stage-card-top">
                  <span class="stage-pill">${st.done ? '✓ 已达标' : `第 ${s.num} 关 · ${escHtml(s.track)}`}</span>
                  <span class="stage-time">${escHtml(s.duration)}</span>
                </div>
                <h3 style="margin-top:10px;">${escHtml(s.title)}</h3>
                <p style="margin-top:6px;">${escHtml(s.desc)}</p>
              </div>
              <div class="stage-card-foot">
                <span>${escHtml(st.label)}</span>
                <span>开始 →</span>
              </div>
            </button>
          `;
        }).join('')}
      </div>

      <div class="card" style="margin-top:18px;">
        <details>
          <summary style="cursor:pointer;font-weight:700;font-size:14.5px;">展开完整考情对照表（12-22 正式通知 + 12-24 四师课堂 + Lab 2 两套口径差异）</summary>
          <div class="prose" style="margin-top:14px;">${renderMarkdown(BUNDLE.chapters['exam-overview'].markdown)}</div>
        </details>
      </div>
    `;

    root.querySelector('#homeContinueBtn').addEventListener('click', () => navigate(nextId));
    root.querySelectorAll('[data-go]').forEach(btn => {
      btn.addEventListener('click', () => navigate(btn.dataset.go));
    });
  }

  function renderStageFooter(prevRoute, prevLabel, nextRoute, nextLabel) {
    return `
      <div class="stage-footer-nav">
        ${prevRoute ? `<button type="button" class="btn btn-secondary" data-nav="${prevRoute}">← ${escHtml(prevLabel)}</button>` : '<span></span>'}
        ${nextRoute ? `<button type="button" class="btn" data-nav="${nextRoute}">${escHtml(nextLabel)} →</button>` : '<span></span>'}
      </div>
    `;
  }

  function wireInternalLinks(root) {
    root.querySelectorAll('[data-nav]').forEach(b => {
      b.addEventListener('click', () => navigate(b.dataset.nav));
    });
    root.querySelectorAll('.md-internal-link').forEach(a => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const href = a.dataset.href || '';
        if (href.includes('c-prep')) navigate('stage-1');
        else if (href.includes('sched')) navigate('stage-2');
        else if (href.includes('vm')) navigate('stage-4');
        else if (href.includes('cheatsheet') || href.includes('traps')) navigate('stage-6');
      });
    });
  }

  function renderStage1(root) {
    root.innerHTML = `
      <div class="page-head">
        <div class="page-kicker">第 1 关 / 6 · 零基础热身（约 15 分钟）</div>
        <h1 class="page-title">C 位运算速查与 64 位地址切分</h1>
        <p class="page-desc">先把 <code>uint64_t</code> 无符号下溢、右移掩码和 PTE 移位 3 件事玩熟，后面看调度和页表代码会顺畅非常多。</p>
      </div>

      <div id="bitSlicerMount"></div>

      <div class="card prose">
        ${renderMarkdown(BUNDLE.chapters['c-prep'].markdown)}
      </div>

      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
        <div>
          <strong>第 1 关热身确认</strong>
          <div style="font-size:13px;color:var(--text-2);">确认看懂了 <code>uint64_t</code> 先判 0 再自减、<code>(va &gt;&gt; (12+9*l)) &amp; 0x1ff</code> 和 <code>(pte &gt;&gt; 10) &lt;&lt; 12</code>。</div>
        </div>
        <button type="button" class="btn ${PROGRESS.stage1Done ? 'btn-secondary' : ''}" id="markS1Btn">
          ${PROGRESS.stage1Done ? '✓ 已完成第 1 关（点击取消）' : '✓ 搞定了，标记第 1 关完成'}
        </button>
      </div>

      ${renderStageFooter('home', '返回路线总览', 'stage-2', '进入第 2 关：进程调度机理与随堂练')}
    `;

    window.OSWidgets.mountBitSlicer(root.querySelector('#bitSlicerMount'));
    root.querySelector('#markS1Btn').addEventListener('click', () => {
      PROGRESS.stage1Done = !PROGRESS.stage1Done;
      saveProgress();
      renderStage1(root);
    });
    wireInternalLinks(root);
  }

  /* ==================== Micro-Quiz Renderer (Practice) ==================== */
  function checkAnswer(item, val) {
    if (item.type === 'fill') {
      const cleaned = String(val || '').trim().toLowerCase();
      return (item.accept || []).some(a => String(a).trim().toLowerCase() === cleaned);
    }
    if (item.type === 'multi') {
      const chosen = Array.isArray(val) ? val.slice().sort((a, b) => a - b) : [];
      const ans = (item.ans || []).slice().sort((a, b) => a - b);
      return chosen.length === ans.length && chosen.every((v, i) => v === ans[i]);
    }
    return Number(val) === Number(item.ans);
  }

  function mountPracticeQuiz(container, groupId) {
    const allItems = BUNDLE.practice.items.filter(x => x.g === groupId);
    const filter = STATE.quizFilter[groupId] || 'all';
    const doneCount = allItems.filter(x => PROGRESS.practiceAnswers[x.id] && PROGRESS.practiceAnswers[x.id].correct).length;
    const wrongCount = allItems.filter(x => PROGRESS.practiceAnswers[x.id] && !PROGRESS.practiceAnswers[x.id].correct).length;

    const visible = allItems.filter(x => {
      const rec = PROGRESS.practiceAnswers[x.id];
      if (filter === 'unanswered') return !rec;
      if (filter === 'wrong') return rec && !rec.correct;
      return true;
    });

    container.innerHTML = `
      <div class="quiz-toolbar">
        <div style="font-size:13.5px;color:var(--text-2);">
          已答对 <strong>${doneCount} / ${allItems.length}</strong> 题${wrongCount ? ` · 待巩固 <strong>${wrongCount}</strong> 题` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="ghost-btn" data-qf="all" style="${filter === 'all' ? 'border-color:var(--accent);color:var(--accent-ink);font-weight:600;' : ''}">全部 (${allItems.length})</button>
          <button type="button" class="ghost-btn" data-qf="unanswered" style="${filter === 'unanswered' ? 'border-color:var(--accent);color:var(--accent-ink);font-weight:600;' : ''}">未做</button>
          <button type="button" class="ghost-btn" data-qf="wrong" style="${filter === 'wrong' ? 'border-color:var(--accent);color:var(--accent-ink);font-weight:600;' : ''}">错题 (${wrongCount})</button>
          <button type="button" class="ghost-btn" id="resetQuizGroup">重做本组</button>
        </div>
      </div>
      ${visible.length === 0 ? '<div class="card" style="text-align:center;color:var(--text-2);">当前筛选下没有题目了 🎉</div>' : ''}
      <div id="quizCards"></div>
    `;

    const cardsEl = container.querySelector('#quizCards');
    const typeLabel = { single: '单选题', tf: '判断题', multi: '多选题', fill: '填空题' };

    visible.forEach((item, idx) => {
      const rec = PROGRESS.practiceAnswers[item.id];
      const card = document.createElement('div');
      card.className = 'quiz-card';

      let body = '';
      if (item.type === 'fill') {
        const val = rec ? rec.value : '';
        body = `
          <div class="widget-controls" style="margin-bottom:0;">
            <input type="text" class="text-input fill-input" value="${escHtml(val)}" placeholder="输入答案后点核对">
            <button type="button" class="btn fill-check-btn">核对答案</button>
          </div>
        `;
      } else if (item.type === 'multi') {
        const chosen = rec && Array.isArray(rec.value) ? rec.value : [];
        body = `
          <div class="opt-list">
            ${item.opts.map((o, oi) => {
              let cls = 'opt-btn multi-opt';
              const isPicked = chosen.includes(oi);
              const isRight = (item.ans || []).includes(oi);
              if (rec) {
                if (isRight) cls += ' correct';
                else if (isPicked && !isRight) cls += ' wrong';
              } else if (isPicked) {
                cls += ' selected';
              }
              return `
                <button type="button" class="${cls}" data-oi="${oi}">
                  <strong>${String.fromCharCode(65 + oi)}.</strong> ${o.t}
                  ${rec && o.why ? `<span class="opt-why">${escHtml(o.why)}</span>` : ''}
                </button>
              `;
            }).join('')}
          </div>
          ${!rec ? '<div style="margin-top:10px;"><button type="button" class="btn multi-submit-btn">提交多选</button></div>' : ''}
        `;
      } else {
        body = `
          <div class="opt-list">
            ${item.opts.map((o, oi) => {
              let cls = 'opt-btn single-opt';
              if (rec) {
                if (oi === item.ans) cls += ' correct';
                else if (oi === rec.value && !rec.correct) cls += ' wrong';
              }
              return `
                <button type="button" class="${cls}" data-oi="${oi}">
                  <strong>${item.type === 'tf' ? '' : String.fromCharCode(65 + oi) + '. '}</strong>${o.t}
                  ${rec && o.why ? `<span class="opt-why">${escHtml(o.why)}</span>` : ''}
                </button>
              `;
            }).join('')}
          </div>
        `;
      }

      const summary = rec
        ? `<div class="quiz-summary ${rec.correct ? 'ok' : 'err'}">
            <strong>${rec.correct ? '✓ 回答正确' : `✗ 回答有误${item.type === 'fill' ? `（参考答案：${escHtml(item.answer)}）` : ''}`}</strong>
            <div style="margin-top:4px;color:var(--text);">${escHtml(item.why)}</div>
           </div>`
        : '';

      card.innerHTML = `
        <div class="quiz-meta">
          <span>#${idx + 1} · ${typeLabel[item.type] || '练习'} · ${escHtml(item.src || item.id)}</span>
          ${rec ? `<button type="button" class="ghost-btn redo-one" style="padding:2px 8px;font-size:11.5px;">重做</button>` : ''}
        </div>
        <div class="quiz-stem">${item.stem}</div>
        ${body}
        ${summary}
      `;

      // Wire events
      if (item.type === 'fill') {
        const inp = card.querySelector('.fill-input');
        const submit = () => {
          const val = inp.value.trim();
          if (!val) return;
          PROGRESS.practiceAnswers[item.id] = { value: val, correct: checkAnswer(item, val) };
          saveProgress();
          mountPracticeQuiz(container, groupId);
        };
        card.querySelector('.fill-check-btn').addEventListener('click', submit);
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
      } else if (item.type === 'multi') {
        const pending = new Set();
        card.querySelectorAll('.multi-opt').forEach(b => {
          if (rec) return;
          b.addEventListener('click', () => {
            const oi = Number(b.dataset.oi);
            if (pending.has(oi)) { pending.delete(oi); b.classList.remove('selected'); }
            else { pending.add(oi); b.classList.add('selected'); }
          });
        });
        const subBtn = card.querySelector('.multi-submit-btn');
        if (subBtn) {
          subBtn.addEventListener('click', () => {
            const arr = Array.from(pending).sort((a, b) => a - b);
            if (!arr.length) return;
            PROGRESS.practiceAnswers[item.id] = { value: arr, correct: checkAnswer(item, arr) };
            saveProgress();
            mountPracticeQuiz(container, groupId);
          });
        }
      } else {
        card.querySelectorAll('.single-opt').forEach(b => {
          b.addEventListener('click', () => {
            const oi = Number(b.dataset.oi);
            PROGRESS.practiceAnswers[item.id] = { value: oi, correct: checkAnswer(item, oi) };
            saveProgress();
            mountPracticeQuiz(container, groupId);
          });
        });
      }

      const redo = card.querySelector('.redo-one');
      if (redo) {
        redo.addEventListener('click', () => {
          delete PROGRESS.practiceAnswers[item.id];
          saveProgress();
          mountPracticeQuiz(container, groupId);
        });
      }

      cardsEl.appendChild(card);
    });

    container.querySelectorAll('[data-qf]').forEach(b => {
      b.addEventListener('click', () => {
        STATE.quizFilter[groupId] = b.dataset.qf;
        mountPracticeQuiz(container, groupId);
      });
    });

    container.querySelector('#resetQuizGroup').addEventListener('click', () => {
      allItems.forEach(x => delete PROGRESS.practiceAnswers[x.id]);
      saveProgress();
      mountPracticeQuiz(container, groupId);
    });
  }

  /* ==================== Stage 2 (Scheduling Learn + 13 Quizzes) ==================== */
  function renderStage2(root) {
    const tab = STATE.stageTabs['stage-2'] || 'learn';
    const c = countPracticeDone('p-m1');

    root.innerHTML = `
      <div class="page-head">
        <div class="page-kicker">第 2 关 / 6 · 主线① 进程调度机理（约 35 分钟）</div>
        <h1 class="page-title">进程调度：机理动画 + 随堂 13 题</h1>
        <p class="page-desc">先用单步推演器把 RR 同刻入队与 SJF/SRTF 看透，再用 13 道带逐项解析的选择/填空把边界拍实，再进第 3 关写代码。</p>
      </div>

      <div class="tabs">
        <button type="button" class="tab-btn ${tab === 'learn' ? 'active' : ''}" data-tab="learn">① 动画演练 + 图文精讲</button>
        <button type="button" class="tab-btn ${tab === 'quiz' ? 'active' : ''}" data-tab="quiz">② 随堂练习（${c.correct}/${c.total}）</button>
      </div>

      <div id="s2Body"></div>
      ${renderStageFooter('stage-1', '第 1 关：C 位运算热身', 'stage-3', '进入第 3 关：调度 10 行 PTA 实测')}
    `;

    const body = root.querySelector('#s2Body');
    if (tab === 'learn') {
      body.innerHTML = `<div id="schedSimMount"></div><div class="card prose">${renderMarkdown(BUNDLE.chapters['sched'].markdown)}</div>`;
      window.OSWidgets.mountSchedulerSim(body.querySelector('#schedSimMount'));
    } else {
      mountPracticeQuiz(body, 'p-m1');
    }

    root.querySelectorAll('[data-tab]').forEach(b => {
      b.addEventListener('click', () => { STATE.stageTabs['stage-2'] = b.dataset.tab; renderStage2(root); });
    });
    wireInternalLinks(root);
  }

  /* ==================== Coding Studio (Stages 3, 5, and Theory) ==================== */
  function renderJudgeResult(res) {
    if (!res) return '';
    if (res.loading) {
      return `<div class="judge-panel"><div class="judge-banner" style="background:var(--surface-2);color:var(--text-2);">正在调用本机 gcc 编译并运行边界测试…</div></div>`;
    }
    const passed = !!res.passedAll;
    const isOfflineInfo = res.stage === 'offline';
    let bannerTxt = '';
    if (res.stage === 'compile') bannerTxt = '编译未通过（请先修正下方 GCC 报错）';
    else if (res.stage === 'timeout') bannerTxt = '运行超时（疑似死循环或无限递归！）';
    else if (res.stage === 'offline') bannerTxt = '当前为静态浏览模式（未连接本机 GCC 服务）';
    else if (res.stage === 'runtime') bannerTxt = '运行时异常退出（疑似空指针/越界）';
    else bannerTxt = passed ? `全部通过 ${res.passedCount} / ${res.totalCount} 组测试 ✓` : `通过 ${res.passedCount} / ${res.totalCount} 组测试（请检查未通过的边界）`;

    const casesHtml = (res.cases || []).map(c => `
      <div class="case-row">
        <span class="case-badge ${c.passed ? 'pass' : 'fail'}">${c.passed ? 'PASS' : 'FAIL'}</span>
        <div>
          <div style="font-weight:600;">${escHtml(c.name)}</div>
          ${c.detail ? `<div class="case-detail">${escHtml(c.detail)}</div>` : ''}
        </div>
      </div>
    `).join('');

    return `
      <div class="judge-panel">
        <div class="judge-banner ${passed ? 'pass' : (isOfflineInfo ? 'info' : 'fail')}">
          <span>${escHtml(bannerTxt)}</span>
          ${res.stage === 'run' ? `<span style="font-family:var(--font-mono);font-size:12px;">${res.passedCount}/${res.totalCount}</span>` : ''}
        </div>
        ${res.compilerOutput ? `<pre class="judge-compiler">${escHtml(res.compilerOutput)}</pre>` : ''}
        ${res.runtimeError ? `<pre class="judge-compiler" style="${isOfflineInfo ? 'color:var(--text-2);' : ''}">${escHtml(res.runtimeError)}</pre>` : ''}
        ${casesHtml ? `<div class="judge-cases">${casesHtml}</div>` : ''}
      </div>
    `;
  }

  function renderCodingStage(root, cfg) {
    const problems = cfg.problemIds.map(id => BUNDLE.codingProblems.find(p => p.id === id)).filter(Boolean);
    let activeId = STATE.activeProblem[cfg.key];
    if (!problems.some(p => p.id === activeId)) activeId = problems[0].id;
    STATE.activeProblem[cfg.key] = activeId;
    const prob = problems.find(p => p.id === activeId);

    root.innerHTML = `
      <div class="page-head">
        <div class="page-kicker">${escHtml(cfg.kicker)}</div>
        <h1 class="page-title">${escHtml(cfg.title)}</h1>
        <p class="page-desc">${escHtml(cfg.desc)}</p>
      </div>

      <div class="problem-pills">
        ${problems.map((p, idx) => {
          const solved = isProblemSolved(p.id);
          return `
            <button type="button" class="pill-btn ${p.id === activeId ? 'active' : ''} ${solved ? 'solved' : ''}" data-pid="${p.id}">
              <span>${solved ? '✓' : (idx + 1) + '.'}</span>
              <span>${escHtml(p.title.split('（')[0])}</span>
            </button>
          `;
        }).join('')}
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <h2 style="margin:0;font-size:17px;">${escHtml(prob.title)}</h2>
          <span class="stage-pill">${escHtml(prob.tag)}</span>
        </div>
        <div class="prose" style="font-size:14px;">${prob.stem}</div>
      </div>

      <div id="codingStepsMount"></div>

      ${prob.note ? `<div class="callout tip"><div class="callout-title">本题提交前核对要点</div><div>${escHtml(prob.note)}</div></div>` : ''}

      ${renderStageFooter(cfg.prevRoute, cfg.prevLabel, cfg.nextRoute, cfg.nextLabel)}
    `;

    root.querySelectorAll('[data-pid]').forEach(b => {
      b.addEventListener('click', () => {
        STATE.activeProblem[cfg.key] = b.dataset.pid;
        renderCodingStage(root, cfg);
      });
    });

    const mount = root.querySelector('#codingStepsMount');
    prob.steps.forEach((step, sidx) => {
      const key = `${prob.id}:${sidx}`;
      const block = document.createElement('div');
      block.className = 'step-block';

      if (!step.code) {
        // Warmup fill or option step
        const passed = !!PROGRESS.stepFillPassed[key];
        let inner = '';
        if (step.opts) {
          inner = `
            <div class="opt-list">
              ${step.opts.map((o, oi) => `
                <button type="button" class="opt-btn warmup-opt ${passed && oi === step.ans ? 'correct' : ''}" data-oi="${oi}">
                  <strong>${String.fromCharCode(65 + oi)}.</strong> ${escHtml(o)}
                  ${passed && step.ow && step.ow[oi] ? `<span class="opt-why">${escHtml(step.ow[oi])}</span>` : ''}
                </button>
              `).join('')}
            </div>
            <div class="warmup-msg"></div>
          `;
        } else {
          inner = `
            <div class="widget-controls" style="margin-bottom:0;">
              <input type="text" class="text-input warmup-input" placeholder="先手算填这里（如 0x1010 或 19）" value="${passed ? escHtml((step.accept || [''])[0]) : ''}">
              <button type="button" class="btn warmup-check">核对热身题</button>
            </div>
            <div class="warmup-msg"></div>
          `;
        }

        block.innerHTML = `
          <div class="step-head">
            <div class="step-title">步骤 ${sidx + 1} · 写代码前先热身（${step.pts} 分）</div>
            <span class="status-tag ${passed ? 'pass' : ''}">${passed ? '✓ 已掌握' : '先手算再写代码'}</span>
          </div>
          <div class="prose" style="font-size:14px;margin-bottom:12px;">${step.ask}</div>
          ${inner}
          ${passed ? `<div class="quiz-summary ok" style="margin-top:10px;">✓ 正确！解析：${escHtml(step.solClean)}</div>` : ''}
        `;

        if (step.opts) {
          block.querySelectorAll('.warmup-opt').forEach(b => {
            b.addEventListener('click', () => {
              const oi = Number(b.dataset.oi);
              if (oi === step.ans) {
                PROGRESS.stepFillPassed[key] = true;
                saveProgress();
                renderCodingStage(root, cfg);
              } else {
                b.classList.add('wrong');
                const msg = block.querySelector('.warmup-msg');
                const why = (step.ow && step.ow[oi]) ? step.ow[oi] : '再核对一下题目条件！';
                msg.innerHTML = `<div class="quiz-summary err" style="margin-top:10px;">✗ ${escHtml(why)}</div>`;
              }
            });
          });
        } else {
          const inp = block.querySelector('.warmup-input');
          const check = () => {
            const v = inp.value.trim().toLowerCase();
            if (!v) return;
            const ok = (step.accept || []).some(a => String(a).trim().toLowerCase() === v);
            if (ok) {
              PROGRESS.stepFillPassed[key] = true;
              saveProgress();
              renderCodingStage(root, cfg);
            } else {
              block.querySelector('.warmup-msg').innerHTML =
                `<div class="quiz-summary err" style="margin-top:10px;">✗ 结果不对，再按样例追踪算一遍（提示：注意边界或进制格式）。</div>`;
            }
          };
          block.querySelector('.warmup-check').addEventListener('click', check);
          inp.addEventListener('keydown', e => { if (e.key === 'Enter') check(); });
        }
      } else {
        // Real C coding step with 3-tier hints & live GCC runner
        const draft = PROGRESS.codingDrafts[key] !== undefined ? PROGRESS.codingDrafts[key] : step.starter;
        const passed = !!PROGRESS.codingPassed[key];
        const jRes = STATE.judgeResults[key];

        block.innerHTML = `
          <div class="step-head">
            <div class="step-title">步骤 ${sidx + 1} · 纯 C 核心函数填空（${step.pts} 分）</div>
            <span class="status-tag ${passed ? 'pass' : ''}">${passed ? '✓ GCC 全部通过' : '待测试'}</span>
          </div>
          <div class="prose" style="font-size:14px;margin-bottom:10px;">${step.ask}</div>

          <div class="hint-row">
            ${step.hintLogic ? `
              <details class="hint-details">
                <summary>提示 1：中文三步逻辑思路（无代码剧透）</summary>
                <div class="hint-body">${escHtml(step.hintLogic)}</div>
              </details>
            ` : ''}
            ${step.hintBlanks ? `
              <details class="hint-details">
                <summary>提示 2：逐行挖空骨架（卡住时先练填空）</summary>
                <div class="hint-body">
                  <pre>${escHtml(step.hintBlanks)}</pre>
                  <button type="button" class="ghost-btn fill-blanks-btn">将挖空骨架填入编辑框</button>
                </div>
              </details>
            ` : ''}
            <details class="hint-details">
              <summary>参考实现（建议先跑一次再展开对照）</summary>
              <div class="hint-body">
                <pre>${escHtml(step.solClean)}</pre>
                <button type="button" class="ghost-btn load-sol-btn">载入参考实现到编辑框试跑</button>
              </div>
            </details>
          </div>

          <textarea class="code-editor" spellcheck="false" rows="${Math.max(step.rows || 12, 10)}">${escHtml(draft)}</textarea>

          <div class="editor-actions">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <button type="button" class="btn run-gcc-btn">▶ 编译并运行本机 GCC 测试</button>
              <button type="button" class="ghost-btn copy-code-btn">复制代码</button>
              <button type="button" class="ghost-btn reset-code-btn">重置骨架</button>
            </div>
            <span style="font-size:12px;color:var(--text-3);">支持 Tab 缩进与 Ctrl+Enter 评测</span>
          </div>

          <div class="judge-mount">${renderJudgeResult(jRes)}</div>
        `;

        const ta = block.querySelector('.code-editor');
        const judgeMount = block.querySelector('.judge-mount');
        const runBtn = block.querySelector('.run-gcc-btn');

        ta.addEventListener('input', () => {
          PROGRESS.codingDrafts[key] = ta.value;
          saveProgress();
        });

        ta.addEventListener('keydown', (e) => {
          if (e.key === 'Tab') {
            e.preventDefault();
            const start = ta.selectionStart;
            const end = ta.selectionEnd;
            ta.value = ta.value.substring(0, start) + '    ' + ta.value.substring(end);
            ta.selectionStart = ta.selectionEnd = start + 4;
            PROGRESS.codingDrafts[key] = ta.value;
            saveProgress();
          } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            runBtn.click();
          }
        });

        const fillBlanksBtn = block.querySelector('.fill-blanks-btn');
        if (fillBlanksBtn) {
          fillBlanksBtn.addEventListener('click', () => {
            ta.value = step.hintBlanks;
            PROGRESS.codingDrafts[key] = ta.value;
            saveProgress();
            ta.focus();
          });
        }

        block.querySelector('.load-sol-btn').addEventListener('click', () => {
          ta.value = step.solClean;
          PROGRESS.codingDrafts[key] = ta.value;
          saveProgress();
          ta.focus();
        });

        const copyBtn = block.querySelector('.copy-code-btn');
        copyBtn.addEventListener('click', async () => {
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(ta.value);
            } else {
              ta.select();
              document.execCommand('copy');
            }
            const orig = copyBtn.textContent;
            copyBtn.textContent = '✓ 已复制';
            setTimeout(() => { copyBtn.textContent = orig; }, 1500);
          } catch (_) {
            ta.select();
          }
        });

        block.querySelector('.reset-code-btn').addEventListener('click', () => {
          ta.value = step.starter;
          PROGRESS.codingDrafts[key] = step.starter;
          delete STATE.judgeResults[key];
          saveProgress();
          judgeMount.innerHTML = '';
        });

        runBtn.addEventListener('click', async () => {
          runBtn.disabled = true;
          STATE.judgeResults[key] = { loading: true };
          judgeMount.innerHTML = renderJudgeResult(STATE.judgeResults[key]);
          try {
            if (!BACKEND.gccReady) {
              await checkGccHealth();
            }
            if (!BACKEND.reachable || BACKEND.base === null) {
              STATE.judgeResults[key] = {
                ok: false,
                passedAll: false,
                stage: 'offline',
                runtimeError: isLocalHost()
                  ? '未检测到同源本机 GCC 评测服务（请确认通过 OS 练习室 scripts/serve.py 打开本页）。\n• 当前可继续使用全部动画、随堂题、三层提示，或点“复制代码”到本机/PTA 运行。'
                  : '出于本地安全限制，网页内 GCC 编译仅在本地同源地址 http://127.0.0.1:8765/machine-exam/ 开放，不对公网来源跨源开放。\n• 手机端或公网静态浏览时，可继续使用全部动画、随堂题、模拟卷、三层提示，或点“复制代码”到本机/PTA 运行。'
              };
              judgeMount.innerHTML = renderJudgeResult(STATE.judgeResults[key]);
              return;
            }
            const resp = await fetch(`${BACKEND.base}/api/machine-exam/run-c`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...MACHINE_API_HEADERS },
              body: JSON.stringify({ problemId: prob.id, stepIndex: sidx, code: ta.value })
            });
            const data = await resp.json();
            STATE.judgeResults[key] = data;
            if (data.passedAll) {
              PROGRESS.codingPassed[key] = true;
              saveProgress();
              renderCodingStage(root, cfg);
              return;
            }
            judgeMount.innerHTML = renderJudgeResult(data);
          } catch (err) {
            STATE.judgeResults[key] = {
              ok: false,
              passedAll: false,
              stage: 'offline',
              runtimeError: '连接本机 GCC 服务失败（请确认 OS 练习室本机服务 127.0.0.1:8765 正在运行）：' + String(err)
            };
            judgeMount.innerHTML = renderJudgeResult(STATE.judgeResults[key]);
          } finally {
            runBtn.disabled = false;
          }
        });
      }

      mount.appendChild(block);
    });

    wireInternalLinks(root);
  }

  /* ==================== Stage 4 (VM Learn + 12 Quizzes) ==================== */
  function renderStage4(root) {
    const tab = STATE.stageTabs['stage-4'] || 'learn';
    const c = countPracticeDone('p-m2');

    root.innerHTML = `
      <div class="page-head">
        <div class="page-kicker">第 4 关 / 6 · 主线② 内存地址翻译机理（约 35 分钟）</div>
        <h1 class="page-title">内存地址翻译：三级查表动画 + 随堂 ${c.total} 题</h1>
        <p class="page-desc">与调度同等主攻：搞透 Sv39 查表（含 5 条非法位）、<code>PA2VA_OFFSET</code> 与 Ch8 单级分页/分段防变式。</p>
      </div>

      <div class="tabs">
        <button type="button" class="tab-btn ${tab === 'learn' ? 'active' : ''}" data-tab="learn">① 查表步进器 + 图文精讲</button>
        <button type="button" class="tab-btn ${tab === 'quiz' ? 'active' : ''}" data-tab="quiz">② 随堂练习（${c.correct}/${c.total}）</button>
      </div>

      <div id="s4Body"></div>
      ${renderStageFooter('stage-3', '第 3 关：调度 10 行实测', 'stage-5', '进入第 5 关：内存 10 行 PTA 实测')}
    `;

    const body = root.querySelector('#s4Body');
    if (tab === 'learn') {
      body.innerHTML = `<div id="walkMount"></div><div class="card prose">${renderMarkdown(BUNDLE.chapters['vm'].markdown)}</div>`;
      window.OSWidgets.mountWalkStepper(body.querySelector('#walkMount'));
    } else {
      mountPracticeQuiz(body, 'p-m2');
    }

    root.querySelectorAll('[data-tab]').forEach(b => {
      b.addEventListener('click', () => { STATE.stageTabs['stage-4'] = b.dataset.tab; renderStage4(root); });
    });
    wireInternalLinks(root);
  }

  /* ==================== Stage 6 (Mock Exam + Cheatsheet + 11 Traps) ==================== */
  function getCoreMockItems() {
    return BUNDLE.mock.items.filter(x => x.g === 'm-m1' || x.g === 'm-m2');
  }

  function renderMockPanel(container) {
    const pool = getCoreMockItems();
    if (!STATE.mockIds) {
      STATE.mockIds = pool.map(x => x.id);
    }
    const items = STATE.mockIds.map(id => pool.find(x => x.id === id)).filter(Boolean);
    const answered = items.filter(x => {
      const v = PROGRESS.mockAnswers[x.id];
      return v !== undefined && v !== '';
    }).length;

    let scoreBanner = '';
    if (STATE.mockSubmitted) {
      const correct = items.filter(x => checkAnswer(x, PROGRESS.mockAnswers[x.id])).length;
      const pct = Math.round((correct / items.length) * 100);
      if (PROGRESS.mockBestScore === null || pct > PROGRESS.mockBestScore) {
        PROGRESS.mockBestScore = pct;
        saveProgress();
      }
      scoreBanner = `
        <div class="callout ${pct >= 80 ? 'tip' : 'warn'}" style="margin-bottom:14px;">
          <div class="callout-title">模拟成绩：${correct} / ${items.length}（${pct}%）</div>
          <div>下方已标出每道题的对错与逐项解析；建议重点复盘答错的题目再重新组卷。</div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="card" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <strong>考前自测卷（调度 + 内存地址翻译，共 ${items.length} 题）</strong>
          <div style="font-size:13px;color:var(--text-2);">已作答 ${answered} / ${items.length} 题${PROGRESS.mockBestScore !== null ? ` · 历史最高 ${PROGRESS.mockBestScore}%` : ''}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${!STATE.mockSubmitted
            ? `<button type="button" class="btn" id="mockSubmitBtn">交卷并判分</button>`
            : `<button type="button" class="btn" id="mockRetryBtn">清空重做本卷</button>`}
          <button type="button" class="ghost-btn" id="mockShuffleBtn">随机抽 12 题速测</button>
          <button type="button" class="ghost-btn" id="mockAllBtn">全部 ${pool.length} 题</button>
        </div>
      </div>
      ${scoreBanner}
      <div id="mockList"></div>
    `;

    const listEl = container.querySelector('#mockList');
    items.forEach((item, idx) => {
      const val = PROGRESS.mockAnswers[item.id];
      const isCorrect = STATE.mockSubmitted ? checkAnswer(item, val) : null;
      const card = document.createElement('div');
      card.className = 'quiz-card';

      let body = '';
      if (item.type === 'fill') {
        body = `<input type="text" class="text-input mock-fill" value="${escHtml(val || '')}" ${STATE.mockSubmitted ? 'disabled' : ''} placeholder="输入答案">`;
      } else {
        body = `
          <div class="opt-list">
            ${item.opts.map((o, oi) => {
              let cls = 'opt-btn mock-opt';
              if (STATE.mockSubmitted) {
                if (oi === item.ans) cls += ' correct';
                else if (oi === val && !isCorrect) cls += ' wrong';
              } else if (oi === val) {
                cls += ' selected';
              }
              return `
                <button type="button" class="${cls}" data-oi="${oi}" ${STATE.mockSubmitted ? 'disabled' : ''}>
                  <strong>${item.type === 'tf' ? '' : String.fromCharCode(65 + oi) + '. '}</strong>${o.t}
                  ${STATE.mockSubmitted && o.why ? `<span class="opt-why">${escHtml(o.why)}</span>` : ''}
                </button>
              `;
            }).join('')}
          </div>
        `;
      }

      card.innerHTML = `
        <div class="quiz-meta">
          <span>第 ${idx + 1} 题 · ${item.g === 'm-m1' ? '进程调度' : '内存地址翻译'}</span>
          <span>${item.type === 'tf' ? '判断' : item.type === 'fill' ? '填空' : '单选'}</span>
        </div>
        <div class="quiz-stem">${item.stem}</div>
        ${body}
        ${STATE.mockSubmitted ? `<div class="quiz-summary ${isCorrect ? 'ok' : 'err'}">
          <strong>${isCorrect ? '✓ 正确' : `✗ 错误${item.type === 'fill' ? `（答案：${escHtml(item.answer)}）` : ''}`}</strong>
          <div style="margin-top:4px;color:var(--text);">${escHtml(item.why)}</div>
        </div>` : ''}
      `;

      if (!STATE.mockSubmitted) {
        if (item.type === 'fill') {
          card.querySelector('.mock-fill').addEventListener('input', e => {
            PROGRESS.mockAnswers[item.id] = e.target.value;
            saveProgress();
          });
        } else {
          card.querySelectorAll('.mock-opt').forEach(b => {
            b.addEventListener('click', () => {
              PROGRESS.mockAnswers[item.id] = Number(b.dataset.oi);
              saveProgress();
              renderMockPanel(container);
            });
          });
        }
      }
      listEl.appendChild(card);
    });

    const sub = container.querySelector('#mockSubmitBtn');
    if (sub) sub.addEventListener('click', () => { STATE.mockSubmitted = true; renderMockPanel(container); });

    const retry = container.querySelector('#mockRetryBtn');
    if (retry) retry.addEventListener('click', () => {
      items.forEach(x => delete PROGRESS.mockAnswers[x.id]);
      STATE.mockSubmitted = false;
      saveProgress();
      renderMockPanel(container);
    });

    container.querySelector('#mockShuffleBtn').addEventListener('click', () => {
      const shuffled = pool.map(x => x.id).sort(() => Math.random() - 0.5).slice(0, 12);
      shuffled.forEach(id => delete PROGRESS.mockAnswers[id]);
      STATE.mockIds = shuffled;
      STATE.mockSubmitted = false;
      saveProgress();
      renderMockPanel(container);
    });

    container.querySelector('#mockAllBtn').addEventListener('click', () => {
      STATE.mockIds = pool.map(x => x.id);
      STATE.mockSubmitted = false;
      renderMockPanel(container);
    });
  }

  function renderTrapsPanel(container) {
    const checkedCount = BUNDLE.traps.filter(t => PROGRESS.trapsChecked[t.id]).length;
    container.innerHTML = `
      <div class="card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <div>
          <strong>提交 PTA 前逐条勾选自查（${checkedCount} / ${BUNDLE.traps.length}）</strong>
          <div style="font-size:13px;color:var(--text-2);">隐藏用例挂掉几乎全落在这 ${BUNDLE.traps.length} 个边界里。</div>
        </div>
        <button type="button" class="ghost-btn" id="resetTrapsBtn">清空勾选</button>
      </div>
      ${BUNDLE.traps.map(t => {
        const ck = !!PROGRESS.trapsChecked[t.id];
        return `
          <label class="trap-item ${ck ? 'checked' : ''}">
            <input type="checkbox" data-tid="${t.id}" ${ck ? 'checked' : ''}>
            <div>
              <div><span class="trap-tag">${escHtml(t.group)}</span><strong>误区：<code>${escHtml(t.wrong)}</code></strong></div>
              <div style="font-size:13px;color:var(--text-2);margin-top:4px;">后果：${escHtml(t.why)}</div>
              <div style="font-size:13px;color:var(--ok);margin-top:4px;font-weight:600;">正解：${escHtml(t.fix)}</div>
            </div>
          </label>
        `;
      }).join('')}
    `;

    container.querySelectorAll('[data-tid]').forEach(cb => {
      cb.addEventListener('change', () => {
        PROGRESS.trapsChecked[cb.dataset.tid] = cb.checked;
        saveProgress();
        renderTrapsPanel(container);
      });
    });
    container.querySelector('#resetTrapsBtn').addEventListener('click', () => {
      PROGRESS.trapsChecked = {};
      saveProgress();
      renderTrapsPanel(container);
    });
  }

  function renderStage6(root) {
    const tab = STATE.stageTabs['stage-6'] || 'mock';
    const mockTotal = getCoreMockItems().length;
    const trapTotal = BUNDLE.traps.length;
    root.innerHTML = `
      <div class="page-head">
        <div class="page-kicker">第 6 关 / 6 · 考前收口（约 30 分钟）</div>
        <h1 class="page-title">考前模拟自测 + 10 分钟速记与避坑清单</h1>
        <p class="page-desc">做完 ${mockTotal} 题调度+地址翻译模拟自测，考前再花 10 分钟过一遍速记模板和 ${trapTotal} 条防挂红线。</p>
      </div>

      <div class="tabs">
        <button type="button" class="tab-btn ${tab === 'mock' ? 'active' : ''}" data-tab="mock">① 考前模拟自测（${mockTotal} 题）</button>
        <button type="button" class="tab-btn ${tab === 'cheat' ? 'active' : ''}" data-tab="cheat">② 10 分钟伪代码速记</button>
        <button type="button" class="tab-btn ${tab === 'traps' ? 'active' : ''}" data-tab="traps">③ 提交前 ${trapTotal} 条避坑清单</button>
      </div>

      <div id="s6Body"></div>
      ${renderStageFooter('stage-5', '第 5 关：内存 10 行实测', 'home', '回到路线总览')}
    `;

    const body = root.querySelector('#s6Body');
    if (tab === 'mock') renderMockPanel(body);
    else if (tab === 'cheat') body.innerHTML = `<div class="card prose">${renderMarkdown(BUNDLE.chapters['cheatsheet'].markdown)}</div>`;
    else renderTrapsPanel(body);

    root.querySelectorAll('[data-tab]').forEach(b => {
      b.addEventListener('click', () => { STATE.stageTabs['stage-6'] = b.dataset.tab; renderStage6(root); });
    });
    wireInternalLinks(root);
  }

  /* ==================== Main Router ==================== */
  function renderMain() {
    const root = document.getElementById('appRoot');
    const mTitle = document.getElementById('mobileTitle');

    if (STATE.route === 'home') {
      mTitle.textContent = 'OS 上机考训练营';
      renderHome(root);
    } else if (STATE.route === 'stage-1') {
      mTitle.textContent = '第 1 关 · C 位运算热身';
      renderStage1(root);
    } else if (STATE.route === 'stage-2') {
      mTitle.textContent = '第 2 关 · 调度机理与随堂';
      renderStage2(root);
    } else if (STATE.route === 'stage-3') {
      mTitle.textContent = '第 3 关 · 调度 10 行实测';
      renderCodingStage(root, {
        key: 'stage-3',
        kicker: '第 3 关 / 6 · 主线① 进程调度纯 C 实战（约 50 分钟）',
        title: '进程调度 · 10 行 PTA 实测（5 题循序渐进）',
        desc: '按从易到难排列：先做 6~12 行 Lab 2 两套对照，再写 10 行 RR 回调与 SJF/SRTF 两小题，每题都带三层提示与本机 GCC 隐藏用例实测。',
        problemIds: ['sa-m1-lab2', 'sa-m1-lab2-real', 'sa-m1-rr-hook', 'sa-m1-ppt-sjf', 'sa-m1-rr'],
        prevRoute: 'stage-2',
        prevLabel: '第 2 关：调度机理与随堂',
        nextRoute: 'stage-4',
        nextLabel: '进入第 4 关：内存地址翻译机理'
      });
    } else if (STATE.route === 'stage-4') {
      mTitle.textContent = '第 4 关 · 内存机理与随堂';
      renderStage4(root);
    } else if (STATE.route === 'stage-5') {
      mTitle.textContent = '第 5 关 · 内存 10 行实测';
      renderCodingStage(root, {
        key: 'stage-5',
        kicker: '第 5 关 / 6 · 主线② 内存地址翻译纯 C 实战（约 40 分钟）',
        title: '内存地址翻译 · 10 行 PTA 实测（3 题）',
        desc: '先手算再敲代码：依次攻克 Sv39 只读查表 walk_4k、Lab 3 建表 create_mapping 与 Ch8 单级分页/分段防变式。',
        problemIds: ['sa-m2-walk', 'sa-m2-map', 'sa-m2-ppt-trans'],
        prevRoute: 'stage-4',
        prevLabel: '第 4 关：内存机理与随堂',
        nextRoute: 'stage-6',
        nextLabel: '进入第 6 关：考前模拟与避坑'
      });
    } else if (STATE.route === 'stage-6') {
      mTitle.textContent = '第 6 关 · 考前模拟与速记';
      renderStage6(root);
    }
  }

  /* ==================== Bootstrap ==================== */
  async function boot() {
    initTheme();
    loadLocalProgress();

    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      document.getElementById('sidebar').classList.add('open');
      document.getElementById('sidebarBackdrop').classList.add('open');
    });
    document.getElementById('sidebarBackdrop').addEventListener('click', closeMobileDrawer);

    try {
      const res = await fetch(`./data/course-bundle.json?v=${ASSET_VERSION}`);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      BUNDLE = await res.json();
    } catch (err) {
      document.getElementById('appRoot').innerHTML =
        `<div class="callout danger">无法加载课程数据：${escHtml(err)}</div>`;
      return;
    }

    updateSidebarProgress();
    renderMain();

    checkGccHealth().then(async (online) => {
      if (!online) return;
      const changed = await syncProgressFromServer();
      if (!changed) return;
      updateSidebarProgress();
      const activeTag = document.activeElement ? document.activeElement.tagName : '';
      if (activeTag !== 'TEXTAREA' && activeTag !== 'INPUT') {
        renderMain();
      }
    });
  }

  boot();
})();
