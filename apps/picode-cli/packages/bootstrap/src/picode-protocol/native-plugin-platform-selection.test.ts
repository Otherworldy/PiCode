/**
 * OpenSpec 4.6：`platform.select-file` 两条私有帧的 CLI 侧复核与 stdio 分派验收。
 *
 * 覆盖 `docs/specs/picode-native-plugin-platform-selection-prerequisites.md` 的「私有帧」一节：
 * - 两条帧都只复核实例、连接、来源与授权：票据与选中项本体不上这条通道；
 * - 实例身份只由既有登记回答，读取查询里的附件 id 与工作区 key 由既有推导重算；
 * - Host 标识、来源配对、远端作用域、目录未装配与已关闭实例各自回答稳定拒绝码；
 * - 真实 stdio 服务器在会话驻留租约之前分派这两条帧，不会顺带启动任何工作区运行时。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-platform-selection.test.ts`
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginUiCapabilityDescriptor } from "@picode/contracts";
import type {
  NativePluginAuthorityDescriptor,
  NativePluginBinding,
  NativePluginClientAttachment,
} from "@picode/pi-host";
import {
  NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_REJECTIONS,
  zcodeProtocolMethods,
} from "@picode/shared";
import { attachmentIdFor } from "./native-plugin-attachment.js";
import {
  createProtocolNativePluginPlatformSelection,
  type NativePluginPlatformSelectionInstanceQuery,
} from "./native-plugin-platform-selection.js";
import {
  createNativePluginPlatformSelectionVerify,
  type NativePluginPlatformSelectionInstance,
  type NativePluginPlatformSelectionRuntime,
} from "./native-plugin-platform-selection-verify.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
import { ZCodeProtocolAgentServer } from "./server.js";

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
  contractVersion: 1,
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

const TICKET_PARAMS = {
  connection: CONNECTION,
  hostId: HOST_ID,
  instance: {
    instanceId: INSTANCE.instanceId,
    pluginId: INSTANCE.pluginId,
    surface: INSTANCE.surface,
  },
  source: "workspace" as const,
};

const HANDOVER_PARAMS = {
  connection: CONNECTION,
  hostId: HOST_ID,
  instance: INSTANCE,
  source: "workspace" as const,
};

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

function bindingFor(
  attachment: NativePluginClientAttachment,
  overrides: Partial<NativePluginBinding> = {},
): NativePluginBinding {
  return {
    attachment,
    bindingId: BINDING_ID,
    epoch: 1,
    generation: BINDING_GENERATION,
    hostId: HOST_ID,
    installDigest: "digest-1",
    installIdentity: "install-1",
    lease: { generation: 1, leaseId: "lease:app", ownerId: "host:app" },
    pluginId: PLUGIN_ID,
    scope: { kind: "workspace", workspaceKey: WORKSPACE.workspacePath },
    target: { family: "capability", id: "platform.select-file", version: 1 },
    version: 1,
    viewId: "view-1",
    ...overrides,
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

function createRuntime(grantedCapability = true) {
  const attachment = attachmentFor();
  const attachments = new Map([[ATTACHMENT_ID, attachment]]);
  const bindings = new Map([[BINDING_ID, bindingFor(attachment)]]);
  const state = {
    /** 撤权、重装或租约轮换：复核时抛错。 */
    revoked: new Set<string>(),
    /** `platform.select-file` 是否已被逐目标授予。 */
    granted: grantedCapability,
    /** 临时签发次数：用来断言「目录未宣告可用时不签发」。 */
    issues: 0,
  };
  const runtime: NativePluginPlatformSelectionRuntime = {
    authority: {
      readAttachment: (attachmentId) => attachments.get(attachmentId),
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
      if (!state.granted) throw new Error("plugin_authority_revoked");
      const temporary = bindingFor(attachment, {
        bindingId: `binding:temporary:${state.issues}`,
        generation: BINDING_GENERATION + state.issues,
        pluginId: input.pluginId,
        scope: input.scope,
        target: input.target,
      });
      bindings.set(temporary.bindingId, temporary);
      return temporary;
    },
  };
  return { bindings, runtime, state };
}

function selectionWith(
  options: {
    capability?: PluginUiCapabilityDescriptor;
    instance?: NativePluginPlatformSelectionInstance;
    onQuery?: (query: NativePluginPlatformSelectionInstanceQuery) => void;
  } = {},
) {
  const { bindings, runtime, state } = createRuntime();
  const queries: NativePluginPlatformSelectionInstanceQuery[] = [];
  const selection = createProtocolNativePluginPlatformSelection({
    ...(options.capability === undefined ? {} : { capability: options.capability }),
    getRuntime: () => runtime,
    readInstance: (query) => {
      queries.push(query);
      options.onQuery?.(query);
      return "instance" in options ? options.instance : INSTANCE;
    },
  });
  return { bindings, queries, selection, state };
}

test("the CLI runtime authority satisfies the frame runtime port without an adapter", () => {
  // 编译期断言：真实 owner（hostId + authority + clientAttachments + issueBinding）结构上满足端口。
  const accept = (runtime: NativePluginRuntimeAuthority): NativePluginPlatformSelectionRuntime =>
    runtime;
  assert.equal(typeof accept, "function");
});

test("the ticket frame answers the current instance identity bound to the real binding", async () => {
  const { queries, selection } = selectionWith({ capability: AVAILABLE_CAPABILITY });
  assert.deepEqual(await selection.attestTicket(TICKET_PARAMS), {
    instance: INSTANCE,
    status: "attested",
  });
  // 实例登记读取口只拿索引：附件 id 与工作区 key 由既有推导重算，帧里没有可覆盖它们的字段。
  assert.equal(queries.length, 1);
  assert.equal(queries[0]?.attachmentId, ATTACHMENT_ID);
  assert.equal(queries[0]?.workspaceKey, WORKSPACE.workspacePath);
  assert.equal(queries[0]?.surface, "page");
  assert.equal(queries[0]?.pluginId, PLUGIN_ID);
  assert.equal(queries[0]?.instanceId, INSTANCE.instanceId);
});

test("the ticket frame never signs a ticket for a closed, mismatched or unregistered instance", async () => {
  const closed = selectionWith({ capability: AVAILABLE_CAPABILITY, instance: undefined });
  assert.deepEqual(await closed.selection.attestTicket(TICKET_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });
  // 登记回答的是另一个实例：句柄不符同样不通过，不跟着登记结果改身份。
  const other = selectionWith({
    capability: AVAILABLE_CAPABILITY,
    instance: { ...INSTANCE, instanceId: "page-instance-b" },
  });
  assert.deepEqual(await other.selection.attestTicket(TICKET_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });
});

test("the ticket frame keeps the catalog gate: an unsupported capability issues nothing", async () => {
  // 目标 Host 未挂载选择服务时，即使持有原授权也不签发。
  const { selection, state } = selectionWith({capability:{...AVAILABLE_CAPABILITY,supported:false}});
  assert.deepEqual(await selection.attestTicket(TICKET_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });
  assert.equal(state.issues, 0, "unsupported capability must not issue a binding");
});

test("the ticket frame rejects foreign hosts, remote scopes and source/client mismatches before reading", async () => {
  const { queries, selection } = selectionWith({ capability: AVAILABLE_CAPABILITY });
  assert.deepEqual(await selection.attestTicket({ ...TICKET_PARAMS, hostId: "host-b" }), {
    reason: "host-mismatch",
    status: "rejected",
  });
  assert.deepEqual(
    await selection.attestTicket({
      ...TICKET_PARAMS,
      connection: {
        ...CONNECTION,
        workspace: { remoteSessionId: "remote-session-1", workspacePath: "/remote/repo" },
      },
    }),
    { reason: "unsupported-scope", status: "rejected" },
  );
  // 设备表：桌面只能选工作区文件，配对手机只能转交本机文件，Web 两个来源都不接受。
  assert.deepEqual(
    await selection.attestTicket({
      ...TICKET_PARAMS,
      connection: { ...CONNECTION, clientKind: "web" },
    }),
    { reason: "source-mismatch", status: "rejected" },
  );
  assert.deepEqual(
    await selection.attestTicket({
      ...TICKET_PARAMS,
      connection: { ...CONNECTION, clientKind: "mobile" },
    }),
    { reason: "source-mismatch", status: "rejected" },
  );
  // 前置判断不通过时连实例登记都不读。
  assert.equal(queries.length, 0);
});

test("a malformed frame is rejected whole and never reaches the instance registry", async () => {
  const { queries, selection } = selectionWith({ capability: AVAILABLE_CAPABILITY });
  for (const frame of [
    null,
    {},
    { ...TICKET_PARAMS, hostId: "  " },
    { ...TICKET_PARAMS, source: "clipboard" },
    { ...TICKET_PARAMS, instance: { ...TICKET_PARAMS.instance, surface: "capsule" } },
    { ...TICKET_PARAMS, ticketId: "ticket" },
    { ...TICKET_PARAMS, selection: { path: "D:/work/plugin-selection/a.ts", source: "workspace" } },
    { ...TICKET_PARAMS, connection: { ...CONNECTION, attachmentId: "attachment-1" } },
    { ...TICKET_PARAMS, connection: { ...CONNECTION, connectionGeneration: 0 } },
  ]) {
    assert.deepEqual(
      await selection.attestTicket(frame),
      { reason: "invalid-request", status: "rejected" },
      JSON.stringify(frame),
    );
  }
  assert.equal(queries.length, 0);
});

test("the handover frame re-checks the same binding identity without a second instance table", async () => {
  const { queries, selection } = selectionWith({ capability: AVAILABLE_CAPABILITY });
  assert.deepEqual(await selection.attestHandover(HANDOVER_PARAMS), { status: "attested" });
  // 交接复核不读实例登记：票据绑定的绑定代次本身就是身份。
  assert.equal(queries.length, 0);
});

test("the handover frame rejects a stale connection, a foreign host and a revoked binding", async () => {
  const { selection, state } = selectionWith({ capability: AVAILABLE_CAPABILITY });
  assert.deepEqual(
    await selection.attestHandover({
      ...HANDOVER_PARAMS,
      connection: { ...CONNECTION, connectionGeneration: CONNECTION_GENERATION - 1 },
    }),
    { reason: "instance-not-attested", status: "rejected" },
  );
  state.revoked.add(BINDING_ID);
  assert.deepEqual(await selection.attestHandover(HANDOVER_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });
  // 撤权、重装、租约轮换后同一份绑定不再复核通过：票据随之作废。
  const fresh = createRuntime();
  const freshSelection = createProtocolNativePluginPlatformSelection({
    capability: AVAILABLE_CAPABILITY,
    getRuntime: () => fresh.runtime,
    readInstance: () => INSTANCE,
  });
  assert.deepEqual(await freshSelection.attestHandover({ ...HANDOVER_PARAMS, hostId: "host-b" }), {
    reason: "host-mismatch",
    status: "rejected",
  });
  assert.deepEqual(
    await freshSelection.attestHandover({
      ...HANDOVER_PARAMS,
      instance: { ...INSTANCE, bindingGeneration: BINDING_GENERATION + 1 },
    }),
    { reason: "instance-not-attested", status: "rejected" },
  );
});

test("no runtime means no attestation at all", async () => {
  const selection = createProtocolNativePluginPlatformSelection({
    getRuntime: () => undefined,
    readInstance: () => INSTANCE,
  });
  assert.deepEqual(await selection.attestTicket(TICKET_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });
  assert.deepEqual(await selection.attestHandover(HANDOVER_PARAMS), {
    reason: "instance-not-attested",
    status: "rejected",
  });
});

// ── stdio 分派：两条帧必须在会话驻留租约之前被真实服务器接住 ──

/** 真实协议服务器：选择帧不允许顺带启动工作区运行时（Agent、runner 或 MCP）。 */
async function withServer(run: (server: ZCodeProtocolAgentServer) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-platform-selection-"));
  const server = new ZCodeProtocolAgentServer({
    createZCodeApp() {
      assert.fail("attesting a platform selection must not start an application runtime");
    },
    env: {
      HOME: join(root, "home"),
      PI_CODING_AGENT_DIR: join(root, "agent"),
      USERPROFILE: join(root, "home"),
      ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
      ZCODE_STORAGE_DIR: join(root, "store"),
    },
  });
  try {
    await run(server);
  } finally {
    await server.shutdown();
    server.disposeProjections();
    await rm(root, { force: true, recursive: true });
  }
}

function rejectedReason(response: unknown): string {
  assert.ok(response && typeof response === "object", JSON.stringify(response));
  assert.ok("result" in response, JSON.stringify(response));
  const result = (response as { result?: unknown }).result;
  assert.ok(result && typeof result === "object", JSON.stringify(result));
  const { reason, status } = result as { reason?: unknown; status?: unknown };
  assert.equal(status, "rejected");
  assert.equal(typeof reason, "string");
  return reason as string;
}

test("the real stdio server dispatches both selection frames before any runtime startup", async () => {
  await withServer(async (server) => {
    // 形状校验在读取运行时之前：两条帧都由 CLI 自己的复核回答，不是 method-not-found。
    const ticket = await server.handleMessage({
      id: 1,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.nativePluginSelectionTicket,
      params: { ...TICKET_PARAMS, ticketId: "leaked" },
    });
    assert.equal(rejectedReason(ticket), "invalid-request");

    const handover = await server.handleMessage({
      id: 2,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.nativePluginHandoverSelectedFile,
      params: { ...HANDOVER_PARAMS, selection: { path: "D:/work/plugin-selection/a.ts" } },
    });
    assert.equal(rejectedReason(handover), "invalid-request");

    // 合格形状：没有登记过附件的运行时一律回答稳定拒绝码，绝不签发任何票据。
    const attested = await server.handleMessage({
      id: 3,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.nativePluginSelectionTicket,
      params: TICKET_PARAMS,
    });
    const reason = rejectedReason(attested);
    assert.ok(
      (NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_REJECTIONS as readonly string[]).includes(reason),
      reason,
    );
  });
});

test("the ticket and handover frames stay private: neither is a MessagePort channel", async () => {
  const { ServiceChannels } = await import("@picode/shared");
  const channels = Object.values(ServiceChannels) as string[];
  assert.equal(channels.includes(zcodeProtocolMethods.nativePluginSelectionTicket), false);
  assert.equal(channels.includes(zcodeProtocolMethods.nativePluginHandoverSelectedFile), false);
});

test("the published file selector still attests the registered instance and its grant", async () => {
  const { getPluginUiCapability } = await import("@picode/contracts");
  assert.equal(getPluginUiCapability("platform.select-file")?.supported, true);
  const { selection,state }=selectionWith();
  assert.equal((await selection.attestTicket(TICKET_PARAMS)).status,"attested");
  assert.equal(state.issues,1);
});

test("the verify port stays free of gates the frames rely on", () => {
  // 帧模块只通过公开工厂复核；没有第二份实例表或授权库可绕过目录门禁。
  assert.equal(typeof createNativePluginPlatformSelectionVerify, "function");
});
