import assert from "node:assert/strict";
import { launchPluginStoreFixture } from "./picode-plugin-store-browser/launch.mjs";

const fixture = await launchPluginStoreFixture();
try {
  const page = await fixture.app.firstWindow({ timeout: 20_000 });
  page.setDefaultTimeout(5_000);
  await page.goto(`${fixture.pageUrl}?locale=en-US&config=1`);
  const card = page.locator(
    '[data-testid="plugin-store-card"][data-plugin-id="config-probe@picode-local"]',
  );
  await card.click();
  const input = (key) =>
    page.locator(`[data-testid="plugin-store-config-input"][data-config-key="${key}"]`);
  const region = input("region");
  const token = input("token");
  const save = page.getByTestId("plugin-store-config-save");
  await region.waitFor();
  assert.equal(await region.inputValue(), "fixture-default");
  assert.equal(await token.getAttribute("type"), "password");
  assert.equal(await token.inputValue(), "");
  assert.equal(await save.isDisabled(), true);
  const configCalls = () => page.evaluate(() => window.pluginScenario.configCalls);
  assert.deepEqual(await configCalls(), []);
  const saveRequest = {
    optionKeys: ["region", "token"],
    clearOptionKeys: [],
    credentialOptionKeys: ["token"],
    scope: "user",
    workspacePath: "/fixture",
  };
  await region.fill("new-region");
  await token.fill("synthetic-token");
  await page.evaluate(() => {
    window.pluginScenario.rejectConfig = true;
  });
  await save.click();
  await page.getByTestId("plugin-store-config-error").waitFor();
  assert.deepEqual(await configCalls(), [saveRequest]);
  assert.equal(await region.inputValue(), "new-region");
  assert.equal((await token.inputValue()) !== "", true);
  await page.evaluate(() => {
    window.pluginScenario.rejectConfig = false;
  });
  await save.click();
  const clear = page.getByTestId("plugin-store-config-clear");
  await clear.waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-config-key="token"][type="password"]')?.value === "",
  );
  assert.equal(await region.inputValue(), "new-region");
  assert.deepEqual(await configCalls(), [saveRequest, saveRequest]);
  await clear.click();
  await save.click();
  await clear.waitFor({ state: "hidden" });
  assert.deepEqual((await configCalls()).slice(2), [
    {
      optionKeys: [],
      clearOptionKeys: ["token"],
      credentialOptionKeys: [],
      scope: "user",
      workspacePath: "/fixture",
    },
  ]);
  await region.fill("discarded-region");
  await token.fill("discarded-token");
  await page.keyboard.press("Escape");
  await page.getByTestId("plugin-detail-drawer").waitFor({ state: "hidden" });
  await card.click();
  assert.equal(await region.inputValue(), "new-region");
  assert.equal(await token.inputValue(), "");

  // 以下覆盖两个设置视图：同一个作用域所有者驱动的 Workspace 覆盖、清除回退与跨工作区隔离。
  const badge = (key) =>
    page
      .locator("label")
      .filter({ has: page.locator(`[data-config-key="${key}"]`) })
      .locator("[data-settings-scope]");
  const clearOption = (key) =>
    page.locator(`[data-testid="plugin-store-config-clear"][data-config-key="${key}"]`);
  const openDetail = async () => {
    await card.click();
    await region.waitFor();
  };
  const closeDetail = async () => {
    await page.keyboard.press("Escape");
    await page.getByTestId("plugin-detail-drawer").waitFor({ state: "hidden" });
  };
  const selectScope = async (name, workspacePath, configScope) => {
    const before = await page.evaluate(() => window.pluginScenario.listCalls.length);
    await page.getByTestId("plugin-kind-pi").click();
    const trigger = page.getByTestId("pi-plugin-scope-trigger");
    await trigger.click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    assert.equal(
      await trigger.getAttribute("data-plugin-scope-key"),
      configScope === "user" ? "user" : workspacePath,
    );
    // 作用域切换必须按新配置层重新读取，不能复用上一视图的列表。
    await page.waitForFunction(
      ({ after, target }) =>
        window.pluginScenario.listCalls
          .slice(after)
          .some(
            (call) =>
              call.workspacePath === target.workspacePath &&
              call.configScope === target.configScope,
          ),
      { after: before, target: { workspacePath, configScope } },
    );
    await page.getByTestId("plugin-kind-picode").click();
    await page.locator('[data-testid="picode-plugin-store"][data-target-loaded="true"]').waitFor();
  };

  // Workspace 视图继承 User 默认值，保存只写该工作区的覆盖。
  await closeDetail();
  await selectScope("Fixture", "/fixture", "workspace");
  await openDetail();
  assert.equal(await region.inputValue(), "new-region");
  assert.equal(await badge("region").getAttribute("data-settings-scope"), "user");
  assert.equal(await clearOption("region").count(), 0);
  await region.fill("workspace-region");
  await save.click();
  await page.waitForFunction(
    () => document.querySelector('[data-config-key="region"]')?.value === "workspace-region",
  );
  assert.deepEqual((await configCalls()).at(-1), {
    scope: "workspace",
    workspacePath: "/fixture",
    optionKeys: ["region"],
    clearOptionKeys: [],
    credentialOptionKeys: [],
  });
  assert.equal(await badge("region").getAttribute("data-settings-scope"), "workspace");
  await clearOption("region").waitFor();
  await closeDetail();

  // 第二个工作区没有覆盖：仍显示 User 值，在里面保存不影响第一个工作区。
  await selectScope("Second", "/fixture-two", "workspace");
  await openDetail();
  assert.equal(await region.inputValue(), "new-region");
  assert.equal(await badge("region").getAttribute("data-settings-scope"), "user");
  await region.fill("second-workspace-region");
  await save.click();
  await page.waitForFunction(
    () => document.querySelector('[data-config-key="region"]')?.value === "second-workspace-region",
  );
  assert.deepEqual((await configCalls()).at(-1), {
    scope: "workspace",
    workspacePath: "/fixture-two",
    optionKeys: ["region"],
    clearOptionKeys: [],
    credentialOptionKeys: [],
  });
  await closeDetail();

  // 回到第一个工作区：它的覆盖还在，清除后回落到 User 值。
  await selectScope("Fixture", "/fixture", "workspace");
  await openDetail();
  assert.equal(await region.inputValue(), "workspace-region");
  await clearOption("region").click();
  await save.click();
  await page.waitForFunction(
    () => document.querySelector('[data-config-key="region"]')?.value === "new-region",
  );
  assert.deepEqual((await configCalls()).at(-1), {
    scope: "workspace",
    workspacePath: "/fixture",
    optionKeys: [],
    clearOptionKeys: ["region"],
    credentialOptionKeys: [],
  });
  assert.equal(await badge("region").getAttribute("data-settings-scope"), "user");
  assert.equal(await clearOption("region").count(), 0);
  await closeDetail();

  // User 视图仍是默认层：工作区里保存的普通字段不会改到它。
  await selectScope("User", "/fixture", "user");
  await openDetail();
  assert.equal(await region.inputValue(), "new-region");
  assert.equal(await badge("region").getAttribute("data-settings-scope"), "user");
  assert.equal(await token.inputValue(), "");
  const reads = await page.evaluate(() => window.pluginScenario.listCalls);
  assert.ok(
    reads.some((call) => call.workspacePath === "/fixture" && call.configScope === "workspace"),
  );
  assert.ok(
    reads.some((call) => call.workspacePath === "/fixture-two" && call.configScope === "workspace"),
  );
  assert.ok(reads.some((call) => call.workspacePath === "/fixture" && call.configScope === "user"));
  console.log("Plugin configuration browser fixture passed");
} finally {
  await fixture.close();
}
