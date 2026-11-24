import assert from "node:assert/strict";
import { launchNativePluginPanelFixture } from "./native-plugin-panel-browser/harness.mjs";
import { runCapsuleScenario } from "./native-plugin-panel-browser/capsuleScenario.mjs";
import { runRunnerScenario } from "./native-plugin-panel-browser/runnerScenario.mjs";

/**
 * 原生插件会话面板的浏览器回归：Electron 渲染进程 + 真实 UI 组件。
 *
 * 覆盖：真实入口点击打开正确面板、未授权动作保持禁用且不发起调用、
 * 桌面与窄屏布局下同一入口契约、会话切换/服务端口换代/Agent runtime 换代后的
 * 迟到回执不显示、重连重新读取当前快照；按需 runner 面板的一次手势一次调用、
 * 命令 ID 不复用、句柄换代与迟到打开回执的关闭见 `runnerScenario.mjs`。
 * 状态胶囊正文的真实键盘手势、一次手势一次调用、错误回执与明暗主题令牌见 `capsuleScenario.mjs`。
 *
 * 不覆盖也不声称：真实配对手机、ZIP 安装、Host 侧授权与动作通道。
 * 与其它 ui 浏览器回归一致，只使用已安装的 esbuild、Electron 与 playwright-core，
 * 临时产物写在 D:/tmp 下并在结束时清理。
 */

let phase = "bundle";
const watchdog = setTimeout(() => {
  console.error(`native plugin panel browser regression exceeded 240 seconds (${phase})`);
  process.exit(1);
}, 240_000);

phase = "electron launch";
const fixture = await launchNativePluginPanelFixture({ onPhase: (next) => (phase = next) });
const { page, fixtureUrl } = fixture;

const WORKSPACE_PATH = "/work/native-plugin-panel";
const sample = { contributionId: "panel", pluginId: "sample", title: "Sample panel" };
const release = { contributionId: "release", pluginId: "sample", title: "Release board" };
const other = { contributionId: "other-panel", pluginId: "other.plugin", title: "Other panel" };
const stalePanel = { contributionId: "panel", pluginId: "stale.plugin", title: "Stale panel" };
const itemId = (panel) => `native-plugin-panel:${panel.pluginId}/${panel.contributionId}`;
const viewOf = (text) => ({
  items: [
    { text, type: "text" },
    { action: "refresh", title: "Refresh", type: "button" },
  ],
  type: "list",
});
const payloadOf = (text) => ({ actionIds: ["refresh"], view: viewOf(text) });
const pick = (value, keys) => Object.fromEntries(keys.map((key) => [key, value?.[key]]));

try {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const calls = () => page.evaluate(() => window.nativePluginPanelScenario.calls());
  const waitForCall = (want) =>
    page.waitForFunction(
      (expected) =>
        window.nativePluginPanelScenario
          .calls()
          .some((call) => Object.entries(expected).every(([key, value]) => call[key] === value)),
      want,
    );
  // 负向断言前先让 React 完成一次提交：双 rAF 覆盖 effect -> setState -> commit。
  const settle = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  const item = (panel) => page.locator(`[data-side-pane-open-tab-item="${itemId(panel)}"]`);
  const items = page.locator("[data-side-pane-open-tab-item]");
  const content = () => page.getByTestId("native-plugin-panel-content");
  // 面板文案只在 pane 内断言：避免文本选择器在祖先节点上命中多个元素。
  const paneText = () => page.getByTestId("native-plugin-panel-pane").innerText();
  const waitForPaneText = (text) =>
    page.waitForFunction(
      (value) =>
        (
          document.querySelector('[data-testid="native-plugin-panel-pane"]')?.textContent ?? ""
        ).includes(value),
      text,
    );
  const resolveList = (gen, sessionId, panels) =>
    page.evaluate(
      ([targetGen, targetSession, payload]) =>
        window.nativePluginPanelScenario.resolveList(targetGen, targetSession, payload),
      [gen, sessionId, panels],
    );
  const resolveOpen = (gen, sessionId, ref, payload) =>
    page.evaluate(
      ([targetGen, targetSession, targetRef, snapshot]) =>
        window.nativePluginPanelScenario.resolveOpen(targetGen, targetSession, targetRef, snapshot),
      [gen, sessionId, ref, payload],
    );
  const resolveInvoke = (gen, commandId, reply) =>
    page.evaluate(
      ([targetGen, targetCommand, targetReply]) =>
        window.nativePluginPanelScenario.resolveInvoke(targetGen, targetCommand, targetReply),
      [gen, commandId, reply],
    );
  const waitForClose = (instanceId) =>
    page.waitForFunction(
      (targetInstance) =>
        window.nativePluginPanelScenario
          .calls()
          .some((call) => call.kind === "close" && call.instanceId === targetInstance),
      instanceId,
    );

  async function runPanelScenario(mode) {
    const { labels } = mode;
    phase = `${mode.layout} scenario`;
    await page.setViewportSize(mode.viewport);
    await page.goto(`${fixtureUrl}?layout=${mode.layout}&locale=${mode.locale}`);
    await page.getByTestId("fixture").waitFor();
    assert.equal(await page.getByTestId("fixture").getAttribute("data-layout"), mode.layout);
    assert.equal(await page.getByTestId("active-session").textContent(), "session-a");

    // 1) 列举在会话确认前保持挂起：不能凭空渲染入口。
    await waitForCall({ gen: 1, kind: "list", sessionId: "session-a", state: "pending" });
    assert.equal(await items.count(), 0, "no launcher entry before the host lists panels");

    // 2) 切换到 session-b 后，session-a 的迟到列表回执不得交付。
    await page.evaluate(() => window.nativePluginPanelScenario.setSession("session-b"));
    await waitForCall({ gen: 1, kind: "list", sessionId: "session-b", state: "pending" });
    assert.equal(
      await resolveList(1, "session-a", [stalePanel]),
      true,
      "the stale session list request is still tracked",
    );
    await settle();
    assert.equal(await item(stalePanel).count(), 0, "obsolete session list reply must not render");
    assert.equal(await resolveList(1, "session-b", [sample, release]), true);
    await item(sample).waitFor();
    await item(release).waitFor();
    assert.equal(await items.count(), 2);

    // 真实入口 DOM 契约：标题与插件来源都来自宿主快照，窄屏依赖这些收缩/截断类。
    const launcher = await item(sample).evaluate((element) => {
      const spans = element.querySelectorAll("span");
      return {
        buttonClassName: element.className,
        labelClassName: spans[0]?.className ?? "",
        pluginIdClassName: spans[1]?.className ?? "",
        title: spans[0]?.textContent ?? "",
        pluginId: spans[1]?.textContent ?? "",
      };
    });
    assert.match(launcher.buttonClassName, /side-pane-open-tab-button/);
    assert.match(launcher.buttonClassName, /min-w-0/);
    assert.match(launcher.labelClassName, /min-w-0 flex-1 truncate/);
    assert.match(launcher.pluginIdClassName, /max-w-\[45%\] shrink truncate/);
    assert.equal(launcher.title, sample.title);
    assert.equal(launcher.pluginId, sample.pluginId);
    const entryBox = await item(sample).boundingBox();
    assert.ok(
      entryBox && entryBox.x >= 0 && entryBox.x + entryBox.width <= mode.viewport.width,
      "the launcher entry stays inside the viewport",
    );

    // 3) 点击真实入口：只在客户端打开 tab，并按当次会话读取快照。
    await item(sample).click();
    await waitForCall({
      contributionId: "panel",
      gen: 1,
      kind: "open",
      pluginId: "sample",
      sessionId: "session-b",
      state: "pending",
    });
    assert.equal(
      await page.getByTestId("active-tab").textContent(),
      "session-b|sample/panel|Sample panel",
    );
    assert.equal(await page.getByTestId("tab-count").textContent(), "1");
    await waitForPaneText(labels.loading);
    assert.deepEqual(
      pick(
        (await calls()).find((call) => call.kind === "open"),
        [
          "gen",
          "kind",
          "sessionId",
          "workspacePath",
          "workspaceIdentity",
          "remoteSessionId",
          "pluginId",
          "contributionId",
        ],
      ),
      {
        contributionId: "panel",
        gen: 1,
        kind: "open",
        pluginId: "sample",
        remoteSessionId: undefined,
        sessionId: "session-b",
        workspaceIdentity: undefined,
        workspacePath: WORKSPACE_PATH,
      },
    );
    // 重复点击同一个入口只激活已有 tab，不叠加实例。
    await item(sample).click();
    await settle();
    assert.equal(await page.getByTestId("tab-count").textContent(), "1");

    // 4) 服务端口换代（重连）：旧端口回执不得显示，新端口重新读取。
    await page.evaluate(() => window.nativePluginPanelScenario.reconnect());
    await waitForCall({
      contributionId: "panel",
      gen: 2,
      kind: "open",
      sessionId: "session-b",
      state: "pending",
    });
    await waitForCall({ gen: 2, kind: "list", sessionId: "session-b", state: "pending" });
    assert.equal(await resolveOpen(1, "session-b", sample, payloadOf("Stale port snapshot")), true);
    await settle();
    assert.equal(
      (await paneText()).includes("Stale port snapshot"),
      false,
      "obsolete port reply must not display",
    );
    assert.equal(await content().count(), 0);
    await waitForPaneText(labels.loading);
    assert.equal(await resolveOpen(2, "session-b", sample, payloadOf("Current snapshot")), true);
    await waitForPaneText("Current snapshot");
    assert.equal(await resolveList(2, "session-b", [sample, release]), true);
    await item(sample).waitFor();

    // 未授权动作：文案保留、禁用、说明原因，强制点击也不发起调用。
    const refresh = page.getByRole("button", { name: "Refresh" });
    assert.equal(await refresh.isDisabled(), true);
    assert.equal(
      await page.getByTestId("native-plugin-ui-button-blocked").textContent(),
      labels.blocked,
    );
    assert.equal(
      await page.getByTestId("native-plugin-ui-view").getAttribute("aria-label"),
      labels.from,
    );
    const callsBeforeForcedClick = (await calls()).length;
    await refresh.dispatchEvent("click");
    await settle();
    assert.equal(
      (await calls()).length,
      callsBeforeForcedClick,
      "unauthorized action must not reach the host",
    );
    assert.equal(
      await page.getByTestId("native-plugin-ui-view").getAttribute("data-phase"),
      "idle",
    );
    assert.equal(await page.getByTestId("native-plugin-ui-error-code").count(), 0);

    // 5) Agent runtime 换代同样重读当前快照，不沿用旧结果。
    await page.evaluate(() => window.nativePluginPanelScenario.restartRuntime());
    await waitForCall({
      contributionId: "panel",
      gen: 2,
      kind: "open",
      sessionId: "session-b",
      state: "pending",
    });
    await waitForPaneText(labels.loading);
    assert.equal(
      await resolveOpen(2, "session-b", sample, payloadOf("Reconnected snapshot")),
      true,
    );
    await waitForPaneText("Reconnected snapshot");
    assert.equal((await paneText()).includes("Current snapshot"), false);
    await resolveList(2, "session-b", [sample, release]);

    // 6) 会话切换后，旧会话面板的迟到回执不得写进当前 tab。
    await page.evaluate(() => window.nativePluginPanelScenario.setSession("session-a"));
    await waitForCall({ gen: 2, kind: "list", sessionId: "session-a", state: "pending" });
    assert.equal(await resolveList(2, "session-a", [other]), true);
    await item(other).waitFor();
    await item(other).click();
    await waitForCall({
      contributionId: "other-panel",
      gen: 2,
      kind: "open",
      pluginId: "other.plugin",
      sessionId: "session-a",
      state: "pending",
    });
    assert.equal(
      await page.getByTestId("active-tab").textContent(),
      "session-a|other.plugin/other-panel|Other panel",
    );
    await page.evaluate(() => window.nativePluginPanelScenario.setSession("session-b"));
    await waitForCall({ gen: 2, kind: "list", sessionId: "session-b", state: "pending" });
    assert.equal(await resolveList(2, "session-b", [sample]), true);
    await item(sample).waitFor();
    await item(sample).click();
    await waitForCall({
      contributionId: "panel",
      gen: 2,
      kind: "open",
      sessionId: "session-b",
      state: "pending",
    });
    assert.equal(
      await page.getByTestId("active-tab").textContent(),
      "session-b|sample/panel|Sample panel",
    );
    assert.equal(
      await resolveOpen(2, "session-a", other, payloadOf("Obsolete session snapshot")),
      true,
    );
    await settle();
    assert.equal(
      (await paneText()).includes("Obsolete session snapshot"),
      false,
      "obsolete session reply must not display",
    );
    assert.equal(await content().count(), 0);
    assert.equal(await resolveOpen(2, "session-b", sample, payloadOf("Session B snapshot")), true);
    await waitForPaneText("Session B snapshot");
    assert.equal(await page.getByTestId("tab-count").textContent(), "2");

    // 7) 草稿态没有会话：不显示入口，也不再发请求。
    await page.evaluate(() => window.nativePluginPanelScenario.setSession(null));
    await settle();
    assert.equal(await page.getByTestId("active-session").textContent(), "draft");
    assert.equal(await items.count(), 0, "a draft session has no panel entry");
    assert.equal(
      (await calls()).filter((call) => call.sessionId === null || call.sessionId === "draft")
        .length,
      0,
    );

    // 换代之后的请求只能落在新端口上。
    assert.deepEqual([...new Set((await calls()).map((call) => call.gen))], [1, 2]);
    console.log(`PASS native plugin panel browser: ${mode.layout}, ${mode.locale}`);
  }

  for (const mode of [
    {
      labels: {
        blocked: "Not authorized in this view",
        from: "From plugin sample",
        loading: "Loading plugin panel",
      },
      layout: "desktop",
      locale: "en-US",
      viewport: { height: 820, width: 1180 },
    },
    {
      labels: {
        blocked: "该视图未授权此操作",
        from: "来自插件 sample",
        loading: "正在加载插件面板",
      },
      layout: "narrow",
      locale: "zh-CN",
      viewport: { height: 760, width: 390 },
    },
  ]) {
    await runPanelScenario(mode);
  }
  await runRunnerScenario({
    calls,
    fixtureUrl,
    item,
    page,
    paneText,
    resolveInvoke,
    resolveList,
    resolveOpen,
    setPhase: (next) => (phase = next),
    settle,
    waitForCall,
    waitForClose,
    waitForPaneText,
    workspacePath: WORKSPACE_PATH,
  });
  await runCapsuleScenario({
    calls,
    fixtureUrl,
    page,
    resolveInvoke,
    resolveList,
    resolveOpen,
    setPhase: (next) => (phase = next),
    settle,
    waitForCall,
  });
  assert.deepEqual(errors, [], "the fixture must not raise renderer errors");
} finally {
  clearTimeout(watchdog);
  await fixture.dispose();
}
