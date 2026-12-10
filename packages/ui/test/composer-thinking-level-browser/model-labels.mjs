import assert from "node:assert/strict";

export const sharedModel = "lab/shared-model-with-a-long-name-for-mobile";

async function assertSingleLineFooter(modelName, fullName, clipped) {
  assert.equal(await modelName.innerText(), fullName);
  assert.equal(await modelName.getAttribute("title"), fullName);
  assert.equal(await modelName.getAttribute("aria-label"), "更换模型：" + fullName);
  const layout = await modelName.locator("span").evaluate((label) => {
    const range = document.createRange();
    range.selectNodeContents(label);
    return {
      lines: new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size,
      clipped: label.scrollWidth > label.clientWidth,
      overflow: getComputedStyle(label).textOverflow,
    };
  });
  assert.equal(layout.lines, 1, fullName + " must stay on one line");
  assert.equal(layout.clipped, clipped, fullName);
  if (clipped) assert.equal(layout.overflow, "ellipsis");
}

export async function verifyOverflowOnTouch({ page, modelName, tap, trigger }) {
  const fullName = "Fixture/" + sharedModel;
  await assertSingleLineFooter(modelName, fullName, true);
  await tap(modelName);
  const menu = page.getByRole("menu");
  await menu.getByText(fullName + " · low", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await tap(trigger);
}

export async function verifyComposerModelLabels({ page, trigger, panel, modelName, patch, calls }) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await trigger.innerText(), "model-a", "collapsed button shows only the model");
  await page.setViewportSize({ width: 375, height: 667 });
  const exampleModel = "codex-aeon/gpt-6.2-astra";
  await patch({ providerId: "magpie", model: exampleModel });
  await trigger.click();
  await assertSingleLineFooter(modelName, "magpie/" + exampleModel, false);
  const bounds = await panel.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 375);
  if (process.env.PICODE_EFFORT_ARTIFACT_DIR) {
    await panel.screenshot({
      path: process.env.PICODE_EFFORT_ARTIFACT_DIR + "/model-footer-375.png",
      animations: "disabled",
    });
  }
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1000, height: 700 });
  await patch({ model: sharedModel });
  for (const [providerId, providerName] of [
    ["fixture", "Fixture"],
    ["account:zai-individual-coding-plan", "Z.ai Coding Plan"],
  ]) {
    await patch({ providerId });
    const fullName = providerName + "/" + sharedModel;
    assert.equal(await trigger.innerText(), sharedModel);
    assert.equal(await trigger.getAttribute("aria-label"), fullName + " · high");
    await trigger.hover();
    const tooltip = page.getByRole("tooltip");
    await tooltip.waitFor();
    assert.ok((await tooltip.textContent()).includes(fullName + " · high"));
    await trigger.click();
    await panel.waitFor();
    assert.equal(await modelName.innerText(), fullName);
    assert.equal(await modelName.getAttribute("aria-label"), "更换模型：" + fullName);
    await tooltip.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await page.mouse.move(0, 0);
  }
  await patch({ model: "retired" });
  assert.equal(await trigger.innerText(), "选择模型");
  assert.equal(await trigger.getAttribute("aria-label"), "选择模型");
  assert.deepEqual(await calls(), []);
  assert.deepEqual(await page.evaluate(() => window.sliderFixture.modelRequests), []);
  await patch({ providerId: "fixture", model: "model-a" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  console.log("PASS: model-only trigger, full identity on hover and in the panel across providers");
}
