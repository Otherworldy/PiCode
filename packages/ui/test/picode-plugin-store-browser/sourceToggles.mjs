import assert from "node:assert/strict";

/**
 * 商店页来源开关场景。
 *
 * 覆盖三件只有真实渲染才能证明的事：
 * 1. 每行都有开关，官方来源行没有移除；同一行在一次开关在途时其余动作禁用。
 * 2. 关闭来源后它的 chip 与可安装条目消失；全部关闭是可解释空态而不是「还没有插件来源」。
 * 3. 自动刷新只覆盖已开启的公开来源（两个官方来源都过期时，关闭的那个不被拉取）。
 */
export async function runMarketplaceSourceToggles(page, { pageUrl }) {
  const officialIds = ["zcode-plugins-official", "picode-plugins-official"];
  const personalId = "zcode-plugins-local";
  const available = page.getByTestId("plugin-view-marketplace");
  const card = (id) => page.locator('[data-testid="plugin-store-card"][data-plugin-id="' + id + '"]');
  const openSources = page.getByTestId("picode-plugin-store-sources-open");
  const dialog = page.getByTestId("plugin-store-sources-dialog");
  const toggle = (id) =>
    page.locator('[data-testid="plugin-store-source-toggle"][data-marketplace-id="' + id + '"]');
  const rowAction = (kind, id) =>
    page.locator(`[data-testid="plugin-store-source-${kind}"][data-marketplace-id="${id}"]`);
  const chip = (id) =>
    page.locator('[data-testid="plugin-store-source-chip"][data-source-id="' + id + '"]');
  const waitChecked = (id, checked) =>
    page.waitForFunction(
      ({ id, checked }) =>
        document
          .querySelector(
            `[data-testid="plugin-store-source-toggle"][data-marketplace-id="${id}"]`,
          )
          ?.getAttribute("aria-checked") === String(checked),
      { checked, id },
    );
  // 以「该来源最近一次提交」为事实，避免依赖调用总次数。
  const waitLatest = (id, enabled) =>
    page.waitForFunction(
      ({ id, enabled }) =>
        [...window.pluginScenario.sourceCalls].reverse().find((call) => call.id === id)
          ?.enabled === enabled,
      { enabled, id },
    );
  const callsBeforeToggles = await page.evaluate(() => window.pluginScenario.calls.length);

  await available.click();
  await openSources.click();
  await dialog.waitFor();

  // 1) 每行都有开关；官方来源行没有移除入口，个人来源行有。
  for (const id of [...officialIds, personalId]) {
    assert.equal(await toggle(id).count(), 1, id);
    await dialog.getByText(id, { exact: false }).first().waitFor();
  }
  assert.equal(await rowAction("remove", officialIds[0]).count(), 0);
  assert.equal(await rowAction("remove", personalId).count(), 1);

  // 2) 开关在途时同一行的刷新/移除/开关都禁用，提交完成后按回执重读。
  await page.evaluate(() => {
    window.pluginScenario.deferSourceToggle = true;
  });
  await toggle(personalId).click();
  await waitLatest(personalId, false);
  // 忙碌态是渲染结果：等这一行的动作真的被禁用后再断言。
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(
          `[data-testid="plugin-store-source-update"][data-marketplace-id="${id}"]`,
        )
        ?.hasAttribute("disabled") === true,
    personalId,
  );
  assert.equal(await rowAction("update", personalId).isDisabled(), true);
  assert.equal(await rowAction("remove", personalId).isDisabled(), true);
  assert.equal(await toggle(personalId).isDisabled(), true);
  await page.evaluate(() => {
    window.pluginScenario.deferSourceToggle = false;
    window.pluginScenario.releaseSourceToggle();
  });
  await waitChecked(personalId, false);
  // 关闭行不再提供刷新入口，但开关仍可操作。
  assert.equal(await rowAction("update", personalId).isDisabled(), true);
  assert.equal(await toggle(personalId).isDisabled(), false);

  // 3) 关闭后该来源的条目与 chip 消失。
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await chip(personalId).waitFor({ state: "hidden" });
  assert.equal(await card("canvas@" + personalId).count(), 0);
  assert.equal(await chip(officialIds[0]).count(), 1);

  // 关闭来源不影响已安装插件：条目、详情与卸载入口照常可用。
  await page.getByTestId("plugin-view-installed").click();
  await card("notes@removed").waitFor();
  await card("notes@removed").click();
  await page.getByTestId("plugin-detail-drawer").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("plugin-detail-drawer").waitFor({ state: "hidden" });
  // 已安装插件的管理入口（卸载）不受来源关闭影响。
  await card("notes@removed").getByTestId("plugin-store-item-menu").click();
  await page.getByTestId("plugin-store-menu-uninstall").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("plugin-store-menu-uninstall").waitFor({ state: "hidden" });
  await available.click();
  await chip(personalId).waitFor({ state: "hidden" });

  // 4) 全部关闭是可解释空态，来源管理入口仍可用。
  await openSources.click();
  await dialog.waitFor();
  for (const id of officialIds) {
    await toggle(id).click();
    await waitLatest(id, false);
  }
  await dialog.getByTestId("plugin-store-sources-all-disabled").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("All marketplace sources are disabled; enable any of them here.").waitFor();
  assert.equal(await page.getByText("No plugin sources yet.").count(), 0);
  assert.equal(await openSources.isEnabled(), true);

  // 5) 重新开启后目录恢复（开启不强制联网，只投影已有缓存）。
  await openSources.click();
  await dialog.waitFor();
  for (const id of [officialIds[0], officialIds[1], personalId]) {
    await toggle(id).click();
    await waitLatest(id, true);
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await card("canvas@" + personalId).waitFor();
  assert.equal(await chip(officialIds[0]).count(), 1);

  // 6) 自动刷新只覆盖已开启的公开来源：两个官方来源都过期时，只有开启的那个被拉取。
  await page.evaluate(() => window.pluginScenario.calls.length = 0);
  await openSources.click();
  await dialog.waitFor();
  await toggle(officialIds[1]).click();
  await waitLatest(officialIds[1], false);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.goto(pageUrl + "?locale=en-US&staleSources=1");
  await page.locator('[data-testid="picode-plugin-store"][data-target-loaded="true"]').waitFor();
  await page.waitForFunction(() =>
    window.pluginScenario.calls.includes("update:" + "zcode-plugins-official"),
  );
  assert.deepEqual(
    await page.evaluate(() =>
      window.pluginScenario.calls.filter((call) => call.startsWith("update:")),
    ),
    ["update:zcode-plugins-official"],
  );
  // 复原：后续用例依赖所有来源开启。
  await page.getByTestId("picode-plugin-store-sources-open").click();
  await page.getByTestId("plugin-store-sources-dialog").waitFor();
  await page
    .locator(
      '[data-testid="plugin-store-source-toggle"][data-marketplace-id="picode-plugins-official"]',
    )
    .click();
  await page.waitForFunction(() =>
    [...window.pluginScenario.sourceCalls].some(
      (call) => call.id === "picode-plugins-official" && call.enabled === true,
    ),
  );
  await page.keyboard.press("Escape");
  await page.getByTestId("plugin-store-sources-dialog").waitFor({ state: "hidden" });
  // 7) 预览打开后来源被关闭：确认必须被拒，且不写授权、不产生安装记录。
  await page.evaluate(() => {
    window.pluginScenario.disableOnPreview = true;
    window.pluginScenario.grantCalls.length = 0;
  });
  // 重新加载后默认回到已安装视图，先切回可安装。
  await available.click();
  await card("official-tool@zcode-plugins-official").waitFor();
  const officialCard = card("official-tool@zcode-plugins-official");
  await officialCard.getByTestId("plugin-store-install").click();
  const reviewDialog = page.getByTestId("picode-plugin-install-review-dialog");
  await reviewDialog.waitFor();
  await reviewDialog.getByTestId("picode-plugin-install-review-install-only").click();
  const storeError = page.getByTestId("picode-plugin-store-error");
  await storeError.waitFor();
  assert.match((await storeError.textContent()) ?? "", /Marketplace source is disabled/);
  assert.equal(await page.evaluate(() => window.pluginScenario.grantCalls.length), 0);
  assert.equal(
    await page.evaluate(() => window.pluginScenario.calls.filter((call) => call === "install").length),
    0,
  );
  await page.evaluate(() => {
    window.pluginScenario.disableOnPreview = false;
  });
  // 复原被这次用例关掉的官方来源：界面还停留在上一次读取的“开启”，
  // 第一次点击提交的是幂等的关闭，第二次才真正重新开启。
  await page.getByTestId("picode-plugin-store-sources-open").click();
  await dialog.waitFor();
  await toggle("zcode-plugins-official").click();
  await waitChecked("zcode-plugins-official", false);
  await toggle("zcode-plugins-official").click();
  await waitChecked("zcode-plugins-official", true);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  // 重新开启后该来源才重新具备自动刷新资格；个人来源始终不参与自动刷新。
  assert.deepEqual(
    (
      await page.evaluate(() =>
        window.pluginScenario.calls.filter((call) => call.startsWith("update:")),
      )
    ).sort(),
    ["update:picode-plugins-official", "update:zcode-plugins-official"],
  );
  assert.ok(callsBeforeToggles >= 0);
}
