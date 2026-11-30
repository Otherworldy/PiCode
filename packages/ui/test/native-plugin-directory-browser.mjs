import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { launchNativePluginPanelFixture } from "./native-plugin-panel-browser/harness.mjs";

const fixture = await launchNativePluginPanelFixture({
  entryPoint: fileURLToPath(new URL("./native-plugin-directory-browser/fixture.tsx", import.meta.url)),
});
const { page } = fixture;

const contribution = (title, slot, container) => ({
  pluginId: "sample",
  contributionId: slot,
  surfaceId: slot,
  slot,
  container,
  scope: "workspace",
  renderer: "native",
  title,
  actionIds: [],
  hasBackend: false,
});

async function waitForRequest(workspace, connection = 1) {
  await page.waitForFunction(([key, generation]) =>
    window.directoryFixture?.hasPending(key, generation), [workspace, connection]);
}

async function respond(workspace, contributions, partial = false, connection = 1) {
  await page.evaluate(([key, generation, items, isPartial]) => {
    window.directoryFixture.resolve(key, generation, {
      status: "contributions",
      contributions: items,
      ...(isPartial ? { partial: true } : {}),
    });
  }, [workspace, connection, contributions, partial]);
}

async function waitForState(status, titles) {
  await page.waitForFunction(([expectedStatus, expectedTitles]) =>
    document.querySelector('[data-testid="state"]')?.textContent === expectedStatus &&
    document.querySelector('[data-testid="contributions"]')?.textContent === expectedTitles,
  [status, titles]);
}

try {
  const panel = contribution("Project A panel", "workspace.sidePane.tab", "panel");
  const action = contribution("Project A menu", "workspace.menu", "action");
  await waitForRequest("project-a");
  await respond("project-a", [panel, action], true);
  await waitForState("failed", "Project A panel, Project A menu");

  await page.getByRole("button", { name: "Refresh" }).click();
  await waitForRequest("project-a");
  await respond("project-a", [panel, action]);
  await waitForState("ready", "Project A panel, Project A menu");

  await page.getByRole("button", { name: "Refresh" }).click();
  await waitForRequest("project-a");
  await page.getByRole("button", { name: "Switch project" }).click();
  await waitForRequest("project-b");
  await waitForState("loading", "");
  await respond("project-b", [contribution("Project B panel", "workspace.sidePane.tab", "panel")]);
  await waitForState("ready", "Project B panel");
  await respond("project-a", [panel, action]);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.getByTestId("contributions").textContent(), "Project B panel");

  await page.getByRole("button", { name: "Refresh" }).click();
  await waitForRequest("project-b");
  await page.getByRole("button", { name: "Reconnect" }).click();
  await waitForRequest("project-b", 2);
  await waitForState("loading", "");
  const reconnected = contribution("Reconnected panel", "workspace.sidePane.tab", "panel");
  await respond("project-b", [reconnected], false, 2);
  await waitForState("ready", "Reconnected panel");
  await respond("project-b", [contribution("Old connection panel", "workspace.sidePane.tab", "panel")]);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.getByTestId("contributions").textContent(), "Reconnected panel");
  await page.getByRole("button", { name: "Run menu action" }).click();
  await page.getByRole("button", { name: "Reopen directory" }).click();
  await waitForRequest("project-b", 2);
  await respond("project-b", [reconnected], false, 2);
  await waitForState("ready", "Reconnected panel");
  await page.getByRole("button", { name: "Run menu action" }).click();
  const calls = await page.evaluate(() => window.directoryFixture.calls);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0], calls[1]);
  console.log("PASS native plugin directory browser: partial recovery, workspace switch, reconnect and distinct commands after remount");
} finally {
  await fixture.dispose();
}
