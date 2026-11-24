import { Emitter } from "@picode/rpc";
import {
  zcodeProtocolMethods,
  type ZCodeNativePluginPanelResult,
  type ZCodeNativePluginPanelTarget,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import {
  createNativePluginAttachment,
  nativePluginAttachmentClients,
} from "./nativePluginAttachment.js";
import {
  NATIVE_PLUGIN_PANEL_INVALID_TARGET_MESSAGE,
  NATIVE_PLUGIN_PANEL_LOCAL_ONLY_MESSAGE,
  NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS,
  NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE,
  failClosedNativePluginSessionPanel,
  resolveNativePluginPanelTarget,
  withNativePluginSessionPanelRequest,
} from "./nativePluginPanel.js";
import type { IZCodeAgentService } from "./picodeAgent.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 原生会话面板（`session.panel` 与会话状态胶囊扩展点）的 Host 侧验收。
 *
 * 覆盖：端口身份互相独立、调用方注入被拒、作用域不可用不登记、owner 换代与端口关闭
 * 之后的迟到结果不交付、扩展点选择器原样转发，以及 base service 的 fail-closed 语义。
 */

type Frame = Record<string, unknown>;

const listed: ZCodeNativePluginPanelResult = { status: "listed", panels: [] };

function targetFor(workspacePath: string): ZCodeNativePluginPanelTarget {
  return {
    workspacePath,
    sessionId: "session-1",
    operation: { kind: "open", pluginId: "demo@picode-local", contributionId: "summary" },
  };
}

const desktopTarget = targetFor("/fixture-desktop");
const phoneTarget = targetFor("/fixture-phone");

function fakeClient(
  onPanel: (
    params: Frame,
  ) => ZCodeNativePluginPanelResult | Promise<ZCodeNativePluginPanelResult> = () => listed,
) {
  const closed = new Emitter<void>();
  const calls: Array<{ method: string; params: Frame; timeoutMs?: number }> = [];
  let disposed = false;
  const client = {
    async request(
      method: string,
      params: Frame,
      _schema?: unknown,
      options?: { timeoutMs?: number },
    ) {
      calls.push({ method, params, timeoutMs: options?.timeoutMs });
      if (method === zcodeProtocolMethods.nativePluginPanel) return await onPanel(params);
      return { status: "ok" };
    },
    onClose: closed.event,
    get isDisposed() {
      return disposed;
    },
  } as unknown as ZCodeProtocolClient;
  return {
    client,
    methods: () => calls.map((call) => call.method),
    attachCalls: () =>
      calls.filter((call) => call.method === zcodeProtocolMethods.nativePluginAttachment),
    panelCalls: () =>
      calls.filter((call) => call.method === zcodeProtocolMethods.nativePluginPanel),
    calls,
    close() {
      disposed = true;
      closed.fire();
    },
  };
}

function registerOwner(
  resolve: (workspace: ZCodeWorkspaceRef) => Promise<ZCodeProtocolClient>,
): IZCodeAgentService {
  const base = {} as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, resolve);
  return base;
}

describe("native plugin session panel", () => {
  it("keeps desktop and mobile port identities independent on the private frame", async () => {
    const desktopClient = fakeClient();
    const phoneClient = fakeClient();
    const resolve = vi.fn(async (workspace: ZCodeWorkspaceRef) =>
      workspace.workspacePath === desktopTarget.workspacePath
        ? desktopClient.client
        : phoneClient.client,
    );
    const base = registerOwner(resolve);
    const desktop = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base,
      clientKind: "desktop",
      connectionGeneration: 4,
    });
    const phone = createNativePluginAttachment({
      attachmentId: "phone-port",
      base,
      clientKind: "mobile",
      connectionGeneration: 1,
    });

    expect(await desktop.requestPanel(desktopTarget)).toEqual(listed);
    expect(await phone.requestPanel(phoneTarget)).toEqual(listed);

    // 先登记附件，再发私有帧：身份全部来自各自的端口 facade。
    expect(desktopClient.methods()).toEqual([
      zcodeProtocolMethods.nativePluginAttachment,
      zcodeProtocolMethods.nativePluginPanel,
    ]);
    expect(phoneClient.methods()).toEqual([
      zcodeProtocolMethods.nativePluginAttachment,
      zcodeProtocolMethods.nativePluginPanel,
    ]);
    expect(desktopClient.panelCalls()[0]?.params).toEqual({
      attachmentId: "renderer-port",
      connectionGeneration: 4,
      workspace: { workspacePath: "/fixture-desktop", workspaceKey: "/fixture-desktop" },
      sessionId: "session-1",
      operation: desktopTarget.operation,
    });
    expect(phoneClient.panelCalls()[0]?.params).toMatchObject({
      attachmentId: "phone-port",
      connectionGeneration: 1,
      workspace: { workspacePath: "/fixture-phone", workspaceKey: "/fixture-phone" },
    });
    // 附件登记本身不执行插件或启动进程，和面板帧一样不能等待默认业务超时。
    expect(desktopClient.attachCalls()[0]?.timeoutMs).toBe(NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS);
    expect(desktopClient.panelCalls()[0]?.timeoutMs).toBe(NATIVE_PLUGIN_PANEL_REQUEST_TIMEOUT_MS);
    desktop.dispose();
    phone.dispose();
  });

  it("uses the workspace identity as the key and never starts its own client", async () => {
    const client = fakeClient();
    const resolve = vi.fn(async () => client.client);
    const base = registerOwner(resolve);
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base,
      clientKind: "desktop",
      connectionGeneration: 2,
    });
    const identityTarget: ZCodeNativePluginPanelTarget = {
      ...desktopTarget,
      workspaceIdentity: " /fixture-identity ",
    };
    expect(await facade.requestPanel(identityTarget)).toEqual(listed);
    // 只向登记表要既有 owner client，一次调用不重复解析。
    expect(resolve).toHaveBeenCalledOnce();
    expect(client.panelCalls()[0]?.params).toMatchObject({
      workspace: {
        workspacePath: "/fixture-desktop",
        workspaceIdentity: "/fixture-identity",
        workspaceKey: "/fixture-identity",
      },
    });
    facade.dispose();
  });

  it("forwards the slot selector in the private frame and rejects unpublished slots", async () => {
    const client = fakeClient();
    const base = registerOwner(async () => client.client);
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base,
      clientKind: "desktop",
      connectionGeneration: 2,
    });
    const capsuleTarget: ZCodeNativePluginPanelTarget = {
      ...desktopTarget,
      operation: {
        contributionId: "entry",
        kind: "open",
        pluginId: "demo@picode-local",
        slot: "session.capsule.entry",
      },
    };
    expect(await facade.requestPanel(capsuleTarget)).toEqual(listed);
    // 选择器随严格 target 原样进入私有帧：facade 不重写，也不补默认值。
    expect(client.panelCalls()[0]?.params).toMatchObject({
      operation: {
        contributionId: "entry",
        kind: "open",
        pluginId: "demo@picode-local",
        slot: "session.capsule.entry",
      },
    });
    // 不属于面板协议的扩展点在选择器解析处就被拒绝，不落到私有帧。
    await expect(
      facade.requestPanel({
        ...desktopTarget,
        operation: { kind: "list", slot: "settings.page" },
      } as unknown as ZCodeNativePluginPanelTarget),
    ).rejects.toThrow(NATIVE_PLUGIN_PANEL_INVALID_TARGET_MESSAGE);
    expect(client.panelCalls()).toHaveLength(1);
    facade.dispose();
  });

  it("rejects caller-supplied attachment identity before touching any client", async () => {
    const client = fakeClient();
    const base = registerOwner(async () => client.client);
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base,
      clientKind: "desktop",
      connectionGeneration: 3,
    });
    // 私有帧字段、替代工作区键与越权动作都不能由调用方补进 target。
    for (const injected of [
      { attachmentId: "attacker-port" },
      { connectionGeneration: 99 },
      { clientKind: "desktop" },
      { profile: "continuous" },
      { workspaceKey: "/spoofed" },
      { principal: "mobile" },
      { operation: { kind: "invoke", actionId: "reset" } },
      { operation: { kind: "list", pluginId: "demo@picode-local" } },
    ]) {
      await expect(
        facade.requestPanel({ ...desktopTarget, ...injected } as ZCodeNativePluginPanelTarget),
      ).rejects.toThrow(NATIVE_PLUGIN_PANEL_INVALID_TARGET_MESSAGE);
    }
    expect(client.calls).toHaveLength(0);
    facade.dispose();
  });

  it("does not register an attachment when the target scope is not local", async () => {
    const client = fakeClient();
    const base = registerOwner(async () => client.client);
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base,
      clientKind: "desktop",
      connectionGeneration: 5,
    });
    // 远端会话 / 远端 workspace 身份一律不可打开，且连附件登记都不发生。
    for (const remote of [
      { remoteSessionId: "remote-session-1" },
      { workspaceIdentity: "remote:ssh:host-a:22:dev:/srv/app" },
      { workspaceIdentity: "remote:docker:container-a:/srv/app" },
    ]) {
      await expect(
        facade.requestPanel({ ...desktopTarget, ...remote } as ZCodeNativePluginPanelTarget),
      ).rejects.toThrow(NATIVE_PLUGIN_PANEL_LOCAL_ONLY_MESSAGE);
    }
    expect(client.calls).toHaveLength(0);
    facade.dispose();
  });

  it("fails closed without a trusted owner client or after the port closed", async () => {
    const unregistered = createNativePluginAttachment({
      attachmentId: "no-owner",
      base: {} as IZCodeAgentService,
      clientKind: "desktop",
      connectionGeneration: 1,
    });
    await expect(unregistered.requestPanel(desktopTarget)).rejects.toThrow(
      NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE,
    );
    unregistered.dispose();

    const client = fakeClient();
    const base = registerOwner(async () => client.client);
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base,
      clientKind: "desktop",
      connectionGeneration: 2,
    });
    facade.dispose();
    await expect(facade.requestPanel(desktopTarget)).rejects.toThrow(
      NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE,
    );
    expect(client.calls).toHaveLength(0);
  });

  it("re-registers the replacement owner after the old CLI closed", async () => {
    const first = fakeClient();
    const second = fakeClient();
    let owner = first.client;
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base: registerOwner(async () => owner),
      clientKind: "desktop",
      connectionGeneration: 6,
    });
    expect(await facade.requestPanel(desktopTarget)).toEqual(listed);
    expect(first.methods()).toEqual([
      zcodeProtocolMethods.nativePluginAttachment,
      zcodeProtocolMethods.nativePluginPanel,
    ]);

    first.close();
    owner = second.client;
    expect(await facade.requestPanel(desktopTarget)).toEqual(listed);
    expect(second.methods()).toEqual([
      zcodeProtocolMethods.nativePluginAttachment,
      zcodeProtocolMethods.nativePluginPanel,
    ]);
    facade.dispose();
  });

  it("drops a panel reply whose owner was replaced while the frame was in flight", async () => {
    const reply = Promise.withResolvers<ZCodeNativePluginPanelResult>();
    const sent = Promise.withResolvers<void>();
    const first = fakeClient(() => {
      sent.resolve();
      return reply.promise;
    });
    const second = fakeClient();
    let owner = first.client;
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base: registerOwner(async () => owner),
      clientKind: "desktop",
      connectionGeneration: 7,
    });

    const pending = facade.requestPanel(desktopTarget);
    await sent.promise;
    // 旧 owner 在请求在途时关闭：迟到快照不能当成当前事实下发。
    first.close();
    owner = second.client;
    reply.resolve(listed);
    await expect(pending).rejects.toThrow(NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE);

    // 下一次调用按新的实际 owner 重新登记。
    expect(await facade.requestPanel(desktopTarget)).toEqual(listed);
    expect(second.attachCalls()).toHaveLength(1);
    facade.dispose();
  });

  it("drops a panel reply that arrives after the port closed", async () => {
    const reply = Promise.withResolvers<ZCodeNativePluginPanelResult>();
    const sent = Promise.withResolvers<void>();
    const client = fakeClient(() => {
      sent.resolve();
      return reply.promise;
    });
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base: registerOwner(async () => client.client),
      clientKind: "desktop",
      connectionGeneration: 8,
    });

    const pending = facade.requestPanel(desktopTarget);
    await sent.promise;
    facade.dispose();
    reply.resolve(listed);
    await expect(pending).rejects.toThrow(NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE);
    // 关闭之后不再登记，也不会把结果当成合法面板。
    await expect(facade.requestPanel(desktopTarget)).rejects.toThrow(
      NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE,
    );
  });

  it("does not forward private protocol errors or validation details to the renderer", async () => {
    const client = fakeClient(() => {
      throw new Error("private CLI detail");
    });
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base: registerOwner(async () => client.client),
      clientKind: "desktop",
      connectionGeneration: 8,
    });
    try {
      await expect(facade.requestPanel(desktopTarget)).rejects.toMatchObject({
        message: NATIVE_PLUGIN_PANEL_UNAVAILABLE_MESSAGE,
      });
    } finally {
      facade.dispose();
    }
  });

  it("replaces only the panel method on a port service and keeps the rest intact", async () => {
    const client = fakeClient();
    const base = registerOwner(async () => client.client);
    const facade = createNativePluginAttachment({
      attachmentId: "renderer-port",
      base,
      clientKind: "desktop",
      connectionGeneration: 9,
    });
    const portService = {
      // base service 的默认实现：没有端口身份就 fail closed。
      requestNativePluginSessionPanel: (_params: ZCodeNativePluginPanelTarget) =>
        failClosedNativePluginSessionPanel(),
      async listPlugins() {
        return { plugins: [] };
      },
    };
    const wrapped = withNativePluginSessionPanelRequest(portService, (params) =>
      facade.requestPanel(params),
    );

    expect(await wrapped.listPlugins()).toEqual({ plugins: [] });
    expect(await wrapped.requestNativePluginSessionPanel(desktopTarget)).toEqual(listed);
    expect(client.panelCalls()[0]?.params).toMatchObject({
      attachmentId: "renderer-port",
      connectionGeneration: 9,
    });
    facade.dispose();
  });

  it("keeps the base implementation fail closed and never reads injected identity", async () => {
    await expect(failClosedNativePluginSessionPanel()).rejects.toThrow(
      NATIVE_PLUGIN_PANEL_LOCAL_ONLY_MESSAGE,
    );
    expect(resolveNativePluginPanelTarget({ ...desktopTarget, attachmentId: "attacker" })).toEqual({
      status: "invalid-target",
    });
    expect(resolveNativePluginPanelTarget({ ...desktopTarget, remoteSessionId: "remote" })).toEqual(
      {
        status: "unsupported-scope",
      },
    );
    expect(resolveNativePluginPanelTarget(desktopTarget)).toEqual({
      status: "resolved",
      workspace: { workspacePath: "/fixture-desktop" },
      sessionId: "session-1",
      operation: desktopTarget.operation,
    });
  });
});
