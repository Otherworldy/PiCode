import assert from "node:assert/strict";
import { build } from "esbuild";
import { _electron as electron } from "playwright-core";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// 与 session-reload-browser.mjs 一致：已安装的 esbuild、Electron 和 playwright-core。
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tempRoot = process.platform === "win32" ? "D:/tmp" : "/tmp";
await mkdir(tempRoot, { recursive: true });
const output = await mkdtemp(join(tempRoot, "picode-plugin-store-"));
const shared = JSON.parse(await readFile(join(root, "packages/shared/package.json"), "utf8"));
await build({
  entryPoints: [join(root, "packages/ui/test/picode-plugin-store-browser/fixture.tsx")],
  outfile: join(output, "fixture.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  // 商店图标是打包期资源；夹具里内联成 data URL，避免额外静态文件。
  loader: { ".png": "dataurl", ".jpg": "dataurl", ".webp": "dataurl", ".svg": "dataurl" },
  alias: {
    "@": join(root, "packages/ui/src"),
    ...Object.fromEntries(
      Object.entries(shared.exports).map(([key, path]) => [
        `@picode/shared${key === "." ? "" : key.slice(1)}`,
        resolve(root, "packages/shared", path),
      ]),
    ),
  },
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
  `const {app,BrowserWindow}=require('electron');app.setPath("userData",${JSON.stringify(join(output, "profile"))});app.whenReady().then(()=>{const win=new BrowserWindow({show:true,webPreferences:{contextIsolation:true,backgroundThrottling:false}});win.loadFile(${JSON.stringify(join(output, "index.html"))});});`,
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
  const pageUrl = pathToFileURL(join(output, "index.html")).href;
  await page.goto(`${pageUrl}?locale=en-US`);
  const css = process.argv[2];
  if (css) await page.addStyleTag({ content: await readFile(css, "utf8") });
  await page.setViewportSize({ width: 1100, height: 760 });
  const ready = page.locator('[data-testid="picode-plugin-store"][data-target-loaded="true"]');
  const search = page.getByTestId("plugin-settings-search");
  const pI = page.getByTestId("plugin-kind-pi");
  const picode = page.getByTestId("plugin-kind-picode");
  const available = page.getByTestId("plugin-view-marketplace");
  const installed = page.getByTestId("plugin-view-installed");
  const card = (id) => page.locator(`[data-testid="plugin-store-card"][data-plugin-id="${id}"]`);
  await ready.waitFor();
  await card("notes@removed").waitFor();
  assert.equal(await installed.getAttribute("aria-selected"), "true");
  if (css) {
    assert.ok((await installed.boundingBox()).y > (await picode.boundingBox()).y);
    await page.setViewportSize({ width: 390, height: 760 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await page.evaluate(() => {
        const row = document.createElement("div");
        row.className = "plugin-row-pulse";
        document.body.append(row);
        return getComputedStyle(row).animationName;
      }),
      "none",
    );
    await page.setViewportSize({ width: 1100, height: 760 });
  }
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await page.getByRole("button", { name: "Restore", exact: true }).waitFor({ state: "hidden" });
  await search.fill("pi-notes");
  await card("notes@removed").waitFor({ state: "hidden" });
  await pI.click();
  await page.getByText("pi-notes", { exact: true }).waitFor();
  await available.click();
  await picode.click();
  assert.equal(await available.getAttribute("aria-selected"), "true");
  assert.equal(await search.inputValue(), "pi-notes");
  await search.fill("");
  const officialCard = card("official-tool@zcode-plugins-official");
  const canvas = card("canvas@zcode-plugins-local");
  await officialCard.waitFor();
  await canvas.focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("plugin-detail-drawer").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("plugin-detail-drawer").waitFor({ state: "hidden" });
  await page.getByTestId("picode-plugin-store-add-source").click();
  const input = page.getByTestId("plugin-store-add-source-input");
  const submit = page.getByTestId("plugin-store-add-source-submit");
  await input.fill("invalid");
  await submit.click();
  await page.getByTestId("plugin-store-add-source-error").waitFor();
  assert.equal(await input.inputValue(), "invalid");
  await input.fill("https://source.example/marketplace.json");
  await submit.click();
  await input.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.calls), ["restore", "add"]);
  await canvas.getByTestId("plugin-store-install").click();
  await canvas.waitFor({ state: "hidden" });
  await page.evaluate(() =>
    window.pluginScenario.navigate({ pluginId: "canvas@zcode-plugins-local" }),
  );
  await page.getByTestId("plugin-detail-drawer").waitFor();
  assert.equal(await installed.getAttribute("aria-selected"), "true");
  await page.keyboard.press("Escape");
  await canvas.getByTestId("plugin-store-item-menu").click();
  await page.getByTestId("plugin-store-menu-uninstall").click();
  await page.getByTestId("plugin-store-uninstall-dialog").waitFor();
  await page.getByTestId("plugin-store-uninstall-cancel").click();
  await canvas.waitFor();
  await canvas.getByTestId("plugin-store-item-menu").click();
  await page.getByTestId("plugin-store-menu-uninstall").click();
  await page.getByTestId("plugin-store-uninstall-confirm").click();
  await canvas.waitFor({ state: "hidden" });
  await page.evaluate(() => window.pluginScenario.navigate({ intent: "add-marketplace" }));
  await input.waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.calls), [
    "restore",
    "add",
    "install",
    "uninstall",
  ]);
  // 聚焦用例：overview 失败时保留 list 回退的已安装行并按其计数，可安装页给明确重试；
  // 重试必须重读 overview（不发来源更新），也不能显示假的「没有来源」空态。
  await page.goto(`${pageUrl}?locale=en-US&overview=fail`);
  await ready.waitFor();
  await card("notes@removed").waitFor();
  assert.equal(await installed.getAttribute("aria-selected"), "true");
  assert.match((await picode.textContent()) ?? "", /1/);
  await available.click();
  await page.getByTestId("plugin-inventory-native-catalog-unavailable").waitFor();
  assert.equal(await page.getByText("No plugin sources yet.").count(), 0);
  await page.evaluate(() => window.pluginScenario.allowOverview());
  await page.getByTestId("plugin-inventory-native-catalog-retry").click();
  await card("official-tool@zcode-plugins-official").waitFor();
  await page.getByTestId("plugin-store-source-chip").first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.calls), []);
  const permissionDialog = page.getByTestId("picode-plugin-install-review-dialog");
  const officialTool = card("official-tool@zcode-plugins-official");
  await officialTool.getByTestId("plugin-store-install").click();
  await permissionDialog.waitFor();
  await permissionDialog.getByTestId("picode-plugin-install-review-cancel").click();
  await permissionDialog.waitFor({ state: "hidden" });
  await officialTool.waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.calls), []);
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.grantCalls), []);
  // 同路径切换到远端 Host 时，尚未确认的本地权限审阅作废。
  await officialTool.getByTestId("plugin-store-install").click();
  await permissionDialog.waitFor();
  // 同路径的本地 Host 在场，断连也不能借用本地库存或保留旧附件的详情。
  await page.evaluate(() => {
    window.pluginScenario.attach("A");
    window.pluginScenario.navigate({
      workspacePath: "/fixture",
      workspaceIdentity: "fixture-remote-workspace",
    });
  });
  const hostA = card("plugin-A@market-A");
  await permissionDialog.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.calls), []);
  await hostA.click();
  await page.getByTestId("plugin-detail-drawer").waitFor();
  await page.evaluate(() => window.pluginScenario.attach(null));
  await page.getByTestId("plugin-detail-drawer").waitFor({ state: "hidden" });
  await page.getByText("The selected host is disconnected.").waitFor();
  assert.equal(await page.getByTestId("picode-plugin-store-add-source").isEnabled(), false);
  await page.evaluate(() => window.pluginScenario.attach("B"));
  await card("plugin-B@market-B").waitFor();
  assert.equal(await hostA.count(), 0);
  // 本地导入只面向本地 Host：远端目标不展示该入口。
  assert.equal(await page.getByTestId("picode-plugin-install-local").count(), 0);
  const remoteReads = await page.evaluate(() => window.pluginScenario.remoteReads);
  assert.ok(
    remoteReads.some(
      ({ host, remoteSessionId, workspaceIdentity }) =>
        host === "A" && remoteSessionId === "A" && workspaceIdentity === "fixture-remote-workspace",
    ),
  );
  assert.ok(
    remoteReads.some(
      ({ host, remoteSessionId, workspaceIdentity }) =>
        host === "B" && remoteSessionId === "B" && workspaceIdentity === "fixture-remote-workspace",
    ),
  );
  await page.evaluate(() => window.pluginScenario.navigate({ workspacePath: "/closed" }));
  await page.getByText(/The source workspace is closed/).waitFor();
  await page.evaluate(() => window.pluginScenario.navigate(undefined));
  await card("notes@removed").waitFor();
  // 本地导入：只在本地 Desktop Host 的已安装页出现；取消不提交，成功后台刷新同目标的库存，
  // 导入条目显示本地来源角标且不提供市场更新。
  const installLocalButton = page.getByTestId("picode-plugin-install-local");
  const installLocalMenu = page.getByTestId("picode-plugin-install-local-menu");
  const localCard = card("local-folder@picode-local");
  const localCalls = () => page.evaluate(() => window.pluginScenario.calls);
  const callsEqual = (expected) =>
    page.waitForFunction(
      (expectedJson) => JSON.stringify(window.pluginScenario.calls) === expectedJson,
      JSON.stringify(expected),
    );
  await installLocalButton.waitFor();
  // 页面已刷新，调用记录从头计；取消不能新增任何调用。
  const baseCalls = await localCalls();
  await page.evaluate(() => {
    window.pluginScenario.localSelection.directory = null;
  });
  await installLocalButton.click();
  await page.getByTestId("picode-plugin-install-local-directory").click();
  await page.waitForFunction(() => window.pluginScenario.localPicks.length === 1);
  await installLocalMenu.waitFor({ state: "hidden" });
  assert.deepEqual(await localCalls(), baseCalls);
  assert.equal(await localCard.count(), 0);
  await page.evaluate(() => {
    window.pluginScenario.localSelection.directory = "/fixture/local-folder";
  });
  await installLocalButton.click();
  await page.getByTestId("picode-plugin-install-local-directory").click();
  await permissionDialog.waitFor();
  assert.match(await permissionDialog.textContent(), /question|ask/i);
  assert.deepEqual(await localCalls(), baseCalls);
  await permissionDialog.getByTestId("picode-plugin-install-review-install-only").click();
  await localCard.waitFor();
  await callsEqual([...baseCalls, "install-local"]);
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.grantCalls), []);
  assert.equal(
    await page
      .locator(
        '[data-testid="plugin-store-local-import-badge"][data-plugin-id="local-folder@picode-local"]',
      )
      .count(),
    1,
  );
  // 本地来源不是缺失的市场来源，也不出市场更新入口。
  assert.equal(
    await page
      .locator(
        '[data-testid="plugin-store-update-badge"][data-plugin-id="local-folder@picode-local"]',
      )
      .count(),
    0,
  );
  assert.equal(
    await page
      .locator(
        '[data-testid="plugin-store-source-degraded"][data-plugin-id="local-folder@picode-local"]',
      )
      .count(),
    0,
  );
  // ZIP 可显式授权。详情直接显示当前权限，撤销无需打开高级信息。
  const askId = "local-ask@picode-local";
  await page.evaluate(() => {
    window.pluginScenario.localSelection.file = "/fixture/local-ask.zip";
  });
  await installLocalButton.click();
  await page.getByTestId("picode-plugin-install-local-file").click();
  await permissionDialog
    .locator('[data-capability-kind="prompt"]')
    .getByText("Unsupported", { exact: true })
    .waitFor();
  await permissionDialog.getByTestId("picode-plugin-install-review-install-grant").click();
  await card(askId).waitFor();
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.grantCalls), [
    { pluginId: askId, capabilities: ["ask"], expectedInstallDigest: "a".repeat(64) },
  ]);
  await card(askId).click();
  await page.getByTestId("plugin-capability-revoke-ask").click();
  await page.getByTestId("plugin-capability-grant-ask").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("plugin-detail-drawer").waitFor({ state: "hidden" });
  // 安装成功但授权失败时，保留库存中的包并显示单独的授权结果。
  await page.evaluate(() => {
    window.pluginScenario.localSelection.file = "/fixture/local-ask-fail.zip";
  });
  await installLocalButton.click();
  await page.getByTestId("picode-plugin-install-local-file").click();
  await permissionDialog.getByTestId("picode-plugin-install-review-install-grant").click();
  await card("local-ask-fail@picode-local").waitFor();
  await page
    .getByTestId("picode-plugin-install-review-partial")
    .getByText(/Fixture refused the grant/)
    .waitFor();
  // 失败：Host 拒绝的包只回错误，不留下安装记录。
  await page.evaluate(() => {
    window.pluginScenario.localSelection.file = "/fixture/reject.zip";
  });
  await installLocalButton.click();
  await page.getByTestId("picode-plugin-install-local-file").click();
  await page.getByTestId("picode-plugin-store-error").waitFor();
  assert.equal(await card("reject@picode-local").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Plugin page fixture passed");
} finally {
  await app.close();
}
