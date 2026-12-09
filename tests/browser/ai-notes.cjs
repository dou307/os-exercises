/** 右侧 AI 快捷讲解窗口与单题收藏知识点回归（mock SSE）。 */
const assert = require("node:assert/strict");
const { chromium, firefox, webkit } = require("playwright-core");

const base = process.env.BASE_URL || "http://127.0.0.1:8765/";
const engine = process.env.BROWSER || "chrome";

const SSE_EXPLAIN = [
  'data: {"choices":[{"delta":{"content":"### 题目思路\\n分时系统把 CPU 时间划分为时间片，让多个用户轮流使用，从而实现及时响应，公式如 \\\\(T = N \\\\times q\\\\)。\\n\\n### 核心知识点\\n"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":"- 分时操作系统通过时间片轮转提供交互式及时响应\\n- 吞吐量与响应时间之间需要权衡时间片大小\\n"}}]}\n\n',
  "data: [DONE]\n\n",
].join("");

const SSE_OPTIONS = [
  'data: {"choices":[{"delta":{"content":"### 逐项分析\\n- **A/B/C/D**：结合题意对比特征即可定位正确答案。\\n\\n### 核心知识点\\n- 批处理追求吞吐量，分时追求交互响应时间\\n"}}]}\n\n',
  "data: [DONE]\n\n",
].join("");

(async () => {
  const browser = await (engine === "webkit" ? webkit : engine === "firefox" ? firefox : chromium).launch(
    ["firefox", "webkit"].includes(engine) ? { headless: true } : { headless: true, channel: engine },
  );

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    let aiCalls = 0;
    await context.route("https://mock-ai.example/**", async (route) => {
      aiCalls += 1;
      const body = route.request().postDataJSON();
      const userPrompt = body.messages?.[1]?.content || "";
      const sse = userPrompt.includes("逐项拆解") ? SSE_OPTIONS : SSE_EXPLAIN;
      await route.fulfill({
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "access-control-allow-origin": "*",
        },
        body: sse,
      });
    });

    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // 1. 桌面端 1440x900：同时可见上方目录与下方 AI 面板，无聊天框
    await page.goto(base + "#/q/c1-s1-0-q001", { waitUntil: "networkidle" });
    await page.locator(".qcard[data-qid='c1-s1-0-q001']").waitFor();
    await page.locator(".toc-pane").waitFor({ state: "visible" });
    await page.locator(".ai-pane").waitFor({ state: "visible" });
    assert.equal(await page.locator(".ai-pane textarea").count(), 0);
    assert.equal(await page.locator(".ai-actions button", { hasText: "快捷讲解" }).count(), 1);
    assert.equal(await page.locator(".ai-actions button", { hasText: "逐项排错" }).count(), 1);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);

    // 折叠与展开目录
    await page.locator(".toc-collapse-btn").click();
    assert.equal(await page.locator(".toc-pane").evaluate((el) => el.classList.contains("is-collapsed")), true);
    await page.locator(".toc-collapse-btn").click();
    assert.equal(await page.locator(".toc-pane").evaluate((el) => el.classList.contains("is-collapsed")), false);

    // 2. 在内嵌设置中配置接口并刷新持久化检查
    await page.locator('.ai-head button[aria-label="配置 AI 接口"]').click();
    await page.locator('.ai-config-inline input[aria-label="AI 接口地址"]').fill("https://mock-ai.example/v1");
    await page.locator('.ai-config-inline input[aria-label="AI 模型名称"]').fill("mock-os-model");
    await page.locator('.ai-config-inline input[aria-label="AI API Key"]').fill("sk-mock-secret-key");
    await page.locator('.ai-config-inline button[type="submit"]').click();

    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".ai-pane").waitFor({ state: "visible" });
    const persisted = await page.evaluate(() => ({
      aiKey: localStorage.getItem("os-exercises:ai-key"),
      exportStr: JSON.stringify(window.__osExercises.storage.exportData()),
      settingsStr: localStorage.getItem("os-exercises:settings:v1") || "",
    }));
    assert.equal(persisted.aiKey, "sk-mock-secret-key");
    assert.ok(!persisted.exportStr.includes("sk-mock-secret-key"));
    assert.ok(!persisted.settingsStr.includes("sk-mock-secret-key"));

    // 3. 点击快捷讲解：流式输出 + 公式渲染 + 结构化知识点
    await page.locator(".ai-actions button", { hasText: "快捷讲解" }).click();
    await page.locator(".ai-point-item").first().waitFor({ state: "visible" });
    assert.equal(aiCalls, 1);
    assert.ok((await page.locator(".ai-output .katex").count()) >= 1);
    assert.equal(await page.locator(".ai-point-item").count(), 2);

    // 4. 一键存知识点到本题 -> 自动收藏、题卡展示、我的收藏页展示与单条删除
    await page.locator(".ai-point-item button").first().click();
    assert.equal(await page.locator(".favorite-toggle").getAttribute("aria-pressed"), "true");
    await page.locator(".saved-notes").waitFor({ state: "visible" });
    assert.ok((await page.locator(".saved-notes").innerText()).includes("时间片轮转"));

    // 5. 测试划词“存选中内容”
    await page.evaluate(() => {
      const p = document.querySelector(".ai-output p");
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.locator(".ai-save-selection").click();
    assert.equal(await page.locator(".saved-note-item").count(), 2);

    // 6. 逐项排错 + 切题再切回缓存命中 + 重新生成
    await page.locator(".ai-actions button", { hasText: "逐项排错" }).click();
    await page.waitForFunction(() => document.querySelector(".ai-output")?.innerText.includes("逐项分析"));
    assert.equal(aiCalls, 2);

    await page.goto(base + "#/q/c1-s1-0-q002", { waitUntil: "networkidle" });
    await page.locator(".qcard[data-qid='c1-s1-0-q002']").waitFor();
    await page.goto(base + "#/q/c1-s1-0-q001", { waitUntil: "networkidle" });
    await page.locator(".qcard[data-qid='c1-s1-0-q001']").waitFor();
    await page.locator(".ai-actions button", { hasText: "快捷讲解" }).click();
    await page.waitForFunction(() => document.querySelector(".ai-output")?.innerText.includes("及时响应"));
    assert.equal(aiCalls, 2);

    await page.locator('.ai-head button[aria-label="重新生成"]').click();
    await page.waitForFunction(() => true);
    await page.waitForTimeout(150);
    assert.equal(aiCalls, 3);

    // 检查“我的收藏”页展示与单条删除
    await page.goto(base + "#/favorites", { waitUntil: "networkidle" });
    await page.locator(".fav-notes").waitFor({ state: "visible" });
    assert.equal(await page.locator(".fav-note-item").count(), 2);
    await page.locator(".fav-note-del").first().click();
    assert.equal(await page.locator(".fav-note-item").count(), 1);

    // 7. 窄屏 390x844 Tab 切换与无横向溢出
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + "#/q/c1-s1-0-q001", { waitUntil: "networkidle" });
    await page.locator(".qcard[data-qid='c1-s1-0-q001']").waitFor();
    await page.locator("#tocToggle").click();
    await page.locator(".rail-tabs").waitFor({ state: "visible" });
    assert.equal(await page.locator(".toc-pane").isVisible(), true);
    assert.equal(await page.locator(".ai-pane").isVisible(), false);
    await page.locator('.rail-tab[data-tab="ai"]').click();
    assert.equal(await page.locator(".toc-pane").isVisible(), false);
    assert.equal(await page.locator(".ai-pane").isVisible(), true);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);

    assert.deepEqual(errors, [], `unexpected pageerror: ${errors.join("; ")}`);
    console.log(`PASS: ai-notes (${engine}, 1440x900 & 390x844)`);
  } finally {
    await browser.close();
  }
})();
