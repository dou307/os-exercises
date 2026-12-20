/** 浙大 OS 期末真题与作业专区的浏览器端到端回归与视觉验收；隔离上下文，不污染用户记录。 */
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

    // 1. 首页不破坏 408 基准契约且展示浙大真题入口
    await go('');
    const homeText = await page.locator('main').innerText();
    check('首页保留 760 题与逐题复核口径', homeText.includes('760') && homeText.includes('逐题'));
    check('首页保持 16 张课程章节卡不变', await page.locator('.chapter-card').count() === 16);
    check('侧栏与首页展示浙大真题入口', await page.locator('#chapterNav a[href="#/zju"]').count() === 1 && await page.locator('main a[href="#/zju"]').count() === 1);

    // 2. 加载 data/zju-exams.json 并验证 #/zju 总览页
    const zjuData = await page.evaluate(async () => (await fetch('data/zju-exams.json')).json());
    check('浙大题库 JSON 包含 5 套试卷与题目', Array.isArray(zjuData.sets) && zjuData.sets.length === 5 && Array.isArray(zjuData.questions) && zjuData.questions.length >= 200);

    await go('#/zju');
    check('浙大真题总览渲染全部 5 套卡片', await page.locator('.zju-set-card').count() === zjuData.sets.length);
    check('桌面端亮色总览无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-hub-desktop-light.png`), fullPage: true });

    // 暗色模式验收
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-hub-desktop-dark.png`), fullPage: true });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // 3. 单套试卷题单页 + 筛选
    const firstSet = zjuData.sets[0];
    const firstSetQuestions = zjuData.questions.filter((q) => q.setId === firstSet.id);
    await go(`#/zju/${encodeURIComponent(firstSet.id)}`);
    check('套卷题单页列出全部题目', await page.locator('.qlist li').count() === firstSetQuestions.length);

    // 4. 顺序刷题页 + 单选题自动判分 + 刷新持久化
    const scQ = zjuData.questions.find((q) => q.type === 'single_choice' && q.scoring === 'auto' && q.options && q.options.length >= 4);
    const wrongOptIdx = scQ.options.findIndex((o) => o.key !== scQ.originalAnswer);
    const rightOptIdx = scQ.options.findIndex((o) => o.key === scQ.originalAnswer);
    check('找到可自动判分的浙大单选题', Boolean(scQ) && wrongOptIdx >= 0 && rightOptIdx >= 0);

    await go(`#/zju-practice/${encodeURIComponent(scQ.setId)}?qid=${encodeURIComponent(scQ.id)}`);
    const cardText = await page.locator('.qcard').innerText();
    check('题卡展示浙大真题徽章且无 undefined', cardText.includes('浙大真题') && !cardText.includes('undefined'));
    check('右侧展示套卷题目目录', (await page.locator('#questionToc').innerText()).includes('套卷题目目录'));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-practice-desktop-light.png`), fullPage: true });

    // 先选错以触发错题与自动收藏
    await page.locator('.options .opt').nth(wrongOptIdx).click();
    await page.getByRole('button', { name: '提交答案', exact: true }).click();
    const wrongSaved = await page.evaluate((id) => window.__osExercises.storage.getAnswer(id), scQ.id);
    check('浙大单选错选后自动判错并记录', wrongSaved && wrongSaved.correct === false);

    // 刷新页面验证 localStorage validId 支持 zju-* 持久化（不退回内存模式）
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('main .qcard');
    const afterReload = await page.evaluate((id) => ({
      persistent: window.__osExercises.storage.isPersistent(),
      ans: window.__osExercises.storage.getAnswer(id),
      fav: window.__osExercises.storage.isFavorite(id),
    }), scQ.id);
    check('刷新后浙大作答与收藏稳定持久保存', afterReload.persistent && afterReload.ans?.correct === false && afterReload.fav === true);

    // 5. 错题回顾与收藏页展示浙大题目且无第undefined题
    await go('#/review');
    const reviewText = await page.locator('main').innerText();
    check('错题回顾正常展示浙大真题且无 undefined', reviewText.includes('浙大真题') && !reviewText.includes('undefined'));

    await go('#/favorites');
    const favText = await page.locator('main').innerText();
    check('我的收藏正常展示浙大真题且无 undefined', favText.includes('浙大真题') && !favText.includes('undefined'));

    // 6. 单题页（含图片题检查）
    const imgQ = zjuData.questions.find((q) => (q.stemHtml || '').includes('assets/zju/'));
    if (imgQ) {
      await go(`#/q/${encodeURIComponent(imgQ.id)}`);
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('.stem img, .explain-body img')];
        return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
      }, { timeout: 5000 });
      const imgLoaded = await page.evaluate(() => {
        const imgs = [...document.querySelectorAll('.stem img, .explain-body img')];
        return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
      });
      check('浙大带图题目图片完整加载', imgLoaded);
      check('浙大单题页不生成失效 vendor 链接', await page.locator('a[href^="vendor/kaoyan-408-os/"]').count() === 0);
    }

    // 7. 综合/简答题自评流程
    const crQ = zjuData.questions.find((q) => q.type === 'constructed_response');
    if (crQ) {
      await go(`#/q/${encodeURIComponent(crQ.id)}`);
      await page.getByRole('button', { name: '查看解析', exact: true }).click();
      check('浙大综合题展开参考解析', await page.locator('.explain').isVisible());
      await page.getByRole('button', { name: '自评：会做', exact: true }).click();
      const crAns = await page.evaluate((id) => window.__osExercises.storage.getAnswer(id), crQ.id);
      check('浙大综合题自评记录生效', crAns && crAns.selfAssessment === 'got');
    }

    // 8. 搜索兼容性：408 基准保持 645 单选 + 浙大题库搜索正常
    await go('#/search?type=single_choice');
    check('默认搜索 408 单选保持 645 题口径', (await page.locator('main').innerText()).includes('命中 645 道'));
    await go('#/search?bank=zju');
    const zjuSearchText = await page.locator('main').innerText();
    check('浙大题库搜索返回命中且无 undefined', zjuSearchText.includes('浙大真题') && !zjuSearchText.includes('undefined') && await page.locator('.qlist li').count() > 0);

    // 9. 浙大真题模拟考试流程
    await go('#/exam?preset=zju');
    const examSetupText = await page.locator('main').innerText();
    check('模拟考试支持浙大真题预设', examSetupText.includes('浙大校内真题'));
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

    // 10. 390px 移动端总览与做题视觉验收（无横向溢出）
    await page.setViewportSize({ width: 390, height: 844 });
    await go('#/zju');
    await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().right <= 1);
    check('390px 移动端浙大总览无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-hub-mobile.png`), fullPage: true });

    await go(`#/q/${encodeURIComponent(scQ.id)}`);
    await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().right <= 1);
    check('390px 移动端浙大单题无横向溢出', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(OUT, `${ENGINE}-zju-practice-mobile.png`), fullPage: true });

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
