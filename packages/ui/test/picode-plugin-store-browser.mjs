import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { launchPluginStoreFixture } from "./picode-plugin-store-browser/launch.mjs";
import { runMarketplaceSourceToggles } from "./picode-plugin-store-browser/sourceToggles.mjs";

const fixture = await launchPluginStoreFixture();
try {
  const page = await fixture.app.firstWindow({ timeout: 20_000 });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { pageUrl } = fixture;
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
  const drawer = page.getByTestId("plugin-detail-drawer");
  for (const [pluginId, installIdentity, opens] of [
    ["notes@removed", "b".repeat(64), false],
    ["official-tool@zcode-plugins-official", "c".repeat(64), false],
    ["notes@removed", "c".repeat(64), true],
  ]) {
    await page.evaluate((target) => window.pluginScenario.navigate(target), {
      workspacePath: "/fixture", pluginId, installIdentity,
    });
    if (opens) {
      await drawer.waitFor();
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
    } else {
      await page.getByText("This plugin was not found on the selected host.").waitFor();
      assert.equal(await drawer.count(), 0);
    }
  }
  await card("notes@removed").waitFor();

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
  await search.fill("");
  const recommended = page.getByTestId("pi-plugin-recommended-row");
  assert.equal(await recommended.count(), 0);
  await search.fill("pi-processes");
  assert.equal(await recommended.count(), 0);
  await search.fill("pi-ask-me");
  assert.equal(await recommended.count(), 0);
  await search.fill("pi-notes");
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
  const keepData = page.getByTestId("plugin-store-uninstall-keep-data");
  assert.equal(await keepData.getAttribute("aria-checked"), "false");
  await keepData.click();
  assert.equal(await keepData.getAttribute("aria-checked"), "true");
  await page.getByTestId("plugin-store-uninstall-cancel").click();
  await canvas.getByTestId("plugin-store-item-menu").click();
  await page.getByTestId("plugin-store-menu-uninstall").click();
  assert.equal(await keepData.getAttribute("aria-checked"), "false");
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
  await page.keyboard.press("Escape");
  await input.waitFor({ state: "hidden" });
  await installed.click();
  const existingPlugin = card("notes@removed");
  await existingPlugin.getByTestId("plugin-store-item-menu").click();
  await page.getByTestId("plugin-store-menu-uninstall").click();
  await keepData.click();
  await page.getByTestId("plugin-store-uninstall-confirm").click();
  await existingPlugin.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.pluginScenario.calls.at(-1)), "uninstall:keepData=true");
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
  // 安装后在授权请求里带上形状化的 UI 能力：ID + 版本 + 作用域，摘要来自安装审查。
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.grantCalls), [
    {
      pluginId: askId,
      capabilities: ["ask"],
      expectedInstallDigest: "a".repeat(64),
      expectedInstallIdentity: "c".repeat(64),
      protocolVersion: 2,
      uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
      workspacePath: "/fixture",
    },
  ]);
  await card(askId).click();
  await page.getByTestId("plugin-capability-revoke-ask").click();
  await page.getByTestId("plugin-capability-grant-ask").waitFor();
  // 安装、启用、授权、运行可用分别呈现：未挂载的 UI 能力可以授权，但不会被宣告为可用。
  assert.equal(
    await page.getByTestId("plugin-capability-summary-installed").getAttribute("data-value"),
    "installed",
  );
  assert.equal(
    await page.getByTestId("plugin-capability-summary-enabled").getAttribute("data-value"),
    "enabled",
  );
  // 只有已装配的 ask 算可用；尚未实现的 UI 能力不进这个计数。
  assert.equal(
    await page.getByTestId("plugin-capability-summary-available").getAttribute("data-value"),
    "1",
  );
  const uiState = page.getByTestId("plugin-ui-capability-state-session.read");
  const uiAvailability = page.getByTestId("plugin-ui-capability-availability-session.read");
  assert.equal(await uiState.getAttribute("data-state"), "granted");
  assert.equal(await uiAvailability.getAttribute("data-available"), "false");
  assert.match((await uiAvailability.textContent()) ?? "", /Not available yet/);
  // 逐项授权与拒绝：先安装，再单独批准一项 UI 能力。
  await page.getByTestId("plugin-capability-revoke-session.read").click();
  await page.getByTestId("plugin-capability-grant-session.read").waitFor();
  assert.equal(await uiState.getAttribute("data-state"), "revoked");
  await page.keyboard.press("Escape");
  await page.getByTestId("plugin-detail-drawer").waitFor({ state: "hidden" });
  // 只安装不授权：能力保持未授予，详情里可以之后逐项批准。
  const uiId = "local-ui@picode-local";
  const grantsBefore = await page.evaluate(() => window.pluginScenario.grantCalls.length);
  await page.evaluate(() => {
    window.pluginScenario.localSelection.file = "/fixture/local-ui.zip";
  });
  await installLocalButton.click();
  await page.getByTestId("picode-plugin-install-local-file").click();
  await permissionDialog.getByTestId("picode-plugin-install-review-install-only").click();
  await card(uiId).waitFor();
  assert.equal(await page.evaluate(() => window.pluginScenario.grantCalls.length), grantsBefore);
  await card(uiId).click();
  await page.getByTestId("plugin-ui-capability-state-session.read").waitFor();
  assert.equal(
    await page.getByTestId("plugin-ui-capability-state-session.read").getAttribute("data-state"),
    "pending",
  );
  assert.equal(
    await page
      .getByTestId("plugin-ui-capability-availability-session.read")
      .getAttribute("data-available"),
    "false",
  );
  await page.getByTestId("plugin-capability-grant-session.read").click();
  await page.waitForFunction(
    (count) => window.pluginScenario.grantCalls.length === count,
    grantsBefore + 1,
  );
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.grantCalls.at(-1)), {
    pluginId: "local-ui@picode-local",
    expectedInstallDigest: "a".repeat(64),
    expectedInstallIdentity: "c".repeat(64),
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
    workspacePath: "/fixture",
  });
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
  await runMarketplaceSourceToggles(page, { pageUrl });
  // 旧宿主兼容：不理解 v2 时退回 v1 的 kind 视图，保留逐项授权，不声称 UI 能力可用。
  await page.goto(`${pageUrl}?locale=en-US&legacyHost=1`);
  await ready.waitFor();
  const legacyCard = card("local-ask@picode-local");
  await legacyCard.waitFor();
  await legacyCard.click();
  await page.getByTestId("plugin-capability-grant-ask").waitFor();
  assert.equal(await page.getByTestId("plugin-ui-capabilities").count(), 0);
  // v1 没有可用性维度，不能编造数字；界面上也不能出现可用提示。
  assert.equal(
    await page.getByTestId("plugin-capability-summary-available").getAttribute("data-value"),
    "unknown",
  );
  assert.equal(await page.getByTestId("plugin-capability-availability-ask").count(), 0);
  await page.getByTestId("plugin-capability-grant-ask").click();
  await page.waitForFunction(() => window.pluginScenario.grantCalls.length === 1);
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.grantCalls.at(-1)), {
    pluginId: "local-ask@picode-local",
    capabilities: ["ask"],
    expectedInstallDigest: "a".repeat(64),
    protocolVersion: 1,
    workspacePath: "/fixture",
  });
  assert.deepEqual(errors, []);
  console.log("Plugin page fixture passed");
} finally {
  await fixture.close();
}
