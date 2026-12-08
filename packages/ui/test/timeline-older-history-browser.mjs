import assert from "node:assert/strict";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 与 session-reload-browser 同一套 Electron 断言面：真实 React 组件 + 真实布局测高，
// 只把 transport 换成计数回调，用来验证「内容不足一屏也能拉到更早历史」。
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
await mkdir(tempRoot, { recursive: true });
const output = await mkdtemp(join(tempRoot, "picode-timeline-older-history-"));
const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
const define = {
  "process.env.NODE_ENV": '"production"',
  "import.meta.env": '{"PROD":true,"DEV":false,"MODE":"production"}',
  "import.meta.url": '"file:///fixture.js"',
};
await build({
  entryPoints: [join(root, "packages/ui/test/timeline-older-history-browser/fixture.tsx")],
  outfile: join(output, "fixture.js"),
  bundle: true,
  platform: "browser",
  format: "esm",
  jsx: "automatic",
  alias: {
    "@": join(root, "packages/ui/src"),
    ...Object.fromEntries(
      Object.entries(shared.exports).map(([key, path]) => [
        `@picode/shared${key === "." ? "" : key.slice(1)}`,
        resolve(root, "packages/shared", path),
      ]),
    ),
  },
  define,
  loader: { ".svg": "dataurl", ".png": "dataurl", ".jpg": "dataurl", ".webp": "dataurl" },
  // Vite 的 `?url` 资产导入在 esbuild 里没有对应语义；本用例只关心滚动几何，
  // 用空字符串顶替这些资源地址即可。
  plugins: [
    {
      name: "vite-url-asset",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /\?url$/ }, (args) => ({
          path: args.path,
          namespace: "url-asset",
        }));
        pluginBuild.onLoad({ filter: /.*/, namespace: "url-asset" }, () => ({
          contents: "export default '';",
          loader: "js",
        }));
      },
    },
  ],
  logLevel: "warning",
});
await writeFile(
  join(output, "index.html"),
  '<!doctype html><meta charset="utf-8"><div id="root" style="height:100dvh"></div><script type="module" src="fixture.js"></script>',
);
await mkdir(join(output, "profile"));
await writeFile(
  join(output, "main.cjs"),
  `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(output, "profile"))});app.whenReady().then(()=>{const win=new BrowserWindow({show:false,width:900,height:600,webPreferences:{contextIsolation:true}});win.loadFile(${JSON.stringify(join(output, "index.html"))});});`,
);
const browserEnv = { ...process.env };
delete browserEnv.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [join(output, "main.cjs")],
  timeout: 20_000,
  env: browserEnv,
});
try {
  const page = await app.firstWindow({ timeout: 20_000 });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`console: ${message.text()} (${message.location().url})`);
    }
  });
  const open = async (scenario, locale) => {
    await page.goto(
      `file:///${join(output, "index.html").replaceAll("\\", "/")}?scenario=${scenario}&locale=${locale}`,
    );
    try {
      await page.locator('[data-v4-timeline-scroll="true"]').waitFor();
    } catch (error) {
      process.stderr.write(`fixture errors: ${JSON.stringify(errors, null, 2)}
`);
      throw error;
    }
    await page.evaluate(() => new Promise(requestAnimationFrame));
  };
  const count = (key) => page.evaluate((name) => globalThis.olderHistoryScenario[name], key);

  for (const [scenario, locale, loadLabel] of [
    ["underfilled", "en-US", "Load earlier messages"],
    ["underfilled", "zh-CN", "加载更早消息"],
  ]) {
    await open(scenario, locale);
    // 欠满视口没有滚动条：不靠 onScroll，也必须把几何事实上报给宿主补拉。
    await page.waitForFunction(() => globalThis.olderHistoryScenario.underfilled >= 1);
    assert.equal(
      await page.evaluate(() => {
        const element = document.querySelector('[data-v4-timeline-scroll="true"]');
        return element.scrollHeight <= element.clientHeight + 16;
      }),
      true,
      "underfilled fixture must not overflow the viewport",
    );
    const button = page.getByRole("button", { name: loadLabel });
    await button.waitFor();
    // 先等自动预取静止，再看点击本身是否又拉了一页。
    await page.waitForTimeout(300);
    const beforeClick = await count("loads");
    await button.click();
    await page.waitForFunction(
      (previous) => globalThis.olderHistoryScenario.loads > previous,
      beforeClick,
    );
  }

  // 已有一屏以上内容：不能因为「可继续上翻」就自动补拉。
  await open("tall", "en-US");
  await page.waitForTimeout(500);
  assert.equal(await count("underfilled"), 0, "tall session must not over-fetch");
  assert.equal(await count("loads"), 0, "tall session must not auto-load");
  await page.getByRole("button", { name: "Load earlier messages" }).waitFor();

  // 已到顶（无可拉历史）时不能留下空操作的兜底入口。
  await open("no-older", "en-US");
  await page.waitForTimeout(300);
  assert.equal(
    await page.getByRole("button", { name: "Load earlier messages" }).count(),
    0,
    "no older history must not render the fallback control",
  );
  assert.equal(await count("underfilled"), 0, "no older history must not request pages");

  await page.route("**/material-icons/document.svg", (route) =>
    route.fulfill({ path: join(root, "packages/web/public/material-icons/document.svg") }),
  );
  await open("request-details", "zh-CN");
  const requestDetailsOn = page.getByRole("switch", { name: "显示请求情况", checked: true });
  const requestDetailsOff = page.getByRole("switch", { name: "显示请求情况", checked: false });
  const workChunk = page.getByTestId("chat-assistant-history-trigger-turn:1");
  const group = page.getByTestId("chat-tool-call-block-explore:call-1-0");
  const groupSummary = group.getByTestId("tool-summary-trigger-explore:call-1-0");
  const child = group.getByTestId("chat-tool-call-block-call-1-0");
  const timing = "首 7 秒 · 总 1 秒";
  const historyReasoning = page
    .locator('[data-row-id="103"]')
    .getByTestId("chat-reasoning-trigger");
  const liveReasoning = page.locator('[data-row-id="204"]').getByTestId("chat-reasoning-trigger");
  const historyReasoningTiming = historyReasoning.getByTestId("conversation-row-duration-103");
  const liveReasoningTiming = liveReasoning.getByTestId("conversation-row-duration-204");
  const footer = page.getByTestId("chat-loading");
  const footerStats = "用时 12 秒 · 调用 1 次工具";
  const assertReasoningAndFooter = async (showDetails) => {
    await footer
      .getByText(`fixture-model · ${showDetails ? "高 · " : ""}${footerStats}`, { exact: true })
      .waitFor();
    await historyReasoning.waitFor();
    await liveReasoning.waitFor();
    if (showDetails) {
      await historyReasoning.getByText("首 2 秒 · 总 5 秒", { exact: true }).waitFor();
      await liveReasoning.getByText(/^首 3 秒 · 总 \d+ 秒$/).waitFor();
    } else {
      assert.equal(await historyReasoningTiming.count(), 0, "historical reasoning timing");
      assert.equal(await liveReasoningTiming.count(), 0, "live reasoning timing");
      await historyReasoning.getByText("思考了 5 秒", { exact: true }).waitFor();
      await liveReasoning.getByText(/^思考了 \d+ 秒$/).waitFor();
    }
  };
  await requestDetailsOn.waitFor();
  await workChunk.click();
  await groupSummary.getByText(timing, { exact: true }).first().waitFor();
  await groupSummary.click();
  await child.getByText(timing, { exact: true }).waitFor();
  await assertReasoningAndFooter(true);
  // 先挂起一次捕获了旧值的读取，再提交新值，复现写后读与旧读取重叠。
  await page.evaluate(() => {
    globalThis.olderHistoryScenario.holdNextSettingsRead = true;
    window.dispatchEvent(new Event("fixture-settings-changed"));
  });
  await page.waitForFunction(() => Boolean(globalThis.olderHistoryScenario.releaseSettingsRead));
  await requestDetailsOn.click();
  await page.waitForFunction(() => globalThis.olderHistoryScenario.settingsWrites === 1);
  await page.evaluate(() => globalThis.olderHistoryScenario.releaseSettingsRead());
  await requestDetailsOff.waitFor();
  await child.getByText("hello.txt", { exact: true }).waitFor();
  assert.equal(await group.getByText(timing, { exact: true }).count(), 0);
  await assertReasoningAndFooter(false);
  await historyReasoning.click();
  await page.getByText("Historical reasoning content", { exact: true }).waitFor();
  await liveReasoning.click();
  await page
    .locator('[data-reasoning-content="true"]')
    .getByText("Live reasoning content", { exact: true })
    .waitFor();

  await page.reload();
  await requestDetailsOff.waitFor();
  await workChunk.click();
  await groupSummary.waitFor();
  assert.equal(await group.getByText(timing, { exact: true }).count(), 0);
  await assertReasoningAndFooter(false);
  await requestDetailsOff.click();
  await requestDetailsOn.waitFor();
  await groupSummary.getByText(timing, { exact: true }).first().waitFor();
  await assertReasoningAndFooter(true);

  assert.deepEqual(errors, []);
  process.stdout.write("PASS timeline older-history and request-details browser\n");
} finally {
  await app.close();
}
