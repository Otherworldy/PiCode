import {
  NATIVE_PLUGIN_TASK_SERVICE_LIMITS,
  zcodeNativePluginAutomationReadResultSchema,
  type ZCodeAutomation,
  type ZCodeAutomationRun,
} from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import {
  PLUGIN_AUTOMATIONS_PROJECTION_LIMITS,
  type PluginAutomationProjectionPort,
} from "../session/nativePluginAutomationProjection.js";
import {
  createPluginAutomationReadReader,
  respondToNativePluginWorkspaceAutomationsRequest,
  type NativePluginWorkspaceAutomationsFailureReason,
  type NativePluginWorkspaceAutomationsReader,
  type NativePluginWorkspaceAutomationsWorkspace,
} from "./nativePluginWorkspaceAutomations.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readWorkspaceAutomations` 的 Host 侧验收（OpenSpec 4.4 的自动化只读接线）。
 *
 * 覆盖应答边界：严格帧、受信主 stdio 客户端、工作区 identity/path 精确匹配、读取前后复核、
 * 「读到就交付有界视图 / 其余一律不可用且只回答一次」，以及端口里没有写入口。
 */

const managed: NativePluginWorkspaceAutomationsWorkspace = {
  workspacePath: "/workspace/project",
  workspaceIdentity: "local:project",
};
const OTHER_WORKSPACE = "/workspace/other";
const WORKSPACE_KEY = "local:project";

function automation(overrides: Partial<ZCodeAutomation> = {}): ZCodeAutomation {
  const automationId = overrides.automationId ?? "auto-1";
  return {
    automationId,
    title: `任务 ${automationId}`,
    cronExpr: "0 2 * * *",
    prompt: "内部提示词：不要泄露",
    workspaceKey: WORKSPACE_KEY,
    workspacePath: managed.workspacePath,
    workspaceIdentity: managed.workspaceIdentity,
    locationKind: "local",
    recurring: true,
    runCount: 3,
    enabled: true,
    lifecycleStatus: "active",
    nextRunAt: 1_700_003_600_000,
    dispatchStatus: "idle",
    dispatchAttempts: 1,
    retryAt: 1_700_000_100_000,
    lastError: "内部错误：/workspace/project 派发失败",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function run(overrides: Partial<ZCodeAutomationRun> = {}): ZCodeAutomationRun {
  return {
    runId: "auto-1:1700000000000",
    automationId: "auto-1",
    workspaceKey: WORKSPACE_KEY,
    scheduledAt: 1_700_000_000_000,
    trigger: "schedule",
    dispatchStatus: "dispatched",
    outcome: "succeeded",
    sessionId: "sess-hidden",
    error: "内部错误：/workspace/project 运行失败",
    attempts: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_001_000,
    ...overrides,
  };
}

function frame(overrides?: {
  workspace?: Partial<NativePluginWorkspaceAutomationsWorkspace>;
  input?: unknown;
}): unknown {
  return {
    workspace: { ...managed, ...overrides?.workspace },
    input: "input" in (overrides ?? {}) ? overrides?.input : { view: "list" },
  };
}

const listView = {
  kind: "list" as const,
  items: [
    {
      automationId: "auto-1",
      title: "任务 auto-1",
      cronExpr: "0 2 * * *",
      enabled: true,
      lifecycleStatus: "active" as const,
      dispatchStatus: "idle" as const,
      runCount: 3,
      maxRuns: null,
      nextRunAt: 1_700_003_600_000,
      lastRunAt: null,
      updatedAt: 1_700_000_000_000,
    },
  ],
  total: 1,
  truncated: false,
};

interface HarnessOptions {
  params?: unknown;
  withRead?: boolean;
  result?: Awaited<ReturnType<NativePluginWorkspaceAutomationsReader>> | "throws";
  reader?: NativePluginWorkspaceAutomationsReader;
  transportKind?: "stdio" | "websocket" | "memory";
  workspace?: NativePluginWorkspaceAutomationsWorkspace;
  managedWorkspace?: NativePluginWorkspaceAutomationsWorkspace | null;
  withResolver?: boolean;
  respondThrows?: Error;
  revokeAfter?: number;
  /** 关闭后读取端口不调用 `authorize`，便于只观察应答方自己的交付前复核。 */
  readerAuthorizes?: boolean;
}

type Captured = { workspace: NativePluginWorkspaceAutomationsWorkspace; input: unknown };

async function harness(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginWorkspaceAutomationsFailureReason[] = [];
  const reads: Captured[] = [];
  const read = vi.fn(async (call: Captured & { authorize(): void }) => {
    reads.push({ input: call.input, workspace: call.workspace });
    if (overrides.readerAuthorizes !== false) call.authorize();
    const result = "result" in overrides
      ? overrides.result
      : { ok: true as const, view: listView };
    if (result === "throws") throw new Error(`automation read failed in ${call.workspace.workspacePath}`);
    return result;
  });
  const client = {
    transportKind: overrides.transportKind ?? "stdio",
    async respond(_id: unknown, result: unknown) {
      if (overrides.respondThrows) throw overrides.respondThrows;
      responses.push(result);
    },
  } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;

  let resolveCalls = 0;
  await expect(
    respondToNativePluginWorkspaceAutomationsRequest({
      client,
      requestId: 81,
      params: "params" in overrides ? overrides.params : frame(),
      workspace: overrides.workspace ?? managed,
      ...(overrides.withResolver === false
        ? {}
        : {
            resolveManagedWorkspace: () => {
              resolveCalls += 1;
              if (overrides.revokeAfter !== undefined && resolveCalls >= overrides.revokeAfter) {
                return undefined;
              }
              return overrides.managedWorkspace === null
                ? undefined
                : (overrides.managedWorkspace ?? managed);
            },
          }),
      ...(overrides.withRead === false ? {} : { read: overrides.reader ?? read }),
      onFailure: (failure) => failures.push(failure.reason),
    }),
  ).resolves.toBeUndefined();

  return { failures, read, reads, responses };
}

describe("nativePlugin/readWorkspaceAutomations", () => {
  it("delivers the bounded list of the managed workspace over the trusted stdio client", async () => {
    const { failures, reads, responses } = await harness();
    expect(failures).toEqual([]);
    expect(reads).toEqual([{ input: { view: "list" }, workspace: managed }]);
    expect(responses).toHaveLength(1);
    expect(zcodeNativePluginAutomationReadResultSchema.parse(responses[0])).toEqual({
      status: "available",
      view: listView,
    });
  });

  it("answers unavailable once for malformed frames without reading automations", async () => {
    for (const params of [
      undefined,
      null,
      [],
      {},
      { workspace: managed },
      { input: { view: "list" } },
      { workspace: managed, input: { view: "list" }, extra: true },
      { workspace: { ...managed, workspaceKey: managed.workspaceIdentity }, input: { view: "list" } },
    ]) {
      const { failures, read, responses } = await harness({ params });
      expect(failures).toEqual(["invalid-params"]);
      expect(read).not.toHaveBeenCalled();
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("refuses clients that are not the managed main stdio client of this workspace", async () => {
    for (const overrides of [
      { transportKind: "websocket" as const },
      { withRead: false },
      { withResolver: false },
      { managedWorkspace: null },
      { workspace: { ...managed, workspacePath: OTHER_WORKSPACE } },
      { workspace: { ...managed, remoteSessionId: "remote-1" } },
    ]) {
      const { failures, read, responses } = await harness(overrides);
      expect(failures).toEqual(["untrusted-client"]);
      expect(read).not.toHaveBeenCalled();
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("answers workspace-mismatch when the frame names another workspace", async () => {
    const { failures, read, responses } = await harness({
      params: frame({ workspace: { workspacePath: OTHER_WORKSPACE } }),
    });
    expect(failures).toEqual(["workspace-mismatch"]);
    expect(read).not.toHaveBeenCalled();
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("answers unavailable when the read throws, is undeliverable or loses its binding", async () => {
    const throwing = await harness({ result: "throws" });
    expect(throwing.failures).toEqual(["read-failed"]);
    expect(throwing.responses).toEqual([{ status: "unavailable" }]);

    const undeliverable = await harness({ result: undefined });
    expect(undeliverable.failures).toEqual([]);
    expect(undeliverable.responses).toEqual([{ status: "unavailable" }]);

    const revoked = await harness({ revokeAfter: 2 });
    expect(revoked.failures).toEqual(["read-failed"]);
    expect(revoked.responses).toEqual([{ status: "unavailable" }]);

    // 读取端口自己不复核时，应答方仍要在交付前重取一次托管入口。
    const lateRevoke = await harness({ readerAuthorizes: false, revokeAfter: 2 });
    expect(lateRevoke.failures).toEqual(["read-failed"]);
    expect(lateRevoke.responses).toEqual([{ status: "unavailable" }]);
  });

  it("refuses an out-of-contract projection instead of forwarding it", async () => {
    const { failures, responses } = await harness({
      // 超过帧上限的条目：宿主映射 bug，不能当事实交付。
      result: {
        ok: true,
        view: {
          ...listView,
          items: Array.from({ length: NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxAutomations + 1 }, () => ({
            ...listView.items[0],
          })),
          total: NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxAutomations + 1,
        },
      } as Awaited<ReturnType<NativePluginWorkspaceAutomationsReader>>,
    });
    expect(failures).toEqual(["invalid-view"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("still answers exactly once when responding fails", async () => {
    const { failures, read, responses } = await harness({ respondThrows: new Error("closed") });
    expect(failures).toEqual(["respond-failed"]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(responses).toEqual([]);
  });
});

describe("createPluginAutomationReadReader", () => {
  function port(rows: ZCodeAutomation[], runs: ZCodeAutomationRun[] = []) {
    const calls = { list: [] as Array<{ workspacePath?: string }>, listRuns: [] as string[] };
    const created = vi.fn();
    const updated = vi.fn();
    const projectionPort = {
      list: async (scope: { workspacePath?: string }) => {
        calls.list.push(scope);
        return rows;
      },
      listRuns: async (automationId: string) => {
        calls.listRuns.push(automationId);
        return runs;
      },
      // 端口类型之外的写方法：即使宿主塞进来也不该被调用。
      create: created,
      update: updated,
    } as unknown as PluginAutomationProjectionPort;
    return { calls, created, port: projectionPort, updated };
  }

  it("lists only the automations of the wired workspace", async () => {
    const service = port([
      automation(),
      automation({ automationId: "auto-2", workspaceIdentity: "local:other", workspaceKey: "local:other" }),
    ]);
    const reader = createPluginAutomationReadReader(() => service.port);
    await expect(
      reader({ workspace: managed, input: { view: "list" }, authorize() {} }),
    ).resolves.toEqual({ ok: true, view: listView });
    expect(service.calls.list).toEqual([
      { workspacePath: managed.workspacePath, workspaceIdentity: managed.workspaceIdentity },
    ]);
    expect(service.created).not.toHaveBeenCalled();
    expect(service.updated).not.toHaveBeenCalled();
  });

  it("delivers the run ledger of one automation inside the wired workspace", async () => {
    const service = port(
      [automation()],
      [
        run(),
        // 别的自动化的运行记录：不进入这次视图。
        run({ runId: "auto-2:1700000000000", automationId: "auto-2" }),
      ],
    );
    const reader = createPluginAutomationReadReader(() => service.port);
    await expect(
      reader({
        workspace: managed,
        input: { view: "runs", automationId: "auto-1" },
        authorize() {},
      }),
    ).resolves.toEqual({
      ok: true,
      view: {
        kind: "runs",
        items: [
          {
            runId: "auto-1:1700000000000",
            automationId: "auto-1",
            trigger: "schedule",
            dispatchStatus: "dispatched",
            outcome: "succeeded",
            attempts: 1,
            scheduledAt: 1_700_000_000_000,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_001_000,
          },
        ],
        total: 1,
        truncated: false,
      },
    });
    expect(service.calls.listRuns).toEqual(["auto-1"]);
  });

  it("rejects cross-workspace ids and unknown payloads without reading runs", async () => {
    const service = port([
      automation({ automationId: "auto-2", workspaceIdentity: "local:other", workspaceKey: "local:other" }),
    ]);
    const reader = createPluginAutomationReadReader(() => service.port);
    await expect(
      reader({
        workspace: managed,
        input: { view: "runs", automationId: "auto-2" },
        authorize() {},
      }),
    ).resolves.toEqual({
      ok: false,
      error: { code: "out_of_scope", message: "automation is not in this workspace" },
    });
    for (const input of [
      { view: "list", cronExpr: "0 2 * * *" },
      { view: "list", enabled: false },
      { view: "list", runNow: true },
      { view: "update", automationId: "auto-1" },
      { view: "runs", automationId: "../escape" },
    ]) {
      await expect(
        reader({ workspace: managed, input, authorize() {} }),
      ).resolves.toEqual({
        ok: false,
        error: { code: "invalid_request", message: "automation request is not allowed" },
      });
    }
    expect(service.calls.listRuns).toEqual([]);
  });

  it("answers unavailable while the host has not assembled the automation port", async () => {
    const reader = createPluginAutomationReadReader(() => undefined);
    await expect(
      reader({ workspace: managed, input: { view: "list" }, authorize() {} }),
    ).resolves.toBeUndefined();
  });

  it("mirrors the projection limits in the wire contract", () => {
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxAutomations).toBe(
      PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxAutomations,
    );
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxAutomationRuns).toBe(
      PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxRuns,
    );
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTitleChars).toBe(
      PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxTitleChars,
    );
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxCronChars).toBe(
      PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxCronChars,
    );
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxRunIdChars).toBe(
      PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxRunIdChars,
    );
  });
});