/**
 * OpenSpec 4.6：受控打开授权帧的 CLI 侧复核验收。
 *
 * 覆盖 `docs/specs/picode-native-plugin-open-workspace-file.md` 的「打开授权」一节：
 * - 帧里只有 `{hostId, connection, instance身份}`：没有 `referenceId`、路径或工作区 key；
 * - 授权看的是独立能力 `platform.open-workspace-file`，`platform.select-file` 的授予不能替代它；
 * - 目录未装配（`supported: false`）时不授权，且不签发临时绑定；
 * - 与选择帧同一套前置：本 Host、本机作用域、桌面客户端、活实例与当前附件代次。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-open.test.ts`
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getPluginUiCapability,
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  type PluginUiCapabilityDescriptor,
} from "@picode/contracts";
import type {
  NativePluginAuthorityDescriptor,
  NativePluginBinding,
  NativePluginClientAttachment,
} from "@picode/pi-host";
import { zcodeProtocolMethods } from "@picode/shared";
import { attachmentIdFor } from "./native-plugin-attachment.js";
import {
  createProtocolNativePluginPlatformSelection,
  type NativePluginPlatformSelectionInstanceQuery,
} from "./native-plugin-platform-selection.js";
import type {
  NativePluginPlatformSelectionInstance,
  NativePluginPlatformSelectionRuntime,
} from "./native-plugin-platform-selection-verify.js";

const HOST_ID = "host-a";
const PLUGIN_ID = "plugin-a";
const CONNECTION_ID = "connection-1";
const BINDING_ID = "binding:plugin-a:1";
const BINDING_GENERATION = 4;
const CONNECTION_GENERATION = 7;
const WORKSPACE = { workspacePath: "D:/work/plugin-open" };
const ATTACHMENT_ID = attachmentIdFor(CONNECTION_ID, WORKSPACE);

/** 目录宣告可用时的打开能力项：只在本测试里验证「可用后仍需逐目标授予」。 */
const AVAILABLE_OPEN_CAPABILITY: PluginUiCapabilityDescriptor = {
  access: "read",
  contractVersion: 1,
  id: PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  scope: "workspace",
  supported: true,
};

/** 选择能力的目录项：它的授予不得让打开通过。 */
const AVAILABLE_SELECT_CAPABILITY: PluginUiCapabilityDescriptor = {
  access: "read",
  contractVersion: 1,
  id: PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  scope: "workspace",
  supported: true,
};

const INSTANCE: NativePluginPlatformSelectionInstance = {
  bindingGeneration: BINDING_GENERATION,
  bindingId: BINDING_ID,
  instanceId: "page-instance-a",
  pluginId: PLUGIN_ID,
  surface: "page",
};

const CONNECTION = {
  clientKind: "desktop" as const,
  connectionAttachmentId: CONNECTION_ID,
  connectionGeneration: CONNECTION_GENERATION,
  workspace: WORKSPACE,
};

const OPEN_PARAMS = { connection: CONNECTION, hostId: HOST_ID, instance: INSTANCE };

function attachmentFor(
  overrides: Partial<NativePluginClientAttachment> = {},
): NativePluginClientAttachment {
  return {
    attachmentId: ATTACHMENT_ID,
    generation: 3,
    hostId: HOST_ID,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: WORKSPACE.workspacePath,
    ...overrides,
  };
}

function bindingFor(attachment: NativePluginClientAttachment): NativePluginBinding {
  return {
    attachment,
    bindingId: BINDING_ID,
    epoch: 1,
    generation: BINDING_GENERATION,
    hostId: HOST_ID,
    installDigest: "digest-1",
    installIdentity: "install-1",
    lease: { generation: 1, leaseId: "lease:workspace", ownerId: "host:workspace" },
    pluginId: PLUGIN_ID,
    scope: { kind: "workspace", workspaceKey: WORKSPACE.workspacePath },
    target: { family: "capability", id: AVAILABLE_OPEN_CAPABILITY.id, version: 1 },
    version: 1,
    viewId: "view-1",
  };
}

const DESCRIPTOR: NativePluginAuthorityDescriptor = {
  epoch: 1,
  granted: true,
  installDigest: "digest-1",
  installIdentity: "install-1",
  pluginId: PLUGIN_ID,
  viewId: "view-1",
};

/**
 * 授权 owner 的替身：只回答两条帧读到的事实——活附件、活绑定与逐目标授予。
 * `grantedTargets` 是能力 ID 集合，用来断言「选择授权不会让打开通过」。
 */
function createRuntime(grantedTargets: readonly string[] = [AVAILABLE_OPEN_CAPABILITY.id]) {
  const attachment = attachmentFor();
  const bindings = new Map([[BINDING_ID, bindingFor(attachment)]]);
  const state = {
    /** 临时签发次数：用来断言「目录未宣告可用时不签发」。 */
    issues: 0,
    /** 撤权、重装或租约轮换：复核时抛错。 */
    revoked: new Set<string>(),
    /** 临时签发的目标（能力 ID）：用来断言逐目标授权。 */
    targets: [] as string[],
  };
  const runtime: NativePluginPlatformSelectionRuntime = {
    authority: {
      readAttachment: (attachmentId) =>
        attachmentId === ATTACHMENT_ID ? attachment : undefined,
      readBinding: (bindingId) => bindings.get(bindingId),
      releaseBinding: (bindingId) => bindings.delete(bindingId),
      verifyBinding: (binding) => {
        const issued = bindings.get(binding.bindingId);
        if (!issued || issued.generation !== binding.generation) throw new Error("not-issued");
        if (state.revoked.has(binding.bindingId)) throw new Error("plugin_authority_revoked");
        return DESCRIPTOR;
      },
    },
    clientAttachments: {
      readConnectionGeneration: (attachmentId) =>
        attachmentId === ATTACHMENT_ID ? CONNECTION_GENERATION : undefined,
    },
    hostId: HOST_ID,
    issueBinding: (input) => {
      state.issues += 1;
      state.targets.push(input.target.id);
      if (!grantedTargets.includes(input.target.id)) throw new Error("plugin_authority_revoked");
      const temporary = {
        ...bindingFor(attachment),
        bindingId: `binding:temporary:${state.issues}`,
        generation: BINDING_GENERATION + state.issues,
        pluginId: input.pluginId,
        scope: input.scope,
        target: input.target,
      } satisfies NativePluginBinding;
      bindings.set(temporary.bindingId, temporary);
      return temporary;
    },
  };
  return { bindings, runtime, state };
}

function selectionWith(
  options: {
    grantedTargets?: readonly string[];
    openCapability?: PluginUiCapabilityDescriptor;
    onQuery?: (query: NativePluginPlatformSelectionInstanceQuery) => boolean;
  } = {},
) {
  const { bindings, runtime, state } = createRuntime(options.grantedTargets);
  const queries: NativePluginPlatformSelectionInstanceQuery[] = [];
  const selection = createProtocolNativePluginPlatformSelection({
    getRuntime: () => runtime,
    ...(options.openCapability === undefined ? {} : { openCapability: options.openCapability }),
    readInstance: (query) => {
      queries.push(query);
      return options.onQuery?.(query) === false ? undefined : INSTANCE;
    },
  });
  return { bindings, queries, selection, state };
}

test("a disabled catalog entry cannot issue an opening binding", () => {
  assert.equal(
    getPluginUiCapability(PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY)?.supported,
    true,
  );
  const { selection, state } = selectionWith({ openCapability: { ...AVAILABLE_OPEN_CAPABILITY, supported: false } });
  return selection.attestOpen(OPEN_PARAMS).then((result) => {
    assert.deepEqual(result, { reason: "instance-not-attested", status: "rejected" });
    assert.equal(state.issues, 0, "unsupported capability must not issue a binding");
  });
});

test("an available open capability still needs its own target grant", async () => {
  const { selection, state } = selectionWith({
    grantedTargets: [],
    openCapability: AVAILABLE_OPEN_CAPABILITY,
  });
  assert.deepEqual(await selection.attestOpen(OPEN_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });
  // 逐目标授权的临时签发确实发生过（被拒在复核），但目标只能是打开能力。
  assert.deepEqual(state.targets, [PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY]);
});

test("a platform.select-file grant never authorizes opening", async () => {
  // 只授予选择能力：打开必须仍然被拒，两条能力互不隐含。
  const { selection } = selectionWith({
    grantedTargets: [PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY],
    openCapability: AVAILABLE_OPEN_CAPABILITY,
  });
  assert.deepEqual(await selection.attestOpen(OPEN_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });
});

test("a granted open capability authorizes exactly once and releases the temporary binding", async () => {
  const { bindings, selection, state } = selectionWith({
    openCapability: AVAILABLE_OPEN_CAPABILITY,
  });
  assert.deepEqual(await selection.attestOpen(OPEN_PARAMS), { status: "authorized" });
  assert.equal(state.issues, 1);
  assert.deepEqual(state.targets, [PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY]);
  // 临时绑定在返回前已归还：除实例自己的绑定外没有留下第二份授权状态。
  assert.deepEqual([...bindings.keys()], [BINDING_ID]);
});

test("the open frame rechecks the exact app page and carries no reference or path", async () => {
  const { queries, selection } = selectionWith({ openCapability: AVAILABLE_OPEN_CAPABILITY });
  assert.deepEqual(await selection.attestOpen(OPEN_PARAMS), { status: "authorized" });
  assert.equal(queries.length, 1);
  assert.equal(queries[0]?.requireOpenDeclaration, true);
  assert.equal(queries[0]?.instanceId, INSTANCE.instanceId);

  for (const forged of [
    { ...OPEN_PARAMS, referenceId: "A".repeat(43) },
    { ...OPEN_PARAMS, path: "D:/work/plugin-open/a.ts" },
    { ...OPEN_PARAMS, workspaceKey: WORKSPACE.workspacePath },
    { ...OPEN_PARAMS, bindingId: "forged" },
    { ...OPEN_PARAMS, source: "workspace" },
    { ...OPEN_PARAMS, connection: { ...CONNECTION, attachmentId: "attachment-1" } },
  ]) {
    assert.deepEqual(
      await selection.attestOpen(forged),
      { reason: "invalid-request", status: "rejected" },
      JSON.stringify(forged),
    );
  }
});

test("a live page missing its own declaration cannot open despite a plugin-level grant", async () => {
  const { selection, state } = selectionWith({
    openCapability: AVAILABLE_OPEN_CAPABILITY,
    onQuery: (query) => query.requireOpenDeclaration !== true,
  });
  assert.deepEqual(await selection.attestOpen(OPEN_PARAMS), {
    reason: "instance-not-attested", status: "rejected",
  });
  assert.equal(state.issues, 0);
});

test("foreign hosts, remote scopes and non-desktop clients are rejected before the grant", async () => {
  const { queries, selection, state } = selectionWith({
    openCapability: AVAILABLE_OPEN_CAPABILITY,
  });
  assert.deepEqual(await selection.attestOpen({ ...OPEN_PARAMS, hostId: "host-b" }), {
    reason: "host-mismatch",
    status: "rejected",
  });
  assert.deepEqual(
    await selection.attestOpen({
      ...OPEN_PARAMS,
      connection: {
        ...CONNECTION,
        workspace: { remoteSessionId: "remote-session-1", workspacePath: "/remote/repo" },
      },
    }),
    { reason: "unsupported-scope", status: "rejected" },
  );
  // 手机与 Web 到不了工作区宿主的系统默认应用：连逐目标授予都不尝试。
  for (const clientKind of ["mobile", "web"] as const) {
    assert.deepEqual(
      await selection.attestOpen({ ...OPEN_PARAMS, connection: { ...CONNECTION, clientKind } }),
      { reason: "source-mismatch", status: "rejected" },
    );
  }
  assert.equal(queries.length, 0);
  assert.equal(state.issues, 0);
});

test("revoked, replaced or stale identities never authorize an open", async () => {
  const revoked = selectionWith({ openCapability: AVAILABLE_OPEN_CAPABILITY });
  revoked.state.revoked.add(BINDING_ID);
  assert.deepEqual(await revoked.selection.attestOpen(OPEN_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });

  // 绑定代次前进（实例重签）后旧身份不再成立。
  const replaced = selectionWith({ openCapability: AVAILABLE_OPEN_CAPABILITY });
  assert.deepEqual(
    await replaced.selection.attestOpen({
      ...OPEN_PARAMS,
      instance: { ...INSTANCE, bindingGeneration: BINDING_GENERATION + 1 },
    }),
    { reason: "instance-not-attested", status: "rejected" },
  );

  // 旧连接代次：不是该附件的当前值。
  const stale = selectionWith({ openCapability: AVAILABLE_OPEN_CAPABILITY });
  assert.deepEqual(
    await stale.selection.attestOpen({
      ...OPEN_PARAMS,
      connection: { ...CONNECTION, connectionGeneration: CONNECTION_GENERATION - 1 },
    }),
    { reason: "instance-not-attested", status: "rejected" },
  );
});

test("a frame answering without shape only ever returns a stable rejection", async () => {
  const selection = createProtocolNativePluginPlatformSelection({
    getRuntime: () => undefined,
    readInstance: () => INSTANCE,
  });
  // 没有运行时：不授权，也不发任何帧。
  assert.deepEqual(await selection.attestOpen(OPEN_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });

  const shaped = selectionWith({ openCapability: AVAILABLE_OPEN_CAPABILITY }).selection;
  for (const frame of [null, {}, { hostId: "  " }, { hostId: HOST_ID }]) {
    assert.deepEqual(
      await shaped.attestOpen(frame),
      { reason: "invalid-request", status: "rejected" },
      JSON.stringify(frame),
    );
  }
});

test("the open authorization frame stays private", async () => {
  const { ServiceChannels } = await import("@picode/shared");
  const channels = Object.values(ServiceChannels) as string[];
  assert.equal(
    channels.includes(zcodeProtocolMethods.nativePluginOpenWorkspaceFileAuthorization),
    false,
  );
});
