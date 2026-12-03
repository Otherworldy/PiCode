import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { launchNativePluginPanelFixture } from "./native-plugin-panel-browser/harness.mjs";

const modelA = "custom:fixture:lab%2Fa";
const modelB = "custom:fixture:lab%2Fb";

const fixture = await launchNativePluginPanelFixture({
  entryPoint: fileURLToPath(new URL("./native-plugin-model-menu-fixture.tsx", import.meta.url)),
});
const { page } = fixture;

try {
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
  await toggleSession.click();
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
  await toggleSession.click();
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
  await page.getByRole("button", { name: "Switch workspace" }).click();
  await trigger.click();
  assert.equal(await launcher.count(), 0);
  assert.equal(await menu.getByRole("separator").count(), 0);
  await selectA.click();
  await waitForModel(modelA);
  console.log(
    "PASS composer model menu actions, routing, workspace isolation and built-in selection",
  );
} finally {
  await fixture.dispose();
}
