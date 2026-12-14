import assert from "node:assert/strict";

export async function openComposerModelMenu(page) {
  const trigger = page.getByTestId("chat-model-select-trigger");
  const hasEffortPanel = (await trigger.getAttribute("aria-haspopup")) === "dialog";
  await trigger.click();
  if (hasEffortPanel) {
    await page.getByRole("dialog").locator('button[aria-haspopup="menu"]').click();
  }
}

export async function selectComposerEffort(page, value) {
  await page.getByTestId("chat-model-select-trigger").click();
  const panel = page
    .getByRole("dialog")
    .filter({ has: page.locator('[data-slot="effort-model"]') });
  await panel.waitFor();
  const slider = panel.getByRole("slider");
  if (await slider.count()) {
    await slider.click({ trial: true });
    const position = await slider.evaluate((el, target) => {
      const stop = [...el.querySelectorAll('[data-slot="effort-stop"]')].find(
        (node) => node.dataset.value === target,
      );
      if (!stop) throw new Error("Missing composer effort stop: " + target);
      const box = el.getBoundingClientRect();
      const tick = stop.getBoundingClientRect();
      return { x: tick.left + tick.width / 2 - box.left, y: box.height / 2 };
    }, value);
    await slider.click({ position });
  } else {
    const apply = panel.locator('[data-slot="effort-apply-single"]');
    assert.equal(await apply.getAttribute("value"), value);
    await apply.click();
  }
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
}
