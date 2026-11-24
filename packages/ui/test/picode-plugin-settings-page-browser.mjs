import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launchPluginStoreFixture } from "./picode-plugin-store-browser/launch.mjs";

const sdk = fileURLToPath(new URL("../../../apps/picode-cli/packages/plugin-sdk/src/index.ts", import.meta.url));

// 仅正向夹具的设置详情读取启用后的槽位，其他使用方仍读正式目录。
const settingsPageCatalog = {
  name: "settings-page-catalog-fixture",
  setup(build) {
    build.onResolve({ filter: /^@picode\/plugin-sdk$/ }, ({ importer }) => {
      if (!importer.endsWith("InstalledPluginDetailConfiguration.tsx")) return;
      return { path: "catalog", namespace: "settings-page-catalog-fixture" };
    });
    build.onLoad({ filter: /^catalog$/, namespace: "settings-page-catalog-fixture" }, () => ({
      resolveDir: dirname(sdk),
      contents: `
        import { getPluginUiSlot as official } from ${JSON.stringify(sdk)};
        export function getPluginUiSlot(id) {
          const slot = official(id);
          return id === "settings.page" && slot ? { ...slot, supported: true } : slot;
        }
      `,
    }));
  },
};

const source = new URL(
  "../../../openspec/changes/add-native-plugin-platform/fixtures/native-settings-page/settings/",
  import.meta.url,
);
const [html, script] = await Promise.all([
  readFile(new URL("index.html", source)),
  readFile(new URL("page.js", source)),
]);
const server = createServer((request, response) => {
  const path = request.url?.split("/").at(-1);
  if (path !== "index.html" && path !== "page.js") return response.writeHead(404).end();
  response.writeHead(200, {
    "access-control-allow-origin": "null",
    "content-type": path === "index.html" ? "text/html" : "text/javascript",
    "content-security-policy": `default-src 'none'; script-src ${origin}; frame-ancestors file:`,
  });
  response.end(path === "index.html" ? html : script);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const originQuery = `?locale=en-US&config=1&settingsPageOrigin=${encodeURIComponent(origin)}`;
const configPluginCard = '[data-testid="plugin-store-card"][data-plugin-id="config-probe@picode-local"]';
const regionInput = '[data-testid="plugin-store-config-input"][data-config-key="region"]';
const tokenInput = '[data-testid="plugin-store-config-input"][data-config-key="token"]';
const pageTitle = "Installed ZIP settings";
async function verifyDefault() {
  const fixture = await launchPluginStoreFixture();
  try {
    const page = await fixture.app.firstWindow({ timeout: 20_000 });
    page.setDefaultTimeout(5_000);
    await page.goto(`${fixture.pageUrl}${originQuery}`);
    await page.locator(configPluginCard).click();
    await page.locator(regionInput).fill("native-config");
    await page.locator(tokenInput).fill("synthetic-native-token");
    await page.getByTestId("plugin-store-config-save").click();
    await page.getByTestId("plugin-store-config-clear").waitFor();
    assert.deepEqual(await page.evaluate(() => ({
      list: window.pluginScenario.settingsPageListCalls,
      other: window.pluginScenario.pageCalls,
    })), { list: 0, other: [] });
    assert.equal(await page.getByRole("button", { name: pageTitle }).count(), 0);
    assert.equal(await page.getByTestId("native-plugin-page-frame").count(), 0);
  } finally {
    await fixture.close();
  }
}

let fixture;
try {
  await verifyDefault();
  fixture = await launchPluginStoreFixture([settingsPageCatalog]);
  const page = await fixture.app.firstWindow({ timeout: 20_000 });
  page.setDefaultTimeout(5_000);
  await page.goto(`${fixture.pageUrl}${originQuery}`);
  await page.setViewportSize({ width: 390, height: 844 });
  const card = page.locator(configPluginCard);
  const open = page.getByRole("button", { name: pageTitle });
  const drawer = page.getByTestId("plugin-detail-drawer");
  const frame = page.getByTestId("native-plugin-page-frame");
  const author = frame.contentFrame();
  const region = page.locator(regionInput);
  const token = page.locator(tokenInput);
  const save = page.getByTestId("plugin-store-config-save");
  await card.click();
  await open.click();
  await author.getByText("Settings page isolated").waitFor();
  assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
  assert.equal(await author.locator("input").count(), 0);
  await region.fill("user-region");
  await token.fill("synthetic-browser-token");
  await save.evaluate((button) => button.click());
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.pageCalls), ["open"]);
  await page.evaluate(() => {
    window.pluginScenario.rejectPageSave = true;
  });
  await save.click();
  await page.getByTestId("plugin-store-config-error").waitFor();
  assert.equal(await region.inputValue(), "user-region");
  assert.equal(await token.inputValue(), "synthetic-browser-token");
  const beforeSaved = await page.evaluate(() => window.pluginScenario.listCalls.length);
  await page.evaluate(() => {
    window.pluginScenario.rejectPageSave = false;
  });
  await save.click();
  await page.getByTestId("plugin-store-config-clear").waitFor();
  assert.equal(await token.inputValue(), "");
  assert.equal(
    await page.evaluate(
      (before) =>
        window.pluginScenario.listCalls
          .slice(before)
          .some(({ configScope }) => configScope === "user"),
      beforeSaved,
    ),
    true,
  );
  await author.getByRole("button", { name: "Close from page" }).click();
  await frame.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  await page.getByTestId("plugin-kind-pi").click();
  const scopeMenu = page.getByTestId("pi-plugin-scope-trigger");
  await scopeMenu.click();
  await page.getByRole("menuitemradio", { name: "Fixture", exact: true }).click();
  assert.equal(await scopeMenu.getAttribute("data-plugin-scope-key"), "/fixture");
  await page.waitForFunction(() =>
    window.pluginScenario.listCalls.some(({ configScope }) => configScope === "workspace"),
  );
  await page.getByTestId("plugin-kind-picode").click();
  await page.locator('[data-testid="picode-plugin-store"][data-target-loaded="true"]').waitFor();
  await card.click();
  await open.click();
  await author.getByText("Settings page isolated").waitFor();
  assert.equal(await region.inputValue(), "user-region");
  await region.fill("workspace-region");
  await save.press("Enter");
  await page.waitForFunction(() => window.pluginScenario.pageCalls.includes("save:workspace"));
  await page
    .locator('[data-testid="plugin-store-config-clear"][data-config-key="region"]')
    .waitFor();
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.pluginScenario.pageCalls), [
    "open",
    "save:user",
    "save:user",
    "close:/fixture",
    "open",
    "save:workspace",
    "close:/fixture",
  ]);
  console.log("Installed settings page browser scenario passed");
} finally {
  await fixture?.close();
  await new Promise((resolve) => server.close(resolve));
}
