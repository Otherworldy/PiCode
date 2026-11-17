import assert from "node:assert/strict";

export async function runOwnershipScenarios({
  scenario,
  switchTo,
  emit,
  ready,
  page,
  snapshot,
  visible,
  mountedOnce,
  getScopes,
}) {
  for (const mode of ["all", "others"]) {
    await scenario(
      `ownership: close ${mode} ignores a remote workspace with the same session ID`,
      async () => {
        await switchTo("remoteB");
        await emit(ready("remoteB", "B-keep"), ready("remoteB", "B-close"), ready("remoteA", "A"));
        await page.evaluate(
          (value) => window.backgroundBrowserScenario.close(value, "browser-use:B-keep"),
          mode,
        );
        const result = await snapshot();
        assert.deepEqual(
          result.closeCalls.map((call) => call.tabId),
          mode === "all" ? ["B-keep", "B-close"] : ["B-close"],
        );
        assert.ok(
          result.closeCalls.every(
            (call) =>
              call.workspaceKey === getScopes().remoteB.workspaceIdentity &&
              call.remoteSessionId === "attachment-B",
          ),
        );
        assert.equal(await page.getByTestId("shell-A").count(), 1);
        await switchTo("remoteA");
        await visible(["A"]);
        await mountedOnce("A");
      },
    );
  }
  await scenario(
    "ownership: delayed close freezes target IDs across workspace switches",
    async () => {
      await switchTo("remoteA");
      await emit(ready("remoteA", "A-old"));
      await page.evaluate(() => window.backgroundBrowserScenario.openGit());
      await page.evaluate(() => window.backgroundBrowserScenario.deferCloses());
      await page.evaluate(() => window.backgroundBrowserScenario.close("all"));
      await switchTo("remoteB");
      await emit(ready("remoteB", "B-new"), ready("remoteA", "A-new"));
      await page.evaluate(() => window.backgroundBrowserScenario.openGit());
      await page.evaluate(() => window.backgroundBrowserScenario.releaseCloses());
      await visible(["B-new"]);
      assert.ok(
        (await snapshot()).allTabIds.includes("git"),
        "old close must not delete B's same-ID Git tab",
      );
      assert.equal(
        (await snapshot()).collapsed,
        false,
        "old close must not collapse the new workspace",
      );
      assert.deepEqual(
        (await snapshot()).recentClosedIds,
        [],
        "old close history belongs to its source workspace",
      );
      assert.deepEqual(
        (await snapshot()).closeCalls.map((call) => call.tabId),
        ["A-old"],
      );
      await switchTo("remoteA");
      await visible(["A-new"]);
      assert.equal(await page.getByTestId("shell-A-old").count(), 0);
    },
  );
  await scenario("ownership: background URL changes stay in the source workspace", async () => {
    await switchTo("remoteB");
    await emit(ready("remoteB", "B"), ready("remoteA", "A"));
    await page.evaluate(async (scope) => {
      await window.backgroundBrowserScenario.navigate(
        "browser-use:B",
        "https://b.invalid/page",
        scope.remoteB.workspaceIdentity,
      );
      await window.backgroundBrowserScenario.navigate(
        "browser-use:A",
        "https://a.invalid/page",
        scope.remoteA.workspaceIdentity,
      );
    }, getScopes());
    const result = await snapshot();
    assert.deepEqual(result.restoreUrls, { "browser-use:B": "https://b.invalid/page" });
    assert.deepEqual(result.memoryUrls.remoteB, { "browser-use:B": "https://b.invalid/page" });
    assert.deepEqual(result.memoryUrls.remoteA, { "browser-use:A": "https://a.invalid/page" });
    await switchTo("remoteA");
    assert.deepEqual((await snapshot()).restoreUrls, {
      "browser-use:A": "https://a.invalid/page",
    });
  });

  await scenario("ownership: ordinary browser tabs keep workspace restore semantics", async () => {
    await switchTo("a");
    await page.evaluate(() => window.backgroundBrowserScenario.openHuman());
    const originalIds = (await snapshot()).allTabIds;
    assert.equal(originalIds.length, 1);
    assert.ok(originalIds[0].startsWith("browser:"));
    await switchTo("b");
    assert.deepEqual(
      (await snapshot()).allTabIds,
      [],
      "ordinary browser must not become a retained background guest",
    );
    await switchTo("a");
    assert.deepEqual((await snapshot()).allTabIds, originalIds);
  });
}
