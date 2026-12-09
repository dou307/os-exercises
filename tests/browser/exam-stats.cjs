/** 模拟考试、学习统计、主题切换回归。浏览器上下文与学习记录独立。 */
const assert = require("node:assert/strict");
const { chromium, firefox, webkit } = require("playwright-core");

const base = process.env.BASE_URL || "http://127.0.0.1:8765/";
const engine = process.env.BROWSER || "chrome";

async function runViewport(browser, viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));

  const checkNoOverflow = async (label) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${viewport.width}x${viewport.height} ${label} overflow=${overflow}`);
  };

  // 1. 打开 #/exam，清空并选第 1 章、10 题，开始考试
  await page.goto(base + "#/exam", { waitUntil: "networkidle" });
  await page.locator("main h1").waitFor();
  await checkNoOverflow("exam setup");

  await page.getByRole("button", { name: "清空", exact: true }).click();
  await page.locator('.exam-chapters input[value="1"]').check();
  await page.locator('input[name="examCount"][value="10"]').check();
  await page.getByRole("button", { name: "开始考试", exact: true }).click();

  await page.locator(".exam-card").waitFor();
  await checkNoOverflow("exam active");

  // 2. 点击前 3 题的选项 A，刷新后确认已答 3/10 且答案保留
  for (let i = 0; i < 3; i++) {
    await page.locator('.exam-grid-btn').nth(i).click();
    await page.locator(".exam-card .options .opt").first().click();
  }
  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".exam-card").waitFor();
  const statusText = await page.locator("#examAnsweredStatus").innerText();
  assert.ok(statusText.includes("3 / 10"), `expected 3 / 10 after reload, got: ${statusText}`);
  const firstOptPressed = await page.locator(".exam-card .options .opt").first().getAttribute("aria-pressed");
  assert.equal(firstOptPressed, "true");

  // 3. 确认交卷对话框并交卷
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "交卷", exact: true }).click();

  // 4. 结果页检查
  await page.locator(".exam-score").waitFor();
  await checkNoOverflow("exam result");
  const scoreText = await page.locator(".exam-score").innerText();
  assert.ok(scoreText.includes("答对"), `expected score text, got: ${scoreText}`);
  assert.equal(await page.locator("main .qlist li").count(), 10);
  const answered = await page.evaluate(() => window.__osExercises.storage.stats().answered);
  assert.ok(answered >= 3, `expected answered >= 3, got: ${answered}`);

  // 5. 打开 #/stats 检查热力图、考试记录与第 1 章进度
  await page.goto(base + "#/stats", { waitUntil: "networkidle" });
  await page.locator("main h1").waitFor();
  await checkNoOverflow("stats");
  assert.equal(await page.locator(".heat-cell").count(), 84);
  assert.ok((await page.locator(".exam-table tbody tr").count()) >= 1);
  const ch1Text = await page.locator('.stat-chapter[data-ch="1"]').innerText();
  const match = ch1Text.match(/已答\s+(\d+)\s*\//);
  assert.ok(match && Number(match[1]) >= 3, `expected ch1 answered >= 3, got: ${ch1Text}`);

  // 6. 主题切换：follow -> light -> dark -> reload
  const themeBtn = page.locator("#themeToggle");
  await themeBtn.click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
  await themeBtn.click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("main h1").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await checkNoOverflow("stats dark");

  assert.deepEqual(errors, [], `unexpected pageerror: ${errors.join("; ")}`);
  await context.close();
}

(async () => {
  const browser = await (engine === "webkit" ? webkit : engine === "firefox" ? firefox : chromium).launch(
    ["firefox", "webkit"].includes(engine) ? { headless: true } : { headless: true, channel: engine },
  );
  try {
    await runViewport(browser, { width: 1280, height: 900 });
    await runViewport(browser, { width: 390, height: 844 });
    console.log(`PASS: exam-stats (${engine}, 1280x900 & 390x844)`);
  } finally {
    await browser.close();
  }
})();
