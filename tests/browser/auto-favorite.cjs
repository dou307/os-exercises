/** 自动收藏回归，使用隔离浏览器上下文，不读写用户浏览器记录。 */
const assert = require("node:assert/strict");
const { chromium, firefox } = require("playwright-core");

const BASE = process.env.BASE_URL || "http://127.0.0.1:8765/";
const ENGINE = (process.env.BROWSER || "chrome").toLowerCase();
const checks = [];
const errors = [];

function check(name, value) {
  checks.push({ name, ok: Boolean(value) });
  console.log(`${value ? "PASS" : "FAIL"} ${name}`);
  assert.ok(value, name);
}

(async () => {
  const launcher = ENGINE === "firefox" ? firefox : chromium;
  const launchOptions = ENGINE === "firefox" ? {} : { channel: ENGINE };
  const browser = await launcher.launch({ ...launchOptions, headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.__osExercises?.storage));
    await page.evaluate(() => {
      localStorage.removeItem("os-exercises:v1");
      localStorage.removeItem("os-exercises:settings:v1");
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.__osExercises?.storage));

    const defaults = await page.evaluate(async () => (await import("./js/settings.js")).getPrefs());
    check("autoStarWrong 默认开启", defaults.autoStarWrong === true);

    const autoWrong = await page.evaluate(() => {
      const storage = window.__osExercises.storage;
      const result = storage.recordAnswer("c1-s1-0-q001", "A", false, "auto");
      return { autoStarred: result.autoStarred, favorite: storage.isFavorite("c1-s1-0-q001") };
    });
    check("自动判分答错会自动收藏", autoWrong.autoStarred === true && autoWrong.favorite === true);

    const manualCancel = await page.evaluate(() => {
      const storage = window.__osExercises.storage;
      storage.setFavorite("c1-s1-0-q001", false);
      const result = storage.recordAnswer("c1-s1-0-q001", "B", false, "auto");
      return { autoStarred: result.autoStarred, favorite: storage.isFavorite("c1-s1-0-q001") };
    });
    check("用户手动取消后不会被后续错答覆盖", manualCancel.autoStarred === false && manualCancel.favorite === false);

    const disabled = await page.evaluate(async () => {
      const storage = window.__osExercises.storage;
      (await import("./js/settings.js")).saveSettings({ autoStarWrong: false });
      const result = storage.recordAnswer("c1-s1-0-q002", "A", false, "auto");
      return { autoStarred: result.autoStarred, favorite: storage.isFavorite("c1-s1-0-q002") };
    });
    check("关闭开关后自动判分答错不收藏", disabled.autoStarred === false && disabled.favorite === false);

    const selfAssessment = await page.evaluate(async () => {
      const storage = window.__osExercises.storage;
      (await import("./js/settings.js")).saveSettings({ autoStarWrong: true });
      const result = storage.recordSelfAssessment("c1-s5-0-q001", "review");
      return {
        autoStarred: result.autoStarred,
        favorite: storage.isFavorite("c1-s5-0-q001"),
        assessment: storage.getAnswer("c1-s5-0-q001")?.selfAssessment,
      };
    });
    check("自评仍需复习会自动收藏并返回状态", selfAssessment.autoStarred === true
      && selfAssessment.favorite === true && selfAssessment.assessment === "review");

    await page.evaluate(() => localStorage.removeItem("os-exercises:v1"));
    await page.reload({ waitUntil: "networkidle" });
    await page.goto(`${BASE}#/q/c1-s5-0-q001`, { waitUntil: "networkidle" });
    await page.waitForSelector(".qcard");
    await page.getByRole("button", { name: "查看解析", exact: true }).click();
    await page.getByRole("button", { name: "自评：还需复习", exact: true }).click();
    check("练习页提示已自动收藏", (await page.locator("#toast").innerText()).includes("已自动收藏"));
    check("练习页题卡立即显示已收藏", await page.getByRole("button", { name: "★ 已收藏", exact: true }).count() === 1);
    check("练习页侧栏立即显示收藏数量", (await page.locator('a[href="#/favorites"]').innerText()).includes("1"));

    check("浏览器无 page/console error", errors.length === 0);
  } finally {
    await browser.close();
  }
  console.log(`完成：${checks.length} 项`);
})().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
