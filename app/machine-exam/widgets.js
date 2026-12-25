/* Interactive Pedagogical Widgets for OS Machine Exam Trainer */
(function () {
  'use strict';

  function escHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function parseHexBigInt(raw) {
    const cleaned = String(raw || '').trim().replace(/_/g, '');
    if (!cleaned) return null;
    try {
      let v;
      if (/^0x[0-9a-f]+$/i.test(cleaned)) v = BigInt(cleaned);
      else if (/^[0-9]+$/.test(cleaned)) v = BigInt(cleaned);
      else if (/^[0-9a-f]+$/i.test(cleaned)) v = BigInt('0x' + cleaned);
      else return null;
      return BigInt.asUintN(64, v);
    } catch (_) {
      return null;
    }
  }

  /* =====================================================================
     Widget 1: Sv39 64-bit VA Bit Slicer & PTE Bidirectional Encoder
     ===================================================================== */
  function mountBitSlicer(el) {
    const presets = [
      { label: '样例 0x80000abc', val: '0x80000abc' },
      { label: '笔记 0x80001abc', val: '0x80001abc' },
      { label: '内核高址 0xffffffc000201456', val: '0xffffffc000201456' },
      { label: '边界 0x0000003ffffffabc', val: '0x0000003ffffffabc' }
    ];

    el.innerHTML = `
      <div class="widget-box">
        <div class="widget-head">
          <h3>交互演练 ①：Sv39 虚拟地址位切片（右移 + 掩码实时验证）</h3>
        </div>
        <div class="widget-controls">
          <input type="text" class="text-input" id="bsVaInput" value="0x80000abc" aria-label="输入 64 位虚拟地址">
          ${presets.map(p => `<button type="button" class="ghost-btn bs-preset" data-val="${p.val}">${escHtml(p.label)}</button>`).join('')}
        </div>
        <div id="bsVaOut"></div>

        <hr style="border:0;border-top:1px solid var(--border);margin:18px 0;">

        <div class="widget-head">
          <h3>交互演练 ②：物理地址 PA ↔ Sv39 PTE 双向编解码（避开差 2 位陷阱）</h3>
        </div>
        <div class="widget-controls">
          <label style="font-size:13px;color:var(--text-2);">物理页基址 PA：</label>
          <input type="text" class="text-input" id="bsPaInput" value="0xa000" style="min-width:140px;">
          <div class="flag-row">
            <label class="flag-toggle"><input type="checkbox" id="fV" checked> V(0x1)</label>
            <label class="flag-toggle"><input type="checkbox" id="fR" checked> R(0x2)</label>
            <label class="flag-toggle"><input type="checkbox" id="fW"> W(0x4)</label>
            <label class="flag-toggle"><input type="checkbox" id="fX" checked> X(0x8)</label>
            <label class="flag-toggle"><input type="checkbox" id="fU"> U(0x10)</label>
          </div>
        </div>
        <div id="bsPteOut"></div>
      </div>
    `;

    const vaInput = el.querySelector('#bsVaInput');
    const vaOut = el.querySelector('#bsVaOut');
    const paInput = el.querySelector('#bsPaInput');
    const pteOut = el.querySelector('#bsPteOut');

    function renderVa() {
      const va = parseHexBigInt(vaInput.value);
      if (va === null) {
        vaOut.innerHTML = '<div class="callout danger">请输入合法十六进制（如 0x80000abc）或十进制整数。</div>';
        return;
      }
      const signExt = va >> 39n;
      const bit38 = (va >> 38n) & 1n;
      const canonical = (bit38 === 0n && signExt === 0n) || (bit38 === 1n && signExt === 0x1ffffffn);
      const vpn2 = (va >> 30n) & 0x1ffn;
      const vpn1 = (va >> 21n) & 0x1ffn;
      const vpn0 = (va >> 12n) & 0x1ffn;
      const off = va & 0xfffn;

      vaOut.innerHTML = `
        <div class="bit-grid">
          <div class="bit-cell">
            <div class="bit-range">bit 63..39 (25b)</div>
            <div class="bit-name">Sign Ext</div>
            <div class="bit-val">0x${signExt.toString(16)}</div>
            <div class="bit-expr">${canonical ? '规范扩展 ✓' : '非规范地址 ✗'}</div>
          </div>
          <div class="bit-cell accent">
            <div class="bit-range">bit 38..30 (9b)</div>
            <div class="bit-name">VPN[2] 根表下标</div>
            <div class="bit-val">${vpn2.toString(10)} <span style="font-size:12px;font-weight:400;">(0x${vpn2.toString(16)})</span></div>
            <div class="bit-expr">(va >> 30) &amp; 0x1ff</div>
          </div>
          <div class="bit-cell accent">
            <div class="bit-range">bit 29..21 (9b)</div>
            <div class="bit-name">VPN[1] 中间表下标</div>
            <div class="bit-val">${vpn1.toString(10)} <span style="font-size:12px;font-weight:400;">(0x${vpn1.toString(16)})</span></div>
            <div class="bit-expr">(va >> 21) &amp; 0x1ff</div>
          </div>
          <div class="bit-cell accent">
            <div class="bit-range">bit 20..12 (9b)</div>
            <div class="bit-name">VPN[0] 末级表下标</div>
            <div class="bit-val">${vpn0.toString(10)} <span style="font-size:12px;font-weight:400;">(0x${vpn0.toString(16)})</span></div>
            <div class="bit-expr">(va >> 12) &amp; 0x1ff</div>
          </div>
          <div class="bit-cell">
            <div class="bit-range">bit 11..0 (12b)</div>
            <div class="bit-name">Page Offset</div>
            <div class="bit-val">0x${off.toString(16).padStart(3, '0')}</div>
            <div class="bit-expr">va &amp; 0xfff（翻译不变）</div>
          </div>
        </div>
        <div style="font-size:12.5px;color:var(--text-2);font-family:var(--font-mono);">
          若根表基址 root = 0x1000，则 Level 2 要读的 8 字节 PTE 地址 = 0x1000 + 8 × ${vpn2} = <strong>0x${(0x1000n + 8n * vpn2).toString(16)}</strong>
        </div>
      `;
    }

    function renderPte() {
      const pa = parseHexBigInt(paInput.value);
      if (pa === null) {
        pteOut.innerHTML = '<div class="callout danger">请输入合法的物理地址（如 0xa000 或 0x80200000）。</div>';
        return;
      }
      const v = el.querySelector('#fV').checked ? 1n : 0n;
      const r = el.querySelector('#fR').checked ? 2n : 0n;
      const w = el.querySelector('#fW').checked ? 4n : 0n;
      const x = el.querySelector('#fX').checked ? 8n : 0n;
      const u = el.querySelector('#fU').checked ? 16n : 0n;
      const flags = v | r | w | x | u;
      const aligned = (pa & 0xfffn) === 0n;
      const ppn = pa >> 12n;
      const pte = (ppn << 10n) | flags;
      const decodedOk = (pte >> 10n) << 12n;
      const decodedBug = pte & ~0xfffn;

      let roleText = '';
      let roleClass = 'tip';
      if (!v) {
        roleText = 'V = 0 → 无效表项（触发 Page Fault，walk_4k 必返回 false）';
        roleClass = 'danger';
      } else if (w && !r) {
        roleText = 'W = 1 且 R = 0 → RISC-V 硬件保留非法组合（walk_4k 必返回 false！）';
        roleClass = 'danger';
      } else if (r === 0n && w === 0n && x === 0n) {
        roleText = 'V = 1 且 R=W=X=0 → 中间级目录项（Non-leaf PTE，指向下一级页表）';
        roleClass = 'info';
      } else {
        roleText = 'V = 1 且 (R|X) != 0 → 末级叶子项（Leaf PTE，指向目标物理页）';
        roleClass = 'tip';
      }

      pteOut.innerHTML = `
        <div class="sim-grid">
          <div class="sim-stat">
            <div class="sim-stat-label">编码写入 PTE：((pa >> 12) &lt;&lt; 10) | flags</div>
            <div class="sim-stat-val">0x${pte.toString(16)}</div>
            <div style="font-size:11.5px;color:var(--text-3);margin-top:2px;">PPN = 0x${ppn.toString(16)}, flags = 0x${flags.toString(16)}</div>
          </div>
          <div class="sim-stat">
            <div class="sim-stat-label">正确解回基址：(pte >> 10) &lt;&lt; 12</div>
            <div class="sim-stat-val" style="color:var(--ok);">0x${decodedOk.toString(16)}</div>
            <div style="font-size:11.5px;color:var(--text-3);margin-top:2px;">${aligned ? '与原 PA 完全一致 ✓' : '原 PA 非 4KiB 对齐，低 12 位已抹零'}</div>
          </div>
          <div class="sim-stat">
            <div class="sim-stat-label">经典错误写法：pte &amp; ~0xfff</div>
            <div class="sim-stat-val" style="color:var(--err);">0x${decodedBug.toString(16)}</div>
            <div style="font-size:11.5px;color:var(--text-3);margin-top:2px;">差了 2 位，物理地址直接缩小 4 倍 ✗</div>
          </div>
        </div>
        <div class="callout ${roleClass === 'info' ? '' : roleClass}" style="margin:8px 0 0;">${roleText}</div>
      `;
    }

    vaInput.addEventListener('input', renderVa);
    el.querySelectorAll('.bs-preset').forEach(btn => {
      btn.addEventListener('click', () => {
        vaInput.value = btn.dataset.val;
        renderVa();
      });
    });
    paInput.addEventListener('input', renderPte);
    el.querySelectorAll('#fV,#fR,#fW,#fX,#fU').forEach(cb => cb.addEventListener('change', renderPte));

    renderVa();
    renderPte();
  }

  /* =====================================================================
     Widget 2: Scheduling Step-by-Step Visualizer (RR Collision + SJF/SRTF)
     ===================================================================== */
  function buildRRTrace(newFirst) {
    const procs = [
      { id: 'P1', cls: 'p1', arrival: 0, burst: 9, rem: 9 },
      { id: 'P2', cls: 'p2', arrival: 2, burst: 3, rem: 3 },
      { id: 'P3', cls: 'p3', arrival: 4, burst: 5, rem: 5 },
      { id: 'P4', cls: 'p4', arrival: 6, burst: 3, rem: 3 }
    ];
    const q = 2;
    const queue = [];
    const gantt = [];
    const frames = [];
    let cur = null;
    let slice = 0;

    function enqueueArrivals(t) {
      const arrived = [];
      for (const p of procs) {
        if (p.arrival === t) {
          queue.push(p);
          arrived.push(p.id);
        }
      }
      return arrived;
    }

    for (let t = 0; t <= 20; t++) {
      const events = [];
      let finishedNow = null;
      let expiredNow = null;

      if (cur) {
        cur.rem -= 1;
        slice -= 1;
        if (cur.rem === 0) {
          finishedNow = cur;
          events.push(`${cur.id} 剩余时间归 0，提前完成退出（不回队！）`);
          cur = null;
          slice = 0;
        } else if (slice === 0) {
          expiredNow = cur;
          cur = null;
        }
      }

      if (newFirst) {
        const arr = enqueueArrivals(t);
        if (arr.length) events.push(`t=${t} 新到达 ${arr.join(',')} 先入队尾`);
        if (expiredNow) {
          queue.push(expiredNow);
          events.push(`${expiredNow.id} 时间片耗尽（剩 ${expiredNow.rem}）后回队尾`);
        }
      } else {
        if (expiredNow) {
          queue.push(expiredNow);
          events.push(`${expiredNow.id} 时间片耗尽（剩 ${expiredNow.rem}）先回队尾`);
        }
        const arr = enqueueArrivals(t);
        if (arr.length) events.push(`t=${t} 新到达 ${arr.join(',')} 后入队尾`);
      }

      if (!cur && queue.length > 0 && t < 20) {
        cur = queue.shift();
        slice = q;
        events.push(`弹出队首 ${cur.id} 上 CPU（分配时间片 counter=${q}）`);
      } else if (cur && t < 20) {
        events.push(`${cur.id} 仍在时间片内（counter=${slice}, rem=${cur.rem}），继续运行`);
      } else if (t === 20) {
        events.push('全部 4 个进程运行结束！');
      }

      if (t < 20 && cur) gantt.push({ t, id: cur.id, cls: cur.cls });

      frames.push({
        t,
        running: cur ? `${cur.id} (counter=${slice}, rem=${cur.rem})` : 'idle / 全部完成',
        queue: queue.map(p => `${p.id}(剩${p.rem})`),
        events,
        gantt: gantt.slice()
      });
    }
    return frames;
  }

  function buildSjfSrtfTrace() {
    const base = [
      { id: 'P1', cls: 'p1', arrival: 0, burst: 7 },
      { id: 'P2', cls: 'p2', arrival: 2, burst: 4 },
      { id: 'P3', cls: 'p3', arrival: 4, burst: 1 },
      { id: 'P4', cls: 'p4', arrival: 5, burst: 4 }
    ];
    function sim(preemptive) {
      const ps = base.map(p => ({ ...p, rem: p.burst }));
      let cur = null;
      const ticks = [];
      for (let t = 0; t < 16; t++) {
        const ready = ps.filter(p => p.arrival <= t && p.rem > 0);
        if (!preemptive) {
          if (!cur || cur.rem === 0) {
            ready.sort((a, b) => a.burst - b.burst || a.arrival - b.arrival);
            cur = ready[0] || null;
          }
        } else {
          let best = cur && cur.rem > 0 ? cur : null;
          for (const p of ready) {
            if (!best || p.rem < best.rem) best = p;
          }
          cur = best;
        }
        const snapRem = ps.map(p => `${p.id}:${p.arrival <= t ? p.rem : '未到'}`).join('  ');
        ticks.push({ t, id: cur ? cur.id : 'idle', cls: cur ? cur.cls : '', snapRem });
        if (cur) cur.rem -= 1;
      }
      return ticks;
    }
    return { sjf: sim(false), srtf: sim(true) };
  }

  function mountSchedulerSim(el) {
    let mode = 'rr';
    let newFirst = true;
    let step = 0;
    let timer = null;

    const rrTrue = buildRRTrace(true);
    const rrFalse = buildRRTrace(false);
    const sjfData = buildSjfSrtfTrace();

    const sjfNotes = {
      0: 't=0：只有 P1(burst=7) 到达，两种算法都运行 P1。',
      2: 't=2 关键对比：P2(burst=4) 到达，P1 剩 5。非抢占 SJF 继续跑 P1；抢占式 SRTF 因 4 < 5 立刻切换 P2！',
      4: 't=4 关键对比：P3(burst=1) 到达，SRTF 里 P2 剩 2，因 1 < 2，P3 立刻抢占 P2。',
      5: 't=5 关键对比：SRTF 中 P3 刚跑完且 P4(4) 到达；就绪池剩余 P2=2、P4=4、P1=5，因此选最短的 P2 继续跑。',
      7: 't=7：非抢占 SJF 中 P1 终于完成，从就绪池挑最短的 P3(1)；SRTF 中 P2 完成，在 P4(4) 与 P1(5) 中选 P4。',
      11: 't=11：SRTF 中 P4 完成，最后把 P1 剩下的 5 拍跑完（11~16）。平均等待 SRTF=3.0 < SJF=4.0。'
    };

    function stopAuto() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    function render() {
      const maxStep = mode === 'rr' ? 20 : 15;
      if (step > maxStep) step = maxStep;

      let bodyHtml = '';
      if (mode === 'rr') {
        const frames = newFirst ? rrTrue : rrFalse;
        const f = frames[step];
        const isCollision = f.t === 2 || f.t === 4 || f.t === 6;
        bodyHtml = `
          <div class="widget-controls">
            <button type="button" class="pill-btn ${newFirst ? 'active' : ''}" data-nf="1">新到先入队（完成 20,9,19,16）</button>
            <button type="button" class="pill-btn ${!newFirst ? 'active' : ''}" data-nf="0">旧者先回队（完成 19,11,20,18）</button>
          </div>
          <div class="sim-grid">
            <div class="sim-stat">
              <div class="sim-stat-label">当前时刻 t（quantum = 2）</div>
              <div class="sim-stat-val">t = ${f.t}${isCollision ? ' ⚡同刻撞车' : ''}</div>
            </div>
            <div class="sim-stat">
              <div class="sim-stat-label">CPU 当前运行</div>
              <div class="sim-stat-val">${escHtml(f.running)}</div>
            </div>
            <div class="sim-stat">
              <div class="sim-stat-label">Ready Queue（左队首 → 右队尾）</div>
              <div class="queue-strip" style="margin-top:4px;">
                ${f.queue.length ? f.queue.map(q => `<span class="q-chip">${escHtml(q)}</span>`).join('') : '<span style="font-size:12.5px;color:var(--text-3);">[ 空队列 ]</span>'}
              </div>
            </div>
          </div>
          <div class="callout ${isCollision ? 'warn' : ''}" style="margin:10px 0;">
            ${f.events.map(e => `<div>• ${escHtml(e)}</div>`).join('')}
          </div>
          <div style="font-size:12px;color:var(--text-3);margin-bottom:4px;">甘特图执行轨迹（0 ~ ${Math.min(f.t + 1, 20)}）：</div>
          <div class="gantt-row">
            ${f.gantt.map((g, idx) => `<div class="gantt-seg ${g.cls} ${idx === f.gantt.length - 1 ? 'current' : ''}"><div>${g.id}</div><div style="font-size:10px;opacity:0.75;">${g.t}</div></div>`).join('')}
          </div>
        `;
      } else {
        const sjf = sjfData.sjf;
        const srtf = sjfData.srtf;
        const curSjf = sjf[step];
        const curSrtf = srtf[step];
        const note = sjfNotes[step] || `t=${step}：对照两条甘特图与剩余时间——SJF 正在跑 ${curSjf.id}，SRTF 正在跑 ${curSrtf.id}。`;
        bodyHtml = `
          <div style="font-size:13px;color:var(--text-2);margin-bottom:8px;">
            输入表（Ch5 5.14–5.15）：<code>P1(0,7)</code>、<code>P2(2,4)</code>、<code>P3(4,1)</code>、<code>P4(5,4)</code>
          </div>
          <div class="callout ${sjfNotes[step] ? 'warn' : ''}" style="margin:8px 0 12px;">${escHtml(note)}</div>
          <div style="font-size:12.5px;font-weight:700;margin-bottom:4px;">非抢占 SJF（当前：${curSjf.id} ｜ ${curSjf.snapRem}）</div>
          <div class="gantt-row" style="margin-bottom:10px;">
            ${sjf.slice(0, step + 1).map((g, idx) => `<div class="gantt-seg ${g.cls} ${idx === step ? 'current' : ''}"><div>${g.id}</div><div style="font-size:10px;opacity:0.75;">${g.t}</div></div>`).join('')}
          </div>
          <div style="font-size:12.5px;font-weight:700;margin-bottom:4px;">抢占式 SRTF（当前：${curSrtf.id} ｜ ${curSrtf.snapRem}）</div>
          <div class="gantt-row">
            ${srtf.slice(0, step + 1).map((g, idx) => `<div class="gantt-seg ${g.cls} ${idx === step ? 'current' : ''}"><div>${g.id}</div><div style="font-size:10px;opacity:0.75;">${g.t}</div></div>`).join('')}
          </div>
        `;
      }

      el.innerHTML = `
        <div class="widget-box">
          <div class="widget-head">
            <h3>交互演练：调度算法单步推演器</h3>
            <div style="display:flex;gap:6px;">
              <button type="button" class="ghost-btn ${mode === 'rr' ? 'active' : ''}" data-mode="rr" style="${mode === 'rr' ? 'border-color:var(--accent);color:var(--accent-ink);font-weight:600;' : ''}">RR 同刻入队</button>
              <button type="button" class="ghost-btn ${mode === 'sjf' ? 'active' : ''}" data-mode="sjf" style="${mode === 'sjf' ? 'border-color:var(--accent);color:var(--accent-ink);font-weight:600;' : ''}">SJF vs SRTF 双对比</button>
            </div>
          </div>
          ${bodyHtml}
          <div class="widget-controls" style="margin-top:12px;margin-bottom:0;">
            <button type="button" class="btn btn-secondary" id="simPrev" ${step === 0 ? 'disabled' : ''}>上一步</button>
            <button type="button" class="btn" id="simNext" ${step >= maxStep ? 'disabled' : ''}>下一步 →</button>
            <button type="button" class="ghost-btn" id="simAuto">${timer ? '暂停播放' : '自动播放'}</button>
            <button type="button" class="ghost-btn" id="simReset">重置到 t=0</button>
            <span style="font-size:12px;color:var(--text-3);margin-left:auto;">第 ${step} / ${maxStep} 拍</span>
          </div>
        </div>
      `;

      el.querySelectorAll('[data-mode]').forEach(b => {
        b.addEventListener('click', () => { stopAuto(); mode = b.dataset.mode; step = 0; render(); });
      });
      el.querySelectorAll('[data-nf]').forEach(b => {
        b.addEventListener('click', () => { stopAuto(); newFirst = b.dataset.nf === '1'; step = Math.min(step, 20); render(); });
      });
      el.querySelector('#simPrev').addEventListener('click', () => { stopAuto(); if (step > 0) step--; render(); });
      el.querySelector('#simNext').addEventListener('click', () => { stopAuto(); if (step < maxStep) step++; render(); });
      el.querySelector('#simReset').addEventListener('click', () => { stopAuto(); step = 0; render(); });
      el.querySelector('#simAuto').addEventListener('click', () => {
        if (timer) { stopAuto(); render(); return; }
        if (step >= maxStep) step = 0;
        timer = setInterval(() => {
          if (step >= maxStep) { stopAuto(); render(); return; }
          step++;
          render();
        }, 900);
        render();
      });
    }

    render();
  }

  /* =====================================================================
     Widget 3: Sv39 3-Level Page Table Walk Stepper
     ===================================================================== */
  function mountWalkStepper(el) {
    const scenarios = [
      {
        id: 'ok',
        name: '正常 4 KiB 映射 (0x80000abc → 0xaabc)',
        steps: [
          { title: '① 拆 VA = 0x80000abc', status: 'pass', lines: ['VPN[2] = 2, VPN[1] = 0, VPN[0] = 0', 'Offset = 0xabc（原样保留）', '当前 table = root = 0x1000'] },
          { title: '② Level 2 根表', status: 'pass', lines: ['addr = 0x1000 + 8×2 = 0x1010', '读出 PTE = 0x801 (V=1, R=W=X=0)', '非叶子 ✓ → 下级 table = (0x801>>10)<<12 = 0x2000'] },
          { title: '③ Level 1 中间表', status: 'pass', lines: ['addr = 0x2000 + 8×0 = 0x2000', '读出 PTE = 0xc01 (V=1, R=W=X=0)', '非叶子 ✓ → 下级 table = (0xc01>>10)<<12 = 0x3000'] },
          { title: '④ Level 0 末级 + 拼 PA', status: 'pass', lines: ['addr = 0x3000 + 8×0 = 0x3000', '读出 PTE = 0x280b (V|R|X, 叶子 ✓)', 'PA = 0xa000 | 0xabc = 0xaabc，返回 true'] }
        ]
      },
      {
        id: 'v0',
        name: '非法：Level 1 V=0（未映射）',
        steps: [
          { title: '① 拆 VA = 0x80000abc', status: 'pass', lines: ['VPN[2]=2, VPN[1]=0, VPN[0]=0, Offset=0xabc', 'table = 0x1000'] },
          { title: '② Level 2 根表', status: 'pass', lines: ['addr = 0x1010 → PTE = 0x801 (V=1, 目录项)', 'table → 0x2000'] },
          { title: '③ Level 1 中间表 ✗', status: 'fail', lines: ['addr = 0x2000 → PTE = 0xc00 (V=0!)', '命中红线 !(pte & 1) → 未映射缺页', '立刻 return false，绝不分配新页！'] },
          { title: '④ 未到达', status: 'idle', lines: ['已在 Level 1 中止返回 false'] }
        ]
      },
      {
        id: 'wr',
        name: '非法：W=1, R=0（保留组合）',
        steps: [
          { title: '① 拆 VA = 0x80000abc', status: 'pass', lines: ['VPN[2]=2, VPN[1]=0, VPN[0]=0, Offset=0xabc'] },
          { title: '② Level 2 根表', status: 'pass', lines: ['addr = 0x1010 → PTE = 0x801 → table = 0x2000'] },
          { title: '③ Level 1 中间表', status: 'pass', lines: ['addr = 0x2000 → PTE = 0xc01 → table = 0x3000'] },
          { title: '④ Level 0 末级 ✗', status: 'fail', lines: ['addr = 0x3000 → PTE = 0x2805 (V=1, R=0, W=1!)', '命中红线 (pte & 4) && !(pte & 2)', 'RISC-V 规定只写不可读非法 → return false'] }
        ]
      },
      {
        id: 'early-leaf',
        name: '非法：Level 1 提前叶子（非 4KiB）',
        steps: [
          { title: '① 拆 VA = 0x80000abc', status: 'pass', lines: ['VPN[2]=2, VPN[1]=0, VPN[0]=0, Offset=0xabc'] },
          { title: '② Level 2 根表', status: 'pass', lines: ['addr = 0x1010 → PTE = 0x801 → table = 0x2000'] },
          { title: '③ Level 1 中间表 ✗', status: 'fail', lines: ['addr = 0x2000 → PTE = 0xc03 (V=1, R=1!)', 'leaf = (pte & 0xa) != 0 为 true，但 level = 1 ≠ 0', 'walk_4k 仅允许 4KiB 末级叶子 → return false'] },
          { title: '④ 未到达', status: 'idle', lines: ['已在 Level 1 拦截大页返回 false'] }
        ]
      }
    ];

    let scIdx = 0;
    let curStep = 0;

    function render() {
      const sc = scenarios[scIdx];
      el.innerHTML = `
        <div class="widget-box">
          <div class="widget-head">
            <h3>交互演练：Sv39 三级页表 Walk 步进器（含 5 条非法位拦截演示）</h3>
          </div>
          <div class="widget-controls">
            ${scenarios.map((s, i) => `<button type="button" class="pill-btn ${i === scIdx ? 'active' : ''}" data-sc="${i}">${escHtml(s.name)}</button>`).join('')}
          </div>
          <div class="walk-steps">
            ${sc.steps.map((st, i) => {
              let cls = '';
              if (i < curStep) cls = st.status === 'fail' ? 'fail' : (st.status === 'pass' ? 'pass' : '');
              else if (i === curStep) cls = st.status === 'fail' ? 'fail' : 'active';
              return `
                <div class="walk-card ${cls}">
                  <div style="font-weight:700;margin-bottom:6px;">${escHtml(st.title)}</div>
                  ${st.lines.map(l => `<div style="font-family:var(--font-mono);font-size:11.5px;margin-top:3px;word-break:break-word;">${escHtml(l)}</div>`).join('')}
                </div>
              `;
            }).join('')}
          </div>
          <div class="widget-controls" style="margin-bottom:0;">
            <button type="button" class="btn btn-secondary" id="wkPrev" ${curStep === 0 ? 'disabled' : ''}>上一步</button>
            <button type="button" class="btn" id="wkNext" ${curStep >= 3 ? 'disabled' : ''}>下一步 →</button>
            <button type="button" class="ghost-btn" id="wkAll">展开全部 4 步</button>
          </div>
        </div>
      `;

      el.querySelectorAll('[data-sc]').forEach(b => {
        b.addEventListener('click', () => { scIdx = Number(b.dataset.sc); curStep = 0; render(); });
      });
      el.querySelector('#wkPrev').addEventListener('click', () => { if (curStep > 0) curStep--; render(); });
      el.querySelector('#wkNext').addEventListener('click', () => { if (curStep < 3) curStep++; render(); });
      el.querySelector('#wkAll').addEventListener('click', () => { curStep = 3; render(); });
    }

    render();
  }

  window.OSWidgets = {
    mountBitSlicer,
    mountSchedulerSim,
    mountWalkStepper
  };
})();
