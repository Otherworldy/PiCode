import assert from "node:assert/strict";

export async function verifyChannelThoughtOrder({
  page,
  trigger,
  panel,
  slider,
  readout,
  clickStop,
  patch,
  calls,
}) {
  await patch({ levels: ["max", "low", "xhigh", "high"], thought: "high" });
  await trigger.click();
  await slider.waitFor();
  assert.doesNotMatch(await panel.innerText(), /(?:\d+|—)\s*\/\s*\d+/u, "no visible ordinal");
  assert.equal(await slider.getAttribute("aria-valuenow"), "2");
  assert.equal(await slider.getAttribute("aria-valuemax"), "4");
  assert.equal(await readout.innerText(), "high");
  assert.deepEqual(await calls(), []);
  await slider.press("ArrowRight");
  assert.equal(await slider.getAttribute("aria-valuetext"), "xhigh");
  await slider.press("ArrowRight");
  assert.equal(await slider.getAttribute("aria-valuetext"), "max");
  await slider.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.getByRole("textbox", { name: "Draft" }).press("Control+t");
  const cycled = ["xhigh", "max", "low"];
  assert.deepEqual(await calls(), cycled);

  await patch({
    levels: ["最高", "Turbo", "EXTRA_HIGH", "xhigh", "Quick", "极高", "off", "深思模式"],
    thought: "",
  });
  await trigger.click();
  assert.equal(await readout.innerText(), "选择思考档位");
  await page.evaluate(() => window.sliderFixture.setLocale("en-US"));
  await panel.getByRole("slider", { name: "Reasoning effort", exact: true }).waitFor();
  assert.equal(await readout.innerText(), "Select reasoning level");
  assert.deepEqual(await calls(), cycled);
  const raw = ["off", "Turbo", "EXTRA_HIGH", "xhigh", "Quick", "极高", "最高", "深思模式"];
  const names = ["off", "Turbo", "EXTRA_HIGH", "xhigh", "Quick", "xhigh", "max", "深思模式"];
  for (const name of names) {
    await slider.press("ArrowRight");
    assert.equal(await slider.getAttribute("aria-valuetext"), name);
    assert.equal(await readout.innerText(), name);
  }
  assert.deepEqual(await calls(), [...cycled, ...raw]);
  await clickStop(raw.indexOf("EXTRA_HIGH"));
  assert.equal(await readout.innerText(), "EXTRA_HIGH");
  assert.match(await trigger.getAttribute("aria-label"), /model-a · EXTRA_HIGH/u);
  await page.evaluate(() => window.sliderFixture.setLocale("zh-CN"));
  await panel.getByRole("slider", { name: "推理强度", exact: true }).waitFor();
  assert.equal(await readout.innerText(), "EXTRA_HIGH");
  assert.deepEqual(await calls(), [...cycled, ...raw, "EXTRA_HIGH"]);
  await clickStop(raw.indexOf("最高"));
  assert.equal(await readout.innerText(), "max");
  await trigger.click();
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await calls(), [...cycled, ...raw, "EXTRA_HIGH", "最高"]);
  assert.match(await trigger.getAttribute("aria-label"), /model-a · max/u);
  console.log(
    "PASS: slider-only selection, English effort names, stable order and original values",
  );
}
