import assert from "node:assert/strict";

const settingsPayload = {
  changed: ["appearance.theme"],
  contractVersion: 1,
  revision: 3,
  values: {
    "appearance.locale": "system",
    "appearance.theme": "zai-light",
    "notifications.task.enabled": true,
    "notifications.task.soundEnabled": false,
  },
};

/** 首个 ready 的端口 → 租约 → 同端口 ACK；重复 ready 不换端口、不开第二份租约。 */
export async function runNativePluginPageSettingsScenario(window, firstFrame) {
  await window.waitForFunction(() => window.nativePluginPageScenario.settingsRequests.length > 0);
  assert.deepEqual(await window.evaluate(() => window.nativePluginPageScenario.settingsRequests), [
    { action: "subscribe", instanceId: "pg-e2e-1" },
  ]);
  assert.equal(
    await window.evaluate(() => window.nativePluginPageScenario.settingsSubscriptions),
    1,
    "Strict Mode / duplicated ready must not open a second lease",
  );
  assert.equal(
    await window.evaluate(() => window.nativePluginPageScenario.settingsActive),
    1,
    "the accepted ready keeps exactly one active settings subscription",
  );

  await window.evaluate((payload) => {
    window.nativePluginPageScenario.settingsDelivery("pg-e2e-1", {
      payload,
      sequence: 1,
      status: "delivery",
    });
  }, settingsPayload);
  await firstFrame.waitForFunction(() => window.__page.settingsReport().count === 1);
  assert.deepEqual(await firstFrame.evaluate(() => window.__page.settingsReport()), {
    count: 1,
    status: "acked",
  });
  await window.waitForFunction(() =>
    window.nativePluginPageScenario.settingsRequests.some((request) => request.action === "ack"),
  );
  assert.deepEqual(await window.evaluate(() => window.nativePluginPageScenario.settingsRequests), [
    { action: "subscribe", instanceId: "pg-e2e-1" },
    { action: "ack", instanceId: "pg-e2e-1", sequence: 1 },
  ]);

  await window.evaluate((payload) => {
    window.nativePluginPageScenario.settingsDelivery("pg-e2e-1", {
      payload,
      sequence: 2,
      status: "delivery",
    });
  }, settingsPayload);
  await firstFrame.waitForFunction(() => window.__page.settingsReport().count === 2);
  assert.deepEqual(await firstFrame.evaluate(() => window.__page.settingsReport()), {
    count: 2,
    status: "acked",
  });
  await window.waitForFunction(() => window.nativePluginPageScenario.settingsRequests.length === 3);
  assert.deepEqual(
    (await window.evaluate(() => window.nativePluginPageScenario.settingsRequests)).at(-1),
    { action: "ack", instanceId: "pg-e2e-1", sequence: 2 },
  );

  await firstFrame.waitForFunction(() => window.__page.duplicateReadySent === true);
  assert.equal(
    await window.evaluate(() => window.nativePluginPageScenario.settingsSubscriptions),
    1,
    "a repeated ready with a fresh port must not replace the adopted port",
  );
  assert.equal(await window.evaluate(() => window.nativePluginPageScenario.settingsActive), 1);
}

/** 页面关闭后端口与订阅一起释放；租约只交还一次。 */
export async function assertNativePluginPageSettingsReleased(window) {
  await window.waitForFunction(() =>
    window.nativePluginPageScenario.settingsRequests.some(
      (request) => request.action === "release",
    ),
  );
  assert.equal(
    await window.evaluate(() => window.nativePluginPageScenario.settingsActive),
    0,
    "closing the page unsubscribes and releases the settings lease",
  );
  assert.deepEqual(
    (await window.evaluate(() => window.nativePluginPageScenario.settingsRequests)).filter(
      (request) => request.action === "release",
    ),
    [{ action: "release", instanceId: "pg-e2e-1" }],
  );
}

export async function assertNativePluginPageSettingsReleasedAfterNavigation(window, frame) {
  // 等首文档完成加载，再由当前文档发起一次完整重载。
  await frame.waitForLoadState("load");
  await frame.evaluate(() => window.location.reload());
  await window.waitForFunction(() => window.nativePluginPageScenario.settingsActive === 0);
  assert.deepEqual(await window.evaluate(() =>
    window.nativePluginPageScenario.settingsRequests.filter((r) => r.instanceId === "pg-e2e-3"),
  ), [
    { action: "subscribe", instanceId: "pg-e2e-3" },
    { action: "release", instanceId: "pg-e2e-3" },
  ]);
}

/** 旧页面没有新字段/端口：不开租约，既有 ready/resize/close 不受影响。 */
export async function assertNativePluginPageLegacySettings(window, secondFrame) {
  assert.deepEqual(
    await window.evaluate(() =>
      window.nativePluginPageScenario.settingsRequests.filter(
        (request) => request.instanceId === "pg-e2e-2",
      ),
    ),
    [],
    "a legacy page without the feature/port must not open a settings lease",
  );
  assert.equal(
    await window.evaluate(() => window.nativePluginPageScenario.settingsSubscriptions),
    1,
  );
  assert.equal(await window.evaluate(() => window.nativePluginPageScenario.settingsActive), 0);
  assert.deepEqual(await secondFrame.evaluate(() => window.__page.settingsReport()), {
    count: 0,
    status: "idle",
  });
  await window.evaluate(() => {
    window.nativePluginPageScenario.settingsDelivery("pg-e2e-2", {
      payload: {
        changed: ["appearance.theme"],
        contractVersion: 1,
        revision: 4,
        values: {
          "appearance.locale": "system",
          "appearance.theme": "zai-dark",
          "notifications.task.enabled": true,
          "notifications.task.soundEnabled": true,
        },
      },
      sequence: 1,
      status: "delivery",
    });
  });
  assert.deepEqual(await secondFrame.evaluate(() => window.__page.settingsReport()), {
    count: 0,
    status: "idle",
  });
}
