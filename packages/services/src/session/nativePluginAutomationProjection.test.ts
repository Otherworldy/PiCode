import { describe, expect, it, vi } from "vitest";
import type { ZCodeAutomation, ZCodeAutomationRun } from "@picode/shared";
import type { AutomationService } from "#src/session/automationService.js";
import {
  PLUGIN_AUTOMATIONS_PROJECTION_LIMITS,
  PLUGIN_AUTOMATIONS_READ_CAPABILITY,
  PLUGIN_AUTOMATIONS_CONTRACT_VERSION,
  createPluginAutomationProjection,
  parsePluginAutomationRequest,
  type PluginAutomationProjectionPort,
  type PluginAutomationProjectionResult,
} from "#src/session/nativePluginAutomationProjection.js";

const WORKSPACE = "D:/work/alpha";
const OTHER_WORKSPACE = "D:/work/beta";

function automation(overrides: Partial<ZCodeAutomation> = {}): ZCodeAutomation {
  const automationId = overrides.automationId ?? "auto-1";
  return {
    automationId,
    title: `巡检 ${automationId}`,
    cronExpr: "*/30 * * * *",
    prompt: "内部提示词：不要泄露",
    modelSelection: { modelId: "secret-model" } as ZCodeAutomation["modelSelection"],
    mode: "yolo",
    workspaceKey: WORKSPACE,
    workspacePath: WORKSPACE,
    targetTaskId: "task-hidden",
    locationKind: "local",
    recurring: true,
    runCount: 3,
    enabled: true,
    lifecycleStatus: "active",
    nextRunAt: 1_700_000_100_000,
    lastRunAt: 1_700_000_000_000,
    dispatchStatus: "idle",
    dispatchAttempts: 2,
    retryAt: 1_700_000_200_000,
    lastError: "内部错误：D:/work/alpha 派发失败",
    scheduleRule: {
      unit: "minute",
      interval: 30,
      hour: 0,
      minute: 0,
      anchorAt: 1_699_999_000_000,
    },
    createdAt: 1_699_000_000_000,
    updatedAt: 1_699_500_000_000,
    ...overrides,
  };
}

function automationRun(overrides: Partial<ZCodeAutomationRun> = {}): ZCodeAutomationRun {
  const automationId = overrides.automationId ?? "auto-1";
  return {
    runId: `${automationId}:1700000000000`,
    automationId,
    workspaceKey: WORKSPACE,
    scheduledAt: 1_700_000_000_000,
    trigger: "schedule",
    modelSelection: { modelId: "secret-model" } as ZCodeAutomationRun["modelSelection"],
    dispatchStatus: "dispatched",
    outcome: "succeeded",
    sessionId: "sess-hidden",
    error: "内部错误：D:/work/alpha 会话失败",
    attempts: 1,
    createdAt: 1_700_000_000_100,
    updatedAt: 1_700_000_050_000,
    ...overrides,
  };
}

interface PortCalls {
  list: Array<{ workspacePath: string; workspaceIdentity?: string }>;
  listRuns: Array<{ automationId: string; workspacePath: string; workspaceIdentity?: string }>;
}

function createPort(options: {
  automations: ZCodeAutomation[];
  runs?: ZCodeAutomationRun[];
  /** 端口是否按 scope 过滤；默认不过滤，用来验证适配器自己的作用域复核。 */
  filterByScope?: boolean;
}) {
  const calls: PortCalls = { list: [], listRuns: [] };
  const port: PluginAutomationProjectionPort & { calls: PortCalls } = {
    calls,
    async list(scope) {
      calls.list.push({ ...scope });
      const rows = options.filterByScope
        ? options.automations.filter((row) => row.workspaceKey === scope.workspacePath)
        : options.automations;
      return rows.map((row) => ({ ...row }));
    },
    async listRuns(automationId, scope) {
      calls.listRuns.push({ automationId, ...scope });
      const rows = (options.runs ?? []).filter((row) => row.automationId === automationId);
      return rows
        .filter((row) => !options.filterByScope || row.workspaceKey === scope.workspacePath)
        .map((row) => ({ ...row }));
    },
  };
  return port;
}

function run(
  port: PluginAutomationProjectionPort,
  input: unknown,
  options: { authorize?: () => void; workspaceIdentity?: string } = {},
): Promise<PluginAutomationProjectionResult> {
  return createPluginAutomationProjection(port)({
    workspacePath: WORKSPACE,
    workspaceIdentity: options.workspaceIdentity,
    input,
    authorize: options.authorize ?? (() => undefined),
  });
}

function expectFailure(result: PluginAutomationProjectionResult, code: string) {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error(`expected failure ${code}`);
  expect(result.error.code).toBe(code);
}

function expectList(result: PluginAutomationProjectionResult) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`list failed: ${result.error.code}`);
  if (result.view.kind !== "list") throw new Error("expected list view");
  return result.view;
}

function expectRuns(result: PluginAutomationProjectionResult) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`runs failed: ${result.error.code}`);
  if (result.view.kind !== "runs") throw new Error("expected runs view");
  return result.view;
}

describe("plugin automation projection contract", () => {
  it("publishes a workspace-scoped read capability and no write capability", () => {
    expect(PLUGIN_AUTOMATIONS_READ_CAPABILITY).toBe("workspace.automations.read");
    expect(PLUGIN_AUTOMATIONS_CONTRACT_VERSION).toBe(1);
    expect(PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxAutomations).toBe(20);
    expect(PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxRuns).toBeGreaterThan(0);
  });

  it("accepts the existing automation service as its port", () => {
    // 宿主接线直接把现有 AutomationService 传进来：端口只有两个读取方法。
    const port: PluginAutomationProjectionPort = null as unknown as AutomationService;
    expect(port).toBeNull();
  });
});

describe("plugin automation request whitelist", () => {
  it("accepts the read-only views", () => {
    expect(parsePluginAutomationRequest({ view: "list" })).toEqual({ view: "list" });
    expect(parsePluginAutomationRequest({ view: "runs", automationId: "auto-1" })).toEqual({
      view: "runs",
      automationId: "auto-1",
    });
  });

  it("rejects unknown views, non-objects and id shapes", () => {
    expect(parsePluginAutomationRequest(null)).toBeNull();
    expect(parsePluginAutomationRequest([])).toBeNull();
    expect(parsePluginAutomationRequest({})).toBeNull();
    expect(parsePluginAutomationRequest({ view: "run" })).toBeNull();
    expect(parsePluginAutomationRequest({ view: "list", automationId: "auto-1" })).toBeNull();
    expect(parsePluginAutomationRequest({ view: "runs" })).toBeNull();
    for (const automationId of ["", "../auto-1", "auto/1", "C:/auto", "auto 1", "aut\0o"]) {
      expect(parsePluginAutomationRequest({ view: "runs", automationId })).toBeNull();
    }
  });

  it("rejects workspace, schedule and execution fields", () => {
    const rejected: unknown[] = [
      { view: "list", workspacePath: OTHER_WORKSPACE },
      { view: "list", workspaceIdentity: "remote:beta" },
      { view: "list", workspaceKey: OTHER_WORKSPACE },
      { view: "list", prompt: "改提示词" },
      { view: "list", cronExpr: "* * * * *" },
      { view: "list", scheduleRule: { unit: "minute" } },
      { view: "list", enabled: false },
      { view: "list", action: "pause" },
      { view: "list", runNow: true },
      { view: "runs", automationId: "auto-1", action: "enable" },
      { view: "runs", automationId: "auto-1", sessionId: "sess-2" },
      { view: "runs", automationId: "auto-1", limit: 5 },
    ];
    for (const input of rejected) expect(parsePluginAutomationRequest(input)).toBeNull();
  });
});

describe("plugin automation list projection", () => {
  it("reads with the host-derived scope and drops rows outside it", async () => {
    const port = createPort({
      automations: [
        automation({ automationId: "auto-1", workspaceKey: "remote:a" }),
        automation({
          automationId: "auto-2",
          workspaceKey: OTHER_WORKSPACE,
          workspacePath: OTHER_WORKSPACE,
        }),
      ],
    });
    const view = expectList(await run(port, { view: "list" }, { workspaceIdentity: "remote:a" }));
    expect(port.calls.list).toEqual([
      { workspacePath: WORKSPACE, workspaceIdentity: "remote:a" },
    ]);
    expect(view.items.map((item) => item.automationId)).toEqual(["auto-1"]);
    expect(view.total).toBe(1);
    expect(view.truncated).toBe(false);
  });

  it("bounds the list and keeps the full total", async () => {
    const rows = Array.from(
      { length: PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxAutomations + 3 },
      (_, index) => automation({ automationId: `auto-${index + 1}` }),
    );
    const view = expectList(await run(createPort({ automations: rows }), { view: "list" }));
    expect(view.items).toHaveLength(PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxAutomations);
    expect(view.total).toBe(rows.length);
    expect(view.truncated).toBe(true);
  });

  it("bounds title and cron text", async () => {
    const rows = [
      automation({
        title: "长".repeat(PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxTitleChars + 10),
        cronExpr: "1".repeat(PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxCronChars + 10),
      }),
    ];
    const view = expectList(await run(createPort({ automations: rows }), { view: "list" }));
    expect(view.items[0]!.title).toHaveLength(PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxTitleChars);
    expect(view.items[0]!.cronExpr).toHaveLength(PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxCronChars);
  });

  it("delivers no prompt, model, path, error or cross-task reference", async () => {
    const view = expectList(await run(createPort({ automations: [automation()] }), { view: "list" }));
    const item = view.items[0]!;
    expect(Object.keys(item).sort()).toEqual([
      "automationId",
      "cronExpr",
      "dispatchStatus",
      "enabled",
      "lastRunAt",
      "lifecycleStatus",
      "maxRuns",
      "nextRunAt",
      "runCount",
      "title",
      "updatedAt",
    ]);
    const serialized = JSON.stringify(view);
    for (const hidden of [
      "内部提示词",
      "secret-model",
      "task-hidden",
      "D:/work",
      "内部错误",
      "sess-hidden",
      "yolo",
      "anchorAt",
    ]) {
      expect(serialized).not.toContain(hidden);
    }
  });

  it("rejects rows whose enums or counters are not domain values", async () => {
    const badLifecycle = [automation({ lifecycleStatus: "zombie" as ZCodeAutomation["lifecycleStatus"] })];
    expectFailure(await run(createPort({ automations: badLifecycle }), { view: "list" }), "unavailable");
    const badCount = [automation({ runCount: -1 })];
    expectFailure(await run(createPort({ automations: badCount }), { view: "list" }), "unavailable");
  });
});

describe("plugin automation run projection", () => {
  it("authorizes before reading the automation and again before the runs", async () => {
    const port = createPort({ automations: [automation()], runs: [automationRun()] });
    const order: string[] = [];
    const result = await run(
      port,
      { view: "runs", automationId: "auto-1" },
      { authorize: () => order.push("authorize") },
    );
    expectRuns(result);
    expect(order).toEqual(["authorize", "authorize"]);
    expect(port.calls.listRuns).toEqual([
      { automationId: "auto-1", workspacePath: WORKSPACE, workspaceIdentity: undefined },
    ]);
  });

  it("rejects an automation outside the workspace without reading its runs", async () => {
    const port = createPort({
      automations: [
        automation({
          automationId: "auto-9",
          workspaceKey: OTHER_WORKSPACE,
          workspacePath: OTHER_WORKSPACE,
        }),
      ],
      runs: [automationRun({ automationId: "auto-9" })],
    });
    expectFailure(await run(port, { view: "runs", automationId: "auto-9" }), "out_of_scope");
    expect(port.calls.listRuns).toEqual([]);
  });

  it("rejects an unknown automation without reading its runs", async () => {
    const port = createPort({ automations: [automation()] });
    expectFailure(await run(port, { view: "runs", automationId: "auto-404" }), "out_of_scope");
    expect(port.calls.listRuns).toEqual([]);
  });

  it("drops runs from another workspace and bounds the delivery", async () => {
    const runs = Array.from(
      { length: PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxRuns + 4 },
      (_, index) =>
        automationRun({
          runId: `auto-1:${1_700_000_000_000 + index}`,
          createdAt: 1_700_000_000_100 + index,
        }),
    );
    runs.push(
      automationRun({
        runId: "auto-1:manual:abc",
        trigger: "manual",
        scheduledAt: undefined,
        workspaceKey: OTHER_WORKSPACE,
      }),
    );
    const view = expectRuns(
      await run(createPort({ automations: [automation()], runs }), {
        view: "runs",
        automationId: "auto-1",
      }),
    );
    expect(view.items).toHaveLength(PLUGIN_AUTOMATIONS_PROJECTION_LIMITS.maxRuns);
    expect(view.total).toBe(runs.length - 1);
    expect(view.truncated).toBe(true);
  });

  it("delivers no session, error or model reference in a run", async () => {
    const view = expectRuns(
      await run(
        createPort({ automations: [automation()], runs: [automationRun()] }),
        { view: "runs", automationId: "auto-1" },
      ),
    );
    const item = view.items[0]!;
    expect(Object.keys(item).sort()).toEqual([
      "attempts",
      "automationId",
      "createdAt",
      "dispatchStatus",
      "outcome",
      "runId",
      "scheduledAt",
      "trigger",
      "updatedAt",
    ]);
    const serialized = JSON.stringify(view);
    for (const hidden of ["sess-hidden", "内部错误", "secret-model", "D:/work"]) {
      expect(serialized).not.toContain(hidden);
    }
  });

  it("maps a manual run without scheduledAt to null", async () => {
    const runs = [
      automationRun({ runId: "auto-1:manual:abc", trigger: "manual", scheduledAt: undefined }),
    ];
    const view = expectRuns(
      await run(createPort({ automations: [automation()], runs }), {
        view: "runs",
        automationId: "auto-1",
      }),
    );
    expect(view.items[0]!.scheduledAt).toBeNull();
    expect(view.items[0]!.trigger).toBe("manual");
  });
});

describe("plugin automation write boundary", () => {
  it("never calls a write entry point of the automation service", async () => {
    const writes = {
      create: vi.fn(),
      update: vi.fn(),
      setEnabled: vi.fn(),
      restart: vi.fn(),
      runNow: vi.fn(),
      delete: vi.fn(),
      deleteRun: vi.fn(),
    };
    const port = createPort({ automations: [automation()], runs: [automationRun()] });
    const projection = createPluginAutomationProjection({ ...port, ...writes });
    await projection({ workspacePath: WORKSPACE, input: { view: "list" }, authorize() {} });
    await projection({
      workspacePath: WORKSPACE,
      input: { view: "runs", automationId: "auto-1" },
      authorize() {},
    });
    await projection({
      workspacePath: WORKSPACE,
      input: { view: "run", automationId: "auto-1" },
      authorize() {},
    });
    for (const spy of Object.values(writes)) expect(spy).not.toHaveBeenCalled();
  });

  it("does not read before the request is validated", async () => {
    const port = createPort({ automations: [automation()] });
    expectFailure(await run(port, { view: "list", enabled: false }), "invalid_request");
    expect(port.calls).toEqual({ list: [], listRuns: [] });
  });
});