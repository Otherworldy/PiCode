import { describe, expect, it } from "vitest";
import { zcodeProtocolMethods } from "./picode-protocol/index.js";
import {
  NATIVE_PLUGIN_TASK_SERVICE_LIMITS,
  PLUGIN_AUTOMATION_DISPATCH_STATUSES,
  PLUGIN_AUTOMATION_LIFECYCLE_STATUSES,
  PLUGIN_AUTOMATION_RUN_DISPATCH_STATUSES,
  PLUGIN_AUTOMATION_RUN_OUTCOMES,
  PLUGIN_AUTOMATION_SERVICE_ERROR_CODES,
  PLUGIN_AUTOMATION_TRIGGERS,
  PLUGIN_TODO_SERVICE_ERROR_CODES,
  zcodeNativePluginAutomationReadResultSchema,
  zcodeNativePluginTodoCompleteResultSchema,
  zcodeNativePluginTodoReadResultSchema,
  zcodeNativePluginWorkspaceTaskReadParamsSchema,
  zcodeNativePluginWorkspaceTodoCompleteParamsSchema,
  type ZCodeNativePluginAutomationListView,
  type ZCodeNativePluginAutomationRunsView,
  type ZCodeNativePluginTodoCompleteView,
  type ZCodeNativePluginTodoListView,
} from "./plugin-task-services.js";

/**
 * 私有 stdio 帧 `nativePlugin/readWorkspaceTodos` / `nativePlugin/readWorkspaceAutomations` 的 wire 契约
 * （OpenSpec `add-native-plugin-platform` 4.4 的只读接线）。
 *
 * 帧只承载 CLI 绑定的工作区与不透明载荷；结果要么是「不可用」、投影稳定码，要么是一次**有界**投影。
 * 多一个字段、越界的标量、与 `truncated` 不自洽的 `total` 都按协议错误拒绝。
 */

const limits = NATIVE_PLUGIN_TASK_SERVICE_LIMITS;
const workspace = { workspacePath: "/workspace/project" };

const todoList: ZCodeNativePluginTodoListView = {
  kind: "list",
  items: [
    {
      id: "todo-1",
      title: "整理回归清单",
      status: "needs_review",
      tags: ["bug"],
      attachmentCount: 1,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_500,
    },
  ],
  total: 1,
  truncated: false,
};

const todoComplete: ZCodeNativePluginTodoCompleteView = {
  kind: "complete",
  todo: { ...todoList.items[0]!, status: "done" },
};

const automationList: ZCodeNativePluginAutomationListView = {
  kind: "list",
  items: [
    {
      automationId: "auto-1",
      title: "每晚回归",
      cronExpr: "0 2 * * *",
      enabled: true,
      lifecycleStatus: "active",
      dispatchStatus: "idle",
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

const automationRuns: ZCodeNativePluginAutomationRunsView = {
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
};

describe("nativePlugin task read frames", () => {
  it("carries the CLI workspace binding and the opaque selector only", () => {
    expect(
      zcodeNativePluginWorkspaceTaskReadParamsSchema.parse({
        workspace: { ...workspace, workspaceIdentity: " local:project " },
        input: { view: "list" },
      }),
    ).toEqual({
      workspace: { workspacePath: "/workspace/project", workspaceIdentity: "local:project" },
      input: { view: "list" },
    });
    expect(
      zcodeNativePluginWorkspaceTaskReadParamsSchema.parse({
        workspace,
        input: { view: "runs", automationId: "auto-1" },
      }),
    ).toEqual({ workspace, input: { view: "runs", automationId: "auto-1" } });
    // `input` 是不透明载荷：白名单属于宿主投影，帧不重复它的规则。
    expect(
      zcodeNativePluginWorkspaceTaskReadParamsSchema.parse({ workspace, input: "anything" }),
    ).toEqual({ workspace, input: "anything" });
  });

  it("rejects frames that address another workspace or drop the selector", () => {
    const invalid: unknown[] = [
      undefined,
      null,
      workspace,
      { workspace },
      { input: { view: "list" } },
      { workspace, input: { view: "list" }, extra: true },
      { workspace: { ...workspace, workspaceKey: "k" }, input: { view: "list" } },
      { workspace: { ...workspace, remoteSessionId: "remote-1" }, input: { view: "list" } },
      { workspace: { workspacePath: "" }, input: { view: "list" } },
      { workspace: { workspacePath: "   " }, input: { view: "list" } },
      { workspace: { workspacePath: 1 }, input: { view: "list" } },
      { workspace: { workspacePath: "/w", workspaceIdentity: "" }, input: { view: "list" } },
      { workspace: { workspacePath: "/w", workspaceIdentity: null }, input: { view: "list" } },
    ];
    for (const frame of invalid) {
      expect(zcodeNativePluginWorkspaceTaskReadParamsSchema.safeParse(frame).success).toBe(false);
    }
  });
});

describe("nativePlugin/readWorkspaceTodos response", () => {
  it("answers a bounded list, a projection code or unavailable", () => {
    expect(
      zcodeNativePluginTodoReadResultSchema.parse({ status: "available", view: todoList }),
    ).toEqual({ status: "available", view: todoList });
    for (const code of PLUGIN_TODO_SERVICE_ERROR_CODES) {
      expect(zcodeNativePluginTodoReadResultSchema.parse({ status: "failed", code })).toEqual({
        status: "failed",
        code,
      });
    }
    expect(zcodeNativePluginTodoReadResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });
  });

  it("rejects unknown codes, unknown view kinds and write views", () => {
    const invalid: unknown[] = [
      undefined,
      { status: "available" },
      { status: "available", view: { ...todoList, kind: "complete" } },
      { status: "available", view: { ...todoList, items: [], total: 1 } },
      { status: "available", view: { ...todoList, extra: true } },
      { status: "failed", code: "boom" },
      { status: "failed" },
      { status: "unavailable", extra: true },
      { status: "ok" },
    ];
    for (const result of invalid) {
      expect(zcodeNativePluginTodoReadResultSchema.safeParse(result).success).toBe(false);
    }
  });

  it("bounds every todo field at the wire limits", () => {
    const overLimit = {
      ...todoList,
      items: [{ ...todoList.items[0], title: "x".repeat(limits.maxTitleChars + 1) }],
    };
    expect(
      zcodeNativePluginTodoReadResultSchema.safeParse({ status: "available", view: overLimit })
        .success,
    ).toBe(false);
    const tooManyTags = {
      ...todoList,
      items: [
        {
          ...todoList.items[0],
          tags: Array.from({ length: limits.maxTags + 1 }, () => "t"),
        },
      ],
    };
    expect(
      zcodeNativePluginTodoReadResultSchema.safeParse({ status: "available", view: tooManyTags })
        .success,
    ).toBe(false);
    const tooLongTag = {
      ...todoList,
      items: [{ ...todoList.items[0], tags: ["t".repeat(limits.maxTagChars + 1)] }],
    };
    expect(
      zcodeNativePluginTodoReadResultSchema.safeParse({ status: "available", view: tooLongTag })
        .success,
    ).toBe(false);
    const tooManyItems = {
      ...todoList,
      items: Array.from({ length: limits.maxTodoItems + 1 }, (_, index) => ({
        ...todoList.items[0],
        id: `todo-${index}`,
      })),
      total: limits.maxTodoItems + 1,
    };
    expect(
      zcodeNativePluginTodoReadResultSchema.safeParse({ status: "available", view: tooManyItems })
        .success,
    ).toBe(false);
    // 标量越界是宿主映射 bug：未知状态、负计数、非安全整数都不伪装成事实。
    for (const item of [
      { ...todoList.items[0], status: "archived" },
      { ...todoList.items[0], attachmentCount: -1 },
      { ...todoList.items[0], createdAt: 1.5 },
      { ...todoList.items[0], id: "x".repeat(limits.maxTaskIdChars + 1) },
    ]) {
      expect(
        zcodeNativePluginTodoReadResultSchema.safeParse({
          status: "available",
          view: { ...todoList, items: [item] },
        }).success,
      ).toBe(false);
    }
  });
});

describe("nativePlugin/readWorkspaceAutomations response", () => {
  it("answers the list and runs views, a projection code or unavailable", () => {
    expect(
      zcodeNativePluginAutomationReadResultSchema.parse({
        status: "available",
        view: automationList,
      }),
    ).toEqual({ status: "available", view: automationList });
    expect(
      zcodeNativePluginAutomationReadResultSchema.parse({
        status: "available",
        view: automationRuns,
      }),
    ).toEqual({ status: "available", view: automationRuns });
    for (const code of PLUGIN_AUTOMATION_SERVICE_ERROR_CODES) {
      expect(zcodeNativePluginAutomationReadResultSchema.parse({ status: "failed", code })).toEqual(
        { status: "failed", code },
      );
    }
    expect(zcodeNativePluginAutomationReadResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });
  });

  it("rejects unknown enums, unbounded rows and mismatched totals", () => {
    const invalid: unknown[] = [
      undefined,
      { status: "available" },
      { status: "available", view: { ...automationList, kind: "runs" } },
      { status: "available", view: { ...automationRuns, kind: "list" } },
      { status: "available", view: { ...automationList, truncated: true } },
      {
        status: "available",
        view: {
          ...automationList,
          items: [{ ...automationList.items[0], lifecycleStatus: "expired" }],
        },
      },
      {
        status: "available",
        view: { ...automationList, items: [{ ...automationList.items[0], runCount: -1 }] },
      },
      {
        status: "available",
        view: {
          ...automationList,
          items: [{ ...automationList.items[0], title: "x".repeat(limits.maxTitleChars + 1) }],
        },
      },
      {
        status: "available",
        view: {
          ...automationList,
          items: [{ ...automationList.items[0], cronExpr: "x".repeat(limits.maxCronChars + 1) }],
        },
      },
      {
        status: "available",
        view: {
          ...automationRuns,
          items: [{ ...automationRuns.items[0], trigger: "cron" }],
        },
      },
      {
        status: "available",
        view: {
          ...automationRuns,
          items: [{ ...automationRuns.items[0], outcome: "cancelled" }],
        },
      },
      {
        status: "available",
        view: {
          ...automationRuns,
          items: [{ ...automationRuns.items[0], runId: "x".repeat(limits.maxRunIdChars + 1) }],
        },
      },
      { status: "failed", code: "boom" },
      { status: "unavailable", extra: true },
    ];
    for (const result of invalid) {
      expect(zcodeNativePluginAutomationReadResultSchema.safeParse(result).success).toBe(false);
    }
    // 上限之外的定义条数不会被交付：领域层的创建上限就是 20。
    const tooMany = {
      ...automationList,
      items: Array.from({ length: limits.maxAutomations + 1 }, (_, index) => ({
        ...automationList.items[0],
        automationId: `auto-${index}`,
      })),
      total: limits.maxAutomations + 1,
    };
    expect(
      zcodeNativePluginAutomationReadResultSchema.safeParse({ status: "available", view: tooMany })
        .success,
    ).toBe(false);
    const tooManyRuns = {
      ...automationRuns,
      items: Array.from({ length: limits.maxAutomationRuns + 1 }, () => ({
        ...automationRuns.items[0],
      })),
      total: limits.maxAutomationRuns + 1,
    };
    expect(
      zcodeNativePluginAutomationReadResultSchema.safeParse({
        status: "available",
        view: tooManyRuns,
      }).success,
    ).toBe(false);
  });
});

describe("nativePlugin/completeWorkspaceTodo frame", () => {
  it("uses the private completion frame method", () => {
    expect(zcodeProtocolMethods.nativePluginCompleteWorkspaceTodo).toBe(
      "nativePlugin/completeWorkspaceTodo",
    );
  });

  it("carries the CLI workspace binding and the single todo id only", () => {
    expect(
      zcodeNativePluginWorkspaceTodoCompleteParamsSchema.parse({
        workspace: { ...workspace, workspaceIdentity: " local:project " },
        todoId: "todo-1",
      }),
    ).toEqual({
      workspace: { workspacePath: "/workspace/project", workspaceIdentity: "local:project" },
      todoId: "todo-1",
    });
    // id 的完整形态由投影的 parsePluginTaskId 裁决；帧只收一个字符串，不复制第二套正则。
    expect(
      zcodeNativePluginWorkspaceTodoCompleteParamsSchema.safeParse({
        workspace,
        todoId: "../todo-1",
      }).success,
    ).toBe(true);
  });

  it("rejects extra fields, missing ids and addressable workspaces", () => {
    const invalid: unknown[] = [
      undefined,
      null,
      workspace,
      { workspace },
      { todoId: "todo-1" },
      { workspace, todoId: "todo-1", input: { view: "complete", id: "todo-1" } },
      { workspace, todoId: "todo-1", view: "complete" },
      { workspace, todoId: "todo-1", commandId: "cmd-1" },
      { workspace, todoId: "todo-1", extra: true },
      { workspace, todoId: 42 },
      { workspace: { ...workspace, workspaceKey: "k" }, todoId: "todo-1" },
      { workspace: { ...workspace, remoteSessionId: "remote-1" }, todoId: "todo-1" },
      { workspace: { workspacePath: "" }, todoId: "todo-1" },
      { workspace: { workspacePath: "   " }, todoId: "todo-1" },
      { workspace: { workspacePath: "/w", workspaceIdentity: "" }, todoId: "todo-1" },
    ];
    for (const frame of invalid) {
      expect(zcodeNativePluginWorkspaceTodoCompleteParamsSchema.safeParse(frame).success).toBe(
        false,
      );
    }
  });
});

describe("nativePlugin/completeWorkspaceTodo response", () => {
  it("answers exactly one completed row, a projection code or unavailable", () => {
    expect(
      zcodeNativePluginTodoCompleteResultSchema.parse({
        status: "completed",
        view: todoComplete,
      }),
    ).toEqual({ status: "completed", view: todoComplete });
    for (const code of PLUGIN_TODO_SERVICE_ERROR_CODES) {
      expect(zcodeNativePluginTodoCompleteResultSchema.parse({ status: "failed", code })).toEqual({
        status: "failed",
        code,
      });
    }
    expect(zcodeNativePluginTodoCompleteResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });
  });

  it("rejects list views, unknown codes and extra fields", () => {
    const invalid: unknown[] = [
      undefined,
      { status: "completed" },
      { status: "completed", view: todoList },
      { status: "completed", view: { ...todoComplete, extra: true } },
      { status: "completed", view: { ...todoComplete, kind: "list" } },
      {
        status: "completed",
        view: { ...todoComplete, todo: { ...todoComplete.todo, status: "needs_review" } },
      },
      {
        status: "completed",
        view: { ...todoComplete, todo: { ...todoComplete.todo, status: "archived" } },
      },
      { status: "available", view: todoComplete },
      { status: "failed", code: "boom" },
      { status: "failed" },
      { status: "unavailable", extra: true },
      { status: "ok" },
    ];
    for (const result of invalid) {
      expect(zcodeNativePluginTodoCompleteResultSchema.safeParse(result).success).toBe(false);
    }
  });
});

describe("nativePlugin task service mirror", () => {
  it("publishes the status sets the projections are derived from", () => {
    expect([...PLUGIN_AUTOMATION_LIFECYCLE_STATUSES]).toEqual([
      "active",
      "completed",
      "failed",
      "paused",
    ]);
    expect([...PLUGIN_AUTOMATION_DISPATCH_STATUSES]).toEqual([
      "idle",
      "claimed",
      "dispatched",
      "failed_to_dispatch",
    ]);
    expect([...PLUGIN_AUTOMATION_RUN_DISPATCH_STATUSES]).toEqual([
      "claimed",
      "dispatched",
      "failed_to_dispatch",
      "skipped",
    ]);
    expect([...PLUGIN_AUTOMATION_RUN_OUTCOMES]).toEqual([
      "running",
      "succeeded",
      "failed",
      "stopped",
    ]);
    expect([...PLUGIN_AUTOMATION_TRIGGERS]).toEqual(["schedule", "manual"]);
  });
});
