import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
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
const choices = panel.getByRole("button", { name: /查看全部档位/ });
const restore = panel.getByRole("button", { name: "恢复首选思考档位" });
const thumb = panel.locator('[data-slot="effort-thumb"]');
const modelName = panel.locator('[data-slot="effort-model"]');
const tick = (value) => page.getByTestId("chat-thought-level-select-item-" + value);
const patch = (data) => page.evaluate((data) => window.sliderFixture.patch(data), data);
const calls = () => page.evaluate(() => window.sliderFixture.calls.map((call) => call.value));
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

try {
  await page.setViewportSize({ width: 1000, height: 700 });
  await trigger.waitFor();
  const levels = ["low", "medium", "high", "xhigh"];
  await verifyChannelThoughtOrder({ page, trigger, panel, slider, choices, tick, patch, calls });
  await patch({ levels, thought: "high" });
  await page.evaluate(() => {
    window.sliderFixture.calls.length = 0;
  });

  assert.equal(await page.getByTestId("chat-thought-level-select-trigger").count(), 0);
  assert.equal(await trigger.count(), 1);
  await trigger.click();
  await slider.waitFor();
  assert.match(await trigger.innerText(), /model-a[\s\S]*·[\s\S]*high/u);
  assert.match(await trigger.getAttribute("aria-label"), /model-a · high/u);
  assert.equal(await slider.getAttribute("aria-valuetext"), "high");
  assert.equal(await modelName.textContent(), "model-a");
  assert.equal(await choices.innerText(), "high");
  assert.equal(await tick("low").isVisible(), false);
  const rail = panel.locator('[data-slot="effort-track"]');
  const paints = new Map();
  const railPaint = () =>
    rail.evaluate((el) => {
      const fill = el.querySelector('[data-slot="effort-fill"]');
      return {
        track: getComputedStyle(el).backgroundColor,
        fill: fill ? getComputedStyle(fill).backgroundImage : null,
      };
    });
  await panel.evaluate((el) =>
    Promise.all(el.getAnimations().map((animation) => animation.finished)),
  );
  for (const theme of ["theme-zai-light", "theme-zai-dark"]) {
    await page.evaluate((name) => {
      document.documentElement.className = name;
    }, theme);
    const modelBox = await modelName.boundingBox(),
      titleBox = await choices.boundingBox();
    const box = await panel.boundingBox(),
      trackBox = await rail.boundingBox(),
      knob = await thumb.boundingBox();
    assert.ok(Math.abs(titleBox.x + titleBox.width / 2 - box.x - box.width / 2) < 2);
    assert.ok(titleBox.y < modelBox.y && modelBox.y < trackBox.y);
    assert.ok(box.width <= 270 && box.height < 125 && trackBox.height >= 18);
    assert.ok(
      knob.height > trackBox.height && Math.abs(knob.height - knob.width) < 1,
      JSON.stringify({ theme, knob, trackBox }),
    );
    for (const thought of levels) {
      await patch({ thought });
      const paint = await railPaint();
      assert.match(paint.fill, /linear-gradient/);
      paints.set(thought, paint);
      if (process.env.PICODE_EFFORT_ARTIFACT_DIR) {
        await panel.screenshot({
          path: `${process.env.PICODE_EFFORT_ARTIFACT_DIR}/${theme}-${thought}.png`,
          animations: "disabled",
        });
      }
    }
    assert.equal(new Set([...paints.values()].map((paint) => paint.fill)).size, levels.length);
    for (const paint of paints.values()) assert.equal(paint.track, "rgb(255, 255, 255)", theme);
    assert.equal(await rail.locator('[data-slot="effort-stop"]').count(), levels.length);
  }
  await page.emulateMedia({ forcedColors: "active" });
  assert.equal((await railPaint()).fill, "none");
  assert.equal(await slider.getAttribute("aria-valuetext"), "xhigh");
  await page.emulateMedia({ forcedColors: "none" });
  await patch({ thought: "high" });
  await modelName.click();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await panel.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await trigger.click();
  await choices.click();
  assert.deepEqual(await panel.getByRole("group").getByRole("button").allTextContents(), levels);
  assert.equal(await tick("high").getAttribute("aria-pressed"), "true");
  await choices.click();
  assert.deepEqual(await calls(), []);
  await restore.click();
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
  await page.evaluate(() => {
    window.sliderFixture.calls.length = 0;
  });
  await page.keyboard.press("Escape");
  await patch({ levels: [] });
  await trigger.click();
  await menu.waitFor();
  assert.equal(await slider.count(), 0);
  await page.keyboard.press("Escape");
  await patch({ levels: ["high"], thought: "high" });
  assert.match(await trigger.getAttribute("aria-label"), /model-a · high/u);
  await trigger.click();
  await menu.waitFor();
  assert.equal(await slider.count(), 0);
  await page.keyboard.press("Escape");
  await patch({ thought: "retired" });
  await trigger.click();
  assert.equal(await slider.count(), 0);
  assert.deepEqual(await calls(), []);
  await tick("high").click();
  assert.deepEqual(await calls(), ["high"]);
  await patch({ levels: ["Deliberate", "Quick"], thought: "" });
  await trigger.click();
  await slider.waitFor();
  assert.equal(await thumb.count(), 0);
  const emptyPaint = await railPaint();
  assert.equal(emptyPaint.fill, null);
  assert.equal(emptyPaint.track, "rgb(255, 255, 255)");
  await choices.click();
  assert.deepEqual(await panel.getByRole("group").getByRole("button").allTextContents(), [
    "Deliberate",
    "Quick",
  ]);
  assert.equal(await slider.getAttribute("aria-valuetext"), "选择思考档位");
  assert.equal(await panel.locator('[aria-pressed="true"]').count(), 0);
  await tick("Deliberate").click();
  assert.deepEqual(await calls(), ["high", "Deliberate"]);
  await trigger.click();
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
    await page.evaluate(() => {
      window.sliderFixture.calls.length = 0;
    });
    await trigger.click();
    await slider.waitFor();
  };
  const point = async (value) => {
    const stop = await rail
      .locator('[data-slot="effort-stop"]')
      .nth(levels.indexOf(value))
      .boundingBox();
    assert.ok(stop);
    return { x: stop.x + stop.width / 2, y: stop.y + stop.height / 2 };
  };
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
  assert.equal(await choices.innerText(), "xhigh");
  const endTrack = await rail.boundingBox(),
    endThumb = await thumb.boundingBox();
  assert.ok(Math.abs(endThumb.x + endThumb.width - endTrack.x - endTrack.width) <= 1);
  assert.match(await trigger.getAttribute("aria-label"), /model-a · low/u);
  assert.deepEqual(await calls(), []);
  await page.mouse.up();
  assert.deepEqual(await calls(), ["xhigh"]);
  assert.deepEqual(await page.evaluate(() => window.sliderFixture.modelRequests), []);
  await trigger.click();
  assert.deepEqual(await railPaint(), paints.get("xhigh"));
  await choices.click();
  await tick("xhigh").click();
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
  assert.equal(await modelName.innerText(), "model-b");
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
  await patch({ thought: "low" });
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
  const bounds = await panel.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 375);
  await touch("touchStart", await point("medium"));
  await touch("touchEnd");
  await panel.waitFor({ state: "hidden" });
  assert.equal(await editor.evaluate((el) => el === document.activeElement), false);
  await tap(trigger);
  await slider.waitFor();
  await touch("touchStart", await point("medium"));
  await touch("touchMove", await point("xhigh"));
  assert.deepEqual(await railPaint(), paints.get("xhigh"));
  assert.equal(await slider.getAttribute("aria-valuetext"), "xhigh");
  assert.equal((await calls()).at(-1), "medium");
  await touch("touchEnd");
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
