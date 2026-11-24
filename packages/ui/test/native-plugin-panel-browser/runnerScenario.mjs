import assert from "node:assert/strict";

/**
 * 按需 runner 面板的浏览器回归。
 *
 * 覆盖：真实键盘/点击手势只产生一次 `invoke`（带当前实例句柄与新的命令 ID）、
 * 程序化事件不会到达宿主、在途期间重复触发不产生第二次写入、失败回执不重放、
 * runtime 换代与端口换代先 `close` 旧实例再重新打开、迟到打开回执立即交还、卸载即关闭。
 * 断言全部基于夹具记录的协议帧，不声称 Host 侧授权或 CLI runner 已就绪。
 */
export async function runRunnerScenario(api) {
  const {
    calls,
    fixtureUrl,
    item,
    page,
    paneText,
    resolveInvoke,
    resolveList,
    resolveOpen,
    setPhase,
    settle,
    waitForCall,
    waitForClose,
    waitForPaneText,
    workspacePath,
  } = api;
  const pick = (value, keys) => Object.fromEntries(keys.map((key) => [key, value?.[key]]));

  setPhase("runner scenario");
  await page.setViewportSize({ height: 820, width: 1180 });
  await page.goto(`${fixtureUrl}?layout=desktop&locale=en-US`);
  await page.getByTestId("fixture").waitFor();

  const panel = { contributionId: "runner", pluginId: "runner.plugin", title: "Runner panel" };
  const runnerView = (text) => ({
    items: [
      { text, type: "text" },
      { action: "deploy", title: "Deploy", type: "button" },
      { action: "refresh", title: "Refresh", type: "button" },
      { fields: [{ id: "branch", title: "Branch" }], submitAction: "deploy", type: "form" },
    ],
    type: "list",
  });
  const runnerSnapshot = (text, instanceId, enabledActionIds) => ({
    actionIds: ["deploy", "refresh"],
    runner: { enabledActionIds, instanceId },
    view: runnerView(text),
  });
  const deploy = page.getByRole("button", { exact: true, name: "Deploy" });
  const refresh = page.getByRole("button", { exact: true, name: "Refresh" });
  const submit = page.getByRole("button", { exact: true, name: "Submit" });
  const invokes = async () => (await calls()).filter((call) => call.kind === "invoke");
  const closes = async () => (await calls()).filter((call) => call.kind === "close");
  const lastInvoke = async () => (await invokes()).at(-1);
  const invokeCount = async () => (await invokes()).length;

  // 1) 打开按需 runner 面板：只有快照授权的动作可触发。
  await waitForCall({ gen: 1, kind: "list", sessionId: "session-a", state: "pending" });
  assert.equal(await resolveList(1, "session-a", [panel]), true);
  await item(panel).click();
  await waitForCall({ contributionId: "runner", gen: 1, kind: "open", state: "pending" });
  assert.equal(
    await resolveOpen(1, "session-a", panel, runnerSnapshot("Runner ready", "inst-1", ["deploy"])),
    true,
  );
  await waitForPaneText("Runner ready");
  assert.equal(await deploy.isEnabled(), true);
  assert.equal(await refresh.isDisabled(), true, "declared but unauthorized action stays disabled");
  assert.equal(
    await page.getByTestId("native-plugin-ui-button-blocked").first().textContent(),
    "Not authorized in this view",
  );

  // 2) 程序化点击不是真实手势：渲染器不转成调用。
  await deploy.dispatchEvent("click");
  await settle();
  assert.equal(await invokeCount(), 0, "untrusted gesture must not reach the host");
  assert.equal(await page.getByTestId("native-plugin-ui-view").getAttribute("data-phase"), "idle");

  // 3) 真实键盘手势：一次调用，带当前实例句柄与新的命令 ID。
  await deploy.press("Enter");
  await waitForCall({ gen: 1, instanceId: "inst-1", kind: "invoke", state: "pending" });
  const keyboardInvoke = await lastInvoke();
  assert.equal(keyboardInvoke.actionId, "deploy");
  assert.equal(keyboardInvoke.input, undefined, "a button action carries no payload");
  assert.ok(
    typeof keyboardInvoke.commandId === "string" && keyboardInvoke.commandId.length > 0,
    "every gesture gets a command id",
  );
  assert.deepEqual(pick(keyboardInvoke, ["sessionId", "workspacePath", "instanceId"]), {
    instanceId: "inst-1",
    sessionId: "session-a",
    workspacePath: workspacePath,
  });
  assert.equal(
    await page.getByTestId("native-plugin-ui-view").getAttribute("data-phase"),
    "pending",
  );

  // 4) 在途期间重复触发（含真实双击）不能变成第二次写入。
  await deploy.dispatchEvent("click");
  await settle();
  assert.equal(await invokeCount(), 1, "a pending action accepts no second invoke");
  assert.equal(
    await page.getByTestId("native-plugin-ui-button-blocked").first().textContent(),
    "Another request is still running",
  );

  // 5) 回执只收敛成终态：成功后回到空闲，不需要也不允许重放。
  assert.equal(await resolveInvoke(1, keyboardInvoke.commandId, { outcome: "ok" }), true);
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="native-plugin-ui-view"]')
        ?.getAttribute("data-phase") === "idle",
  );
  assert.equal(await page.getByTestId("native-plugin-ui-error-code").count(), 0);
  assert.equal(await invokeCount(), 1);

  // 6) 表单提交同样是受信手势：携带声明字段归一后的取值与新的命令 ID。
  await page.getByLabel("Branch").fill("main");
  await submit.evaluate((button) => button.click());
  await submit.evaluate((button) => button.form.requestSubmit());
  await settle();
  assert.equal(await invokeCount(), 1, "programmatic form submissions stay local");
  await submit.press("Enter");
  await waitForCall({ gen: 1, instanceId: "inst-1", kind: "invoke", state: "pending" });
  const formInvoke = await lastInvoke();
  assert.notEqual(formInvoke.commandId, keyboardInvoke.commandId, "command ids are never reused");
  assert.deepEqual(formInvoke.input, { branch: "main" });
  assert.equal(
    await resolveInvoke(1, formInvoke.commandId, {
      code: "plugin_action_failed",
      outcome: "error",
    }),
    true,
  );
  await page.getByTestId("native-plugin-ui-error-code").waitFor();
  assert.equal(
    await page.getByTestId("native-plugin-ui-error-code").textContent(),
    "plugin_action_failed",
  );
  assert.equal(
    await submit.isEnabled(),
    true,
    "a failed action is reported, not retried or resent automatically",
  );
  await settle();
  assert.equal(await invokeCount(), 2, "a failed invoke is not replayed");

  // 7) runtime 换代：先交还旧实例，再重新打开并按新句柄调用。
  await page.evaluate(() => window.nativePluginPanelScenario.restartRuntime());
  await waitForClose("inst-1");
  await waitForCall({ contributionId: "runner", gen: 1, kind: "open", state: "pending" });
  assert.equal(await page.getByTestId("native-plugin-ui-view").count(), 0, "no stale view");
  assert.equal(
    await resolveOpen(
      1,
      "session-a",
      panel,
      runnerSnapshot("Runner restarted", "inst-2", ["deploy"]),
    ),
    true,
  );
  await waitForPaneText("Runner restarted");
  await deploy.click();
  await waitForCall({ gen: 1, instanceId: "inst-2", kind: "invoke", state: "pending" });
  const restartedInvoke = await lastInvoke();
  assert.equal(restartedInvoke.actionId, "deploy");
  assert.equal(await resolveInvoke(1, restartedInvoke.commandId, { outcome: "ok" }), true);
  await settle();

  // 8) 迟到打开回执：句柄属于旧作用域，立即关闭且不写进当前视图。
  await page.evaluate(() => window.nativePluginPanelScenario.restartRuntime());
  await waitForClose("inst-2");
  await waitForCall({ contributionId: "runner", gen: 1, kind: "open", state: "pending" });
  await page.evaluate(() => window.nativePluginPanelScenario.restartRuntime());
  await settle();
  assert.equal(
    await resolveOpen(
      1,
      "session-a",
      panel,
      runnerSnapshot("Late instance", "inst-late", ["deploy"]),
    ),
    true,
    "the obsolete open reply is still deliverable",
  );
  await waitForClose("inst-late");
  await settle();
  assert.equal(
    (await paneText()).includes("Late instance"),
    false,
    "an obsolete open reply must not render",
  );
  assert.equal(await page.getByTestId("native-plugin-ui-view").count(), 0);
  assert.equal(
    await resolveOpen(
      1,
      "session-a",
      panel,
      runnerSnapshot("Runner current", "inst-4", ["deploy"]),
    ),
    true,
  );
  await waitForPaneText("Runner current");
  await deploy.click();
  await waitForCall({ gen: 1, instanceId: "inst-4", kind: "invoke", state: "pending" });
  const currentInvoke = await lastInvoke();
  assert.equal(await resolveInvoke(1, currentInvoke.commandId, { outcome: "ok" }), true);
  await settle();

  // 9) 端口换代：旧实例用打开它的端口关闭，新端口重新打开。
  await page.evaluate(() => window.nativePluginPanelScenario.reconnect());
  await waitForClose("inst-4");
  await waitForCall({ gen: 2, kind: "open", sessionId: "session-a", state: "pending" });
  await resolveList(2, "session-a", [panel]);
  assert.equal(
    await resolveOpen(
      2,
      "session-a",
      panel,
      runnerSnapshot("Runner reconnected", "inst-5", ["deploy"]),
    ),
    true,
  );
  await waitForPaneText("Runner reconnected");
  await deploy.click();
  await waitForCall({ gen: 2, instanceId: "inst-5", kind: "invoke", state: "pending" });
  const reconnectedInvoke = await lastInvoke();
  assert.equal(await resolveInvoke(2, reconnectedInvoke.commandId, { outcome: "ok" }), true);
  await settle();

  // 10) 关闭标签：卸载即交还当前实例，不再发任何调用。
  await page.evaluate(() => window.nativePluginPanelScenario.closePane());
  await waitForClose("inst-5");
  assert.equal(await page.getByTestId("native-plugin-panel-pane").count(), 0);
  await settle();

  const closeCalls = await closes();
  assert.deepEqual(
    closeCalls.map((call) => call.instanceId),
    ["inst-1", "inst-2", "inst-late", "inst-4", "inst-5"],
    "every instance is closed exactly once, in order",
  );
  assert.deepEqual(
    closeCalls.map((call) => call.gen),
    [1, 1, 1, 1, 2],
    "a close is sent on the port that issued the instance",
  );
  const invokeCalls = await invokes();
  const commandIds = new Set(invokeCalls.map((call) => call.commandId));
  assert.equal(commandIds.size, invokeCalls.length, "command ids are unique per gesture");
  assert.deepEqual(
    invokeCalls.map((call) => call.instanceId),
    ["inst-1", "inst-1", "inst-2", "inst-4", "inst-5"],
    "每个调用都落在当时的句柄上",
  );
  console.log("PASS native plugin panel browser: runner invoke/close");
}
