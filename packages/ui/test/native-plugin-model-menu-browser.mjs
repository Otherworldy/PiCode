import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { launchNativePluginPanelFixture } from "./native-plugin-panel-browser/harness.mjs";

const modelA = "custom:fixture:lab%2Fa";
const modelB = "custom:fixture:lab%2Fb";

const fixture = await launchNativePluginPanelFixture({
  withStyles: true,
  entryPoint: fileURLToPath(new URL("./native-plugin-model-menu-fixture.tsx", import.meta.url)),
});
const { page } = fixture;
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));

try {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const trigger = page.getByTestId("chat-model-select-trigger");
  const workspaceAction = page.getByRole("menuitem", { name: "Run workspace action" });
  const sessionAction = page.getByRole("menuitem", { name: "Run session action" });
  const launcher = page.getByRole("menuitem", { name: "Open model tools" });
  const menu = page.getByRole("menu");
  await trigger.click();
  await workspaceAction.waitFor();
  assert.equal(await sessionAction.count(), 0);
  await page.getByRole("menuitemradio", { name: "Built-in Model A" }).waitFor();
  await workspaceAction.press("Enter");
  await menu.waitFor({ state: "hidden" });

  const toggleSession = page.getByRole("button", { name: "Toggle session" });
  await toggleSession.press("Enter");
  await page.setViewportSize({ width: 375, height: 667 });
  await trigger.click();
  await sessionAction.click();
  await menu.waitFor({ state: "hidden" });
  await trigger.click();
  await workspaceAction.click();
  await menu.waitFor({ state: "hidden" });
  await trigger.click();
  await launcher.click();
  await menu.waitFor({ state: "hidden" });
  assert.ok((await trigger.getAttribute("data-model-current-value"))?.endsWith(modelA));

  const { calls, opens } = await page.evaluate(() => window.modelMenuFixture);
  assert.deepEqual(
    calls.map(({ method, sessionId }) => [method, sessionId]),
    [
      ["run-workspace", undefined],
      ["run-session", "composer-session"],
      ["run-workspace", undefined],
    ],
  );
  assert.deepEqual(calls[1].frozenContext, {
    slot: "session.composer.modelMenu",
    surfaceId: "session",
    modelMenu: {
      selected: null,
      models: [
        { providerId: "fixture", modelId: "lab/a", label: "Built-in Model A" },
        { providerId: "fixture", modelId: "lab/b", label: "Built-in Model B" },
      ],
    },
  });
  assert.equal(opens.length, 1);
  assert.equal(opens[0].surfaceId, "model-tools");
  assert.equal(opens[0].slot, "app.dialog");
  assert.equal(opens[0].sessionId, undefined);

  const selectA = page.getByRole("menuitemradio", { name: "Built-in Model A" });
  const selectB = page.getByRole("menuitemradio", { name: "Built-in Model B" });
  const selectFromPlugin = async (name) => {
    await trigger.press("Enter");
    await page.getByRole("menuitem", { name, exact: true }).press("Enter");
    await menu.waitFor({ state: "hidden" });
  };
  const waitForModel = (id) =>
    page.waitForFunction(
      (modelId) =>
        document
          .querySelector('[data-testid="chat-model-select-trigger"]')
          ?.getAttribute("data-model-current-value")
          ?.endsWith(modelId),
      id,
    );
  const finishSelection = () =>
    page.evaluate(async () => {
      window.modelMenuFixture.finishSelection();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });

  await selectFromPlugin("Select Model B");
  await waitForModel(modelB);
  await trigger.click();
  assert.equal(await selectB.getAttribute("aria-checked"), "true");
  await selectA.click();
  await waitForModel(modelA);
  await selectFromPlugin("Request unavailable model");
  assert.ok((await trigger.getAttribute("data-model-current-value"))?.endsWith(modelA));

  await selectFromPlugin("Select Model B later");
  await trigger.click();
  await selectA.click();
  await finishSelection();
  assert.ok((await trigger.getAttribute("data-model-current-value"))?.endsWith(modelA));

  await selectFromPlugin("Select Model B later");
  await toggleSession.press("Enter");
  await finishSelection();
  assert.ok((await trigger.getAttribute("data-model-current-value"))?.endsWith(modelA));

  await selectFromPlugin("Select Model B later");
  await selectFromPlugin("Open model tools");
  await finishSelection();
  assert.ok((await trigger.getAttribute("data-model-current-value"))?.endsWith(modelA));

  await selectFromPlugin("Select Model B later");
  await page.getByRole("button", { name: "Refresh plugin directory" }).press("Enter");
  const directory = page.getByTestId("model-menu-directory");
  await directory.filter({ hasText: /^loading$/ }).waitFor();
  await finishSelection();
  assert.ok((await trigger.getAttribute("data-model-current-value"))?.endsWith(modelA));
  await selectFromPlugin("Select Model B later");
  await page.evaluate(() => window.modelMenuFixture.finishRefresh());
  await directory.filter({ hasText: /^ready$/ }).waitFor();
  await finishSelection();
  assert.ok((await trigger.getAttribute("data-model-current-value"))?.endsWith(modelA));

  await selectFromPlugin("Select Model B later");
  await finishSelection();
  await waitForModel(modelB);
  await page.getByRole("button", { name: "Switch workspace" }).press("Enter");
  await trigger.click();
  assert.equal(await launcher.count(), 0);
  assert.equal(await menu.getByRole("separator").count(), 0);
  await selectA.click();
  await waitForModel(modelA);
  console.log(
    "PASS composer model menu actions, routing, workspace isolation and built-in selection",
  );

  await page.goto(fixture.fixtureUrl + "?popup");
  const panel = page.getByRole("dialog");
  const modelRow = panel.locator('[data-slot="effort-model"]');
  const configure = panel.getByRole("button", { name: "Configure workflow" });
  const sessionTools = panel.getByRole("button", { name: "Session tools" });
  await trigger.click();
  await configure.waitFor();
  assert.equal(await sessionTools.count(), 0);
  assert.equal(await panel.getByText("Open model tools").count(), 0);
  const row = await modelRow.boundingBox();
  const button = await configure.boundingBox();
  assert.ok(button.y >= row.y + row.height - 1 && button.x >= 0 && button.x + button.width <= 375);
  await panel.getByRole("button", { name: "Workspace tools" }).press("Enter");
  await panel.waitFor({ state: "hidden" });
  await toggleSession.press("Enter");
  await trigger.click();
  await sessionTools.click();
  await panel.waitFor({ state: "hidden" });
  const actions = await page.evaluate(() => window.modelMenuFixture.calls);
  assert.deepEqual(
    actions.map((item) => [item.method, item.sessionId]),
    [
      ["run-popup-workspace", undefined],
      ["run-popup-session", "composer-session"],
    ],
  );
  assert.equal(actions[0].frozenContext.slot, "session.composer.modelPopup");
  assert.equal(actions[0].frozenContext.modelMenu.models.length, 2);
  await trigger.click();
  await configure.click();
  await panel.waitFor({ state: "hidden" });
  assert.equal(await page.getByTestId("submitted-config").innerText(), "");
  const confirm = () => page.evaluate(() => window.modelMenuFixture.confirm());
  assert.equal(await confirm(), true);
  await waitForModel("custom:virtual:workflow");
  assert.equal(await page.getByTestId("submitted-config").innerText(), '{"version":1}');
  await trigger.click();
  assert.equal(await configure.getAttribute("aria-current"), "true");
  await modelRow.click();
  await menu.waitFor();
  assert.equal(await menu.getByText("Configure workflow").count(), 0);
  await selectA.click();
  await waitForModel(modelA);
  await trigger.click();
  assert.equal(await configure.getAttribute("aria-current"), "false");
  await configure.click();
  await panel.waitFor({ state: "hidden" });
  await trigger.click();
  await modelRow.click();
  await workspaceAction.click();
  await menu.waitFor({ state: "hidden" });
  assert.equal(await confirm(), false, "a newer menu action invalidates the popup confirmation");
  await page.getByRole("button", { name: "Switch workspace" }).press("Enter");
  await trigger.click();
  await menu.waitFor();
  assert.equal(await panel.count(), 0);
  assert.deepEqual(pageErrors, []);
  console.log("PASS model popup routing, configuration, selection and cross-slot invalidation");
} finally {
  await fixture.dispose();
}
