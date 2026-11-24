import {
  pluginHostPreferencesResponseSchema,
  type PluginHostPreferencesSnapshot,
} from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import type { PluginHostPreferencesSnapshotReader } from "#src/setting/pluginHostPreferences.js";
import {
  respondToNativePluginHostPreferencesRequest,
  respondToNativePluginHostPreferencesWrite,
  type NativePluginHostPreferencesFailureReason,
} from "./nativePluginHostPreferences.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/requestHostPreferences` 的 Host 侧验收。
 *
 * 只覆盖应答边界：严格空参数、受信私有 stdio、本窗口设置所有者缺省、远端身份，
 * 「读到就回答公开快照 / 其余一律不可用且只回答一次」。投影与 revision 由
 * `setting/pluginHostPreferences.test.ts` 覆盖。
 */

const snapshot: PluginHostPreferencesSnapshot = {
  contractVersion: 1,
  revision: 6,
  values: {
    "appearance.locale": "zh-CN",
    "appearance.theme": "light",
    "notifications.task.enabled": false,
    "notifications.task.soundEnabled": true,
  },
};

describe("private Host preference writes", () => {
  it("accepts only a known public patch from the local stdio connection", async () => {
    const write = vi.fn(async () => {});
    const respond = vi.fn(async () => {});
    const patch = { "appearance.theme": "dark" };
    const cases = [
      { transportKind: "websocket", params: patch, workspace: {} },
      { transportKind: "stdio", params: patch, workspace: { remoteSessionId: "fixture" } },
      { transportKind: "stdio", params: { ...patch, themePreference: "dark" }, workspace: {} },
      { transportKind: "stdio", params: {}, workspace: {} },
      { transportKind: "stdio", params: patch, workspace: {} },
    ] as const;
    for (const [index, { transportKind, params, workspace }] of cases.entries()) {
      await respondToNativePluginHostPreferencesWrite({ client: { transportKind, respond }, requestId: index, params, workspace, write });
      expect(respond).toHaveBeenLastCalledWith(index, { status: index === cases.length - 1 ? "saved" : "unavailable" });
    }
    expect(write).toHaveBeenCalledExactlyOnceWith(patch);
  });
});

type TransportKind = "stdio" | "websocket" | "memory";

interface HarnessOptions {
  params?: unknown;
  withRead?: boolean;
  /** 让所有者读取失败；返回 undefined 表示未初始化。 */
  readResult?: "throws" | "uninitialized" | "snapshot" | "overshared";
  transportKind?: TransportKind;
  workspace?: { workspaceIdentity?: string; remoteSessionId?: string };
  respondThrows?: Error;
}

async function run(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginHostPreferencesFailureReason[] = [];
  const read = vi.fn(async (): ReturnType<PluginHostPreferencesSnapshotReader> => {
    switch (overrides.readResult) {
      case "throws":
        throw new Error("settings read failed");
      case "uninitialized":
        return undefined;
      case "overshared": {
        const overshared = { ...snapshot, initialized: true };
        return overshared;
      }
      default:
        return snapshot;
    }
  });
  const client = {
    transportKind: overrides.transportKind ?? "stdio",
    async respond(_id: unknown, result: unknown) {
      if (overrides.respondThrows) throw overrides.respondThrows;
      responses.push(result);
    },
  } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;

  await expect(
    respondToNativePluginHostPreferencesRequest({
      client,
      requestId: 41,
      params: "params" in overrides ? overrides.params : {},
      workspace: overrides.workspace ?? {},
      ...(overrides.withRead === false ? {} : { read }),
      onFailure: (failure) => failures.push(failure.reason),
    }),
  ).resolves.toBeUndefined();

  return { failures, read, responses };
}

describe("nativePlugin/requestHostPreferences", () => {
  it("answers the committed public snapshot over the trusted private stdio client", async () => {
    const { failures, read, responses } = await run();
    expect(read).toHaveBeenCalledTimes(1);
    expect(failures).toEqual([]);
    expect(responses).toHaveLength(1);
    // 共享契约是唯一载荷形状：没有初始化标记、内部字段或原始 AppSettings。
    expect(pluginHostPreferencesResponseSchema.parse(responses[0])).toEqual({
      snapshot,
      status: "available",
    });
  });

  it("never reads settings for malformed params and answers unavailable once", async () => {
    for (const params of [undefined, null, [], { theme: "light" }, { extra: true }]) {
      const { failures, read, responses } = await run({ params });
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["invalid-params"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("fails closed without a window-Host preferences provider", async () => {
    const { failures, responses } = await run({ withRead: false });
    expect(failures).toEqual(["untrusted-client"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("fails closed for remote workspaces and non-stdio transports", async () => {
    const scopes: HarnessOptions[] = [
      { transportKind: "websocket" },
      { transportKind: "memory" },
      { workspace: { remoteSessionId: "remote-session-1" } },
      {
        workspace: {
          workspaceIdentity: "remote:ssh:example-host:22:dev:/srv/workspace",
        },
      },
    ];
    for (const scope of scopes) {
      const { failures, read, responses } = await run(scope);
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["untrusted-client"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("treats an empty remote session id as a local workspace", async () => {
    const { read, responses } = await run({ workspace: { remoteSessionId: "" } });
    expect(read).toHaveBeenCalledTimes(1);
    expect(responses).toEqual([{ snapshot, status: "available" }]);
  });

  it("answers unavailable without leaking read errors or the values behind them", async () => {
    const { failures, responses } = await run({ readResult: "throws" });
    expect(failures).toEqual(["read-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
    expect(JSON.stringify(responses)).not.toContain("settings read failed");
  });

  it("does not declare uninitialized Host preferences available", async () => {
    const { failures, responses } = await run({ readResult: "uninitialized" });
    expect(failures).toEqual([]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("does not write a snapshot containing internal fields to stdio", async () => {
    const { failures, responses } = await run({ readResult: "overshared" });
    expect(failures).toEqual(["read-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("sends exactly one response when the transport is already gone", async () => {
    const { failures, responses } = await run({
      respondThrows: new Error("PiCode Protocol client is disposed"),
    });
    expect(failures).toEqual(["respond-failed"]);
    expect(responses).toEqual([]);
  });
});
