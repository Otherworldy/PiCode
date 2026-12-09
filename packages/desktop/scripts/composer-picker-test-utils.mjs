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
  const panel = page.getByRole("dialog").filter({ has: page.locator('[data-slot="effort-model"]') });
  await panel.waitFor();
  if (await panel.getByRole("slider").count()) {
    await panel.getByRole("button", { expanded: false }).click();
  }
  await panel.getByTestId("chat-thought-level-select-item-" + value).click();
}
