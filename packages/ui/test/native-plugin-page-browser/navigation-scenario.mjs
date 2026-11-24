import assert from "node:assert/strict";

export async function runNativePluginPageNavigationScenario(window) {
  const originalUrl = window.url();
  const navigationUrl = new URL(originalUrl);
  navigationUrl.searchParams.set("navigation", "1");
  const launcher = window.getByTestId("native-plugin-page-launcher");
  const view = window.getByTestId("native-plugin-page-view");
  const frame = window.getByTestId("native-plugin-page-frame");
  const page = window.getByTestId("native-plugin-page-item:acme.release-tools/release-board");
  const appEntry = window.getByTestId(
    "native-plugin-navigation-item:app.navigation:acme.release-tools/app-entry",
  );
  const workspaceEntry = window.getByTestId(
    "native-plugin-navigation-item:workspace.navigation:acme.release-tools/workspace-entry",
  );
  const originalViewport = window.viewportSize();

  for (const [width, first, second] of [
    [1024, appEntry, workspaceEntry],
    [390, workspaceEntry, appEntry],
  ]) {
    await window.setViewportSize({ width, height: 780 });
    await window.goto(navigationUrl.href);
    await launcher.press("Enter");
    await first.waitFor();
    assert.ok(await page.isVisible());
    assert.equal(await window.getByText("Hidden").count(), 0);
    await first.press("Enter");
    await frame.waitFor({ state: "attached" });
    await frame.evaluate((element) => element.setAttribute("data-original-frame", "true"));
    assert.equal(await view.getAttribute("aria-label"), "Release board");

    await launcher.press("Enter");
    await second.waitFor();
    await second.press("Enter");
    await window.waitForFunction(
      () => document.activeElement?.getAttribute("data-testid") === "native-plugin-page-view",
    );
    assert.equal(await frame.getAttribute("data-original-frame"), "true");
    await window.getByTestId("native-plugin-page-close").press("Enter");
    await view.waitFor({ state: "detached" });
    const calls = await window.evaluate(() => window.navigationCalls);
    const workspace = { workspacePath: "/work/acme" };
    assert.deepEqual(calls, [
      { kind: "listWithNavigation", workspace },
      { kind: "open", pluginId: "acme.release-tools", contributionId: "release-board", workspace },
      { kind: "listWithNavigation", workspace },
      { kind: "close", instanceId: "pg-e2e-1", workspace },
    ]);
  }

  for (const mode of ["legacy", "legacy-reply"]) {
    navigationUrl.searchParams.set("navigation", mode);
    await window.goto(navigationUrl.href);
    await launcher.press("Enter");
    await page.waitFor();
    assert.equal(await appEntry.count(), 0);
    assert.equal(await workspaceEntry.count(), 0);
    await page.press("Enter");
    await view.waitFor();
    await window.getByTestId("native-plugin-page-close").press("Enter");
    await view.waitFor({ state: "detached" });
    const calls = await window.evaluate(() => window.navigationCalls.map(({ kind }) => kind));
    assert.deepEqual(calls, ["listWithNavigation", "list", "open", "close"]);
  }

  if (originalViewport) await window.setViewportSize(originalViewport);
  await window.goto(originalUrl);
}
