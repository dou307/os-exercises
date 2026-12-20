/** 深度升级与本地 Obsidian 笔记联动全链路浏览器验收 + 多端多主题高清视觉截图。 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

const ROOT = path.resolve(__dirname, "../..");
const OUT = path.join(ROOT, "_work/upgrade-2026-12-13");
const BASE = process.env.BASE_URL || "http://127.0.0.1:8765/";
const ENGINE = process.env.BROWSER || "chrome";

const SSE_RAG = [
  'data: {"choices":[{"delta":{"content":"### 核心原理\\n结合本地笔记，中断由硬件经总线触发，CPU 通过中断向量表跳转到 ISR，公式如 \\\\(T_{resp} = t_{save} + t_{isr}\\\\)。\\n\\n### 核心知识点\\n"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":"- 中断向量表保存各中断处理例程入口地址\\n- 陷阱（trap）是由软件或系统调用主动触发的内中断\\n"}}]}\n\n',
  "data: [DONE]\n\n",
].join("");

const SSE_FOLLOWUP = [
  'data: {"choices":[{"delta":{"content":"因为外中断来自外部设备（如时钟、I/O 控制器），而陷阱属于指令执行主动触发的同步异常。\\n\\n### 核心知识点\\n- 外中断是异步事件，内中断是同步事件\\n"}}]}\n\n',
  "data: [DONE]\n\n",
].join("");

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, channel: ENGINE });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const aiRequests = [];
    await context.route("**/api/ai/chat/completions", async (route) => {
      const body = route.request().postDataJSON();
      aiRequests.push(body);
      const lastMsg = body.messages?.[body.messages.length - 1]?.content || "";
      const isFollowup = body.messages.length > 2 || lastMsg.includes("外中断");
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
        body: isFollowup ? SSE_FOLLOWUP : SSE_RAG,
      });
    });

    const page = await context.newPage();
    const errors = [];
    const badResponses = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") errors.push(`console.error: ${m.text()}`); });
    page.on("response", (r) => {
      if (r.status() >= 400 && !r.url().includes("favicon")) badResponses.push(`${r.status()} ${r.url()}`);
    });

    const checkNoOverflow = async (label) => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${label} horizontal overflow=${overflow}`);
    };

    // 1. 首页工作台 + Obsidian 自动直连状态 + 6 大模块 16 章卡片
    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.locator(".home-hero").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.getElementById("notesStatusBtn")?.classList.contains("is-online"));
    assert.equal(await page.locator(".chapter-card").count(), 16, "应渲染全部 16 章可视化卡片");
    await checkNoOverflow("home-desktop-light");

    // 预置少量真实作答让首页驾驶舱/统计/薄弱点更丰富直观（仍在隔离上下文，不污染用户）
    await page.evaluate(() => {
      const s = window.__osExercises.storage;
      s.recordAnswer("c1-s1-0-q001", "A", false, "auto");
      s.recordAnswer("c1-s1-0-q002", "B", true, "auto");
      s.recordAnswer("c1-s1-0-q003", "C", true, "auto");
      s.recordAnswer("c1-s2-0-q001", "A", false, "auto");
      s.recordAnswer("c1-s2-0-q002", "D", true, "auto");
      s.recordAnswer("c2-s1-0-q001", "A", false, "auto");
      s.addQuestionNote("c1-s1-0-q001", "操作系统是最接近硬件的系统软件，负责管理全部软硬件资源。");
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".home-hero").waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, "01-home-light-1440.png"), fullPage: false });
    console.log("PASS 1: 首页驾驶舱、Obsidian 在线直连状态与 16 章双色进度网格");

    // 2. 独立 Obsidian 笔记库总览 + 实时全文搜索 + 高保真章节阅读 + 双向题目联动
    await page.goto(BASE + "#/notes", { waitUntil: "networkidle" });
    await page.locator(".notes-hero").waitFor({ state: "visible" });
    assert.ok((await page.locator(".notes-status").innerText()).includes("已实时直连 Obsidian"));
    assert.equal(await page.locator(".note-chapter-card").count(), 16);
    await page.locator(".notes-search-input").fill("中断向量");
    await page.locator(".notes-search-hit").first().waitFor({ state: "visible" });
    assert.ok((await page.locator(".notes-search-hit").count()) >= 1);
    await checkNoOverflow("notes-overview");

    // 进入第 1 章真实 Obsidian 笔记阅读页
    await page.goto(BASE + "#/notes/1", { waitUntil: "networkidle" });
    await page.locator(".notes-article").waitFor({ state: "visible" });
    await page.locator(".md-callout").first().waitFor({ state: "visible" });
    await page.locator(".notes-toc-panel").waitFor({ state: "visible" });
    // 验证真实本地 Obsidian 配图加载成功（naturalWidth > 0）
    await page.waitForFunction(() => {
      const img = document.querySelector(".notes-article img.md-img");
      return img && img.complete && img.naturalWidth > 100;
    });
    // 验证双向题目联动胶囊存在并可原地展开关联题列表
    const firstTopicPill = page.locator(".note-topic-pill").first();
    await firstTopicPill.waitFor({ state: "visible" });
    await firstTopicPill.click();
    await page.locator(".note-topic-drawer").first().waitFor({ state: "visible" });
    await checkNoOverflow("notes-reader-ch1");
    await page.screenshot({ path: path.join(OUT, "02-notes-reader-light-1440.png"), fullPage: false });
    console.log("PASS 2: Obsidian 笔记实时直读、全文检索、Callout/本地图片渲染与双向题目抽屉联动");

    // 3. 做题页超级交互：选项排除法 + 秒刷模式 + 知识点胶囊秒切右侧 Obsidian 笔记 + AI 结合本地笔记多轮追问 + 专注模式
    await page.goto(BASE + "#/q/c1-s1-0-q004", { waitUntil: "networkidle" });
    await page.locator(".qcard[data-qid='c1-s1-0-q004']").waitFor();
    await checkNoOverflow("question-page-light");

    // 测试选项排除法（右键第一项）
    const firstOpt = page.locator(".options .opt").first();
    await firstOpt.click({ button: "right" });
    assert.equal(await firstOpt.evaluate((el) => el.classList.contains("is-eliminated")), true, "右键应排除选项");

    // 测试开启秒刷模式，点击选项即刻判分并展开解析
    await page.locator(".toggle-chip", { hasText: "秒刷模式" }).click();
    await page.locator(".options .opt").nth(1).click();
    await page.locator(".result").waitFor({ state: "visible" });
    await page.locator(".explain").waitFor({ state: "visible" });
    assert.equal(await page.locator(".toggle-chip", { hasText: "秒刷模式" }).getAttribute("aria-pressed"), "true");
    // 关回秒刷模式，免影响后续流程
    await page.locator(".toggle-chip", { hasText: "秒刷模式" }).click();

    // 点击题卡知识点胶囊 -> 右侧自动切到「本地笔记」Tab 并渲染真实 Obsidian 小节与配图
    await page.locator(".topic-pill").first().click();
    await page.locator(".notes-pane").waitFor({ state: "visible" });
    await page.locator(".notes-pane-body .md-heading").first().waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, "03-practice-with-obsidian-pane-1440.png"), fullPage: false });

    // 切回 AI 助手 Tab -> 勾选了「结合本地笔记」-> 发快捷讲解，验证 RAG 上下文真实注入 prompt！
    await page.locator('.work-tab[data-work-tab="ai"]').click();
    await page.locator(".ai-actions button", { hasText: "快捷讲解" }).click();
    await page.locator(".ai-rag-badge").waitFor({ state: "visible" });
    await page.locator(".ai-output .katex").first().waitFor({ state: "visible" });
    assert.ok(aiRequests.length >= 1);
    const firstPrompt = aiRequests[0].messages[aiRequests[0].messages.length - 1].content;
    assert.ok(firstPrompt.includes("本地课程笔记参考"), "开启结合本地笔记时，AI 请求应注入真实 Obsidian 小节内容");
    assert.ok((await page.locator(".ai-output .katex").count()) >= 1);

    // 多轮自由追问
    await page.locator(".ai-input").fill("外中断和陷阱有什么本质区别？");
    await page.locator(".ai-input").press("Enter");
    await page.waitForFunction(() => document.querySelectorAll(".ai-msg.is-assistant").length >= 2);
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT, "04-practice-with-ai-rag-1440.png"), fullPage: false });
    console.log("PASS 3: 做题页选项排除、秒刷模式、知识点直连本地笔记面板、AI 结合真实笔记多轮追问");

    // 4. 全局命令面板（Ctrl+K）：同时命中章节/知识点、本地 Obsidian 笔记、题库题目
    await page.keyboard.press("Control+k");
    await page.locator("#cmdPaletteBackdrop").waitFor({ state: "visible" });
    await page.locator(".cmd-input").fill("Interrupts");
    await page.waitForFunction(() => document.querySelectorAll(".cmd-group-label").length >= 2);
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(OUT, "05-command-palette-1440.png"), fullPage: false });
    await page.keyboard.press("Escape");
    await page.locator("#cmdPaletteBackdrop").waitFor({ state: "hidden" });
    console.log("PASS 4: Ctrl+K 全局命令面板联搜题库与本地 Obsidian 笔记");

    // 5. 章节页双视图切换（按分层 vs 按笔记小节）+ 筛选结果一键连续练习（#/queue）
    await page.goto(BASE + "#/ch/1", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "按笔记小节", exact: true }).click();
    await page.locator(".topic-group-head").first().waitFor({ state: "visible" });
    await page.getByRole("button", { name: "未作答", exact: true }).click();
    await page.locator(".launch-filtered-btn").waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(OUT, "06-chapter-by-topics-1440.png"), fullPage: false });
    await page.locator(".launch-filtered-btn").click();
    await page.locator(".qcard").waitFor({ state: "visible" });
    assert.ok(page.url().includes("#/queue"), "应进入筛选结果的连续刷题队列");
    console.log("PASS 5: 章节页按笔记小节分组视图与筛选结果一键连续刷题");

    // 6. 模拟考试新功能：预设考卷 + 标旗存疑 + 原页展开解析 + 重刷错题入口
    await page.goto(BASE + "#/exam", { waitUntil: "networkidle" });
    await page.locator(".exam-preset").first().click();
    await page.getByRole("button", { name: "开始考试", exact: true }).click();
    await page.locator(".exam-card").waitFor({ state: "visible" });
    await page.locator(".exam-flag-btn").click();
    assert.ok((await page.locator("#examAnsweredStatus").innerText()).includes("存疑 1"));
    await page.locator(".exam-card .options .opt").first().click();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "交卷", exact: true }).click();
    await page.locator(".exam-score").waitFor({ state: "visible" });
    await page.locator(".exam-expand").first().click();
    await page.locator(".exam-inline-detail").first().waitFor({ state: "visible" });
    console.log("PASS 6: 模拟考试预设、存疑标旗与成绩单原页展开解析");

    // 7. 学习统计：薄弱知识点诊断 Top 12 + 双色进度条 + 深色模式视觉截图
    await page.goto(BASE + "#/stats", { waitUntil: "networkidle" });
    await page.locator(".weak-topic-row").first().waitFor({ state: "visible" });
    await checkNoOverflow("stats-light");
    // 切换深色模式（follow -> light -> dark）
    await page.locator("#themeToggle").click();
    await page.locator("#themeToggle").click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT, "07-stats-dark-1440.png"), fullPage: false });

    // 深色模式下再截首页与做题页对照笔记
    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.locator(".home-hero").waitFor({ state: "visible" });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT, "08-home-dark-1440.png"), fullPage: false });

    // 8. 收藏知识点笔记墙
    await page.goto(BASE + "#/favorites?tab=notes", { waitUntil: "networkidle" });
    await page.locator(".notes-wall-card").first().waitFor({ state: "visible" });
    assert.equal(await page.getByRole("button", { name: /导出 Obsidian Markdown/ }).count(), 1);
    console.log("PASS 7 & 8: 薄弱知识点诊断、深色模式与收藏知识点笔记墙");

    // 9. 移动端 390x844 响应式验收 + 截图
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.locator(".home-hero").waitFor({ state: "visible" });
    await checkNoOverflow("home-mobile-390");
    await page.screenshot({ path: path.join(OUT, "09-home-mobile-390.png"), fullPage: false });

    await page.goto(BASE + "#/q/c1-s1-0-q001", { waitUntil: "networkidle" });
    await page.locator(".qcard").waitFor({ state: "visible" });
    await checkNoOverflow("question-mobile-390");
    await page.locator("#tocToggle").click();
    await page.locator('.rail-tab[data-tab="notes"]').click();
    await page.locator(".notes-pane-body .md-heading").first().waitFor({ state: "visible" });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, "10-mobile-notes-drawer-390.png"), fullPage: false });

    assert.deepEqual(errors, [], `unexpected page/console errors: ${errors.join(" | ")}`);
    assert.deepEqual(badResponses, [], `unexpected HTTP >=400 responses: ${badResponses.join(" | ")}`);
    console.log(`ALL PASS: upgrade-obsidian (${ENGINE}, screenshots saved to ${OUT})`);
  } finally {
    await browser.close();
  }
})();
