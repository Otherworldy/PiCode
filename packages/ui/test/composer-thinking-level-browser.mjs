import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { verifyFastMode } from "./composer-thinking-level-browser/fast-mode.mjs";
import { verifyEffortAppearance } from "./composer-thinking-level-browser/appearance.mjs";
import {
  sharedModel,
  verifyComposerModelLabels,
  verifyOverflowOnTouch,
} from "./composer-thinking-level-browser/model-labels.mjs";
import { verifyChannelThoughtOrder } from "./composer-thinking-level-browser/ordering.mjs";
import { launchNativePluginPanelFixture } from "./native-plugin-panel-browser/harness.mjs";

const entryPoint = fileURLToPath(
  new URL("./composer-thinking-level-browser/fixture.tsx", import.meta.url),
);
const ports = [
  "hooks/usePiCodeConfig",
  "hooks/useProviderSettingsView",
  "hooks/useSettingService",
  "hooks/useUsageEntitlement",
  "settings/model-provider-section/useCodingPlanEntitlements",
  "settings/model-provider-section/useEnterpriseCodingPlanProducts",
  "settings/CodingPlanUpgradeDialogProvider",
];
const fixture = await launchNativePluginPanelFixture({
  entryPoint,
  withStyles: true,
  aliases: Object.fromEntries(ports.map((path) => ["@/" + path + ".js", entryPoint])),
});
const { page } = fixture;
const trigger = page.getByTestId("chat-model-select-trigger");
const panel = page.getByRole("dialog");
const slider = panel.getByRole("slider");
const readout = panel.locator('[data-slot="effort-value"]');
const ordinal = panel.getByText(/^(?:\d+|—)\s*\/\s*\d+$/u);
const restore = panel.getByRole("button", { name: "恢复首选思考档位" });
const thumb = panel.locator('[data-slot="effort-thumb"]');
const modelName = panel.locator('[data-slot="effort-model"]');
const stops = slider.locator('[data-slot="effort-stop"]');
const stopCenter = async (index) => {
  const box = await stops.nth(index).boundingBox();
  assert.ok(box);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const clickStop = async (index) => {
  await slider.click({ trial: true });
  const { x, y } = await stopCenter(index);
  await page.mouse.click(x, y);
};
const patch = (data) => page.evaluate((data) => window.sliderFixture.patch(data), data);
const calls = () => page.evaluate(() => window.sliderFixture.calls.map((call) => call.value));
const clearCalls = () =>
  page.evaluate(() => {
    window.sliderFixture.calls.length = 0;
  });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

try {
  await page.setViewportSize({ width: 1000, height: 700 });
  await trigger.waitFor();
  await verifyFastMode({ page, trigger, panel, slider, patch, calls });
  await verifyComposerModelLabels({ page, trigger, panel, modelName, patch, calls });
  const levels = ["low", "medium", "high", "xhigh"];
  await verifyChannelThoughtOrder({
    page,
    trigger,
    panel,
    slider,
    readout,
    clickStop,
    patch,
    calls,
  });
  await patch({ levels, thought: "high" });
  await clearCalls();

  assert.equal(await page.getByTestId("chat-thought-level-select-trigger").count(), 0);
  assert.equal(await trigger.count(), 1);
  await trigger.click();
  await slider.waitFor();
  assert.equal((await trigger.innerText()).replace(/\s+/gu, " "), "model-a · high");
  assert.equal(await trigger.getAttribute("aria-label"), "Fixture/model-a · high");
  assert.equal(await slider.getAttribute("aria-valuetext"), "high");
  assert.equal(await modelName.innerText(), "Fixture/model-a");
  assert.equal(await readout.innerText(), "high");
  assert.equal(await ordinal.count(), 0);
  const rail = panel.locator('[data-slot="effort-track"]');
  const railPaint = () =>
    rail.evaluate((el) => {
      const fill = el.querySelector('[data-slot="effort-fill"]');
      const paint = fill && getComputedStyle(fill);
      return {
        track: getComputedStyle(el).backgroundColor,
        fill: paint?.backgroundImage ?? null,
        fillColor: paint?.backgroundColor ?? null,
      };
    });
  const paints = await verifyEffortAppearance({
    page,
    panel,
    slider,
    readout,
    modelName,
    thumb,
    rail,
    levels,
    patch,
    railPaint,
  });
  await patch({ thought: "high" });
  await modelName.click();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await panel.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await trigger.click();
  await readout.click();
  assert.equal(await panel.getByRole("slider").count(), 1);
  assert.equal(
    await panel
      .locator("button[aria-expanded], select, [role=listbox], [role=option], [role=group]")
      .count(),
    0,
  );
  assert.equal(
    await panel.getByRole("button").count(),
    2,
    "only restore and switch model are actions",
  );
  assert.deepEqual(await calls(), []);
  await restore.click();
  assert.equal(await readout.innerText(), "medium");
  await page.mouse.click(2, 2);
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await calls(), ["medium"]);
  for (const preferred of [
    { providerId: "other", modelId: "model-a", options: { reasoningLevel: "high" } },
    { providerId: "fixture", modelId: "model-b", options: { reasoningLevel: "high" } },
    {
      providerId: "fixture",
      modelId: "model-a",
      options: { reasoningLevel: "high", pluginConfiguration: "other" },
    },
    { providerId: "fixture", modelId: "model-a", options: { reasoningLevel: "retired" } },
    { providerId: "fixture", modelId: "model-a", options: { reasoningLevel: "medium" } },
  ]) {
    await patch({ preferred });
    await trigger.click();
    assert.equal(await restore.isDisabled(), true);
    await page.keyboard.press("Escape");
  }
  assert.deepEqual(await calls(), ["medium"]);
  await clearCalls();
  await patch({ levels: [] });
  assert.equal(await trigger.locator('[data-slot="model-trigger-level"]').count(), 0);
  await trigger.click();
  await menu.getByText("Fixture/model-a", { exact: true }).waitFor();
  assert.equal(await slider.count(), 0);
  await page.keyboard.press("Escape");
  await patch({ levels: ["high"], thought: "high" });
  assert.equal((await trigger.innerText()).replace(/\s+/gu, " "), "model-a · high");
  await trigger.click();
  await menu.getByText("Fixture/model-a · high", { exact: true }).waitFor();
  assert.equal(await slider.count(), 0);
  await page.keyboard.press("Escape");
  await patch({ thought: "retired" });
  await trigger.click();
  assert.equal(await slider.count(), 0);
  assert.deepEqual(await calls(), []);
  await panel.getByRole("button", { name: "使用 high", exact: true }).click();
  assert.equal(await readout.innerText(), "high");
  await trigger.click();
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await calls(), ["high"]);
  await patch({ levels: ["Deliberate", "Quick"], thought: "" });
  await trigger.click();
  await slider.waitFor();
  assert.equal(await thumb.count(), 0);
  assert.equal(await ordinal.count(), 0);
  assert.equal(await slider.getAttribute("aria-valuenow"), "0");
  const emptyPaint = await railPaint();
  assert.equal(emptyPaint.fill, null);
  assert.equal(emptyPaint.track, "rgb(255, 255, 255)");
  assert.equal(await readout.innerText(), "选择思考档位");
  assert.equal(await slider.getAttribute("aria-valuetext"), "选择思考档位");
  await clickStop(0);
  assert.deepEqual(await calls(), ["high", "Deliberate"]);
  assert.deepEqual(await railPaint(), paints.get("low"));
  await patch({ thought: "Quick" });
  assert.deepEqual(await railPaint(), paints.get("xhigh"));
  console.log("PASS: distinct level colors in both themes, forced colors, custom order and unset");
  // A draft change is observable at the existing toolbar boundary; moving the pointer isn't a change.
  const reset = async () => {
    await page.keyboard.press("Escape");
    await patch({
      levels,
      thought: "low",
      model: "model-a",
      workspace: "workspace-a",
      session: "session-a",
      disabled: false,
    });
    await clearCalls();
    await trigger.click();
    await slider.waitFor();
  };
  const point = (value) => stopCenter(levels.indexOf(value));
  const drag = async (from = "low", to = "xhigh") => {
    const start = await point(from),
      end = await point(to);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
  };
  await reset();
  await drag("low", "medium");
  assert.deepEqual(await railPaint(), paints.get("medium"));
  const mid = await point("medium");
  const geometry = async () => ({
    thumb: await thumb.boundingBox(),
    fill: await rail.locator('[data-slot="effort-fill"]').boundingBox(),
  });
  const atMedium = await geometry();
  const high = await point("high");
  const boundary = (mid.x + high.x) / 2;
  await page.mouse.move(boundary - 2, mid.y);
  assert.deepEqual(await geometry(), atMedium, "thumb and fill must stay on one stop");
  assert.deepEqual(await railPaint(), paints.get("medium"));
  await page.mouse.move(boundary + 2, mid.y);
  const atHigh = await geometry();
  assert.ok(Math.abs(atHigh.thumb.x + atHigh.thumb.width / 2 - high.x) < 1);
  assert.ok(atHigh.fill.width > atMedium.fill.width);
  assert.deepEqual(await railPaint(), paints.get("high"));
  const end = await point("xhigh");
  await page.mouse.move(end.x, end.y);
  assert.deepEqual(await railPaint(), paints.get("xhigh"));
  assert.equal(await slider.getAttribute("aria-valuetext"), "xhigh");
  assert.equal(await readout.innerText(), "xhigh");
  assert.equal(await ordinal.count(), 0);
  const endTrack = await rail.boundingBox(),
    endThumb = await thumb.boundingBox();
  assert.ok(Math.abs(endThumb.x + endThumb.width - endTrack.x - endTrack.width) <= 1);
  assert.match(await trigger.getAttribute("aria-label"), /model-a · low/u);
  assert.deepEqual(await calls(), []);
  await page.mouse.up();
  assert.deepEqual(await calls(), ["xhigh"]);
  assert.deepEqual(await page.evaluate(() => window.sliderFixture.modelRequests), []);
  assert.deepEqual(await railPaint(), paints.get("xhigh"));
  await clickStop(3);
  assert.deepEqual(await calls(), ["xhigh"]);
  await reset();
  await drag();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await calls(), []);
  await reset();
  await drag();
  // pointercancel is delivered by the OS (e.g. interrupted touch), not a release.
  await slider.dispatchEvent("pointercancel", {
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  });
  await page.mouse.up();
  assert.deepEqual(await calls(), []);
  assert.deepEqual(await railPaint(), paints.get("low"));
  assert.equal(await readout.innerText(), "low");
  console.log(
    "PASS: color follows preview, stays stable within a stop, reverts on cancel, release once",
  );

  for (const update of [
    { model: "model-b" },
    { workspace: "workspace-b" },
    { session: "session-b" },
    { levels: [...levels].reverse() },
    { disabled: true },
  ]) {
    await reset();
    await drag();
    await patch(update);
    if (update.disabled) {
      assert.equal(await trigger.isDisabled(), true);
      await patch({ disabled: false });
    }
    await page.mouse.up();
    assert.deepEqual(await calls(), [], JSON.stringify(update));
  }
  await reset();
  await drag();
  await page.keyboard.press("Control+m");
  await page.getByRole("menu").waitFor();
  const provider = page.locator(
    '[data-model-provider-key="registry-provider:fixture"][role="menuitem"]',
  );
  if (await provider.count()) await provider.press("ArrowRight");
  await page.getByRole("menuitemradio", { name: "model-b" }).press("Enter");
  await page.waitForFunction(
    () => document.querySelector('[data-testid="chat-model-select-trigger"]')?.disabled,
  );
  await page.keyboard.press("Control+t");
  await page.mouse.up();
  assert.deepEqual(await calls(), []);
  await page.evaluate(() => window.sliderFixture.finishRecovery());
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="chat-model-select-trigger"]')?.disabled,
  );
  assert.deepEqual(await page.evaluate(() => window.sliderFixture.modelRequests), ["model-b"]);
  await trigger.click();
  assert.equal(await modelName.innerText(), "Fixture/model-b");
  assert.equal(await rail.locator('[data-slot="effort-stop"]').count(), 2);
  assert.deepEqual(await calls(), []);
  console.log("PASS: explicit model switch, new stops and no stale effort writes during recovery");

  await reset();
  await page.keyboard.press("Escape");
  await trigger.press("Enter");
  assert.equal(await slider.evaluate((el) => el === document.activeElement), true);
  assert.equal(await rail.evaluate((el) => getComputedStyle(el).outlineStyle), "solid");
  const startTrack = await rail.boundingBox(),
    startThumb = await thumb.boundingBox();
  assert.ok(Math.abs(startThumb.x - startTrack.x) <= 1);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await calls(), ["medium", "high"]);
  assert.deepEqual(await railPaint(), paints.get("high"));
  assert.equal(await slider.getAttribute("aria-valuetext"), "high");
  await page.keyboard.press("Escape");
  const editor = page.getByRole("textbox", { name: "Draft" });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("data-testid") === "v4-composer-input",
  );
  await editor.press("Control+t");
  await editor.press("Control+t");
  assert.deepEqual(await calls(), ["medium", "high", "xhigh", "low"]);
  await trigger.click();
  await page.keyboard.press("Control+m");
  await menu.waitFor();
  await panel.waitFor({ state: "hidden" });
  assert.equal(
    await page.locator('[data-slot="tooltip-content"]:not([data-state="closed"])').count(),
    0,
  );
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("data-testid") === "v4-composer-input",
  );
  console.log("PASS: arrows, focus restoration, original cycle shortcut, exclusive model menu");

  await page.setViewportSize({ width: 375, height: 667 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  // 以触屏设备重新进入夹具，不继承桌面菜单的焦点、指针位置或提交记录。
  await page.reload();
  await trigger.waitFor();
  await page.evaluate(() => {
    document.documentElement.className = "theme-zai-dark";
  });
  await patch({ model: sharedModel, thought: "low" });
  assert.equal(
    await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches),
    true,
  );
  const touch = (type, target) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: target ? [{ x: target.x, y: target.y }] : [],
    });
  async function tap(locator) {
    await locator.click({ trial: true });
    const box = await locator.boundingBox();
    assert.ok(box);
    await touch("touchStart", { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await touch("touchEnd");
  }
  await tap(trigger);
  await slider.waitFor();
  await verifyOverflowOnTouch({ page, modelName, tap, trigger });
  await slider.waitFor();
  const bounds = await panel.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 375);
  await touch("touchStart", await point("medium"));
  await touch("touchEnd");
  assert.equal(await readout.innerText(), "medium");
  assert.equal(await editor.evaluate((el) => el === document.activeElement), false);
  await touch("touchStart", await point("medium"));
  await touch("touchMove", await point("xhigh"));
  assert.deepEqual(await railPaint(), paints.get("xhigh"));
  assert.equal(await slider.getAttribute("aria-valuetext"), "xhigh");
  assert.equal((await calls()).at(-1), "medium");
  await touch("touchEnd");
  assert.equal(await readout.innerText(), "xhigh");
  await tap(trigger);
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await calls(), ["medium", "xhigh"]);
  assert.equal(await editor.evaluate((el) => el === document.activeElement), false);
  await cdp.detach();
  console.log("PASS: narrow layout and touch tap/drag without reopening the keyboard");

  assert.deepEqual(errors, []);
} catch (error) {
  if (errors.length) console.error(errors);
  throw error;
} finally {
  await fixture.dispose();
}
