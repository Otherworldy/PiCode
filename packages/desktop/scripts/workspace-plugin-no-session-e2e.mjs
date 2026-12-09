import { openComposerModelMenu } from "./composer-picker-test-utils.mjs";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";
import { probeSurfaces, stagePageProbes, verifyPageProbes } from "./native-plugin-page-compat.mjs";

// Build the desktop app and bundled agent first. An installed executable can be passed as argv[2].
const desktop = resolve(fileURLToPath(new URL("../", import.meta.url)));
const require = createRequire(import.meta.url);
const tempBase = process.platform === "win32" ? "D:/tmp" : tmpdir();
await mkdir(tempBase, { recursive: true });
const root = await mkdtemp(join(tempBase, "picode-workspace-plugin-"));
const home = join(root, "profile");
const workspaceA = join(root, "project-alpha");
const workspaceB = join(root, "project-bravo");
const settings = join(home, ".PiCode", "v2");
const plugins = join(home, ".PiCode", "cli", "plugins");
const installPath = join(plugins, "cache", "fixture", "workspace-panel", "1.0.0");
const manifest = join(installPath, ".picode-plugin");
const workspaceConfig = join(workspaceB, ".PiCode");
const pluginId = "workspace-panel@fixture";
const providerId = "fixture/provider";
const targetModel = "lab/model$beta";
const contribution = (id, slot, title, text) => ({
  id,
  slot,
  title,
  kind: "ui",
  version: 1,
  scope: "workspace",
  renderer: "native",
  view: { type: "text", text },
});
let app;
try {
  await Promise.all(
    [workspaceA, workspaceConfig, settings, manifest].map((dir) => mkdir(dir, { recursive: true })),
  );
  const writeJson = (path, value) => writeFile(path, JSON.stringify(value));
  await Promise.all([
    stagePageProbes(installPath),
    writeJson(join(settings, "setting.json"), {
      lastWorkspaceSession: [workspaceA, workspaceB].map((workspacePath) => ({
        kind: "local",
        workspacePath,
        workspacePurpose: "project",
      })),
      lastActiveTabIndex: 0,
    }),
    writeJson(join(settings, "provider_config.json"), {
      schemaVersion: 1,
      config: {
        providerConfigRules: {
          providerRules: [
            {
              providerId,
              providerName: "Fixture Provider",
              enabled: true,
              config: {
                group: "standard-personal",
                api: { type: "anthropic-messages", baseUrl: "https://fixture.invalid" },
                access: { type: "api-key", apiKey: "fixture-key" },
                personalModelIds: ["lab/initial", targetModel],
              },
            },
          ],
        },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
        defaultModelSelection: { providerId, modelId: "lab/initial" },
      },
    }),
    writeFile(
      join(installPath, "runner.mjs"),
      `
      import { createInterface } from "node:readline";
      const send = (frame) => process.stdout.write(JSON.stringify({ version: 1, ...frame }) + "\\n");
      send({ type: "ready" });
      for await (const line of createInterface({ input: process.stdin })) {
        const frame = JSON.parse(line);
        if (frame.type === "shutdown") break;
        if (frame.type === "call") send({ type: "result", id: frame.id, output: ${JSON.stringify({ kind: "selectModel", providerId, modelId: targetModel })} });
      }
    `,
    ),
    writeJson(join(workspaceConfig, "config.json"), {
      plugins: { enabledPlugins: { [pluginId]: true } },
    }),
    writeJson(join(plugins, "installed_plugins.json"), {
      version: 1,
      plugins: [
        {
          id: pluginId,
          name: "workspace-panel",
          marketplace: "fixture",
          version: "1.0.0",
          scope: "user",
          installPath,
          installedAt: new Date(0).toISOString(),
          source: { source: "url", type: "zip" },
        },
      ],
    }),
    writeJson(join(manifest, "plugin.json"), {
      name: "workspace-panel",
      version: "1.0.0",
      contributions: {
        schemaVersion: 1,
        entries: [
          ...probeSurfaces,
          contribution(
            "panel",
            "workspace.sidePane.tab",
            "Project scope panel",
            "Bravo workspace content",
          ),
          {
            ...contribution("menu", "workspace.menu", "Open project scope panel", "Panel"),
            targetSurfaceId: "panel",
          },
          {
            ...contribution(
              "model-tools",
              "session.composer.modelMenu",
              "Open model tools",
              "Tools",
            ),
            targetSurfaceId: "model-dialog",
          },
          contribution("model-dialog", "app.dialog", "Model tools", "Bravo model tools content"),
          {
            ...contribution(
              "select-model",
              "session.composer.modelMenu",
              "Select fixture model",
              "Select model",
            ),
            runner: "runner.mjs",
            actions: [{ id: "selectModel", title: "Select model", access: "read" }],
          },
        ],
      },
    }),
  ]);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    ZCODE_DATA_BASE_DIR: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    ZCODE_STORAGE_DIR: join(home,".PiCode","cli"),
    PI_CODING_AGENT_DIR: join(home,".pi","agent"),
    ZCODE_DESKTOP_USER_DATA_DIR: join(root, "electron"),
    ZCODE_DESKTOP_APPLICATION_NAME: "PiCode Workspace Plugin E2E",
    ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const executable = process.argv[2];
  app = await electron.launch({
    executablePath: executable ? resolve(executable) : require("electron"),
    args: executable ? [] : [desktop],
    env,
    timeout: 25_000,
  });
  const page = await app.firstWindow({ timeout: 15_000 });
  page.setDefaultTimeout(12_000);
  const alpha = page.getByTestId(`workspace-item-${workspaceA}`);
  const bravo = page.getByTestId(`workspace-item-${workspaceB}`);
  const projectPicker = page.getByTestId("composer-workspace-trigger");
  const menuItem = page.getByRole("menuitem", { name: "Open project scope panel" });
  const addTab = page.getByRole("button", { name: /^(新增标签|Add tab)$/i });
  await projectPicker.filter({ hasText: "project-alpha" }).waitFor();
  const automations = page.getByTestId("sidebar-automations");
  await automations.waitFor();
  assert.equal(await page.getByRole("button", { name: "To-Dos", exact: true }).count(), 0);
  await automations.click();
  const automationsView = page.locator("#automations-main-toast-anchor");
  await automationsView.waitFor();
  await page.getByTestId("task-new-button").click();
  await automationsView.waitFor({ state: "hidden" });
  await projectPicker.filter({ hasText: "project-alpha" }).waitFor();
  assert.equal(await bravo.getAttribute("aria-expanded"), "true");
  const openProjectMenu = async (row) => {
    await row.hover();
    await row.getByRole("button", { name: /^(更多|More)$/i }).click();
  };
  await openProjectMenu(alpha);
  assert.equal(await menuItem.count(), 0);
  await page.keyboard.press("Escape");

  await openProjectMenu(bravo);
  await menuItem.waitFor();
  await projectPicker.filter({ hasText: "project-alpha" }).waitFor({ state: "attached" });
  await page.keyboard.press("Escape");
  await projectPicker.filter({ hasText: "project-alpha" }).waitFor();

  await openProjectMenu(bravo);
  await menuItem.click();
  await projectPicker.filter({ hasText: "project-bravo" }).waitFor();
  assert.equal(await bravo.getAttribute("aria-expanded"), "true");
  const panel = page.getByRole("tabpanel").getByText("Bravo workspace content", { exact: true });
  await panel.waitFor();
  await addTab.click();
  await page.locator('[data-side-pane-add-item="terminal"]').click();
  await panel.waitFor({ state: "hidden" });
  const closePanelTab = page.getByRole("button", { name: /^(关闭|Close) Project scope panel$/i });
  await closePanelTab.press("Enter");
  await closePanelTab.waitFor({ state: "hidden" });
  await addTab.click();
  await page.getByRole("menuitem", { name: "Project scope panel" }).click();
  await panel.waitFor();
  await closePanelTab.press("Enter");
  await closePanelTab.waitFor({ state: "hidden" });
  await panel.waitFor({ state: "hidden" });

  await bravo.press("Enter");
  await bravo.and(page.locator('[aria-expanded="false"]')).waitFor();
  await bravo.press("Space");
  await bravo.and(page.locator('[aria-expanded="true"]')).waitFor();
  await projectPicker.filter({ hasText: "project-bravo" }).waitFor();

  await alpha.getByText("project-alpha", { exact: true }).click();
  await projectPicker.filter({ hasText: "project-alpha" }).waitFor();
  await panel.waitFor({ state: "hidden" });
  await openProjectMenu(alpha);
  assert.equal(await menuItem.count(), 0);
  await page.keyboard.press("Escape");
  await openProjectMenu(bravo);
  await menuItem.click();
  await projectPicker.filter({ hasText: "project-bravo" }).waitFor();
  await panel.waitFor();
  await verifyPageProbes(page,addTab);
  console.log("PASS compiled page SDK and unchanged handwritten page on one Desktop Host");
  const modelTrigger = page.getByTestId("chat-model-select-trigger");
  const selectedModel = await modelTrigger.getAttribute("data-model-current-value");
  await openComposerModelMenu(page);
  await page.getByRole("menuitem", { name: "Open model tools" }).click();
  const modelDialog = page.getByRole("dialog", { name: "Model tools" });
  await modelDialog.getByText("Bravo model tools content", { exact: true }).waitFor();
  assert.equal(await modelTrigger.getAttribute("data-model-current-value"), selectedModel);
  console.log("PASS composer model menu opens an installed plugin dialog without a session");
  await page.keyboard.press("Escape");
  await modelDialog.waitFor({ state: "hidden" });
  await openComposerModelMenu(page);
  await page.getByRole("menuitem", { name: "Fixture Provider" }).hover();
  await page.getByRole("menuitemradio", { name: targetModel }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("menuitem", { name: "Select fixture model" }).waitFor({ state: "hidden" });
  await openComposerModelMenu(page);
  await page.getByRole("menuitem", { name: "Select fixture model" }).click();
  await page
    .getByTestId("v4-model-config")
    .and(page.locator(`[data-model="${targetModel}"]`))
    .waitFor({ state: "attached" });
  await openComposerModelMenu(page);
  await page.getByRole("menuitem", { name: "Fixture Provider" }).hover();
  await page.getByRole("menuitemradio", { name: targetModel, checked: true }).waitFor();
  await page.keyboard.press("Escape");
  console.log(
    "PASS installed plugin selects a real Composer model with slash and dollar in its ID",
  );
  console.log(
    "PASS cold and switched-away project menus open their own plugin panel without a session",
  );
} finally {
  try {
    await app?.close();
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
