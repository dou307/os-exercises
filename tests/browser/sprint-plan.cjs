/** 第二轮升级专项浏览器验收：覆盖全部 P0/P1/P2 修复与 Codex 6.3 Astra 二轮复审全部测试项。 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

const ROOT = path.resolve(__dirname, "../..");
const OUT = path.join(ROOT, "_work/sprint-2026-12-13");
const BASE = process.env.BASE_URL || "http://127.0.0.1:8765/";
const ENGINE = process.env.BROWSER || "chrome";

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, channel: ENGINE });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    const badResponses = [];
    let expectOfflineError = false;
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      if (expectOfflineError && m.text().includes("503")) return;
      errors.push(`console.error: ${m.text()}`);
    });
    page.on("response", (r) => {
      if (r.status() >= 400 && !r.url().includes("favicon") && !r.url().includes("/api/notes/health")) {
        badResponses.push(`${r.status()} ${r.url()}`);
      }
    });

    const checkNoOverflow = async (label) => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${label} horizontal overflow=${overflow}`);
    };

    const resetClean = async () => {
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
      await page.goto(BASE, { waitUntil: "networkidle" });
      await page.reload({ waitUntil: "networkidle" });
    };

    // 1. 直接复现并验证用户上报的线上 Bug：#/practice/3?scope=core&i=0
    await page.goto(BASE + "#/practice/3?scope=core&i=0", { waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    await page.locator(".fallback-scope-notice").waitFor({ state: "visible" });
    const ch3MainTotal = await page.evaluate(async () => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      return idx.questions.filter((q) => String(q.ch) === "3" && q.review !== "disputed" && q.tier === "later").length;
    });
    assert.ok(!(await page.locator("#main").innerText()).includes("这个范围暂时没有题目"), "不应再报空范围错误");
    assert.ok((await page.locator(".pager-top .pos").innerText()).includes(`第 1 / ${ch3MainTotal} 题`));
    const hintBtn = page.locator(".q-note-btn");
    await hintBtn.waitFor({ state: "visible" });
    await hintBtn.click();
    await page.locator(".notes-pane").waitFor({ state: "visible" });
    assert.equal(await page.locator(".explain").isVisible(), false, "先看概念笔记不应剧透题目解析");
    await checkNoOverflow("practice-ch3-fallback");
    await page.screenshot({ path: path.join(OUT, "01-practice-ch3-fallback-1440.png"), fullPage: false });

    await page.locator(".pager-top button", { hasText: "下一题" }).click();
    await page.waitForFunction((total) => document.querySelector(".pager-top .pos")?.textContent?.includes(`第 2 / ${total} 题`), ch3MainTotal);
    await page.locator(".fallback-scope-notice button", { hasText: "标记本章已学完" }).waitFor({ state: "visible" });

    await page.locator(".fallback-scope-notice button", { hasText: "标记本章已学完" }).click();
    await page.waitForFunction(() => location.hash.includes("scope=core"));
    await page.locator(".qcard").waitFor({ state: "visible" });
    assert.equal(await page.locator(".fallback-scope-notice").count(), 0);

    // 反向回退：已标记学完后再访问历史 scope=later 链接，自动切回 core
    await page.goto(BASE + "#/practice/3?scope=later&i=0", { waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    assert.ok((await page.locator(".fallback-scope-notice").innerText()).includes("已标记为“已学完”"));
    console.log("PASS 1: #/practice/3?scope=core&i=0 正/反向回退、无剧透先看笔记与标记学完");

    // 2. 首页冲刺横幅 + 今日目标稳定性（日内做新题目标不缩水、重复刷同一题不虚增新覆盖、全覆盖保温0题不误标✓）
    await resetClean();
    await page.locator(".sprint-banner").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.getElementById("notesStatusBtn")?.classList.contains("is-online"));
    const initialGoal = Number((await page.locator(".goal-ring-center span").innerText()).replace(/\D/g, ""));
    const step2Initial = await page.locator(".sprint-task-box").nth(1).locator(".sprint-task-name").innerText();
    assert.ok(step2Initial.includes(`/ ${initialGoal} 题`), `首页圆环目标(${initialGoal})应与 Step 2(${step2Initial})一致`);
    await checkNoOverflow("home-sprint-desktop");
    await page.screenshot({ path: path.join(OUT, "02-home-sprint-1440.png"), fullPage: false });

    // 验证日内连续做新题目标不缩水，且反复刷同一道题不增加新覆盖数
    await page.evaluate(async () => {
      const s = window.__osExercises.storage;
      const idx = await fetch("data/index.json").then((r) => r.json());
      const ch1Core = idx.questions.filter((q) => String(q.ch) === "1" && q.review !== "disputed" && q.tier !== "supplement" && q.scoring === "auto");
      // 同一题反复提交 10 次 -> 新覆盖只算 1 题
      for (let i = 0; i < 10; i++) s.recordAnswer(ch1Core[0].id, "C", true, "auto");
      // 再做 4 道不同新题 -> 新覆盖共 5 题
      for (let i = 1; i <= 4; i++) s.recordAnswer(ch1Core[i].id, "A", true, "auto");
    });
    await page.reload({ waitUntil: "networkidle" });
    const afterGoal = Number((await page.locator(".goal-ring-center span").innerText()).replace(/\D/g, ""));
    const afterVal = Number((await page.locator(".goal-ring-center b").innerText()).replace(/\D/g, ""));
    assert.equal(afterGoal, initialGoal, "当天内多做新题，今日目标分母不应缩水");
    assert.equal(afterVal, 5, "反复提交同一题不应虚增今日去重新覆盖数");

    // 验证全覆盖保温期（所有 691 主线核心题均在昨天做完，今日 0 题）不会误标 is-done / ✓
    await page.evaluate(async () => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      const yesterday = new Date(Date.now() - 2 * 86400000).toISOString();
      const answers = {};
      idx.questions
        .filter((q) => q.review !== "disputed" && q.tier !== "supplement")
        .forEach((q) => {
          answers[q.id] = q.scoring === "auto"
            ? { selected: "A", correct: true, scoring: "auto", firstCorrect: true, attempts: 1, firstAt: yesterday, lastAt: yesterday }
            : { selected: "", correct: null, scoring: "self_assess", firstCorrect: null, attempts: 1, firstAt: yesterday, lastAt: yesterday, selfAssessment: "got" };
        });
      const raw = JSON.parse(localStorage.getItem("os-exercises:v1") || "{}");
      raw.answers = answers;
      raw.dailyActivity = {};
      localStorage.setItem("os-exercises:v1", JSON.stringify(raw));
    });
    await page.reload({ waitUntil: "networkidle" });
    const maintBox = page.locator(".sprint-task-box").nth(1);
    const maintClass = await maintBox.getAttribute("class");
    const maintTitle = await maintBox.locator(".sprint-task-name").innerText();
    assert.ok(!maintClass.includes("is-done"), "全覆盖保温期今日 0 题不应误标 is-done");
    assert.ok(!maintTitle.includes("✓") && maintTitle.includes("0 /"), `保温期今日 0 题不应显示 ✓，实际：${maintTitle}`);
    await page.goto(BASE + "#/plan", { waitUntil: "networkidle" });
    const planMaintMeta = await page.locator(".plan-overall-meta").innerText();
    assert.ok(planMaintMeta.includes("今日保温 0/"), `计划页全覆盖保温期应切换为今日保温口径，实际：${planMaintMeta}`);
    console.log("PASS 2: 今日目标稳定性、去重新覆盖防刷与全覆盖保温期口径统一");

    // 3. 章节零基础引导卡 + Obsidian 离线后重新展开强制重试 + 第 7 章 9 题真抽卷核验
    await resetClean();
    let offlineMock = true;
    expectOfflineError = true;
    await page.route("**/api/notes/health", async (route) => {
      if (offlineMock) {
        await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false }) });
      } else {
        await route.continue();
      }
    });
    // 重新加载页面以模拟初始离线（boot 缓存 available:false），再测试恢复在线后重新展开能否强制重探
    await page.goto(BASE + "#/ch/3", { waitUntil: "networkidle" });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".chapter-guide-card").waitFor({ state: "visible" });
    assert.equal(await page.locator(".chapter-guide-card a", { hasText: "本章 15 题小测" }).count(), 1);
    // 第一次展开命中离线缓存 -> 显示离线提示并记录失败
    await page.locator(".chapter-abstract-box > summary").click();
    await page.waitForFunction(() => document.querySelector(".chapter-abstract-body")?.textContent?.includes("未连上本机笔记服务"));
    // 模拟本机笔记服务随后启动，收起并重新展开 -> 触发 checkNotesHealth(true) 强制重探并成功渲染 [!abstract]
    offlineMock = false;
    expectOfflineError = false;
    await page.locator(".chapter-abstract-box > summary").click();
    await page.locator(".chapter-abstract-box > summary").click();
    await page.locator(".chapter-abstract-body .md-callout").first().waitFor({ state: "visible" });
    await page.unroute("**/api/notes/health");
    await checkNoOverflow("chapter3-guide-abstract");
    await page.screenshot({ path: path.join(OUT, "03-chapter3-guide-abstract-1440.png"), fullPage: false });

    // 核验摘要提取在首个正文 ## 标题处严格截止（即使前面没有 [!abstract]，也不误抓正文里的 [!warning]）
    const abstractStopOk = await page.evaluate(async () => {
      const mod = await import("./js/study-plan.js");
      const sample1 = "# 标题\n\n简介\n\n## 正文第一节\n\n> [!warning] 正文内警告不应抓出\n> 内容\n";
      const sample2 = "# 标题\n\n```md\n> [!abstract] 代码块示例不应抓出\n```\n\n> [!abstract]- 核心\n> 真实要点\n\n## 正文\n\n> [!warning] 后续警告\n";
      const out2 = mod.extractAbstractFromMarkdown(sample2);
      return mod.extractAbstractFromMarkdown(sample1) === ""
        && out2.includes("真实要点")
        && !out2.includes("代码块示例不应抓出")
        && !out2.includes("后续警告");
    });
    assert.equal(abstractStopOk, true, "摘要提取必须在首个正文 ## 标题处停止并忽略围栏代码块");

    // 第 7 章动态小测验收：实际点击开始考试并逐题核验抽出的题全为第 7 章非争议非补充核心单选
    await page.goto(BASE + "#/ch/7", { waitUntil: "networkidle" });
    const expectedCh7QuizCount = await page.evaluate(async () => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      const eligible = idx.questions.filter(
        (q) => String(q.ch) === "7" && q.type === "single_choice" && q.scoring === "auto" && q.review !== "disputed" && q.tier !== "supplement"
      );
      return Math.min(15, eligible.length);
    });
    const ch7QuizLink = page.locator(".chapter-guide-card a", { hasText: `本章 ${expectedCh7QuizCount} 题小测` });
    await ch7QuizLink.waitFor({ state: "visible" });
    await ch7QuizLink.click();
    await page.locator(`input[name="examCount"][value="${expectedCh7QuizCount}"]:checked`).waitFor({ state: "attached" });
    assert.equal(await page.locator("#examCoreOnly").isChecked(), true, "单章验收应默认勾选仅限主线核心题");
    await page.getByRole("button", { name: "开始考试", exact: true }).click();
    await page.locator(".exam-card").waitFor({ state: "visible" });
    assert.equal(await page.locator(".exam-grid-btn").count(), expectedCh7QuizCount, `第 7 章实际抽卷应恰好为 ${expectedCh7QuizCount} 道核心单选`);
    const ch7Check = await page.evaluate(async (expectedN) => {
      const active = JSON.parse(sessionStorage.getItem("os-exercises:exam-active") || "{}");
      const idx = await fetch("data/index.json").then((r) => r.json());
      const byId = new Map(idx.questions.map((q) => [q.id, q]));
      return active.ids.length === expectedN && active.ids.every((id) => {
        const q = byId.get(id);
        return q && String(q.ch) === "7" && q.type === "single_choice" && q.scoring === "auto" && q.review !== "disputed" && q.tier !== "supplement";
      });
    }, expectedCh7QuizCount);
    assert.equal(ch7Check, true, "第 7 章抽出的题必须逐题满足核心自动判分单选约束");
    console.log(`PASS 3: 章节导读离线强制重试、摘要截止规则与第 7 章真抽 ${expectedCh7QuizCount} 题逐题核验`);

    // 4. 固定队列防重排（含真实答对、刷新首题、浏览器后退与前进）+ 本轮计数
    await resetClean();
    const q1Ans = await page.evaluate(async () => {
      const s = window.__osExercises.storage;
      s.recordAnswer("c1-s1-0-q001", "A", false, "auto");
      s.recordAnswer("c1-s1-0-q002", "A", false, "auto");
      const doc = await fetch("data/questions/1.json").then((r) => r.json());
      return doc.questions.find((q) => q.id === "c1-s1-0-q001").originalAnswer;
    });
    await page.goto(BASE + "#/queue?mode=due&fresh=1", { waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    // 验证 fresh=1 已被 replaceState 消费并固定首题 qid
    assert.ok(!page.url().includes("fresh=1") && page.url().includes("qid="), `首题 URL 应消费 fresh 并固定 qid，实际：${page.url()}`);
    const firstDueId = await page.locator(".qcard").getAttribute("data-qid");
    assert.ok((await page.locator(".practice-summary").innerText()).includes("本轮已答 0 · 本轮答对 0"), "进入盲答队列时本轮已答必须为 0");
    assert.ok((await page.locator(".qhead").innerText()).includes("盲答复查"));
    assert.equal(await page.locator(".explain").isVisible(), false);
    assert.equal(await page.locator(".options .opt").first().isDisabled(), false);
    await page.screenshot({ path: path.join(OUT, "04-due-blind-review-1440.png"), fullPage: false });

    // 刷新首题 -> 仍保持 1/2 与同一题，不重排
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    assert.equal(await page.locator(".qcard").getAttribute("data-qid"), firstDueId);
    assert.ok((await page.locator(".pager-top .pos").innerText()).includes("第 1 / 2 题"));

    // 真正答对第一题（动态读取其真实正确答案）
    const realAns = await page.evaluate(async (qid) => {
      const doc = await fetch("data/questions/1.json").then((r) => r.json());
      return doc.questions.find((q) => q.id === qid).originalAnswer;
    }, firstDueId);
    const keyIdx = ["A", "B", "C", "D", "E"].indexOf(realAns);
    assert.ok(keyIdx >= 0, `预期拿到有效答案键，实际：${realAns} (q001=${q1Ans})`);
    await page.locator(".options .opt").nth(keyIdx).click();
    await page.getByRole("button", { name: "提交答案", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".practice-summary")?.textContent?.includes("本轮已答 1 · 本轮答对 1"));

    // 切到第 2 题 -> 应为 2/2（绝不缩水为 1/1）
    await page.locator(".pager-top button", { hasText: "下一题" }).click();
    await page.waitForFunction(() => document.querySelector(".pager-top .pos")?.textContent?.includes("第 2 / 2 题"));
    const secondDueId = await page.locator(".qcard").getAttribute("data-qid");
    assert.notEqual(secondDueId, firstDueId);
    await page.locator(".queue-end-bar").waitFor({ state: "visible" });

    // 浏览器真实后退 -> 必须回到第 1 题（1/2），绝不能重算缩成 1/1 的第 2 题！
    await page.goBack({ waitUntil: "networkidle" });
    await page.waitForFunction((id) => document.querySelector(".qcard")?.getAttribute("data-qid") === id, firstDueId);
    assert.ok((await page.locator(".pager-top .pos").innerText()).includes("第 1 / 2 题"), "浏览器后退必须保持固定队列 1/2");
    // 浏览器真实前进 -> 回到第 2 题（2/2）
    await page.goForward({ waitUntil: "networkidle" });
    await page.waitForFunction((id) => document.querySelector(".qcard")?.getAttribute("data-qid") === id, secondDueId);
    assert.ok((await page.locator(".pager-top .pos").innerText()).includes("第 2 / 2 题"));

    // 跨队列后退保护：从 due 切入另一套队列（beginner），再按浏览器后退，原 due 快照与本轮计数绝不丢失！
    await page.goto(BASE + "#/queue?mode=beginner&ch=3&fresh=1", { waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    assert.ok(page.url().includes("run="), "每个独立队列运行应生成独立 run 快照标识");
    await page.goBack({ waitUntil: "networkidle" });
    await page.waitForFunction((id) => document.querySelector(".qcard")?.getAttribute("data-qid") === id, secondDueId);
    assert.ok((await page.locator(".pager-top .pos").innerText()).includes("第 2 / 2 题"), "跨队列浏览器后退必须保持原 due 快照 2/2");
    assert.ok((await page.locator(".practice-summary").innerText()).includes("本轮已答 1 · 本轮答对 1"), "跨队列浏览器后退必须保留原轮次本轮计数");

    // 零基础队列 unmasteredOnly 过滤与全掌握回退验证（用题量紧凑的第 4 章）
    await page.evaluate(async () => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      const ch4Core = idx.questions.filter((q) => String(q.ch) === "4" && q.review !== "disputed" && q.tier !== "supplement");
      const s = window.__osExercises.storage;
      // 先掌握前 2 题 -> fresh=unmastered 应过滤掉已掌握的 2 题
      ch4Core.slice(0, 2).forEach((q) => {
        if (q.scoring === "auto") s.recordAnswer(q.id, "A", true, "auto");
        else { s.recordAnswer(q.id, "", null, "self_assess"); s.recordSelfAssessment(q.id, "got"); }
      });
    });
    const ch4Total = await page.evaluate(async () => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      return idx.questions.filter((q) => String(q.ch) === "4" && q.review !== "disputed" && q.tier !== "supplement").length;
    });
    await page.goto(BASE + "#/queue?mode=beginner&ch=4&fresh=unmastered", { waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    assert.ok((await page.locator(".pager-top .pos").innerText()).includes(`第 1 / ${ch4Total - 2} 题`), "刷新剩余未掌握题应真实过滤已掌握题");
    // 再掌握剩余全部 -> fresh=unmastered 应平滑回退为整章复习而非空队列
    await page.evaluate(async () => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      const ch4Core = idx.questions.filter((q) => String(q.ch) === "4" && q.review !== "disputed" && q.tier !== "supplement");
      const s = window.__osExercises.storage;
      ch4Core.forEach((q) => {
        if (q.scoring === "auto") s.recordAnswer(q.id, "A", true, "auto");
        else { s.recordAnswer(q.id, "", null, "self_assess"); s.recordSelfAssessment(q.id, "got"); }
      });
    });
    await page.goto(BASE + "#/queue?mode=beginner&ch=4&fresh=unmastered", { waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    assert.ok((await page.locator(".pager-top .pos").innerText()).includes(`第 1 / ${ch4Total} 题`), "全章掌握后刷新应回退整章复习队列");

    // 缺省 ch 的 #/queue?mode=beginner 不为空
    await page.goto(BASE + "#/queue?mode=beginner", { waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    console.log("PASS 4: 固定队列答对不缩水、刷新/后退/前进、跨队列多快照隔离与零基础未掌握过滤回退");

    // 5. 盲答旧草稿/收藏笔记防剧透（含点击「重做本题」及快捷键 r）+ 争议题/综合题未点自评保留 review + 跨刷新/跨路由自评严格幂等
    await resetClean();
    const { crId, disputedId } = await page.evaluate(async () => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      const cr = idx.questions.find((q) => q.type === "constructed_response" && q.review !== "disputed");
      const disp = idx.questions.find((q) => q.review === "disputed");
      const s = window.__osExercises.storage;
      s.recordAnswer(cr.id, "", null, "self_assess");
      s.recordSelfAssessment(cr.id, "review");
      s.saveDraft(cr.id, "历史绝密解答草稿_DO_NOT_LEAK");
      s.addQuestionNote(cr.id, "历史绝密收藏笔记_DO_NOT_LEAK");
      // 争议题自评 review，会出现在 mode=wrong 盲答队列
      s.recordAnswer(disp.id, "A", null, "excluded");
      s.recordSelfAssessment(disp.id, "review");
      return { crId: cr.id, disputedId: disp.id };
    });
    await page.goto(BASE + "#/queue?mode=due&fresh=1", { waitUntil: "networkidle" });
    await page.locator(`.qcard[data-qid="${crId}"]`).waitFor({ state: "visible" });
    assert.equal(await page.locator(".self-answer textarea").inputValue(), "", "盲答综合题文本框必须为空防剧透");
    assert.ok((await page.locator(".self-answer label").innerText()).includes("输入将覆盖旧草稿"), "存在旧草稿时盲答标签应提示覆盖风险");
    assert.equal(await page.locator(".blind-old-box").count(), 1, "历史草稿应折叠在 details 中");
    assert.equal(await page.locator(".blind-notes-reveal-btn").count(), 1, "已收藏笔记提交前应折叠防剧透");

    // 盲答期间点击「重做本题」按钮与按快捷键 r -> 绝不可绕过盲答或泄露历史草稿/笔记！
    await page.locator(".q-redo-btn").click();
    assert.equal(await page.locator(".self-answer textarea").inputValue(), "", "点击重做本题后仍须保持盲答隐藏旧草稿");
    assert.equal(await page.locator(".blind-notes-reveal-btn").count(), 1, "点击重做本题后已收藏笔记仍须折叠防剧透");
    await page.locator("h1.practice-title").click();
    await page.keyboard.press("r");
    assert.equal(await page.locator(".self-answer textarea").inputValue(), "", "按快捷键 R 后仍须保持盲答隐藏旧草稿");
    assert.equal(await page.locator(".blind-notes-reveal-btn").count(), 1, "按快捷键 R 后已收藏笔记仍须折叠防剧透");

    // 点提交答案（展开解析与自评）后，未点自评前原 review 状态必须保留！
    await page.getByRole("button", { name: "提交答案", exact: true }).click();
    const keptReview = await page.evaluate((id) => window.__osExercises.storage.getAnswer(id).selfAssessment, crId);
    assert.equal(keptReview, "review", "盲答综合题未点自评前绝不能抹除原 review 状态");
    // 连续点击 5 次「自评：会做」 -> 刷新页面 -> 再点「自评：会做」 -> 切路由再回单题页点「自评：会做」 -> 跨生命周期连对严格幂等为 1！
    const gotBtn = page.getByRole("button", { name: "自评：会做", exact: true });
    for (let i = 0; i < 5; i++) await gotBtn.click();
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "自评：会做", exact: true }).click();
    await page.goto(BASE + "#/plan", { waitUntil: "networkidle" });
    await page.goto(BASE + `#/q/${encodeURIComponent(crId)}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "自评：会做", exact: true }).click();
    const ebStreak = await page.evaluate((id) => {
      const m = JSON.parse(localStorage.getItem("os-exercises:ebbinghaus:v1") || "{}");
      return m[id]?.streak;
    }, crId);
    assert.equal(ebStreak, 1, `同一次作答跨刷新与跨路由重复自评会做，连对次数应严格幂等保持 1，实际：${ebStreak}`);

    // 争议题在 mode=wrong 盲答中点「提交答案」但未点自评就离开 -> 原 review 状态必须保留！
    await page.goto(BASE + "#/queue?mode=wrong&fresh=1", { waitUntil: "networkidle" });
    await page.locator(`.qcard[data-qid="${disputedId}"]`).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "提交答案", exact: true }).click();
    await page.goto(BASE + "#/plan", { waitUntil: "networkidle" });
    const keptDisputedReview = await page.evaluate((id) => window.__osExercises.storage.getAnswer(id).selfAssessment, disputedId);
    assert.equal(keptDisputedReview, "review", "盲答争议题未点自评离开时必须保留原 review 状态");

    // 单选题盲答演草纸默认收起防剧透 + 提交后再点「重做本题」必须清本轮计数并继续保持盲答隔离！
    await resetClean();
    await page.evaluate(() => {
      const s = window.__osExercises.storage;
      s.recordAnswer("c1-s1-0-q001", "A", false, "auto");
      s.saveDraft("c1-s1-0-q001", "单选历史演算过程_DO_NOT_AUTO_OPEN");
      s.addQuestionNote("c1-s1-0-q001", "单选历史收藏答案_DO_NOT_LEAK");
    });
    await page.goto(BASE + "#/queue?mode=due&fresh=1", { waitUntil: "networkidle" });
    await page.locator(".qcard[data-qid='c1-s1-0-q001']").waitFor({ state: "visible" });
    assert.equal(await page.locator(".scratchpad").isHidden(), true, "盲答单选题有历史草稿时演草纸也必须默认收起");
    assert.equal(await page.locator(".blind-notes-reveal-btn").count(), 1);
    // 先提交一次让本轮已答变为 1，再点「重做本题」验证本轮计数归零且重新回到盲答隔离态
    await page.locator(".options .opt").nth(2).click();
    await page.getByRole("button", { name: "提交答案", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".practice-summary")?.textContent?.includes("本轮已答 1"));
    await page.locator(".q-redo-btn").click();
    await page.waitForFunction(() => document.querySelector(".practice-summary")?.textContent?.includes("本轮已答 0 · 本轮答对 0"));
    assert.equal(await page.locator(".scratchpad").isHidden(), true, "盲答提交后点重做本题，演草纸仍须收起防剧透");
    assert.equal(await page.locator(".blind-notes-reveal-btn").count(), 1, "盲答提交后点重做本题，收藏笔记仍须折叠防剧透");
    console.log("PASS 5: 盲答重做/R键/提交后重做/单选演草纸防泄露、争议题保留 review 与跨刷新自评严格幂等");

    // 6. 模拟考试接入艾宾浩斯连对追踪 + 40 题仿真预设全库全选与冲突确认
    await resetClean();
    await page.goto(BASE + "#/exam?preset=mock40", { waitUntil: "networkidle" });
    await page.locator('input[name="examCount"][value="40"]:checked').waitFor({ state: "attached" });
    assert.equal(await page.locator("#examTimed").isChecked(), true, "preset=mock40 应自动勾选限时");
    const allChaptersChecked = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll(".exam-chapters input[type='checkbox']")];
      return boxes.length >= 14 && boxes.every((b) => b.checked);
    });
    assert.equal(allChaptersChecked, true, "preset=mock40 必须勾选全库所有可用章节");

    // 先做一套 10 题卷，故意选错第一题并交卷，验证写入 ebbinghaus everWrong=true
    await page.locator(".exam-preset").first().click();
    await page.getByRole("button", { name: "开始考试", exact: true }).click();
    await page.locator(".exam-card").waitFor({ state: "visible" });
    const examQid = await page.evaluate(() => JSON.parse(sessionStorage.getItem("os-exercises:exam-active")).ids[0]);
    const wrongOptIdx = await page.evaluate(async (qid) => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      const entry = idx.questions.find((item) => item.id === qid);
      const doc = await fetch(`data/questions/${entry.ch}.json`).then((r) => r.json());
      const q = doc.questions.find((item) => item.id === qid);
      return q.options.findIndex((o) => o.key !== q.originalAnswer);
    }, examQid);
    await page.locator(".exam-card .options .opt").nth(wrongOptIdx).click();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "交卷", exact: true }).click();
    await page.locator(".exam-score").waitFor({ state: "visible" });
    const examEb = await page.evaluate((id) => JSON.parse(localStorage.getItem("os-exercises:ebbinghaus:v1") || "{}")[id], examQid);
    assert.equal(examEb?.everWrong, true, "模拟考试答错应写入艾宾浩斯 everWrong");
    assert.equal(examEb?.streak, 0, "模拟考试答错应将连对次数归零");

    // 构造“仅选第 1 章的 40 题限时且已过期旧卷”，从路线图进 preset=mock40 必须弹出冲突确认卡、绝不静默自动交卷！
    const beforeExpiredAnswers = await page.evaluate(() => Object.keys(window.__osExercises.storage.exportData().answers).length);
    await page.evaluate(async () => {
      const idx = await fetch("data/index.json").then((r) => r.json());
      const ch1Eligible = idx.questions
        .filter((q) => String(q.ch) === "1" && q.type === "single_choice" && q.scoring === "auto" && q.review !== "disputed")
        .slice(0, 40);
      sessionStorage.setItem("os-exercises:exam-active", JSON.stringify({
        v: 1,
        ids: ch1Eligible.map((q) => q.id),
        answers: { [ch1Eligible[0].id]: "A" },
        flagged: {},
        current: 0,
        startedAt: new Date(Date.now() - 7200000).toISOString(),
        deadline: Date.now() - 5000,
        chapters: ["1"],
      }));
    });
    await page.goto(BASE + "#/plan", { waitUntil: "networkidle" });
    await page.goto(BASE + "#/exam?preset=mock40", { waitUntil: "networkidle" });
    await page.locator(".exam-conflict-card").waitFor({ state: "visible" });
    assert.ok((await page.locator(".exam-conflict-card").innerText()).includes("原试卷计时已到"), "过期 40 题旧卷进入 mock40 必须显示已超时冲突确认");
    const afterExpiredAnswers = await page.evaluate(() => Object.keys(window.__osExercises.storage.exportData().answers).length);
    assert.equal(afterExpiredAnswers, beforeExpiredAnswers, "弹出冲突确认卡期间绝不可触发过期旧卷自动交卷写入记录");
    assert.equal(await page.getByRole("button", { name: /放弃旧卷，改做 40 题仿真模拟/ }).count(), 1);
    await page.goto(BASE + "#/exam?ch=3&count=15", { waitUntil: "networkidle" });
    await page.locator(".exam-conflict-card").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /放弃旧卷，改做第 3 章小测/ }).click();
    await page.locator('input[name="examCount"][value="15"]:checked').waitFor({ state: "attached" });
    console.log("PASS 6: 模拟考试接入艾宾浩斯追踪、40 题全库预设与含过期 40 题旧卷的双入口冲突确认");

    // 7. 第一章覆盖 >=75% 但正确率 0% 绝不能过关 + 日期倒挂拦截 + 保存保持滚动 + 亮暗/移动截图
    await resetClean();
    await page.evaluate(async () => {
      const s = window.__osExercises.storage;
      const idx = await fetch("data/index.json").then((r) => r.json());
      const ch1AllCore = idx.questions.filter(
        (q) => String(q.ch) === "1" && q.review !== "disputed" && q.tier !== "supplement"
      );
      const ch1Auto = ch1AllCore.filter((q) => q.type === "single_choice" && q.scoring === "auto");
      const target = Math.ceil(ch1AllCore.length * 0.78);
      ch1Auto.slice(0, target).forEach((q) => s.recordAnswer(q.id, "A", false, "auto"));
    });
    await page.goto(BASE + "#/plan", { waitUntil: "networkidle" });
    await page.locator(".plan-hero").waitFor({ state: "visible" });
    const ch1PlanCard = page.locator(".plan-chapter-item").first();
    const ch1Text = await ch1PlanCard.innerText();
    assert.ok(!ch1Text.includes("刷题已过关"), "覆盖 78% 但 0% 正确率即使标记学完也绝不能过关");
    assert.ok(ch1Text.includes("笔记已学 · 待刷达标"));

    // 日期倒挂拦截 & 合法日期保存保持滚动位置与动态联动
    await page.getByRole("button", { name: /调整考试日期/ }).click();
    const dateInputs = page.locator(".plan-date-form input[type='date']");
    await dateInputs.nth(0).fill("2027-01-16");
    await dateInputs.nth(1).fill("2027-01-08");
    await dateInputs.nth(2).fill("2027-01-15");
    await page.locator(".plan-date-form button[type='submit']").click();
    await page.waitForFunction(() => document.querySelector(".toast")?.textContent?.includes("日期顺序有误"));
    await dateInputs.nth(0).fill("2027-01-06");
    await dateInputs.nth(1).fill("2027-01-09");
    await dateInputs.nth(2).fill("2027-01-16");
    await page.evaluate(() => window.scrollTo(0, 120));
    await page.locator(".plan-date-form button[type='submit']").click();
    await page.waitForFunction(() => document.body.innerText.includes("1 月 9 日 进入期末周"));
    const scrollAfterDateSave = await page.evaluate(() => window.scrollY);
    assert.ok(scrollAfterDateSave >= 80, `保存日期后应保持当前滚动位置，实际 scrollY=${scrollAfterDateSave}`);
    // 恢复默认日期并回到顶部截图
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole("button", { name: /调整考试日期/ }).click();
    await page.locator(".plan-date-form input[type='date']").nth(0).fill("2027-01-05");
    await page.locator(".plan-date-form input[type='date']").nth(1).fill("2027-01-08");
    await page.locator(".plan-date-form input[type='date']").nth(2).fill("2027-01-15");
    await page.locator(".plan-date-form button[type='submit']").click();
    await page.waitForFunction(() => document.body.innerText.includes("1 月 8 日 进入期末周"));
    await checkNoOverflow("plan-desktop-light");
    await page.screenshot({ path: path.join(OUT, "05-plan-light-1440.png"), fullPage: false });

    await page.locator("#themeToggle").click();
    await page.locator("#themeToggle").click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT, "06-plan-dark-1440.png"), fullPage: false });

    // 8. 移动端 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".plan-hero").waitFor({ state: "visible" });
    await page.waitForTimeout(350);
    await checkNoOverflow("plan-mobile-390");
    await page.screenshot({ path: path.join(OUT, "07-plan-mobile-390.png"), fullPage: false });

    await page.goto(BASE + "#/q/c1-s1-0-q001", { waitUntil: "networkidle" });
    await page.locator("#tocToggle").click();
    await page.locator('.rail-tab[data-tab="ai"]').click();
    await page.locator(".ai-actions button", { hasText: "零基础讲" }).waitFor({ state: "visible" });
    await checkNoOverflow("ai-drawer-mobile-390");
    await page.screenshot({ path: path.join(OUT, "08-mobile-ai-drawer-390.png"), fullPage: false });
    console.log("PASS 7 & 8: 78%覆盖0%正确率不过关、日期倒挂拦截、动态文案、亮暗与移动端 390 验收");

    assert.deepEqual(errors, [], `unexpected page/console errors: ${errors.join(" | ")}`);
    assert.deepEqual(badResponses, [], `unexpected HTTP >=400 responses: ${badResponses.join(" | ")}`);
    console.log(`ALL PASS: sprint-plan (${ENGINE}, screenshots saved to ${OUT})`);
  } finally {
    await browser.close();
  }
})();
