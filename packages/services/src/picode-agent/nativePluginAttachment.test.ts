import { Emitter } from "@picode/rpc";
import { zcodeProtocolMethods, type ZCodeWorkspaceRef } from "@picode/shared";
import { expect, it, vi } from "vitest";
import {
  createNativePluginAttachment,
  nativePluginAttachmentClients,
  withNativePluginAttachment,
} from "./nativePluginAttachment.js";
import type { IZCodeAgentService } from "./picodeAgent.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

const workspace: ZCodeWorkspaceRef = { workspacePath: "/fixture", workspaceKey: "/fixture" };
const otherWorkspace: ZCodeWorkspaceRef = {
  workspacePath: "/fixture-two",
  workspaceKey: "/fixture-two",
};

function fakeClient(
  respond: (params: { action: string; attachmentId: string }, method: string) => unknown = () => ({
    status: "ok",
  }),
) {
  const closed = new Emitter<void>();
  const request = vi.fn(async (method: string, params: { action: string; attachmentId: string }) =>
    respond(params, method),
  );
  let disposed = false;
  const client = {
    request,
    onClose: closed.event,
    get isDisposed() {
      return disposed;
    },
  } as unknown as ZCodeProtocolClient;
  return {
    client,
    request,
    close() {
      disposed = true;
      closed.fire();
    },
  };
}

it("uses the real attachment identity for page controls and never registers for resource reads", async () => {
  const target = { workspacePath: workspace.workspacePath };
  const read = {
    kind: "read",
    instanceId: "page-instance",
    token: "A".repeat(43),
    relativePath: "ui/page.js",
  } as const;
  const result = {
    status: "resource",
    contentType: "text/javascript",
    contentLength: 1,
    base64: "eA==",
  };
  const client = fakeClient((frame) => {
    const { kind } = frame as unknown as { kind?: string };
    if (kind === "list") return { status: "listed", pages: [] };
    if (kind === "read") return result;
    return { status: "ok" };
  });
  const base = {} as IZCodeAgentService;
  const open = vi.fn(async () => client.client);
  nativePluginAttachmentClients.set(base, open);
  const facade = createNativePluginAttachment({
    base,
    clientKind: "mobile",
    attachmentId: "mobile-current",
    connectionGeneration: 7,
  });
  await expect(facade.readPageResource(target, read)).resolves.toBeUndefined();
  await expect(
    facade.requestPage({ kind: "close", workspace: target, instanceId: "page-instance" }),
  ).rejects.toThrow("Plugin page is not available");
  expect(open).not.toHaveBeenCalled();

  const forged = { kind: "list", workspace: target, connectionAttachmentId: "forged" } as const;
  await expect(facade.requestPage(forged)).rejects.toThrow("Plugin page is not available");
  expect(open).not.toHaveBeenCalled();
  await expect(facade.requestPage({ kind: "list", workspace: target })).resolves.toEqual({
    status: "listed",
    pages: [],
  });
  expect(client.request.mock.calls[1]).toEqual([
    zcodeProtocolMethods.nativePluginPage,
    {
      kind: "list",
      workspace: target,
      connectionAttachmentId: "mobile-current",
      connectionGeneration: 7,
    },
    expect.anything(),
    { timeoutMs: expect.any(Number) },
  ]);
  await expect(facade.readPageResource(target, read)).resolves.toEqual(result);
  expect(client.request.mock.calls[2]?.[1]).toEqual(read);
  facade.dispose();
  await expect(facade.readPageResource(target, read)).resolves.toBeUndefined();
  expect(client.request).toHaveBeenCalledTimes(4);
});

it("attaches the listed workspace through its existing owner and forwards the selector", async () => {
  const client = fakeClient((_frame, method) =>
    method === zcodeProtocolMethods.nativePluginSessionMenu ? [] : { status: "ok" },
  );
  const base = {} as IZCodeAgentService;
  const open = vi.fn(async () => client.client);
  nativePluginAttachmentClients.set(base, open);
  const facade = createNativePluginAttachment({
    base,
    clientKind: "mobile",
    attachmentId: "mobile-current",
    connectionGeneration: 7,
  });
  const target = { workspacePath: workspace.workspacePath };
  const selector = { pluginId: "sample@picode-local", contributionId: "details" };
  await expect(facade.readSessionMenu(target, selector)).resolves.toEqual([]);
  expect(client.request.mock.calls.map(([method]) => method)).toEqual([
    zcodeProtocolMethods.nativePluginAttachment,
    zcodeProtocolMethods.nativePluginSessionMenu,
  ]);
  expect(client.request.mock.calls[1]?.[1]).toEqual({
    version: 1,
    workspace: target,
    selector,
    connectionAttachmentId: "mobile-current",
    connectionGeneration: 7,
  });
  // 没有既有 owner 时只得到空投影，不启动新的运行时。
  open.mockRejectedValueOnce(new Error("runtime unavailable"));
  await expect(facade.readSessionMenu({ ...target, workspaceIdentity: "other" })).resolves.toEqual(
    [],
  );
  expect(client.request).toHaveBeenCalledTimes(2);
  facade.dispose();
});

it("rechecks copy-text as a read-only page control on the same attachment", async () => {
  const target = { workspacePath: workspace.workspacePath };
  const client = fakeClient((params, method) => {
    if (method === zcodeProtocolMethods.nativePluginAttachment) return { status: "ok" };
    const { kind } = params as unknown as { kind?: string };
    if (kind === "open") {
      return {
        instance: {
          contributionId: "page",
          entry: "ui/index.html",
          generation: 1,
          instanceId: "page-instance",
          pluginId: "plugin",
          token: "A".repeat(43),
        },
        status: "opened",
      };
    }
    if (kind === "recheckCopyText") return { authorized: true, status: "copyTextRecheck" };
    return { status: "closed" };
  });
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);
  const facade = createNativePluginAttachment({
    base,
    clientKind: "desktop",
    attachmentId: "desktop-current",
    connectionGeneration: 3,
  });
  await facade.requestPage({
    contributionId: "page",
    kind: "open",
    pluginId: "plugin",
    workspace: target,
  });
  const attachmentFrames = () =>
    client.request.mock.calls.filter(
      ([method]) => method === zcodeProtocolMethods.nativePluginAttachment,
    ).length;
  const before = attachmentFrames();

  // 没登记过的工作区：复核不会替调用方登记附件（显式跳过了 attach），直接不可用。
  await expect(
    facade.requestPage({
      kind: "recheckCopyText",
      instanceId: "page-instance",
      workspace: { workspacePath: otherWorkspace.workspacePath },
    }),
  ).rejects.toThrow("Plugin page is not available");
  expect(attachmentFrames()).toBe(before);

  await expect(
    facade.requestPage({ kind: "recheckCopyText", instanceId: "page-instance", workspace: target }),
  ).resolves.toEqual({ authorized: true, status: "copyTextRecheck" });
  // 只读：只多一帧页面控制，不重复登记附件、也不换代。
  expect(attachmentFrames()).toBe(before);
  expect(client.request).toHaveBeenLastCalledWith(
    zcodeProtocolMethods.nativePluginPage,
    {
      connectionAttachmentId: "desktop-current",
      connectionGeneration: 3,
      instanceId: "page-instance",
      kind: "recheckCopyText",
      workspace: target,
    },
    expect.anything(),
    { timeoutMs: expect.any(Number) },
  );
  facade.dispose();
});

it("does not deliver page bytes in flight when the port is disposed", async () => {
  const result = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  const client = fakeClient((frame) => {
    if (!("kind" in frame)) return { status: "ok" };
    started.resolve();
    return result.promise;
  });
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);
  const facade = createNativePluginAttachment({
    base,
    clientKind: "desktop",
    attachmentId: "desktop-current",
    connectionGeneration: 1,
  });
  await facade.attachWorkspace(workspace);
  const delivery = facade.readPageResource(
    { workspacePath: workspace.workspacePath },
    {
      kind: "read",
      instanceId: "page-instance",
      token: "A".repeat(43),
      relativePath: "ui/page.js",
    },
  );
  await started.promise;
  facade.dispose();
  result.resolve({
    status: "resource",
    contentType: "text/javascript",
    contentLength: 1,
    base64: "eA==",
  });
  await expect(delivery).resolves.toBeUndefined();
});

it("attaches each workspace through its own owner client and detaches on dispose", async () => {
  const local = fakeClient();
  const remote = fakeClient();
  const opened: string[] = [];
  const base = {} as unknown as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async (target) => {
    opened.push(target.workspacePath);
    return target.workspacePath === "/fixture" ? local.client : remote.client;
  });
  const facade = createNativePluginAttachment({
    attachmentId: "connection-1",
    base,
    clientKind: "desktop",
    connectionGeneration: 4,
  });

  expect(await facade.attachWorkspace(workspace)).toEqual({ status: "attached" });
  // 帧只走私有方法，身份全部来自 Host。
  expect(local.request).toHaveBeenCalledExactlyOnceWith(
    zcodeProtocolMethods.nativePluginAttachment,
    {
      action: "attach",
      attachmentId: "connection-1",
      clientKind: "desktop",
      connectionGeneration: 4,
      workspace,
    },
    expect.anything(),
    { timeoutMs: expect.any(Number) },
  );
  // 幂等：同一工作区不重复发帧。
  expect(await facade.attachWorkspace(workspace)).toEqual({ status: "attached" });
  expect(local.request).toHaveBeenCalledTimes(1);

  // 另一个工作区走它自己的 owner client。
  expect(await facade.attachWorkspace(otherWorkspace)).toEqual({ status: "attached" });
  expect(opened).toEqual(["/fixture", "/fixture-two"]);
  expect(remote.request).toHaveBeenCalledTimes(1);

  facade.dispose();
  // 断开按同一代次发回登记它的那个 client。
  expect(local.request).toHaveBeenLastCalledWith(
    zcodeProtocolMethods.nativePluginAttachment,
    {
      action: "detach",
      attachmentId: "connection-1",
      connectionGeneration: 4,
      workspace,
    },
    expect.anything(),
    { timeoutMs: expect.any(Number) },
  );
  expect(remote.request).toHaveBeenLastCalledWith(
    zcodeProtocolMethods.nativePluginAttachment,
    expect.objectContaining({ action: "detach", connectionGeneration: 4 }),
    expect.anything(),
    { timeoutMs: expect.any(Number) },
  );
  // 关闭之后不再登记，也不会补发帧。
  expect(await facade.attachWorkspace(workspace)).toEqual({
    status: "error",
    code: "invalid-operation",
  });
});

it("delivers the Host id from the successful attach acknowledgement", async () => {
  // 新 CLI：成功回执交付本 Host 标识，facade 原样转交给 attachWorkspace 的结果。
  const current = fakeClient(() => ({ status: "ok", hostId: "host-1" }));
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => current.client);
  const facade = createNativePluginAttachment({
    attachmentId: "connection-host-id",
    base,
    clientKind: "desktop",
    connectionGeneration: 3,
  });
  expect(await facade.attachWorkspace(workspace)).toEqual({
    status: "attached",
    hostId: "host-1",
  });
  // 幂等：同一工作区复用同一次 attach 结论，不另存或另取一份 Host 标识。
  expect(await facade.attachWorkspace(workspace)).toEqual({
    status: "attached",
    hostId: "host-1",
  });
  expect(current.request).toHaveBeenCalledTimes(1);
  facade.dispose();

  // 旧 CLI：回执只有 {status:"ok"}，仍然算已附着，但没有可交付的 Host 标识。
  const legacy = fakeClient();
  const legacyBase = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(legacyBase, async () => legacy.client);
  const legacyFacade = createNativePluginAttachment({
    attachmentId: "connection-legacy",
    base: legacyBase,
    clientKind: "mobile",
    connectionGeneration: 1,
  });
  expect(await legacyFacade.attachWorkspace(workspace)).toEqual({ status: "attached" });
  legacyFacade.dispose();
});

it("registers again against a replacement owner after the previous CLI closes", async () => {
  const first = fakeClient();
  const second = fakeClient();
  let owner = first.client;
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => owner);
  const facade = createNativePluginAttachment({
    attachmentId: "connection-owner",
    base,
    clientKind: "desktop",
    connectionGeneration: 2,
  });
  expect(await facade.attachWorkspace(workspace)).toEqual({ status: "attached" });
  first.close();
  owner = second.client;
  expect(await facade.attachWorkspace(workspace)).toEqual({ status: "attached" });
  expect(second.request).toHaveBeenCalledOnce();
  facade.dispose();
});

it("surfaces unsupported scope once and does not retry it", async () => {
  const client = fakeClient(() => ({ status: "error", code: "unsupported-scope" }));
  const base = {} as unknown as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);
  const facade = createNativePluginAttachment({
    attachmentId: "connection-2",
    base,
    clientKind: "mobile",
    connectionGeneration: 1,
  });
  expect(await facade.attachWorkspace(workspace)).toEqual({
    status: "error",
    code: "unsupported-scope",
  });
  expect(await facade.attachWorkspace(workspace)).toEqual({
    status: "error",
    code: "unsupported-scope",
  });
  expect(client.request).toHaveBeenCalledTimes(1);
  facade.dispose();
  // 没有登记成功就不发 detach。
  expect(client.request).toHaveBeenCalledTimes(1);
});

it("retries a transient failure but never registers an unopened host", async () => {
  let attempt = 0;
  const client = fakeClient(() => {
    attempt += 1;
    return attempt === 1 ? { status: "error", code: "attachment-failed" } : { status: "ok" };
  });
  const base = {} as unknown as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);
  const facade = createNativePluginAttachment({
    attachmentId: "connection-3",
    base,
    clientKind: "desktop",
    connectionGeneration: 7,
  });
  expect(await facade.attachWorkspace(workspace)).toEqual({
    status: "error",
    code: "attachment-failed",
  });
  expect(await facade.attachWorkspace(workspace)).toEqual({ status: "attached" });
  expect(client.request).toHaveBeenCalledTimes(2);
  facade.dispose();

  // 没有受信 client 的 Host（例如远端 scoped services）不登记任何附件。
  const unregistered = createNativePluginAttachment({
    attachmentId: "connection-4",
    base: {} as unknown as IZCodeAgentService,
    clientKind: "desktop",
    connectionGeneration: 1,
  });
  expect(await unregistered.attachWorkspace(workspace)).toEqual({
    status: "error",
    code: "unsupported-scope",
  });
  unregistered.dispose();
});

it("does not register an attachment whose owner client resolved after the port closed", async () => {
  const client = fakeClient();
  const base = {} as unknown as IZCodeAgentService;
  const opened = Promise.withResolvers<ZCodeProtocolClient>();
  nativePluginAttachmentClients.set(base, async () => opened.promise);
  const facade = createNativePluginAttachment({
    attachmentId: "connection-5",
    base,
    clientKind: "desktop",
    connectionGeneration: 2,
  });
  const attaching = facade.attachWorkspace(workspace);
  facade.dispose();
  opened.resolve(client.client);
  expect(await attaching).toEqual({ status: "error", code: "invalid-operation" });
  expect(client.request).not.toHaveBeenCalled();
});

it.each(["in flight", "timed out"])(
  "detaches a registration with its first ack %s",
  async (state) => {
    const reply = Promise.withResolvers<never>();
    const sent = Promise.withResolvers<void>();
    let registered = false;
    const client = fakeClient(({ action }) => {
      registered = action === "attach";
      if (!registered) return { status: "ok" };
      sent.resolve();
      return reply.promise;
    });
    const base = {} as IZCodeAgentService;
    nativePluginAttachmentClients.set(base, async () => client.client);
    const facade = createNativePluginAttachment({
      attachmentId: "connection-late",
      base,
      clientKind: "desktop",
      connectionGeneration: 2,
    });
    const panel = expect(
      facade.requestPanel({
        workspacePath: workspace.workspacePath,
        sessionId: "session-1",
        operation: { kind: "list" },
      }),
    ).rejects.toThrow();
    await sent.promise;
    if (state === "timed out") {
      reply.reject(new Error("attach acknowledgement timed out"));
      await panel;
    }
    facade.dispose();
    const registeredAtClose = registered;
    if (state === "in flight") reply.reject(new Error("attach acknowledgement lost"));
    await panel;
    expect(registeredAtClose).toBe(false);
    expect(client.request.mock.calls.map(([, frame]) => frame)).toEqual([
      expect.objectContaining({ action: "attach", connectionGeneration: 2 }),
      expect.objectContaining({ action: "detach", connectionGeneration: 2 }),
    ]);
  },
);

it("wraps a service so a real call attaches the workspace it actually targets", async () => {
  const client = fakeClient();
  const base = {} as unknown as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);
  const facade = createNativePluginAttachment({
    attachmentId: "connection-6",
    base,
    clientKind: "mobile",
    connectionGeneration: 9,
  });
  const outcomes: string[] = [];
  const calls: unknown[] = [];
  const service = {
    async getPluginsOverview(params: unknown) {
      calls.push(params);
      return "overview";
    },
    onDynamicPluginOperationProgress() {
      return "event";
    },
  };
  const wrapped = withNativePluginAttachment(service, facade, (_workspace, outcome) => {
    outcomes.push(outcome.status);
  });
  // 调用方给的 workspaceKey 不可信：Host 按 identity/path 重算。
  expect(
    await wrapped.getPluginsOverview({
      ...otherWorkspace,
      workspaceKey: "/spoofed",
    }),
  ).toBe("overview");
  // 同一次工作区的登记是幂等的：等它落定就能看到诊断回调。
  await facade.attachWorkspace(otherWorkspace);
  expect(client.request).toHaveBeenCalledOnce();
  expect(client.request.mock.calls[0]?.[1]).toMatchObject({
    action: "attach",
    clientKind: "mobile",
    connectionGeneration: 9,
    workspace: otherWorkspace,
  });
  expect(outcomes).toEqual(["attached"]);
  // 没有 workspace 的调用不触发附件，也不会被改签名。
  expect(wrapped.onDynamicPluginOperationProgress()).toBe("event");
  expect(calls).toHaveLength(1);
  facade.dispose();
});

// 两条私有复核帧（OpenSpec task 4.6）：连接身份由端口自己注入，调用方只能给 Host 已握有的事实。
const selectionInstance = {
  pluginId: "plugin-a",
  instanceId: "page-instance-a",
  surface: "page",
} as const;
const selectionIdentity = {
  ...selectionInstance,
  bindingId: "binding-a",
  bindingGeneration: 4,
} as const;

it("attests selection frames on the attached owner client with the port's own connection", async () => {
  const client = fakeClient((_params, method) => {
    if (method === zcodeProtocolMethods.nativePluginSelectionTicket) {
      return { status: "attested", instance: selectionIdentity };
    }
    if (method === zcodeProtocolMethods.nativePluginHandoverSelectedFile) {
      return { status: "attested" };
    }
    return { status: "ok" };
  });
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);
  const facade = createNativePluginAttachment({
    attachmentId: "desktop-current",
    base,
    clientKind: "desktop",
    connectionGeneration: 3,
  });
  const hosted = { ...workspace, workspaceIdentity: "identity:/fixture" };

  // 没有登记附件就没有可背书的连接：两条帧都不发，也不回一份假的 attested。
  expect(
    await facade.attestSelectionTicket(hosted, {
      hostId: "host-a",
      instance: selectionInstance,
      source: "workspace",
    }),
  ).toEqual({ status: "rejected", reason: "instance-not-attested" });
  expect(client.request).not.toHaveBeenCalled();

  expect(await facade.attachWorkspace(hosted)).toEqual({ status: "attached" });
  // 调用方给的 workspacePath 不可信：帧里只能是 attach 时登记的那一份。
  expect(
    await facade.attestSelectionTicket(
      { ...hosted, workspacePath: "/spoofed" },
      { hostId: "host-a", instance: selectionInstance, source: "workspace" },
    ),
  ).toEqual({ status: "attested", instance: selectionIdentity });
  expect(client.request.mock.calls.at(-1)?.[0]).toBe(
    zcodeProtocolMethods.nativePluginSelectionTicket,
  );
  expect(client.request.mock.calls.at(-1)?.[1]).toEqual({
    hostId: "host-a",
    connection: {
      connectionAttachmentId: "desktop-current",
      connectionGeneration: 3,
      clientKind: "desktop",
      workspace: { workspacePath: "/fixture", workspaceIdentity: "identity:/fixture" },
    },
    instance: selectionInstance,
    source: "workspace",
  });

  expect(
    await facade.attestSelectionHandover(hosted, {
      hostId: "host-a",
      instance: selectionIdentity,
      source: "workspace",
    }),
  ).toEqual({ status: "attested" });
  expect(client.request.mock.calls.at(-1)?.[0]).toBe(
    zcodeProtocolMethods.nativePluginHandoverSelectedFile,
  );
  expect(client.request.mock.calls.at(-1)?.[1]).toEqual({
    hostId: "host-a",
    connection: {
      connectionAttachmentId: "desktop-current",
      connectionGeneration: 3,
      clientKind: "desktop",
      workspace: { workspacePath: "/fixture", workspaceIdentity: "identity:/fixture" },
    },
    instance: selectionIdentity,
    source: "workspace",
  });

  facade.dispose();
  expect(
    await facade.attestSelectionHandover(hosted, {
      hostId: "host-a",
      instance: selectionIdentity,
      source: "workspace",
    }),
  ).toEqual({ status: "rejected", reason: "instance-not-attested" });
});

it("forwards the open authorization frame with only the connection and instance identity", async () => {
  const client = fakeClient((_params, method) => {
    if (method === zcodeProtocolMethods.nativePluginOpenWorkspaceFileAuthorization) {
      return { status: "authorized" };
    }
    return { status: "ok" };
  });
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);
  const facade = createNativePluginAttachment({
    attachmentId: "desktop-current",
    base,
    clientKind: "desktop",
    connectionGeneration: 3,
  });
  const hosted = { ...workspace, workspaceIdentity: "identity:/fixture" };

  // 没有登记附件就没有可背书的连接：打开授权不发帧，也不回一份假的 authorized。
  expect(
    await facade.attestOpenWorkspaceFile(hosted, { hostId: "host-a", instance: selectionIdentity }),
  ).toEqual({ status: "rejected", reason: "instance-not-attested" });
  expect(client.request).not.toHaveBeenCalled();

  expect(await facade.attachWorkspace(hosted)).toEqual({ status: "attached" });
  expect(
    await facade.attestOpenWorkspaceFile(hosted, { hostId: "host-a", instance: selectionIdentity }),
  ).toEqual({ status: "authorized" });
  expect(client.request.mock.calls.at(-1)?.[0]).toBe(
    zcodeProtocolMethods.nativePluginOpenWorkspaceFileAuthorization,
  );
  // 打开授权帧里没有 referenceId、路径或来源：引用记录留在窗口 Host。
  expect(client.request.mock.calls.at(-1)?.[1]).toEqual({
    hostId: "host-a",
    connection: {
      connectionAttachmentId: "desktop-current",
      connectionGeneration: 3,
      clientKind: "desktop",
      workspace: { workspacePath: "/fixture", workspaceIdentity: "identity:/fixture" },
    },
    instance: selectionIdentity,
  });

  facade.dispose();
  expect(
    await facade.attestOpenWorkspaceFile(hosted, { hostId: "host-a", instance: selectionIdentity }),
  ).toEqual({ status: "rejected", reason: "instance-not-attested" });
});

it("answers unattested when a selection frame fails or never reaches the CLI", async () => {
  const client = fakeClient((_params, method) => {
    if (method === zcodeProtocolMethods.nativePluginAttachment) return { status: "ok" };
    throw new Error("selection frame failed");
  });
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);
  const facade = createNativePluginAttachment({
    attachmentId: "desktop-current",
    base,
    clientKind: "desktop",
    connectionGeneration: 3,
  });
  expect(await facade.attachWorkspace(workspace)).toEqual({ status: "attached" });
  expect(
    await facade.attestSelectionTicket(workspace, {
      hostId: "host-a",
      instance: selectionInstance,
      source: "workspace",
    }),
  ).toEqual({ status: "rejected", reason: "instance-not-attested" });
  expect(
    await facade.attestSelectionHandover(workspace, {
      hostId: "host-a",
      instance: selectionIdentity,
      source: "workspace",
    }),
  ).toEqual({ status: "rejected", reason: "instance-not-attested" });
  facade.dispose();
});
