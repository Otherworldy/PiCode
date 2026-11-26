import assert from "node:assert/strict";
import { _electron as electron } from "playwright-core";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

let phase = "bundle";
const watchdog = setTimeout(() => {
  console.error(`Goal browser regression exceeded 240 seconds (${phase})`);
  process.exit(1);
}, 240_000);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
await mkdir(tempRoot, { recursive: true });
const output = await mkdtemp(join(tempRoot, "picode-goal-mode-browser-"));
const require = createRequire(join(root, "packages/desktop/package.json"));
const { build } = require("esbuild");
const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
await build({
  entryPoints: [join(root, "packages/ui/test/goal-mode-browser/fixture.tsx")],
  outfile: join(output, "fixture.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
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
  loader: { ".svg": "dataurl", ".png": "dataurl" },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env": '{"PROD":true,"DEV":false}',
  },
  logLevel: "warning",
});
await writeFile(
  join(output, "index.html"),
  '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="fixture.js"></script>',
);
await writeFile(
  join(output, "main.cjs"),
  `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true}});win.loadFile(${JSON.stringify(join(output, "index.html"))});});`,
);
const browserEnv = { ...process.env };
delete browserEnv.ELECTRON_RUN_AS_NODE;
phase = "electron launch";
const app = await electron.launch({
  args: [join(output, "main.cjs")],
  timeout: 20_000,
  env: browserEnv,
});
try {
  phase = "first window";
  const page = await app.firstWindow({ timeout: 20_000 });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const scenario of [
    { locale: "en-US", viewport: { width: 1100, height: 760 } },
    { locale: "zh-CN", viewport: { width: 390, height: 844 } },
  ]) {
    phase = `${scenario.locale} viewport`;
    await page.setViewportSize(scenario.viewport);
    phase = `${scenario.locale} navigation`;
    await page.goto(
      `file:///${join(output, "index.html").replaceAll("\\", "/")}?locale=${scenario.locale}`,
    );
    phase = `${scenario.locale} mode selection`;
    const selectors = await page.evaluate(() => window.goalModeScenario);
    const trigger = page.getByTestId(selectors.triggerTestId);
    const goalItem = page.getByTestId(selectors.goalTestId);

    await trigger.click();
    await goalItem.click();
    await page.getByTestId("goal-selected").getByText("true").waitFor();
    assert.deepEqual(
      await page.evaluate(() => window.goalModeScenario.modeChanges),
      ["goal"],
      "selecting Goal changes only the Composer draft mode",
    );

    await trigger.click();
    await goalItem.click();
    await page.getByTestId("goal-selected").getByText("false").waitFor();

    await trigger.click();
    await goalItem.click();
    await page.evaluate(() => window.goalModeScenario.activateGoal());
    await page.getByTestId("goal-active").getByText("true").waitFor();
    await trigger.click();
    await goalItem.waitFor({ state: "visible" });
    assert.equal(await goalItem.getAttribute("aria-checked"), "true");
    assert.notEqual(await goalItem.getAttribute("aria-disabled"), "true");
    await page.evaluate(() => window.goalModeScenario.setDisabled(true));
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="chat-mode-select-item-goal"]')
          ?.getAttribute("aria-disabled") === "true",
    );
    assert.equal(await goalItem.getAttribute("aria-disabled"), "true");
    assert.equal(await trigger.isDisabled(), true);
    const close = page
      .getByTestId("v4-composer-goal-marker")
      .getByRole("button", { includeHidden: true });
    assert.equal(await close.isDisabled(), true);
    await page.evaluate(() => window.goalModeScenario.setDisabled(false));
    await page.keyboard.press("Escape");
    phase = `${scenario.locale} Host locks`;
    for (const status of ["paused", "verifying", "queued"]) {
      phase = `${scenario.locale} ${status} projection`;
      await page.evaluate((status) => window.goalModeScenario.projectGoal(status), status);
      await page.getByTestId("goal-active").getByText("true").waitFor();
      for (const mode of ["plugin-plan", "plugin-design"]) {
        phase = `${scenario.locale} ${status} ${mode}`;
        const before = await page.evaluate(() => window.goalModeScenario.modeChanges.length);
        await trigger.click();
        await page.getByTestId(selectors.goalTestId.replace(/goal$/, mode)).click();
        assert.equal(
          await page.evaluate(() => window.goalModeScenario.modeChanges.length),
          before,
          `${status} blocks ${mode}`,
        );
      }
      phase = `${scenario.locale} ${status} explicit exit`;
      await trigger.click();
      assert.notEqual(await goalItem.getAttribute("aria-disabled"), "true");
      await goalItem.click();
      await page.getByTestId("goal-pending").getByText("true").waitFor();
      assert.equal(await close.isDisabled(), true);
      assert.equal(await trigger.isDisabled(), true);
      const callsBefore = await page.evaluate(() => window.goalModeScenario.clearCalls.length);
      await page.evaluate(() => {
        window.goalModeScenario.switchMode("goal-off");
        window.goalModeScenario.switchMode("goal");
      });
      assert.equal(
        await page.evaluate(() => window.goalModeScenario.clearCalls.length),
        callsBefore,
      );
      assert.deepEqual(await page.evaluate(() => window.goalModeScenario.clearCalls.at(-1)), {
        payload: {
          expectedTargetId: status === "queued" ? null : "target-1",
          expectedQueuedGoalItemIds: status === "queued" ? ["goal-1", "goal-2"] : [],
        },
        baseRevision: 17,
      });
      await page.evaluate(() => window.goalModeScenario.resolveExit("noop"));
      await page.getByTestId("goal-error").getByText("true").waitFor();
      await page.getByTestId("goal-pending").getByText("false").waitFor();
      await page.getByTestId("goal-active").getByText("true").waitFor();
      assert.equal(await close.isDisabled(), false);
      await close.click();
      await page.getByTestId("goal-pending").getByText("true").waitFor();
      await page.evaluate(
        (status) =>
          window.goalModeScenario.resolveExit(status === "queued" ? "duplicate" : "accepted"),
        status,
      );
      await page.getByTestId("goal-active").getByText("false").waitFor();
      await page.getByTestId("goal-pending").getByText("false").waitFor();
      await page.getByTestId("v4-composer-goal-marker").waitFor({ state: "hidden" });
      await page.getByTestId("ordinary-input-count").getByText("1").waitFor();
      for (const [itemTestSuffix, expectedMode] of [
        ["plugin-plan", 'plugin-mode:{"pluginId":"test-plan","modeId":"plan"}'],
        ["plugin-design", 'plugin-mode:{"pluginId":"test-design","modeId":"design"}'],
      ]) {
        await trigger.click();
        await page.getByTestId(selectors.goalTestId.replace(/goal$/, itemTestSuffix)).click();
        assert.equal(
          await page.evaluate(() => window.goalModeScenario.modeChanges.at(-1)),
          expectedMode,
        );
      }
    }
    await page.evaluate(() => window.goalModeScenario.projectGoal("verified"));
    await page.getByTestId("goal-active").getByText("false").waitFor();
    await page.getByTestId("v4-composer-goal-marker").waitFor({ state: "hidden" });
    await trigger.click();
    await page.getByTestId(selectors.goalTestId.replace(/goal$/, "plugin-design")).click();
    assert.equal(
      await page.evaluate(() => window.goalModeScenario.modeChanges.at(-1)),
      'plugin-mode:{"pluginId":"test-design","modeId":"design"}',
    );
  }
  assert.deepEqual(errors, [], "the mode control must not raise renderer errors");
  console.log("Goal mode browser regression passed (desktop en-US + mobile zh-CN)");
} catch (error) {
  console.error(error);
  throw error;
} finally {
  phase = "cleanup";
  await Promise.race([
    app.close(),
    new Promise((resolve) =>
      setTimeout(() => {
        app.process().kill();
        resolve();
      }, 5_000).unref(),
    ),
  ]);
  await rm(output, { recursive: true, force: true });
  clearTimeout(watchdog);
}
