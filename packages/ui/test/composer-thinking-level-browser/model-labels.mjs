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

async function assertCollapsedLevel(trigger, model, level) {
  const text = await trigger.innerText();
  assert.equal(
    text.replace(/\s+/gu, " "),
    model + " · " + level,
    "collapsed button shows model and level",
  );
  const badge = trigger.locator('[data-slot="model-trigger-level"]');
  assert.equal(await badge.count(), 1, "level badge rendered for " + model);
  const layout = await badge.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rects = Array.from(range.getClientRects(), (rect) => ({ top: rect.top, h: rect.height }));
    const centers = rects.map((rect) => rect.top + rect.h / 2);
    return {
      spread: Math.max(...centers) - Math.min(...centers),
      height: element.getBoundingClientRect().height,
      hidden: getComputedStyle(element).display === "none",
    };
  });
  assert.ok(
    layout.spread < 4 && layout.height <= 26,
    "level badge stays on one line " + model + " " + JSON.stringify(layout),
  );
  assert.equal(layout.hidden, false, "level badge visible in wide layout");
}

async function assertNoCollapsedLevel(trigger, model) {
  assert.equal(await trigger.locator('[data-slot="model-trigger-level"]').count(), 0);
  assert.equal((await trigger.innerText()).replace(/\s+/gu, " "), model);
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
  await assertCollapsedLevel(trigger, "model-a", "high");
  assert.equal(await trigger.getAttribute("aria-label"), "Fixture/model-a · high");
  await page.setViewportSize({ width: 375, height: 667 });
  const exampleModel = "codex-aeon/gpt-6.2-astra";
  await patch({ providerId: "magpie", model: exampleModel });
  await assertCollapsedLevel(trigger, exampleModel, "high");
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
    await assertCollapsedLevel(trigger, sharedModel, "high");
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
  if (process.env.PICODE_EFFORT_ARTIFACT_DIR) {
    for (const theme of ["theme-zai-light", "theme-zai-dark"]) {
      await page.evaluate((name) => {
        document.documentElement.className = name;
      }, theme);
      await trigger.screenshot({
        path: `${process.env.PICODE_EFFORT_ARTIFACT_DIR}/trigger-${theme}.png`,
        animations: "disabled",
      });
    }
    await page.evaluate(() => {
      document.documentElement.className = "theme-zai-light";
    });
  }
  await patch({ thought: "" });
  await assertNoCollapsedLevel(trigger, sharedModel);
  assert.equal(await trigger.getAttribute("aria-label"), "Z.ai Coding Plan/" + sharedModel);
  await patch({ thought: "retired" });
  await assertNoCollapsedLevel(trigger, sharedModel);
  await patch({ model: "retired" });
  assert.equal(await trigger.innerText(), "选择模型");
  assert.equal(await trigger.getAttribute("aria-label"), "选择模型");
  assert.deepEqual(await calls(), []);
  assert.deepEqual(await page.evaluate(() => window.sliderFixture.modelRequests), []);
  await patch({ providerId: "fixture", model: "model-a" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  console.log("PASS: model trigger keeps its level, full identity on hover and in the panel");
}
