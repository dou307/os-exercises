/** 浙大 OS 期末真题与作业按章节融合 + 套卷浏览全链路回归与视觉验收；隔离上下文，不污染用户记录。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, firefox } = require('playwright-core');

const ROOT = path.resolve(__dirname, '../..');
const ENGINE = process.env.BROWSER || 'chrome';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8765/';
const OUT = path.join(ROOT, '_work/zju-exams-qa', BASE.startsWith('https:') ? 'online' : 'local');
const checks = [], errors = [], failures = [];
const check = (name, value) => {
  checks.push({ name, ok: Boolean(value) });
  console.log(`${value ? 'PASS' : 'FAIL'} ${name}`);
  assert.ok(value, name);
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await (ENGINE === 'firefox' ? firefox : chromium).launch(
    ENGINE === 'firefox' ? { headless: true } : { headless: true, channel: ENGINE }
  );
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('response', (r) => {
      if (r.status() >= 400 && !r.url().includes('/api/notes/')) failures.push(`${r.status()} ${r.url()}`);
    });
    const go = async (h) => {
      await page.goto(BASE + h, { waitUntil: 'networkidle' });
      await page.waitForSelector('main h1');
    };

    // 1. 首页展示合并后的全库 1040 题（408 755 + 浙大 285）、结构化双梯队主/次分区与 16 张章节卡片
    await go('');
    const homeText = await page.locator('main').innerText();
    check('首页展示 1040 总题数与 408 755 + 浙大 285 口径（无开发审核术语）', homeText.includes('1040') && homeText.includes('755') && homeText.includes('285') && !homeText.includes('逐题复核'));
    check('首页保持 16 张课程章节卡且标出浙大题量', await page.locator('.chapter-card').count() === 16 && homeText.includes('含浙大'));
    check('侧栏与首页保留浙大套卷快捷入口', await page.locator('#chapterNav a[href="#/zju"]').count() === 1 && await page.locator('main a[href="#/zju"]').count() === 1);
    check(
      '首页结构化拆分为第一梯队（723题=浙大285+核心408 438）与第二梯队拓展池（317题）',
      await page.locator('section.tier-primary[data-tier-section="1"]').count() === 1
        && await page.locator('section.tier-secondary[data-tier-section="2"]').count() === 1
        && await page.locator('section.tier-primary .home-zju-card').count() === 6
        && await page.locator('section.tier-primary .chapter-card').count() === 8
        && await page.locator('section.tier-secondary .chapter-card').count() === 8
        && homeText.includes('第一梯队')
        && homeText.includes('第二梯队')
        && homeText.includes('723')
        && homeText.includes('317')
    );
    const navText = await page.locator('#chapterNav').innerText();
    check(
      '侧栏按第一梯队核心章与第二梯队拓展章结构分组',
      navText.includes('第一梯队 · 核心章')
        && navText.includes('第二梯队 · 拓展章')
        && await page.locator('#chapterNav .nav-group.is-tier1 .nav-chapter-item').count() === 8
        && await page.locator('#chapterNav .nav-group.is-tier2 .nav-chapter-item').count() === 8
    );
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-home-merged-desktop-light.png`), fullPage: true });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-home-merged-desktop-dark.png`), fullPage: true, animations: 'disabled' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // 1.5 验证 408 与浙大题目题干/选项均为全英文，同时解析与界面保持中文原样，且未标注题无口径提醒噪音
    await go('#/q/c1-s1-0-q001');
    const enStem408 = await page.locator('.stem').innerText();
    const enOpts408 = (await page.locator('.options .opt-text').allInnerTexts()).join(' ');
    check('408 题目题干与选项已全部渲染为英文', !/[\u4e00-\u9fff]/.test(enStem408 + enOpts408) && /[A-Za-z]{4,}/.test(enStem408));
    await page.getByRole('button', { name: '查看解析', exact: true }).click();
    const explain408 = await page.locator('.explain').innerText();
    check('参考解析与界面按钮保持中文原样', /[\u4e00-\u9fff]/.test(explain408));
    check('无口径差异题目不渲染浙大口径提醒（零噪音）', await page.locator('.zju-scope-note').count() === 0);
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-q408-english-desktop-light.png`), fullPage: false });

    // 1.55 验证常规前提说明题（c1-s3-0-q010）不再弹出“复核(2026-10-23)”和“本地审核备注”黄框，而是自然并入解析附注
    await go('#/q/c1-s3-0-q010');
    await page.getByRole('button', { name: '查看解析', exact: true }).click();
    const cleanExplainText = await page.locator('.explain').innerText();
    check(
      '常规前提说明自然并入解析附注（无复核日期与本地审核备注黄框）',
      !cleanExplainText.includes('复核（')
        && !cleanExplainText.includes('本地审核备注')
        && await page.locator('.explain .errata').count() === 0
        && await page.locator('.explain .explain-footnote').count() === 1
    );
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-clean-explain-desktop-light.png`), fullPage: false });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-clean-explain-desktop-dark.png`), fullPage: false, animations: 'disabled' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // 1.6 验证存在口径差异/高频陷阱的题目：未展开解析前不可见，展开解析后精准显示「浙大口径提醒」
    await go('#/q/zju-26-drill-q017');
    check('有口径提醒题在展开解析前不泄露提示', !(await page.locator('.zju-scope-note').isVisible()));
    await page.getByRole('button', { name: '查看解析', exact: true }).click();
    check('展开解析后精准显示浙大口径提醒', (await page.locator('.zju-scope-note').isVisible()) && (await page.locator('.zju-scope-note').innerText()).includes('浙大口径提醒'));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-scope-note-desktop-light.png`), fullPage: false });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-scope-note-desktop-dark.png`), fullPage: false, animations: 'disabled' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // 1.7 验证曾残缺的 zju-24-ws-q007 已恢复完整 fork() 代码块与实质解析，zju-24-ws-q041 已恢复 HTML 表格与单选选项
    await go('#/q/zju-24-ws-q007');
    const ws7Code = await page.locator('.stem pre code').innerText();
    check('zju-24-ws-q007 完整渲染 fork() 代码块与 LINE A', ws7Code.includes('fork()') && ws7Code.includes('value += 15') && ws7Code.includes('LINE A'));
    await page.getByRole('button', { name: '查看解析', exact: true }).click();
    const ws7Explain = await page.locator('.explain').innerText();
    check('zju-24-ws-q007 解析无占位套话并说明独立地址空间', !ws7Explain.includes('这是计算或程序执行题') && ws7Explain.includes('独立'));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-ws-q007-fixed-desktop-light.png`), fullPage: false });

    await go('#/q/zju-24-ws-q041');
    check('zju-24-ws-q041 渲染语义 HTML 表格并恢复 4 项单选自动判分', await page.locator('.stem table').count() === 1 && await page.locator('.options .opt').count() === 4);

    // 2. 核心验证：浙大题已真正合入对应章节，且 8 道归档移出题彻底不出现在构建索引中
    const indexData = await page.evaluate(async () => (await fetch('data/index.json')).json());
    const zjuInIndex = indexData.questions.filter((q) => q.bank === 'zju');
    const excludedIds = ['c2-s3-0-q015', 'c2-s3-0-q028', 'c2-s3-0-q029', 'c2-s3-0-q052', 'c2-s3-0-q054', 'zju-24f-q026', 'zju-25-sld-q094', 'zju-2021-jjm-quiz-t5-q005'];
    check('全库索引合并为 1040 题（755 408 + 285 浙大）且不含已归档异常/超纲题', indexData.questions.length === 1040 && zjuInIndex.length === 285 && excludedIds.every((id) => !indexData.questions.some((q) => q.id === id)));

    await go('#/ch/1');
    const ch1ZjuExpected = zjuInIndex.filter((q) => String(q.ch) === '1').length;
    const ch1AllRows = await page.locator('.chapter-lists a.qitem').count();
    check('第 1 章题单直接包含 408 与浙大真题', ch1AllRows === 56 + ch1ZjuExpected && await page.locator('.chapter-lists .badge.is-zju').count() === ch1ZjuExpected);
    check(
      '第 1 章详情页结构化拆分「浙大必刷（第一梯队）」与「408 拓展选刷（第二梯队）」',
      await page.locator('.chapter-tier-split .chapter-pool-card.is-t1-zju').count() === 1
        && await page.locator('.chapter-tier-split .chapter-pool-card.is-t2-408').count() === 1
    );
    await go('#/ch/5');
    check(
      '核心章（Ch5）详情页将 408 标注为「第一梯队 · 408 核心必刷」',
      await page.locator('.chapter-tier-split .chapter-pool-card.is-t1-zju').count() === 1
        && await page.locator('.chapter-tier-split .chapter-pool-card.is-t1-408').count() === 1
    );
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-ch5-dual-tier-desktop-light.png`), fullPage: false });
    await go('#/ch/1');
    await page.locator('[aria-label="按题源筛选"] button', { hasText: '浙大真题' }).click();
    check('第 1 章可一键筛选仅看本章浙大真题', await page.locator('.chapter-lists a.qitem').count() === ch1ZjuExpected);
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-ch1-merged-desktop-light.png`), fullPage: true });

    // 点击第 1 章里的浙大题 -> 处于第 1 章视角（本章题目目录 + 章节连续题号 + 无 vendor 死链）
    await page.locator('.chapter-lists a.qitem').first().click();
    await page.waitForSelector('.qcard');
    const ch1ZjuQid = await page.locator('.qcard').getAttribute('data-qid');
    const chViewText = await page.locator('main').innerText();
    check('从章节进入浙大题显示所属章节与浙大真题徽章', chViewText.includes('第 1 章') && chViewText.includes('浙大真题') && !chViewText.includes('undefined'));
    check('从章节进入浙大题右侧显示本章题目目录', (await page.locator('#questionToc').innerText()).includes('本章题目目录'));
    check('浙大单题页不生成失效 vendor 链接', await page.locator('a[href^="vendor/kaoyan-408-os/"]').count() === 0);

    // Ch10 章节视角隐藏旧版 Ch6-9 小节名，套卷视角保留修正后的原套卷小节信息
    await go('#/practice/10?scope=all&i=0&qid=zju-26-drill-q007');
    const ch10SourceLine = await page.locator('.qcard .qmeta').innerText();
    check('Ch10 刷 zju-26-drill-q007 不显示跨章 Ch6-9 标题', ch10SourceLine.includes('浙大题库') && !ch10SourceLine.includes('Ch6-9'));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-ch10-clean-source.png`), fullPage: false });
    await go('#/zju-practice/zju-2026-focus-drill?qid=zju-26-drill-q007');
    const setSourceLine = await page.locator('.qcard .qmeta').innerText();
    check('浙大套卷视角保留修正后的原套卷小节信息', setSourceLine.includes('虚拟内存与页面置换') && setSourceLine.includes('复习课件 Q19'));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-set-source.png`), fullPage: false });
    await go(`#/q/${encodeURIComponent(ch1ZjuQid)}`);

    // 验证“多入口、底层唯一题”同步：在第 1 章作答后，切到浙大真题套卷分类立即显示同一作答状态
    const ch1ZjuMeta = zjuInIndex.find((q) => q.id === ch1ZjuQid);
    await page.locator('.options .opt').first().click();
    await page.getByRole('button', { name: '提交答案', exact: true }).click();
    const ch1Ans = await page.evaluate((id) => window.__osExercises.storage.getAnswer(id), ch1ZjuQid);
    const expectedBadgeText = ch1Ans?.correct === true ? '做对' : '做错';
    await go(`#/zju/${encodeURIComponent(ch1ZjuMeta.setId)}`);
    const setRowText = await page.locator(`.qlist a.qitem[href^="#/q/${ch1ZjuQid}"]`).innerText();
    check('在逻辑章节作答后，浙大真题分类同步显示已作答状态（底层唯一题）', setRowText.includes(expectedBadgeText));

    // 验证原先无题的第 15 章现在也有归属的浙大题可刷
    await go('#/ch/15');
    check('第 15 章合入对应浙大真题后可直接浏览刷题', await page.locator('.chapter-lists a.qitem').count() === zjuInIndex.filter((q) => String(q.ch) === '15').length);

    // 3. 浙大套卷视角（#/zju 与 #/zju/<setId>）依然完整可用
    const zjuData = await page.evaluate(async () => (await fetch('data/zju-exams.json')).json());
    check('浙大套卷 JSON 包含 6 套 285 题', zjuData.sets.length === 6 && zjuData.questions.length === 285);
    await go('#/zju');
    check('浙大套卷总览渲染全部 6 套卡片且亮色无横向溢出', await page.locator('.zju-set-card').count() === 6 && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-hub-desktop-light.png`), fullPage: true });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-hub-desktop-dark.png`), fullPage: true, animations: 'disabled' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // 4. 自动判分 + 刷新持久化 + 错题回顾与收藏联动
    const scQ = zjuData.questions.find((q) => q.id !== ch1ZjuQid && q.type === 'single_choice' && q.scoring === 'auto' && q.options.length >= 4);
    const wrongOptIdx = scQ.options.findIndex((o) => o.key !== scQ.originalAnswer);
    await go(`#/zju-practice/${encodeURIComponent(scQ.setId)}?qid=${encodeURIComponent(scQ.id)}`);
    check('套卷刷题模式右侧展示套卷题目目录', (await page.locator('#questionToc').innerText()).includes('套卷题目目录'));
    await page.locator('.options .opt').nth(wrongOptIdx).click();
    await page.getByRole('button', { name: '提交答案', exact: true }).click();
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('main .qcard');
    const afterReload = await page.evaluate((id) => ({
      persistent: window.__osExercises.storage.isPersistent(),
      ans: window.__osExercises.storage.getAnswer(id),
      fav: window.__osExercises.storage.isFavorite(id),
    }), scQ.id);
    check('刷新后浙大作答与收藏稳定持久保存', afterReload.persistent && afterReload.ans?.correct === false && afterReload.fav === true);

    await go('#/review');
    const reviewText = await page.locator('main').innerText();
    check('错题回顾正常展示浙大真题且无 undefined', reviewText.includes('浙大真题') && !reviewText.includes('undefined'));
    await go('#/favorites');
    const favText = await page.locator('main').innerText();
    check('我的收藏正常展示浙大真题且无 undefined', favText.includes('浙大真题') && !favText.includes('undefined'));

    // 5. 带图浙大题目图片完整加载（含新补录的 Ch11 树形目录访盘大题配图）
    for (const targetQid of [zjuData.questions.find((q) => (q.stemHtml || '').includes('assets/zju/')).id, 'zju-26-drill-q028']) {
      await go(`#/q/${encodeURIComponent(targetQid)}`);
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('.stem img, .explain-body img')];
        return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
      }, { timeout: 5000 });
    }
    check('浙大带图题目图片完整加载（含 zju-26-drill-q028 目录树图）', true);

    // 6. 综合题自评流程
    const crQ = zjuData.questions.find((q) => q.type === 'constructed_response');
    await go(`#/q/${encodeURIComponent(crQ.id)}`);
    await page.getByRole('button', { name: '查看解析', exact: true }).click();
    await page.getByRole('button', { name: '自评：会做', exact: true }).click();
    const crAns = await page.evaluate((id) => window.__osExercises.storage.getAnswer(id), crQ.id);
    check('浙大综合题展开解析并完成自评', crAns && crAns.selfAssessment === 'got');

    // 7. 搜索：全库 876 单选 / 408 640 单选 / 浙大 236 单选精准切换
    await go('#/search?type=single_choice');
    check('默认全库单选搜索命中 876 道', (await page.locator('main').innerText()).includes('命中 876 道'));
    await go('#/search?bank=408&type=single_choice');
    check('筛选 408 单选保持 640 道', (await page.locator('main').innerText()).includes('命中 640 道'));
    await go('#/search?bank=zju&type=single_choice');
    check('筛选浙大单选命中 236 道且无 undefined', (await page.locator('main').innerText()).includes('命中 236 道') && !(await page.locator('main').innerText()).includes('undefined'));

    // 8. 模拟考试：支持全部题库按章抽题与浙大真题预设
    await go('#/exam?preset=zju');
    await page.getByRole('button', { name: '开始考试', exact: true }).click();
    await page.waitForSelector('.exam-card');
    const examQid = await page.locator('.exam-card').getAttribute('data-qid');
    check('浙大真题模拟卷抽取 zju-* 题目', Boolean(examQid && examQid.startsWith('zju-')));
    await page.locator('.options .opt').first().click();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: '交卷', exact: true }).click();
    await page.waitForSelector('.exam-result-hero');
    await page.locator('.exam-expand').first().click();
    await page.waitForSelector('.exam-inline-detail');
    check('浙大模拟考交卷与行内解析正常', await page.locator('.exam-inline-detail').isVisible());

    // 9. 390px 移动端首页双梯队、章节融合页与套卷总览无横向溢出，且滚动到底部时末尾卡片不被浮动计时器遮挡
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      Object.keys(localStorage).forEach((k) => { if (k.includes('timer') || k.includes('focus')) localStorage.removeItem(k); });
    });
    await page.reload({ waitUntil: 'networkidle' });
    await go('');
    await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().right <= 1);
    check('390px 移动端首页双梯队无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const mobileBottomClear = await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      const lastCard = [...document.querySelectorAll('main > section, main > .card')].pop();
      const host = document.querySelector('focus-sync-timer, [data-focus-sync-timer]')
        || [...document.body.children].find((el) => el.shadowRoot && el.shadowRoot.querySelector('.fs-shell'));
      const shell = host?.shadowRoot?.querySelector('.fs-shell');
      if (!lastCard || !shell) return { ok: false, reason: 'missing element' };
      const cardRect = lastCard.getBoundingClientRect();
      const timerRect = shell.getBoundingClientRect();
      return {
        ok: cardRect.bottom <= timerRect.top,
        cardBottom: Math.round(cardRect.bottom),
        timerTop: Math.round(timerRect.top),
      };
    });
    check(`390px 移动端滚动到底部不被浮动计时器遮挡 (cardBottom=${mobileBottomClear.cardBottom} <= timerTop=${mobileBottomClear.timerTop})`, mobileBottomClear.ok);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-home-merged-mobile.png`), fullPage: true });
    await go('#/ch/1');
    await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().right <= 1);
    check('390px 移动端第 1 章融合题单无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-ch1-merged-mobile.png`), fullPage: false });

    await go('#/zju');
    await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().right <= 1);
    check('390px 移动端浙大套卷无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-hub-mobile.png`), fullPage: true });

    check('全程无脚本报错或资源 4xx/5xx', !errors.length && !failures.length);
    await context.close();
  } finally {
    fs.writeFileSync(path.join(OUT, `${ENGINE}-checks.json`), JSON.stringify({ BASE, ENGINE, checks, errors, failures }, null, 2));
    await browser.close();
  }
  console.log(`${checks.length}/${checks.length} PASS`);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
