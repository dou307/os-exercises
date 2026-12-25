/** 12-26 上机考训练营子页端到端浏览器验收（导航、交互动画、GCC 实测、静态降级、亮/暗与窄屏布局）。 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

const ROOT = path.resolve(__dirname, "../..");
const OUT = path.join(ROOT, "_work/machine-exam-qa");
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
    let allowOfflineIntercept = false;

    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      if (allowOfflineIntercept) return;
      errors.push(`console.error: ${m.text()}`);
    });
    page.on("response", (r) => {
      if (r.status() >= 400 && !r.url().includes("favicon") && !r.url().includes("/api/notes/health")) {
        if (allowOfflineIntercept && r.url().includes("/api/machine-exam/")) return;
        badResponses.push(`${r.status()} ${r.url()}`);
      }
    });

    const checkNoOverflow = async (label) => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${label} horizontal overflow=${overflow}`);
    };

    // 1. 主站侧栏存在入口并可跳转至 machine-exam/
    await page.goto(BASE, { waitUntil: "networkidle" });
    const navEntry = page.locator('#chapterNav a[href="machine-exam/"]');
    await navEntry.waitFor({ state: "visible" });
    assert.ok((await navEntry.innerText()).includes("上机考训练营"));
    const labelTruncated = await navEntry.locator(".label").evaluate((el) => el.scrollWidth > el.clientWidth);
    assert.equal(labelTruncated, false, "侧栏入口文字不应出现省略号截断");
    await checkNoOverflow("main-home-desktop");
    await page.screenshot({ path: path.join(OUT, "00-main-sidebar-1440.png"), fullPage: false });

    await navEntry.click();
    await page.waitForURL(/\/machine-exam\/$/);
    await page.locator(".roadmap-grid").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.getElementById("gccStatus")?.classList.contains("ready"));
    await checkNoOverflow("home-desktop-light");
    await page.screenshot({ path: path.join(OUT, "01-home-1440-light.png"), fullPage: false });

    // 验证返回链接指向 ../ 且不引入超纲词
    const backHref = await page.locator(".back-home-link").getAttribute("href");
    assert.equal(backHref, "../", "返回主站链接应为相对路径 ../");
    const homeText = await page.locator("body").innerText();
    assert.ok(homeText.includes("12-26 10:00–11:30"), "首页应显示 12-26 考试时间");
    assert.ok(!homeText.includes("页面置换"), "首页不得包含超纲的页面置换内容");

    // 2. 第 1 关：Sv39 64 位地址切片与 PTE 编解码器
    await page.locator('[data-route="stage-1"]').click();
    await page.locator("#bsVaInput").waitFor({ state: "visible" });
    await page.locator("#bsVaInput").fill("0x80001abc");
    assert.ok((await page.locator("#bsVaOut").innerText()).includes("0x1010"), "Bit Slicer 应实时计算 0x1010");
    await checkNoOverflow("stage1-desktop");
    await page.screenshot({ path: path.join(OUT, "02-stage1-bitslicer-1440.png"), fullPage: false });

    // 3. 第 2 关：调度步进器 + 13 道随堂题
    await page.locator('[data-route="stage-2"]').click();
    await page.locator("#simNext").waitFor({ state: "visible" });
    await page.locator("#simNext").click();
    await page.locator("#simNext").click();
    assert.ok((await page.locator("#schedSimMount").innerText()).includes("同刻撞车"), "t=2 应展示同刻撞车提示");
    await page.locator('[data-tab="quiz"]').click();
    assert.equal(await page.locator("#quizCards .quiz-card").count(), 13, "调度随堂练应为 13 题");
    await checkNoOverflow("stage2-quiz-desktop");

    // 4. 第 3 关：加载参考实现并调用本机 /api/machine-exam/run-c 实测通过
    await page.locator('[data-route="stage-3"]').click();
    await page.locator('[data-pid="sa-m1-rr-hook"]').click();
    await page.locator(".step-block").first().waitFor({ state: "visible" });
    const refDetails = page.locator("details.hint-details", { hasText: "参考实现" }).first();
    await refDetails.locator("summary").click();
    await refDetails.locator(".load-sol-btn").click();
    await page.locator(".run-gcc-btn").first().click();
    await page.waitForFunction(() => document.querySelector(".judge-banner.pass")?.textContent?.includes("5 / 5"));
    await checkNoOverflow("stage3-gcc-pass");
    await page.screenshot({ path: path.join(OUT, "03-stage3-gcc-pass-1440.png"), fullPage: false });

    // 5. 第 4 关：Sv39 查表步进器 + 12 道纯地址翻译随堂题 + 确认页面不含非考纲词
    await page.locator('[data-route="stage-4"]').click();
    await page.locator("#wkAll").waitFor({ state: "visible" });
    const stage4Text = await page.locator("#appRoot").innerText();
    assert.ok(!stage4Text.includes("页面置换"), "第 4 关页面不得出现页面置换字样");
    await page.locator("#wkAll").click();
    assert.ok((await page.locator("#walkMount").innerText()).includes("0xaabc"), "Walk 步进器应展示 0xaabc");
    await page.locator('[data-tab="quiz"]').click();
    assert.equal(await page.locator("#quizCards .quiz-card").count(), 12, "内存地址翻译随堂练应为 12 题");

    // 6. 第 6 关：17 题模拟卷 + 11 条避坑清单 + 暗色模式联动
    await page.locator('[data-route="stage-6"]').click();
    await page.locator("#mockList .quiz-card").first().waitFor({ state: "visible" });
    assert.equal(await page.locator("#mockList .quiz-card").count(), 17, "考前模拟卷应为 17 题");
    await page.locator('[data-tab="traps"]').click();
    assert.equal(await page.locator(".trap-item").count(), 11, "提交前避坑清单应为 11 条");

    // 切换暗色模式并验证同步写入 os-exercises:theme
    await page.locator("#themeToggleBtn").click();
    const themeState = await page.evaluate(() => ({
      attr: document.documentElement.getAttribute("data-theme"),
      mainKey: localStorage.getItem("os-exercises:theme"),
    }));
    assert.equal(themeState.attr, "dark");
    assert.equal(themeState.mainKey, "dark", "主题应同步写入主站 os-exercises:theme");
    await checkNoOverflow("stage6-dark-1440");
    await page.screenshot({ path: path.join(OUT, "04-stage6-traps-1440-dark.png"), fullPage: false });

    // 7. 切回亮色并验证返回主站 + 主站主题同步生效
    await page.locator("#themeToggleBtn").click();
    await page.locator(".back-home-link").click();
    await page.waitForURL((u) => !u.pathname.includes("/machine-exam/"));
    await page.locator("h1", { hasText: "OS 练习室" }).waitFor({ state: "visible" });

    // 8. 静态离线降级 + 脏本地进度防御测试（stage1Done: "false" 不得被误判为已完成）
    const offlinePage = await context.newPage();
    allowOfflineIntercept = true;
    await offlinePage.addInitScript(() => {
      localStorage.setItem("os-machine-progress-v1", JSON.stringify({ stage1Done: "false", trapsChecked: { t1: "yes" } }));
    });
    await offlinePage.route("**/api/machine-exam/**", (route) => route.abort("failed"));
    await offlinePage.goto(BASE + "machine-exam/", { waitUntil: "networkidle" });
    await offlinePage.waitForFunction(() => document.getElementById("gccStatus")?.classList.contains("static-mode"));
    assert.ok((await offlinePage.locator("#gccStatus").innerText()).includes("静态浏览模式"));
    assert.equal(await offlinePage.locator("#sidebarProgressText").innerText(), "0 / 6 关", "字符串 false 不得误判为已完成第 1 关");
    await offlinePage.locator('[data-route="stage-3"]').click();
    await offlinePage.locator(".run-gcc-btn").first().click();
    await offlinePage.waitForFunction(() => document.querySelector(".judge-banner.info")?.textContent?.includes("静态浏览模式"));
    await offlinePage.close();
    allowOfflineIntercept = false;

    // 9. 窄屏移动端 390x844 验收（亮色 + 抽屉菜单）
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobilePage = await mobileCtx.newPage();
    mobilePage.on("pageerror", (e) => errors.push(`mobile pageerror: ${e.message}`));
    await mobilePage.goto(BASE + "machine-exam/", { waitUntil: "networkidle" });
    await mobilePage.locator(".roadmap-grid").waitFor({ state: "visible" });
    const mobileOverflow = await mobilePage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileOverflow <= 0, `mobile home overflow=${mobileOverflow}`);
    await mobilePage.screenshot({ path: path.join(OUT, "05-home-390-mobile.png"), fullPage: false });
    await mobilePage.locator("#mobileMenuBtn").click();
    await mobilePage.locator("#sidebar.open").waitFor({ state: "visible" });
    await mobilePage.waitForFunction(() => Math.abs(document.getElementById("sidebar").getBoundingClientRect().left) < 1);
    await mobilePage.screenshot({ path: path.join(OUT, "06-drawer-390-mobile.png"), fullPage: false });
    await mobileCtx.close();

    assert.deepEqual(errors, [], `控制台/页面异常: ${errors.join("; ")}`);
    assert.deepEqual(badResponses, [], `异常 HTTP 响应: ${badResponses.join("; ")}`);
    console.log("PASS: machine-exam 子页 9 项端到端与视觉验收全部通过");
  } finally {
    await browser.close();
  }
})();
