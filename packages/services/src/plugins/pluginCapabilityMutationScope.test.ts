import assert from "node:assert/strict";
import test from "node:test";
import {
  assertShapedCapabilityMutationAllowed,
  guardPluginManagementShapedMutations,
  isLocalDesktopAttachment,
  isShapedCapabilityMutation,
  SHAPED_CAPABILITY_LOCAL_ONLY_MESSAGE,
} from "./pluginCapabilityMutationScope.js";
import { createPluginManagementService } from "./pluginManagementService.js";

// 手机远控与独立 Web Host 只能改 legacy kind 级授权：成形状载荷必须被服务端拒绝，
// 否则界面藏起来的按钮只是「没渲染」，不是边界。

test("local Desktop attachments keep both legacy and shaped grants", () => {
  assert.doesNotThrow(() =>
    assertShapedCapabilityMutationAllowed({
      localHost: true,
      params: { uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }] },
    }),
  );
  assert.doesNotThrow(() =>
    assertShapedCapabilityMutationAllowed({ localHost: true, params: { uiCapabilityIds: [] } }),
  );
});

// legacy 请求只带 kind 集合；类型上仍保留可缺省的成形状字段，和真实参数对象同形。
const legacyParams: { capabilities: string[]; uiCapabilities?: readonly unknown[] } = {
  capabilities: ["ask"],
};

test("remote attachments keep legacy kind grants", () => {
  assert.doesNotThrow(() =>
    // 只带 kind 的管理写在远端照旧放行（成形状字段不存在即为 legacy 请求）。
    assertShapedCapabilityMutationAllowed({ localHost: false, params: legacyParams }),
  );
});

test("remote attachments are refused for shaped grants and shaped revokes", () => {
  for (const params of [
    { uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }] },
    { uiCapabilities: [{ id: "app.client.read", scope: "app", version: 1 }] },
    { uiCapabilityIds: ["session.read"] },
    // 空数组也是显式清空形状，不能因为「没有 ID」就落到 legacy 清理语义。
    { uiCapabilityIds: [] },
  ]) {
    assert.equal(isShapedCapabilityMutation(params), true);
    assert.throws(
      () => assertShapedCapabilityMutationAllowed({ localHost: false, params }),
      new RegExp(SHAPED_CAPABILITY_LOCAL_ONLY_MESSAGE.slice(0, 32)),
    );
  }
});
test("a paired phone attachment is not the local Desktop Host", () => {
  // 手机远控 attach 到同一个桌面 Host 时发给 Host 的附件就是这个形状
  // （见 desktop 的 mobileRemotePairing 测试）：scope 是 local，但 clientMode 是 replayable。
  const phoneAttachment = {
    attachmentScopeKind: "local",
    clientMode: "web-remote-replayable",
  } as const;
  assert.equal(isLocalDesktopAttachment(phoneAttachment), false);
  assert.throws(
    () =>
      assertShapedCapabilityMutationAllowed({
        localHost: isLocalDesktopAttachment(phoneAttachment),
        params: { uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }] },
      }),
    /local Desktop Host/u,
  );
  assert.equal(
    isLocalDesktopAttachment({ attachmentScopeKind: "local", clientMode: "desktop-continuous" }),
    true,
  );
  assert.equal(
    isLocalDesktopAttachment({ attachmentScopeKind: "remote", clientMode: "desktop-continuous" }),
    false,
  );
});

test("the actual non-local management service rejects shaped mutations before the agent call", async () => {
  const calls: unknown[] = [];
  const result = {
    capability: { protocolVersion: 2, supported: true },
    diagnostics: [],
    state: { capabilities: [], epoch: 0, pluginId: "sample@picode-local" },
  };
  const zcodeAgentService = {
    grantPluginCapabilities: async (params: unknown) => {
      calls.push(params);
      return result;
    },
    revokePluginCapabilities: async (params: unknown) => {
      calls.push(params);
      return result;
    },
  };
  const service = guardPluginManagementShapedMutations(
    createPluginManagementService({ zcodeAgentService: zcodeAgentService as never }),
    { localHost: false },
  );
  const shapedGrant = {
    expectedInstallDigest: "a".repeat(64),
    expectedInstallIdentity: "b".repeat(64),
    pluginId: "sample@picode-local",
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session" as const, version: 1 }],
    workspacePath: "/workspace",
  };
  await assert.rejects(
    service.grantPluginCapabilities(shapedGrant),
    new RegExp(SHAPED_CAPABILITY_LOCAL_ONLY_MESSAGE.slice(0, 32)),
  );
  assert.equal(calls.length, 0);
  await assert.rejects(
    service.revokePluginCapabilities({
      pluginId: "sample@picode-local",
      protocolVersion: 2,
      uiCapabilityIds: ["session.read"],
      workspacePath: "/workspace",
    }),
    new RegExp(SHAPED_CAPABILITY_LOCAL_ONLY_MESSAGE.slice(0, 32)),
  );
  assert.equal(calls.length, 0);

  // legacy kind 请求照旧落到 agent，不被 shaped 边界连带拒绝。
  assert.equal(
    await service.grantPluginCapabilities({
      capabilities: ["ask"],
      pluginId: "sample@picode-local",
      workspacePath: "/workspace",
    }),
    result,
  );
  await service.revokePluginCapabilities({
    capabilities: ["ask"],
    pluginId: "sample@picode-local",
    workspacePath: "/workspace",
  });
  assert.equal(calls.length, 2);
});
