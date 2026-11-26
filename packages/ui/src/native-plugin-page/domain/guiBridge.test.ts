import { Emitter } from "@picode/rpc";
import { describe, expect, it, vi } from "vitest";
import {
  NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  type NativePluginPageBinding,
  type NativePluginPageHostSettingsPort,
} from "../contract.js";
import { createNativePluginPageChannel } from "./channel.js";
import { createNativePluginPageGuiBridge } from "./guiBridge.js";

const binding: NativePluginPageBinding = {
  pluginId: "picode-process@local",
  contributionId: "process-panel",
  installGeneration: 1,
  scopeKey: "id-a",
  instanceId: "inst-1",
};

function fakePort() {
  const posted: unknown[] = [];
  let closed = false;
  const port: NativePluginPageHostSettingsPort = {
    onmessage: null,
    postMessage(msg) {
      posted.push(msg);
    },
    close() {
      closed = true;
    },
    start() {},
  };
  return {
    port,
    posted,
    get closed() {
      return closed;
    },
    sendFromPage(msg: Record<string, unknown>) {
      port.onmessage?.({ data: msg } as MessageEvent);
    },
  };
}

describe("native plugin page GUI Bridge MessagePort", () => {
  it("routes guiSubscribe, guiCall (with host-frozen context & return value), and pushes state events", async () => {
    const token = "a".repeat(43);
    const channel = createNativePluginPageChannel({ binding, token });
    const src = {};
    channel.accept({
      expectedSource: src,
      event: {
        origin: "null",
        source: src,
        data: {
          protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
          version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
          channel: token,
          instanceId: binding.instanceId,
          type: "ready",
          guiBridge: true,
        },
      },
    });
    expect(channel.guiBridge).toBe(true);

    const emitter = new Emitter<any>();
    const request = vi.fn(async (target: any) => {
      if (target.kind === "subscribeSurface") {
        return {
          status: "surfaceState" as const,
          pluginId: binding.pluginId,
          surfaceId: "process-panel",
          stateRevision: 1,
          state: { count: 2 },
          streams: [],
          pendingInteractions: [],
        };
      }
      if (target.kind === "call") {
        return {
          status: "called" as const,
          commandId: target.commandId,
          outcome: "ok" as const,
          data: { killed: target.params.id },
        };
      }
      return { status: "unsubscribed" as const };
    });

    const bridge = createNativePluginPageGuiBridge({
      channel,
      binding,
      config: {
        service: { request, onGuiEvent: () => emitter.event },
        workspace: { workspacePath: "/work", workspaceIdentity: "id-a" },
        surfaceId: "process-panel",
        sessionId: "sess-1",
        frozenContext: { filePath: "src/index.ts" },
      },
    });

    const p = fakePort();
    bridge.adoptPort(p.port);

    // 1. Page subscribes -> receives initial state
    p.sendFromPage({
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      version: 1,
      channel: token,
      instanceId: binding.instanceId,
      type: "guiSubscribe",
    });
    await vi.waitFor(() => expect(p.posted.length).toBe(1));
    expect(p.posted[0]).toMatchObject({
      type: "guiState",
      surfaceId: "process-panel",
      stateRevision: 1,
      state: { count: 2 },
    });

    // 2. Page calls backend -> host injects workspace, pluginId, sessionId, frozenContext; returns result
    p.sendFromPage({
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      version: 1,
      channel: token,
      instanceId: binding.instanceId,
      type: "guiCall",
      requestId: "req-1",
      method: "kill",
      params: { id: "proc-9" },
    });
    await vi.waitFor(() => expect(p.posted.length).toBe(2));
    expect(request).toHaveBeenCalledWith({
      kind: "call",
      workspace: { workspacePath: "/work", workspaceIdentity: "id-a" },
      pluginId: "picode-process@local",
      method: "kill",
      sessionId: "sess-1",
      commandId: "req-1",
      params: { id: "proc-9" },
      frozenContext: { filePath: "src/index.ts" },
    });
    expect(p.posted[1]).toMatchObject({
      type: "guiCallResult",
      requestId: "req-1",
      result: { status: "called", outcome: "ok", data: { killed: "proc-9" } },
    });

    // 3. Wrong channel token message is silently dropped
    p.sendFromPage({
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      version: 1,
      channel: "b".repeat(43),
      instanceId: binding.instanceId,
      type: "guiCall",
      requestId: "req-spoof",
      method: "kill",
    });
    expect(request).toHaveBeenCalledTimes(2);

    // 4. Live state event pushes over the MessagePort
    emitter.fire({
      sequence: 2,
      workspaceKey: "id-a",
      event: {
        type: "state",
        pluginId: binding.pluginId,
        surfaceId: "process-panel",
        sessionId: "sess-1",
        stateRevision: 2,
        state: { count: 1 },
      },
    });
    expect(p.posted[2]).toMatchObject({
      type: "guiState",
      stateRevision: 2,
      state: { count: 1 },
    });

    // 5. Host appearance updates push over the MessagePort and deduplicate identical values
    bridge.pushAppearance({ theme: "dark", locale: "zh-CN" });
    bridge.pushAppearance({ theme: "dark", locale: "zh-CN" });
    expect(p.posted[3]).toMatchObject({
      type: "hostAppearance",
      theme: "dark",
      locale: "zh-CN",
    });
    expect(p.posted).toHaveLength(4);

    // 6. Spoofed surfaceId in guiSubscribe is rejected, and other surface/session events never leak
    p.sendFromPage({
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      version: 1,
      channel: token,
      instanceId: binding.instanceId,
      type: "guiSubscribe",
      surfaceId: "other-surface",
    });
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(2);

    emitter.fire({
      sequence: 3,
      workspaceKey: "id-a",
      event: {
        type: "state",
        pluginId: binding.pluginId,
        surfaceId: "other-surface",
        sessionId: "sess-1",
        stateRevision: 1,
        state: { secret: true },
      },
    });
    emitter.fire({
      sequence: 4,
      workspaceKey: "id-a",
      event: {
        type: "state",
        pluginId: binding.pluginId,
        surfaceId: "process-panel",
        sessionId: undefined,
        stateRevision: 3,
        state: { wrongScope: true },
      },
    });
    expect(p.posted).toHaveLength(4);

    bridge.dispose();
    expect(p.closed).toBe(true);
  });

  it("pushes guiPreviewConfig on handshake and bridges guiRegisterHtmlPreview requests", async () => {
    const token = "a".repeat(43);
    const channel = createNativePluginPageChannel({ binding, token });
    const frameWindow = {};
    channel.accept({
      expectedSource: frameWindow,
      event: {
        origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
        source: frameWindow,
        data: {
          protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
          version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
          channel: token,
          instanceId: binding.instanceId,
          type: "ready",
          guiBridge: true,
        },
      },
    });
    const register = vi.fn(async (html: string) => ({
      ok: true as const,
      previewUrl: `http://127.0.0.1:45678/preview/window-1/1/inst-1/${"c".repeat(43)}/doc`,
      bridgeScriptUrl: `http://127.0.0.1:45678/preview/window-1/1/inst-1/${"d".repeat(43)}/bridge.js`,
      _seen: html.length,
    }));
    const bridge = createNativePluginPageGuiBridge({
      channel,
      binding,
      config: {
        service: { request: vi.fn() },
        workspace: { workspacePath: "/repo" },
        surfaceId: "ui-design-review",
        untrustedHtmlPreview: {
          bridgeScriptUrl: `http://127.0.0.1:45678/preview/window-1/1/inst-1/${"d".repeat(43)}/bridge.js`,
          register,
        },
      },
    });
    const p = fakePort();
    bridge.adoptPort(p.port);
    expect(p.posted[0]).toMatchObject({
      type: "guiPreviewConfig",
      available: true,
      bridgeScriptUrl: expect.stringContaining("/bridge.js"),
    });

    p.sendFromPage({
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      version: 1,
      channel: token,
      instanceId: binding.instanceId,
      type: "guiRegisterHtmlPreview",
      requestId: "prev-1",
      html: "<!doctype html><html><body>hi</body></html>",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(register).toHaveBeenCalledWith("<!doctype html><html><body>hi</body></html>");
    expect(p.posted[1]).toMatchObject({
      type: "guiRegisterHtmlPreviewResult",
      requestId: "prev-1",
      ok: true,
      previewUrl: expect.stringContaining("/doc"),
      bridgeScriptUrl: expect.stringContaining("/bridge.js"),
    });
    bridge.dispose();
  });
});
