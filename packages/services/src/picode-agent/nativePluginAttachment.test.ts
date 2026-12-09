import { Emitter } from "@picode/rpc";
import { buildRemoteWorkspaceIdentity, zcodeProtocolMethods, type ZCodeProtocolMessage, type ZCodeWorkspaceRef } from "@picode/shared";
import { expect, it, vi } from "vitest";
import {
  createNativePluginAttachment,
  nativePluginAttachmentClients,
  nativePluginCatalogChangeEvents,
  withNativePluginAttachment,
} from "./nativePluginAttachment.js";
import type { IZCodeAgentService } from "./picodeAgent.js";
import { ZCodeProtocolClient } from "./picodeProtocolClient.js";
import type { ZCodeProtocolTransportClosedEvent } from "./picodeProtocolTransport.js";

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
  const notified = new Emitter<{ method: string; params: unknown }>();
  const request = vi.fn(async (
    method: string,
    params: { action: string; attachmentId: string },
    _schema?: unknown,
    _options?: unknown,
  ) => respond(params, method));
  let disposed = false;
  const client = {
    request,
    onClose: closed.event,
    onNotification: notified.event,
    get isDisposed() {
      return disposed;
    },
  } as unknown as ZCodeProtocolClient;
  return {
    client,
    request,
    notify(method: string, params: unknown) {
      notified.fire({ method, params });
    },
    close(dispose = true) {
      disposed = dispose;
      closed.fire();
    },
  };
}

it("negotiates page queries against the existing owner without probing a legacy page control", async () => {
  const target = { workspacePath: workspace.workspacePath };
  const query = { kind: "queryApi" as const, workspace: target, instanceId: "page", query: { kind: "event" as const, id: "session.history.changed", versions: [1] } };
  const client = fakeClient((frame, method) => {
    if (method === zcodeProtocolMethods.nativePluginAttachment) return { status: "ok" };
    if (method === zcodeProtocolMethods.nativePluginPageQueryApi) throw Object.assign(new Error("method not found"), { code: -32601 });
    if ((frame as { kind?: string }).kind === "list") return { status: "listed", pages: [] };
    throw new Error("unexpected legacy control");
  });
  const base = {} as IZCodeAgentService;
  const open = vi.fn(async () => client.client);
  nativePluginAttachmentClients.set(base, open);
  const facade = createNativePluginAttachment({ base, clientKind: "mobile", attachmentId: "paired", connectionGeneration: 2 });
  const remote = buildRemoteWorkspaceIdentity(target.workspacePath, { kind: "ssh", host: "host.example", username: "test" });
  const answer = (status: string) => ({ status: "apiAvailability", availability: { status } });
  try {
    await expect(facade.requestPage(query)).resolves.toEqual(answer("stale_binding"));
    expect(open).not.toHaveBeenCalled();
    await facade.requestPage({ kind: "list", workspace: target });
    client.request.mockClear();
    await expect(facade.requestPage({ ...query, workspace: { ...target, workspaceIdentity: remote } })).resolves.toEqual(answer("unsupported_route"));
    expect(client.request).not.toHaveBeenCalled();
    await expect(facade.requestPage(query)).resolves.toEqual(answer("unsupported_host"));
    expect(client.request.mock.calls.map(([method]) => method)).toEqual([zcodeProtocolMethods.nativePluginPageQueryApi]);
    client.request.mockRejectedValueOnce(new Error("timeout"));
    await expect(facade.requestPage(query)).resolves.toEqual(answer("unknown"));
    expect(open).toHaveBeenCalledTimes(1);
  } finally { facade.dispose(); }
});

it("sends surface observations only via the already-attached owner; a legacy refusal is not retried as a GUI action", async () => {
  const target = { kind: "observeSessionSurface" as const, action: "retain" as const, workspace: { workspacePath: workspace.workspacePath },
    pluginId: "demo", contributionId: "history", viewId: "v1", sessionId: "s", mountId: "mount" };
  const client = fakeClient((_params, method) => {
    if (method === zcodeProtocolMethods.nativePluginAttachment) return { status: "ok" };
    throw Object.assign(new Error("method not found"), { code: -32601 });
  });
  const base = {} as IZCodeAgentService;
  const open = vi.fn(async () => client.client);
  nativePluginAttachmentClients.set(base, open);
  const facade = createNativePluginAttachment({ base, clientKind: "mobile", attachmentId: "paired", connectionGeneration: 2 });
  try {
    await expect(facade.requestGui(target)).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
    await facade.attachWorkspace(workspace);
    client.request.mockClear();
    await expect(facade.requestGui(target)).rejects.toMatchObject({ code: -32601 });
    expect(client.request.mock.calls.map(([method, frame]) => [method, frame])).toEqual([
      [zcodeProtocolMethods.nativePluginObserveSessionSurface, { attachmentId: "paired", clientKind: "mobile", connectionGeneration: 2,
        workspace, operation: target }],
    ]);
    expect(open).toHaveBeenCalledTimes(1);
  } finally { facade.dispose(); }
});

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

it("isolates nativePlugin/gui requests and live event streams by workspaceIdentity on the same path", async () => {
  const clientA = fakeClient((_frame, method) =>
    method === zcodeProtocolMethods.nativePluginGui
      ? { status: "called", commandId: "cmd-1", outcome: "ok", data: { workspace: "A" } }
      : { status: "ok" },
  );
  const clientB = fakeClient((_frame, method) =>
    method === zcodeProtocolMethods.nativePluginGui
      ? { status: "called", commandId: "cmd-2", outcome: "ok", data: { workspace: "B" } }
      : { status: "ok" },
  );
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async (ws) =>
    ws.workspaceIdentity === "id-a" ? clientA.client : clientB.client,
  );
  const facade = createNativePluginAttachment({
    base,
    clientKind: "desktop",
    attachmentId: "desktop-current",
    connectionGeneration: 7,
  });

  const targetA = { workspacePath: workspace.workspacePath, workspaceIdentity: "id-a" };
  const targetB = { workspacePath: workspace.workspacePath, workspaceIdentity: "id-b" };
  const eventsA: unknown[] = [];
  const eventsB: unknown[] = [];
  const subA = facade.onGuiEvent("id-a")((p) => eventsA.push(p));
  const subB = facade.onGuiEvent("id-b")((p) => eventsB.push(p));

  const resA = await facade.requestGui({
    kind: "call",
    workspace: targetA,
    pluginId: "picode-process@local",
    method: "getLogs",
    commandId: "cmd-1",
    frozenContext: { filePath: "src/main.ts", selectedText: "hello" },
  });
  expect(resA).toEqual({ status: "called", commandId: "cmd-1", outcome: "ok", data: { workspace: "A" } });

  const resB = await facade.requestGui({
    kind: "call",
    workspace: targetB,
    pluginId: "picode-process@local",
    method: "getLogs",
    commandId: "cmd-2",
  });
  expect(resB).toEqual({ status: "called", commandId: "cmd-2", outcome: "ok", data: { workspace: "B" } });

  // 来自 clientA 的伪造 id-b 事件不得投递到 B；各自工作区只接收自己 owner 的事件
  clientA.notify(zcodeProtocolMethods.nativePluginGui, {
    sequence: 1,
    workspaceKey: "id-a",
    event: { type: "state", pluginId: "picode-process@local", surfaceId: "s", stateRevision: 1, state: { ok: 1 } },
  });
  clientA.notify(zcodeProtocolMethods.nativePluginGui, {
    sequence: 2,
    workspaceKey: "id-b",
    event: { type: "state", pluginId: "picode-process@local", surfaceId: "s", stateRevision: 1, state: { spoofed: true } },
  });
  expect(eventsA).toHaveLength(1);
  expect(eventsB).toHaveLength(0);

  // 远端工作区严格拒绝
  await expect(
    facade.requestGui({
      kind: "listContributions",
      workspace: { workspacePath: "/remote", remoteSessionId: "rem-1" },
    }),
  ).rejects.toThrow("Plugin GUI bridge is unavailable");

  subA.dispose();
  subB.dispose();
  facade.dispose();
});

it("supports web-remote-replayable pollEvents replay and snapshot fallback on reconnect", async () => {
  const client = fakeClient((frame, method) => {
    if (method === zcodeProtocolMethods.nativePluginAttachment) return { status: "ok" };
    if (method !== zcodeProtocolMethods.nativePluginGui) return { status: "ok" };
    const { operation } = frame as unknown as { operation: { kind: string; sinceSequence?: number } };
    if (operation.kind === "pollEvents") {
      return operation.sinceSequence === 10
        ? {
            status: "events",
            sequence: 12,
            events: [
              {
                type: "stream",
                pluginId: "picode-process@local",
                streamId: "proc-1",
                watermark: "12",
                reset: false,
                chunk: "line-2\n",
              },
            ],
          }
        : { status: "events", sequence: 20, reset: true, events: [] };
    }
    if (operation.kind === "subscribeSurface") {
      return {
        status: "surfaceState",
        pluginId: "picode-process@local",
        surfaceId: "bottom-logs",
        stateRevision: 4,
        state: { running: 1 },
        streams: [{ streamId: "proc-1", watermark: "20", reset: true, text: "line-1\nline-2\n" }],
        pendingInteractions: [],
      };
    }
    return { status: "ok" };
  });
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client.client);

  // 首次手机附件连接获取水位 sequence=10；断线重连后换新 generation=2 用 pollEvents 增量重放
  const mobileConn2 = createNativePluginAttachment({
    base,
    clientKind: "mobile",
    attachmentId: "mobile-conn-2",
    connectionGeneration: 2,
  });
  const replay = await mobileConn2.requestGui({
    kind: "pollEvents",
    workspace: { workspacePath: workspace.workspacePath },
    sinceSequence: 10,
  });
  expect(replay).toMatchObject({ status: "events", sequence: 12 });

  // 当 CLI 事件环已淘汰旧序号返回 reset:true 时，客户端回退 subscribeSurface 拿完整快照
  const gap = await mobileConn2.requestGui({
    kind: "pollEvents",
    workspace: { workspacePath: workspace.workspacePath },
    sinceSequence: 1,
  });
  expect(gap).toEqual({ status: "events", sequence: 20, reset: true, events: [] });
  const fallback = await mobileConn2.requestGui({
    kind: "subscribeSurface",
    workspace: { workspacePath: workspace.workspacePath },
    pluginId: "picode-process@local",
    surfaceId: "bottom-logs",
  });
  expect(fallback).toMatchObject({
    status: "surfaceState",
    stateRevision: 4,
    streams: [{ streamId: "proc-1", watermark: "20", reset: true, text: "line-1\nline-2\n" }],
  });

  // 透传 workspaceInvalidated 事件给工作区订阅方
  const seenInvalidations: unknown[] = [];
  const invSub = mobileConn2.onGuiEvent(workspace.workspacePath)((pkt) => seenInvalidations.push(pkt));
  client.notify(zcodeProtocolMethods.nativePluginGui, {
    sequence: 21,
    workspaceKey: workspace.workspacePath,
    event: {
      type: "workspaceInvalidated",
      pluginId: "test-plugin@local",
      workspaceKey: workspace.workspacePath,
      revision: 1,
    },
  });
  expect(seenInvalidations).toHaveLength(1);
  expect(seenInvalidations[0]).toMatchObject({
    sequence: 21,
    event: { type: "workspaceInvalidated", revision: 1 },
  });

  // 支持长时异步作业启动、查询与取消
  const jobRes = await mobileConn2.requestGui({
    kind: "startJob",
    workspace: { workspacePath: workspace.workspacePath },
    pluginId: "test-plugin@local",
    method: "runAudit",
    commandId: "cmd-j-1",
  });
  expect(jobRes).toMatchObject({ status: "ok" });
  invSub.dispose();
  mobileConn2.dispose();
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
    { timeoutMs: expect.any(Number), lifecycle: "observation" },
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
    { timeoutMs: expect.any(Number), lifecycle: "observation" },
  );
  expect(remote.request).toHaveBeenLastCalledWith(
    zcodeProtocolMethods.nativePluginAttachment,
    expect.objectContaining({ action: "detach", connectionGeneration: 4 }),
    expect.anything(),
    { timeoutMs: expect.any(Number), lifecycle: "observation" },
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

it("discards a late attach acknowledgement after its transport closes", async () => {
  const reply = Promise.withResolvers<{ status: "ok"; hostId: string }>();
  const sent = Promise.withResolvers<void>();
  const first = fakeClient(() => {
    sent.resolve();
    return reply.promise;
  });
  const second = fakeClient(() => ({ status: "ok", hostId: "replacement" }));
  const base = {} as IZCodeAgentService;
  const open = vi.fn(async () => second.client).mockResolvedValueOnce(first.client);
  nativePluginAttachmentClients.set(base, open);
  const facade = createNativePluginAttachment({
    attachmentId: "connection-stale-ack",
    base,
    clientKind: "desktop",
    connectionGeneration: 2,
  });
  try {
    const initial = facade.attachWorkspace(workspace);
    await sent.promise;
    first.close(false);
    const next = facade.attachWorkspace(workspace);
    reply.resolve({ status: "ok", hostId: "stale" });
    await expect(initial).resolves.toEqual({ status: "error", code: "invalid-operation" });
    await expect(next).resolves.toEqual({ status: "attached", hostId: "replacement" });
    expect(facade.attachWorkspace(workspace)).toBe(next);
  } finally {
    facade.dispose();
  }
});

it.each(["acknowledged", "pending"])(
  "reopens a silently disposed owner with a %s registration",
  async (state) => {
    const messages = new Emitter<ZCodeProtocolMessage>();
    const close = new Emitter<ZCodeProtocolTransportClosedEvent>();
    const sent = Promise.withResolvers<void>();
    const disposeAndWait = vi.fn(async () => {});
    const first = new ZCodeProtocolClient({
      kind: "memory",
      onMessage: messages.event,
      onClose: close.event,
      async send(frame) {
        if (!("id" in frame) || !("method" in frame)) return;
        if (state === "acknowledged") messages.fire({ id: frame.id, result: { status: "ok" } });
        sent.resolve();
      },
      dispose: () => {},
      disposeAndWait,
    });
    const onClose = vi.fn();
    first.onClose(onClose);
    const replacement = fakeClient(() => ({ status: "ok", hostId: "replacement" }));
    const open = vi.fn(async () => (first.isDisposed ? replacement.client : first));
    const base = {} as IZCodeAgentService;
    nativePluginAttachmentClients.set(base, open);
    const facade = createNativePluginAttachment({
      attachmentId: "connection-dispose",
      base,
      clientKind: "desktop",
      connectionGeneration: 3,
    });
    try {
      const initial = facade.attachWorkspace(workspace);
      await sent.promise;
      if (state === "acknowledged") await expect(initial).resolves.toEqual({ status: "attached" });
      await first.disposeAndWait();
      expect(disposeAndWait).toHaveBeenCalledOnce();
      expect(onClose).not.toHaveBeenCalled();
      const next = facade.attachWorkspace(workspace);
      await expect(initial).resolves.toEqual(
        state === "acknowledged"
          ? { status: "attached" }
          : { status: "error", code: "invalid-operation" },
      );
      await expect(next).resolves.toEqual({ status: "attached", hostId: "replacement" });
      await expect(facade.attachWorkspace(workspace)).resolves.toEqual({
        status: "attached",
        hostId: "replacement",
      });
      expect(open).toHaveBeenCalledTimes(2);
      expect(replacement.request).toHaveBeenCalledOnce();
    } finally {
      facade.dispose();
      first.dispose();
      messages.dispose();
      close.dispose();
    }
  },
);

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
  const open = vi.fn(async () => client.client);
  nativePluginAttachmentClients.set(base, open);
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
  expect(open).toHaveBeenCalledOnce();
  expect(client.request.mock.calls.map(([, frame]) => frame)).toEqual([
    expect.objectContaining({ action: "attach", connectionGeneration: 7 }),
    expect.objectContaining({ action: "attach", connectionGeneration: 7 }),
  ]);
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
      facade.requestGui({
        kind: "listContributions",
        workspace: { workspacePath: workspace.workspacePath },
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

it("mobile directory waits for an existing workspace runtime and retries without spawning", async () => {
  const client = fakeClient((_params, method) =>
    method === zcodeProtocolMethods.nativePluginGui
      ? { status: "contributions", contributions: [] }
      : { status: "ok" },
  );
  const policies: Array<string | undefined> = [];
  const base = {} as IZCodeAgentService;
  let available = false;
  nativePluginAttachmentClients.set(base, async (_ws, policy) => {
    policies.push(policy);
    if (!available) throw new Error("runtime unavailable");
    return client.client;
  });
  const facade = createNativePluginAttachment({
    attachmentId: "mobile-directory",
    base,
    clientKind: "mobile",
    connectionGeneration: 2,
  });
  const read = () => facade.requestGui({
    kind: "listContributions",
    workspace: { workspacePath: workspace.workspacePath },
  });
  try {
    await expect(read()).rejects.toThrow("Plugin GUI bridge is unavailable");
    expect(client.request).not.toHaveBeenCalled();
    available = true;
    await expect(read()).resolves.toEqual({ status: "contributions", contributions: [] });
    expect(policies).toEqual(["existing-only", "existing-only"]);
  } finally {
    facade.dispose();
  }
});

it("starts read-only client for requestGui without letting existing-only failure poison it", async () => {
  const client = fakeClient((_params, method) =>
    method === zcodeProtocolMethods.nativePluginGui
      ? { status: "contributions", contributions: [], modes: [] }
      : { status: "ok" },
  );
  const policies: Array<string | undefined> = [];
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async (_ws, policy) => {
    policies.push(policy);
    if (policy === "existing-only") throw new Error("runtime unavailable");
    return client.client;
  });
  const facade = createNativePluginAttachment({
    attachmentId: "desktop-new-session",
    base,
    clientKind: "desktop",
    connectionGeneration: 1,
  });

  // 被动 attachWorkspace 走 existing-only 失败（新建会话页尚未预热进程），绝不阻塞随后的 requestGui。
  const [passive, gui] = await Promise.all([
    facade.attachWorkspace(workspace),
    facade.requestGui({
      kind: "listContributions",
      workspace: { workspacePath: workspace.workspacePath },
    }),
  ]);
  expect(passive).toEqual({ status: "error", code: "attachment-failed" });
  expect(gui).toEqual({ status: "contributions", contributions: [], modes: [] });
  expect(policies).toEqual(["existing-only", "start-if-needed"]);
  expect(client.request.mock.calls.map(([method, , , options]) => [method, options])).toEqual([
    [zcodeProtocolMethods.nativePluginAttachment, { timeoutMs: 15_000, lifecycle: "observation" }],
    [zcodeProtocolMethods.nativePluginGui, { timeoutMs: 15_000, lifecycle: "observation" }],
  ]);
  facade.dispose();
});

it("forwards cross-process plugin catalog changes and runtime available lifecycle as sequence 0 contributionsChanged", async () => {
  const catalogEmitter = new Emitter<{ workspaceKey?: string }>();
  const lifecycleEmitter = new Emitter<{ workspaceKey: string; workspacePath: string; state: "available" | "unavailable" }>();
  const base = {
    onAgentRuntimeLifecycle: (listener: (ev: { workspaceKey: string; workspacePath: string; state: "available" | "unavailable" }) => void) =>
      lifecycleEmitter.event(listener),
  } as unknown as IZCodeAgentService;
  nativePluginCatalogChangeEvents.set(base, catalogEmitter.event);

  const facade = createNativePluginAttachment({
    attachmentId: "desktop-events",
    base,
    clientKind: "desktop",
    connectionGeneration: 1,
  });
  const eventsA: Array<{ sequence: number; workspaceKey: string; event: { type: string } }> = [];
  const eventsB: Array<{ sequence: number; workspaceKey: string; event: { type: string } }> = [];
  const subA = facade.onGuiEvent("/ws-a")((p) => eventsA.push(p));
  const subB = facade.onGuiEvent("/ws-b")((p) => eventsB.push(p));

  // 全局（user scope）插件安装/启用：同时通知所有已订阅工作区。
  catalogEmitter.fire({});
  expect(eventsA).toEqual([
    { sequence: 0, workspaceKey: "/ws-a", event: { type: "contributionsChanged", workspaceKey: "/ws-a" } },
  ]);
  expect(eventsB).toEqual([
    { sequence: 0, workspaceKey: "/ws-b", event: { type: "contributionsChanged", workspaceKey: "/ws-b" } },
  ]);

  // 工作区作用域变更只通知对应工作区。
  catalogEmitter.fire({ workspaceKey: "/ws-a" });
  expect(eventsA).toHaveLength(2);
  expect(eventsB).toHaveLength(1);

  // 运行时就绪通知触发对应工作区目录刷新；unavailable 不触发。
  lifecycleEmitter.fire({ workspaceKey: "/ws-b", workspacePath: "/ws-b", state: "unavailable" });
  expect(eventsB).toHaveLength(1);
  lifecycleEmitter.fire({ workspaceKey: "/ws-b", workspacePath: "/ws-b", state: "available" });
  expect(eventsB).toHaveLength(2);

  subA.dispose();
  subB.dispose();
  facade.dispose();
  // dispose 后不再投递任何事件。
  catalogEmitter.fire({});
  lifecycleEmitter.fire({ workspaceKey: "/ws-a", workspacePath: "/ws-a", state: "available" });
  expect(eventsA).toHaveLength(2);
  expect(eventsB).toHaveLength(2);
  catalogEmitter.dispose();
  lifecycleEmitter.dispose();
});
