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
  pluginId: "picode-memory@local",
  contributionId: "memory-pane",
  installGeneration: 1,
  scopeKey: "id-a",
  instanceId: "inst-1",
};

function fakePort() {
  const posted: unknown[] = [];
  const port: NativePluginPageHostSettingsPort = {
    onmessage: null,
    postMessage(msg) {
      posted.push(msg);
    },
    close() {},
    start() {},
  };
  return {
    port,
    posted,
    sendFromPage(msg: Record<string, unknown>) {
      port.onmessage?.({ data: msg } as MessageEvent);
    },
  };
}

describe("native plugin page GUI Bridge workspace events", () => {
  it("delivers workspaceInvalidated to workspace-scoped pages (sessionId === undefined) and replays on sequence gap", async () => {
    const token = "a".repeat(43);
    const channel = createNativePluginPageChannel({ binding, token });
    const src = {};
    channel.accept({
      expectedSource: src,
      event: {
        origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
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
    const emitter = new Emitter<any>();
    const request = vi.fn(async (target: any) => {
      if (target.kind === "pollEvents") {
        return {
          status: "events" as const,
          sequence: 5,
          events: [
            {
              type: "workspaceInvalidated" as const,
              pluginId: binding.pluginId,
              workspaceKey: binding.scopeKey,
              revision: 2,
            },
          ],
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
        surfaceId: "memory-pane",
      },
    });
    const p = fakePort();
    bridge.adoptPort(p.port);

    emitter.fire({
      sequence: 1,
      workspaceKey: "id-a",
      event: {
        type: "workspaceInvalidated",
        pluginId: binding.pluginId,
        workspaceKey: "id-a",
        revision: 1,
      },
    });
    expect(p.posted[0]).toEqual({
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      channel: token,
      instanceId: binding.instanceId,
      type: "guiWorkspaceInvalidated",
      revision: 1,
    });
    expect("workspaceKey" in (p.posted[0] as Record<string, unknown>)).toBe(false);

    emitter.fire({
      sequence: 2,
      workspaceKey: "id-a",
      event: {
        type: "workspaceInvalidated",
        pluginId: "other@local",
        workspaceKey: "id-a",
        revision: 9,
      },
    });
    expect(p.posted).toHaveLength(1);

    emitter.fire({
      sequence: 5,
      workspaceKey: "id-a",
      event: {
        type: "contributionsChanged",
        workspaceKey: "id-a",
      },
    });
    await vi.waitFor(() => expect(p.posted).toHaveLength(2));
    expect(p.posted[1]).toMatchObject({
      type: "guiWorkspaceInvalidated",
      revision: 2,
    });

    bridge.dispose();
  });

  it("bridges guiStartJob / guiCancelJob / guiJobUpdated and recovers running jobs on Mobile Web reset", async () => {
    const token = "a".repeat(43);
    const channel = createNativePluginPageChannel({ binding, token });
    const src = {};
    channel.accept({
      expectedSource: src,
      event: {
        origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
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
    const emitter = new Emitter<any>();
    const request = vi.fn(async (target: any) => {
      if (target.kind === "startJob") {
        return {
          status: "jobState" as const,
          job: {
            jobId: "job:99",
            pluginId: binding.pluginId,
            method: target.method,
            status: "running" as const,
            updatedAt: 10,
          },
        };
      }
      if (target.kind === "getJob") {
        return {
          status: "jobState" as const,
          job: {
            jobId: target.jobId,
            pluginId: binding.pluginId,
            method: "consolidatePreview",
            status: "completed" as const,
            data: { changes: 2 },
            updatedAt: 20,
          },
        };
      }
      if (target.kind === "pollEvents") {
        return { status: "events" as const, sequence: 99, reset: true, events: [] };
      }
      if (target.kind === "cancelJob") {
        return {
          status: "jobState" as const,
          job: {
            jobId: target.jobId,
            pluginId: binding.pluginId,
            method: "consolidatePreview",
            status: "cancelled" as const,
            updatedAt: 30,
          },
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
        surfaceId: "memory-pane",
      },
    });
    const p = fakePort();
    bridge.adoptPort(p.port);

    // 1. Start job -> posts guiJobResult with running snapshot
    p.sendFromPage({
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      version: 1,
      channel: token,
      instanceId: binding.instanceId,
      type: "guiStartJob",
      requestId: "req-job-1",
      method: "consolidatePreview",
      params: { dryRun: true },
    });
    await vi.waitFor(() => expect(p.posted.length).toBe(1));
    expect(p.posted[0]).toMatchObject({
      type: "guiJobResult",
      requestId: "req-job-1",
      result: { status: "jobState", job: { jobId: "job:99", status: "running" } },
    });

    // 2. Establish sequence=1 then simulate Mobile Web reconnect gap -> pollEvents reset recovers tracked job via getJob
    emitter.fire({
      sequence: 1,
      workspaceKey: "id-a",
      event: { type: "contributionsChanged", workspaceKey: "id-a" },
    });
    emitter.fire({
      sequence: 50,
      workspaceKey: "id-a",
      event: { type: "contributionsChanged", workspaceKey: "id-a" },
    });
    await vi.waitFor(() =>
      expect(p.posted.some((m: any) => m.type === "guiJobUpdated" && m.job.status === "completed")).toBe(true),
    );
    expect(request).toHaveBeenCalledWith({
      kind: "getJob",
      workspace: { workspacePath: "/work", workspaceIdentity: "id-a" },
      pluginId: binding.pluginId,
      jobId: "job:99",
    });

    // 3. Explicit guiCancelJob routes to cancelJob
    p.sendFromPage({
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      version: 1,
      channel: token,
      instanceId: binding.instanceId,
      type: "guiCancelJob",
      requestId: "req-cancel-1",
      jobId: "job:99",
    });
    await vi.waitFor(() =>
      expect(p.posted.some((m: any) => m.type === "guiJobResult" && m.requestId === "req-cancel-1")).toBe(true),
    );

    bridge.dispose();
  });
});
