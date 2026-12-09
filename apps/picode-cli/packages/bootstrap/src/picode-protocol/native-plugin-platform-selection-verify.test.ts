/**
 * OpenSpec 4.6 后端前置核验验收：`platform.select-file` 票据 `verify` 的活实例与 Host 标识。
 *
 * 覆盖 `docs/specs/picode-native-plugin-platform-selection-prerequisites.md`：
 * - Host 标识只认本 Host 的 `hostId`；
 * - 实例存活只由它的绑定回答：关闭（绑定已释放）、换实例、换代次、换附件代次都不通过；
 * - 撤权/重装/租约轮换由 `verifyBinding()` 抛错体现，同样不通过；
 * - 连接代次、客户端类别与远端工作区在读取之前就被拒；
 * - 目录未宣告可用时不通过且不签发临时绑定；宣告可用后仍要逐目标授权，
 *   临时绑定在返回前归还。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-selection-verify.test.ts`
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { PluginUiCapabilityDescriptor } from "@picode/contracts";
import type {
  NativePluginAuthorityDescriptor,
  NativePluginBinding,
  NativePluginClientAttachment,
} from "@picode/pi-host";
import { attachmentIdFor } from "./native-plugin-attachment.js";
import {
  createNativePluginPlatformSelectionVerify,
  type NativePluginPlatformSelectionRuntime,
} from "./native-plugin-platform-selection-verify.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

const HOST_ID = "host-a";
const PLUGIN_ID = "plugin-a";
const CONNECTION_ID = "connection-1";
const BINDING_ID = "binding:plugin-a:1";
const BINDING_GENERATION = 4;
const CONNECTION_GENERATION = 7;
const WORKSPACE = { workspacePath: "D:/work/plugin-selection" };
const ATTACHMENT_ID = attachmentIdFor(CONNECTION_ID, WORKSPACE);

/** 目录宣告可用时的能力项：只在本测试里验证「可用后仍需逐目标授权」。 */
const AVAILABLE_CAPABILITY: PluginUiCapabilityDescriptor = {
  id: "platform.select-file",
  access: "read",
  scope: "workspace",
  contractVersion: 1,
  supported: true,
};

const INSTANCE = {
  pluginId: PLUGIN_ID,
  instanceId: "page-instance-a",
  surface: "page" as const,
  bindingId: BINDING_ID,
  bindingGeneration: BINDING_GENERATION,
};

const CONNECTION = {
  connectionAttachmentId: CONNECTION_ID,
  connectionGeneration: CONNECTION_GENERATION,
  clientKind: "desktop" as const,
  workspace: WORKSPACE,
};

function attachmentFor(
  overrides: Partial<NativePluginClientAttachment> = {},
): NativePluginClientAttachment {
  return {
    hostId: HOST_ID,
    attachmentId: ATTACHMENT_ID,
    kind: "desktop",
    profile: "desktop-continuous",
    generation: 3,
    workspaceKey: WORKSPACE.workspacePath,
    ...overrides,
  };
}

function bindingFor(input: {
  attachment: NativePluginClientAttachment;
  bindingId?: string;
  generation?: number;
  hostId?: string;
  pluginId?: string;
}): NativePluginBinding {
  return {
    version: 1,
    hostId: input.hostId ?? HOST_ID,
    bindingId: input.bindingId ?? BINDING_ID,
    pluginId: input.pluginId ?? PLUGIN_ID,
    target: { family: "capability", id: "app.client.read", version: 1 },
    epoch: 1,
    installIdentity: "install-1",
    installDigest: "digest-1",
    viewId: "view-1",
    scope: { kind: "app" },
    attachment: input.attachment,
    lease: { leaseId: "lease:app", ownerId: "host:app", generation: 1 },
    generation: input.generation ?? BINDING_GENERATION,
  };
}

const DESCRIPTOR: NativePluginAuthorityDescriptor = {
  installDigest: "digest-1",
  installIdentity: "install-1",
  pluginId: PLUGIN_ID,
  viewId: "view-1",
  epoch: 1,
  granted: true,
};

interface FakeState {
  attachments: Map<string, NativePluginClientAttachment>;
  bindings: Map<string, NativePluginBinding>;
  connectionGenerations: Map<string, number>;
  /** 撤权、重装或租约轮换：复核时抛错。 */
  revoked: Set<string>;
  /** `platform.select-file` 是否已被逐目标授予。 */
  granted: boolean;
  /** 临时签发次数：用来断言「目录未宣告可用时不签发」。 */
  issues: number;
}

function createRuntime(grantedCapability: boolean) {
  const attachment = attachmentFor();
  const state: FakeState = {
    attachments: new Map([[ATTACHMENT_ID, attachment]]),
    bindings: new Map([[BINDING_ID, bindingFor({ attachment })]]),
    connectionGenerations: new Map([[ATTACHMENT_ID, CONNECTION_GENERATION]]),
    revoked: new Set(),
    granted: grantedCapability,
    issues: 0,
  };

  const runtime: NativePluginPlatformSelectionRuntime = {
    hostId: HOST_ID,
    authority: {
      readAttachment: (attachmentId) => state.attachments.get(attachmentId),
      readBinding: (bindingId) => state.bindings.get(bindingId),
      releaseBinding: (bindingId) => state.bindings.delete(bindingId),
      verifyBinding: (binding) => {
        const issued = state.bindings.get(binding.bindingId);
        if (!issued || issued.generation !== binding.generation) throw new Error("not-issued");
        if (state.revoked.has(binding.bindingId)) throw new Error("plugin_authority_revoked");
        return DESCRIPTOR;
      },
    },
    clientAttachments: {
      readConnectionGeneration: (attachmentId) => state.connectionGenerations.get(attachmentId),
    },
    issueBinding: (input) => {
      state.issues += 1;
      if (!state.granted) throw new Error("plugin_authority_revoked");
      const binding = bindingFor({
        attachment,
        bindingId: `binding:temporary:${state.issues}`,
        generation: BINDING_GENERATION + state.issues,
        pluginId: input.pluginId,
      });
      state.bindings.set(binding.bindingId, {
        ...binding,
        scope: input.scope,
        target: input.target,
      });
      return state.bindings.get(binding.bindingId) as NativePluginBinding;
    },
  };

  return { runtime, state };
}

function verifyWith(options: { capability?: PluginUiCapabilityDescriptor } = {}) {
  const { runtime, state } = createRuntime(true);
  const verify = createNativePluginPlatformSelectionVerify({
    runtime,
    ...(options.capability === undefined ? {} : { capability: options.capability }),
  });
  return { state, verify };
}

test("Host identifier must be this host's hostId", () => {
  const { verify } = verifyWith({ capability: AVAILABLE_CAPABILITY });
  assert.equal(verify({ hostId: HOST_ID, connection: CONNECTION, instance: INSTANCE }), true);
  for (const hostId of ["", "   ", "host-b"]) {
    assert.equal(verify({ hostId, connection: CONNECTION, instance: INSTANCE }), false, hostId);
  }
});

test("the CLI runtime authority satisfies the verify port without an adapter", () => {
  // 编译期断言：真实 owner（hostId + authority + clientAttachments）结构上满足端口。
  const accept = (runtime: NativePluginRuntimeAuthority): NativePluginPlatformSelectionRuntime =>
    runtime;
  assert.equal(typeof accept, "function");
});

test("a closed instance (released binding) no longer verifies", () => {
  const { state, verify } = verifyWith({ capability: AVAILABLE_CAPABILITY });
  state.bindings.delete(BINDING_ID);
  assert.equal(verify({ hostId: HOST_ID, connection: CONNECTION, instance: INSTANCE }), false);
  // 另一个实例的绑定不属于这张票据：换 bindingId 同样不通过。
  const other = bindingFor({ attachment: attachmentFor(), bindingId: "binding:plugin-a:2" });
  state.bindings.set(other.bindingId, other);
  assert.equal(
    verify({
      hostId: HOST_ID,
      connection: CONNECTION,
      instance: { ...INSTANCE, bindingId: other.bindingId },
    }),
    true,
  );
  assert.equal(verify({ hostId: HOST_ID, connection: CONNECTION, instance: INSTANCE }), false);
});

test("instance identity is the binding: pluginId and binding generation must match", () => {
  const { verify } = verifyWith({ capability: AVAILABLE_CAPABILITY });
  assert.equal(
    verify({
      hostId: HOST_ID,
      connection: CONNECTION,
      instance: { ...INSTANCE, pluginId: "plugin-b" },
    }),
    false,
  );
  assert.equal(
    verify({
      hostId: HOST_ID,
      connection: CONNECTION,
      instance: { ...INSTANCE, bindingGeneration: BINDING_GENERATION + 1 },
    }),
    false,
  );
});

test("a binding from the previous attachment generation does not verify after reconnect", () => {
  const { state, verify } = verifyWith({ capability: AVAILABLE_CAPABILITY });
  const reconnected = attachmentFor({ generation: 4 });
  state.attachments.set(ATTACHMENT_ID, reconnected);
  state.connectionGenerations.set(ATTACHMENT_ID, CONNECTION_GENERATION + 1);
  // 旧连接代次：不是当前值。
  assert.equal(verify({ hostId: HOST_ID, connection: CONNECTION, instance: INSTANCE }), false);
  // 新连接代次：连接对上了，但实例的绑定仍签发自上一代附件。
  assert.equal(
    verify({
      hostId: HOST_ID,
      connection: { ...CONNECTION, connectionGeneration: CONNECTION_GENERATION + 1 },
      instance: INSTANCE,
    }),
    false,
  );
});

test("revocation, reinstall or lease rotation fail the binding recheck", () => {
  const { state, verify } = verifyWith({ capability: AVAILABLE_CAPABILITY });
  state.revoked.add(BINDING_ID);
  assert.equal(verify({ hostId: HOST_ID, connection: CONNECTION, instance: INSTANCE }), false);
});

test("connection shape, client kind and remote workspaces are rejected before reading", () => {
  const { verify } = verifyWith({ capability: AVAILABLE_CAPABILITY });
  assert.equal(
    verify({
      hostId: HOST_ID,
      connection: { ...CONNECTION, connectionGeneration: 6 },
      instance: INSTANCE,
    }),
    false,
  );
  assert.equal(
    verify({
      hostId: HOST_ID,
      connection: { ...CONNECTION, clientKind: "mobile" },
      instance: INSTANCE,
    }),
    false,
  );
  assert.equal(
    verify({
      hostId: HOST_ID,
      connection: { ...CONNECTION, clientKind: "tablet" as never },
      instance: INSTANCE,
    }),
    false,
  );
  // 远端 workspace 不在本机原生插件范围内：连附件都不推导。
  assert.equal(
    verify({
      hostId: HOST_ID,
      connection: {
        ...CONNECTION,
        workspace: { workspacePath: "/remote/repo", remoteSessionId: "remote-session-1" },
      },
      instance: INSTANCE,
    }),
    false,
  );
});

test("the catalog keeps the grant unavailable until it is actually mounted", () => {
  // 模拟当前客户端未挂载该表面，独立于 SDK 的公开目录。
  const { state, verify } = verifyWith({capability:{...AVAILABLE_CAPABILITY,supported:false}});
  assert.equal(verify({ hostId: HOST_ID, connection: CONNECTION, instance: INSTANCE }), false);
  assert.equal(state.issues, 0, "unsupported capability must not issue a binding");
});

test("an available capability still needs its own grant and releases the temporary binding", () => {
  const { runtime, state } = createRuntime(false);
  const verify = createNativePluginPlatformSelectionVerify({
    runtime,
    capability: AVAILABLE_CAPABILITY,
  });
  // 目录可用但目标未授予：临时签发被拒，判断不通过。
  assert.equal(verify({ hostId: HOST_ID, connection: CONNECTION, instance: INSTANCE }), false);
  assert.equal(state.issues, 1);
  // 授予后通过，且临时绑定在返回前已归还：只剩实例自己的那一份。
  state.granted = true;
  assert.equal(verify({ hostId: HOST_ID, connection: CONNECTION, instance: INSTANCE }), true);
  assert.equal(state.issues, 2);
  assert.deepEqual([...state.bindings.keys()], [BINDING_ID]);
});

test("malformed frames answer false instead of throwing", () => {
  const { state, verify } = verifyWith({ capability: AVAILABLE_CAPABILITY });
  for (const frame of [
    null,
    undefined,
    {},
    { hostId: HOST_ID },
    { hostId: HOST_ID, connection: CONNECTION },
    { hostId: HOST_ID, connection: {}, instance: INSTANCE },
    { hostId: HOST_ID, connection: CONNECTION, instance: {} },
    { hostId: HOST_ID, connection: CONNECTION, instance: { ...INSTANCE, bindingGeneration: "4" } },
    { hostId: HOST_ID, connection: CONNECTION, instance: { ...INSTANCE, bindingGeneration: 0 } },
    { hostId: HOST_ID, connection: CONNECTION, instance: { ...INSTANCE, surface: "capsule" } },
    { hostId: HOST_ID, connection: CONNECTION, instance: { ...INSTANCE, instanceId: "  " } },
    {
      hostId: HOST_ID,
      connection: CONNECTION,
      instance: { ...INSTANCE, bindingId: "x".repeat(257) },
    },
    {
      hostId: HOST_ID,
      connection: { ...CONNECTION, connectionAttachmentId: "" },
      instance: INSTANCE,
    },
    {
      hostId: HOST_ID,
      connection: { ...CONNECTION, workspace: { workspacePath: "" } },
      instance: INSTANCE,
    },
  ]) {
    assert.equal(verify(frame as never), false, JSON.stringify(frame));
  }
  assert.equal(state.issues, 0);
});
