import assert from "node:assert/strict";

export async function verifyChannelThoughtOrder({
  page,
  trigger,
  panel,
  slider,
  choices,
  tick,
  patch,
  calls,
}) {
  await patch({ levels: ["max", "low", "xhigh", "high"], thought: "high" });
  await trigger.click();
  await choices.click();
  const list = panel.getByRole("group").getByRole("button");
  assert.deepEqual(await list.allTextContents(), ["low", "high", "xhigh", "max"]);
  assert.equal(await slider.getAttribute("aria-valuenow"), "2");
  assert.equal(await tick("high").getAttribute("aria-pressed"), "true");
  assert.deepEqual(await calls(), []);
  await slider.press("ArrowRight");
  assert.equal(await slider.getAttribute("aria-valuetext"), "xhigh");
  await slider.press("ArrowRight");
  assert.equal(await slider.getAttribute("aria-valuetext"), "max");
  await slider.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.getByRole("textbox", { name: "Draft" }).press("Control+t");
  assert.deepEqual(await calls(), ["xhigh", "max", "low"]);

  await patch({
    levels: ["最高", "Turbo", "EXTRA_HIGH", "xhigh", "Quick", "极高", "off", "深思模式"],
    thought: "",
  });
  await trigger.click();
  await choices.click();
  assert.deepEqual(
    await list.evaluateAll((buttons) => buttons.map((button) => button.dataset.testid)),
    ["off", "Turbo", "EXTRA_HIGH", "xhigh", "Quick", "极高", "最高", "深思模式"].map(
      (value) => "chat-thought-level-select-item-" + value,
    ),
  );
  const names = ["off", "Turbo", "EXTRA_HIGH", "xhigh", "Quick", "xhigh", "max", "深思模式"];
  assert.deepEqual(await list.allTextContents(), names);
  await page.evaluate(() => window.sliderFixture.setLocale("en-US"));
  const englishChoices = panel.getByRole("button", { name: /show all effort levels/ });
  await englishChoices.waitFor();
  assert.deepEqual(await list.allTextContents(), names);
  assert.deepEqual(await calls(), ["xhigh", "max", "low"]);
  await tick("EXTRA_HIGH").click();
  await panel.waitFor({ state: "hidden" });
  assert.match(await trigger.getAttribute("aria-label"), /model-a · EXTRA_HIGH/u);
  await trigger.click();
  await englishChoices.click();
  await tick("最高").click();
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await calls(), ["xhigh", "max", "low", "EXTRA_HIGH", "最高"]);
  assert.match(await trigger.getAttribute("aria-label"), /model-a · max/u);
  await page.evaluate(() => window.sliderFixture.setLocale("zh-CN"));
  console.log(
    "PASS: English effort names in both locales, sorted slots and original submitted values",
  );
}
