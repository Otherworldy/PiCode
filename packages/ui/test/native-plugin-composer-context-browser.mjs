import assert from "node:assert/strict";
import { launchNativePluginPanelFixture } from "./native-plugin-panel-browser/harness.mjs";

const toolbar = {
  contributionId: "toolbar",
  pluginId: "sample",
  slot: "session.composer.toolbar",
  title: "Team rules",
};
const fixture = await launchNativePluginPanelFixture();
const { page, fixtureUrl } = fixture;

try {
  for (const [layout, width] of [
    ["desktop", 1180],
    ["narrow", 390],
  ]) {
    await page.setViewportSize({ height: 820, width });
    await page.goto(`${fixtureUrl}?composer=1&observe=1&layout=${layout}`);
    const waitForPending = (kind) =>
      page.waitForFunction(
        ({ operation, slot }) =>
          window.nativePluginPanelScenario
            .calls()
            .some(
              (call) => call.kind === operation && call.slot === slot && call.state === "pending",
            ),
        { operation: kind, slot: toolbar.slot },
      );
    const resolveOpen = (text) =>
      page.evaluate(
        ({ ref, text }) =>
          window.nativePluginPanelScenario.resolveOpen(1, "session-a", ref, {
            actionIds: ["add"],
            view: {
              action: "add",
              adds: "composer-context",
              text,
              title: "Add context",
              type: "button",
            },
          }),
        { ref: toolbar, text },
      );

    await waitForPending("list");
    assert.equal(
      await page.evaluate(
        (ref) => window.nativePluginPanelScenario.resolveList(1, "session-a", [ref]),
        toolbar,
      ),
      true,
    );
    await page.locator("[data-session-slot-entry]").click();
    await waitForPending("open");
    assert.equal(await resolveOpen("Old rules"), true);
    await waitForPending("await");
    const add = page.getByRole("button", { name: "Add context" });
    const draft = page.getByTestId("composer-context-draft");
    await add.dispatchEvent("click");
    assert.equal(await draft.textContent(), "");
    assert.equal(
      await page.evaluate(() =>
        window.nativePluginPanelScenario.calls().some((call) => call.displayOnly),
      ),
      false,
    );

    // 管理进程先撤权，会话进程的停等窗口尚未结算。旧按钮必须拒绝真实手势。
    await page.evaluate(() => window.nativePluginPanelScenario.setComposerViewRevoked(true));
    assert.equal(await add.isEnabled(), true);
    await add.click();
    assert.equal(
      await draft.textContent(),
      "",
      "revoked view must not add context before invalidation",
    );
    const unavailable = page
      .getByTestId("native-plugin-ui-error-code")
      .filter({ hasText: "native_composer_context_unavailable" });
    await unavailable.waitFor();
    const calls = await page.evaluate(() => window.nativePluginPanelScenario.calls());
    assert.equal(calls.filter((call) => call.displayOnly && call.state === "resolved").length, 1);
    assert.equal(
      calls.some((call) => call.kind === "await" && call.state === "pending"),
      true,
    );

    await page.evaluate(() => window.nativePluginPanelScenario.setComposerViewRevoked(false));
    await add.click();
    await waitForPending("open");

    assert.equal(
      await page.evaluate(() =>
        window.nativePluginPanelScenario.invalidateParkedWait(1, "session-a", "toolbar"),
      ),
      true,
    );
    await waitForPending("observe");
    assert.equal(await resolveOpen("Old rules"), true);
    await unavailable.waitFor();
    assert.equal(await draft.textContent(), "", "late Host read must not add context");
    await add.click();
    await unavailable.waitFor();
    assert.equal(await draft.textContent(), "", "old snapshot must not deliver local context");
    assert.equal(
      await page.evaluate(
        () => window.nativePluginPanelScenario.calls().filter((call) => call.displayOnly).length,
      ),
      2,
    );

    await page.evaluate(() => window.nativePluginPanelScenario.resumeComposerObservation());
    await waitForPending("open");
    assert.equal(await resolveOpen("Current rules"), true);
    await add.click();
    await waitForPending("open");
    assert.equal(await draft.textContent(), "", "click must wait for the Host read");
    assert.equal(await resolveOpen("Changed rules"), true);
    await unavailable.waitFor();
    assert.equal(await draft.textContent(), "", "click must not add changed or old text");
    await add.click();
    await waitForPending("open");
    assert.equal(await resolveOpen("Current rules"), true);
    await draft.filter({ hasText: /^Current rules$/ }).waitFor();
    await waitForPending("await");
    assert.equal(
      await page.evaluate(() => {
        const scenario = window.nativePluginPanelScenario;
        scenario.setComposerViewRevoked(true);
        return scenario.invalidateParkedWait(1, "session-a", "toolbar");
      }),
      true,
    );
    await waitForPending("observe");
    await page.evaluate(() => window.nativePluginPanelScenario.resumeComposerObservation());
    await add.waitFor({ state: "hidden" });
    assert.equal(await draft.textContent(), "Current rules");
    assert.equal(
      await page.evaluate(() =>
        window.nativePluginPanelScenario.calls().some(({ kind }) => kind === "invoke"),
      ),
      false,
    );
    console.log(`PASS composer context invalidation: ${layout}`);
  }
} finally {
  await fixture.dispose();
}
