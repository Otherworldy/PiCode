import assert from "node:assert/strict";

export async function verifyFastMode({ page, trigger, panel, slider, patch, calls }) {
  const toggle = panel.getByRole("switch", { name: "Fast 模式" });
  const badge = trigger.locator('[data-slot="model-trigger-fast"]');
  const requests = () => page.evaluate(() => window.sliderFixture.fastRequests);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await patch({ supportsFastMode: true });
  await trigger.click();
  await slider.waitFor();
  assert.ok(await toggle.isVisible(), "supported model offers Fast mode");
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await toggle.locator("svg").evaluate((el) => getComputedStyle(el).fill), "none");
  assert.match(await toggle.getAttribute("title"), /额外消耗额度/u);
  await toggle.click();
  assert.equal(await toggle.isChecked(), true);
  const filled = await toggle.locator("svg").evaluate((el) => getComputedStyle(el).fill);
  assert.notEqual(filled, "none");
  assert.deepEqual(await calls(), []);
  await slider.press("ArrowLeft");
  assert.equal(await toggle.isChecked(), true);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert.equal(await badge.evaluate((el) => getComputedStyle(el).fill), filled);
  assert.match(await trigger.getAttribute("aria-label"), /Fast/u);
  await patch({ levels: [], thought: "" });
  await trigger.click();
  await toggle.waitFor();
  assert.equal(await slider.count(), 0);
  assert.equal(await panel.locator('[data-slot="effort-value"]').count(), 0);
  await toggle.press("Space");
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await badge.count(), 0);
  await page.keyboard.press("Escape");
  await patch({ levels: ["high"], thought: "high", fastMode: true });
  await trigger.click();
  assert.equal(await toggle.isChecked(), true);
  await patch({ fastModeRejected: true });
  assert.ok(await toggle.isDisabled());
  assert.equal(await toggle.isChecked(), false);
  assert.match(await toggle.getAttribute("title"), /拒绝/u);
  assert.equal(await badge.count(), 0);
  assert.deepEqual(await requests(), [true, false]);
  await patch({ fastModeRejected: false, model: "model-b" });
  await panel.waitFor({ state: "hidden" });
  await trigger.click();
  await slider.waitFor();
  assert.equal(await panel.locator('[data-slot="effort-lightning"]').count(), 0);
  await patch({
    providerId: "magpie",
    model: "model-a",
    levels: ["low", "medium", "high", "xhigh"],
  });
  await panel.waitFor({ state: "hidden" });
  await trigger.click();
  await slider.waitFor();
  assert.equal(await panel.locator('[data-slot="effort-lightning"]').count(), 0);
  assert.equal(await badge.count(), 0);
  await page.keyboard.press("Escape");
  await patch({ providerId: "fixture", supportsFastMode: false, fastMode: false });
  await page.evaluate(() => {
    window.sliderFixture.calls.length = 0;
  });
  console.log("PASS: Fast mode selection, cost, rejection and model capability");
}
