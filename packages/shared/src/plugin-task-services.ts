import { z } from "zod";
import type {
  ZCodeAutomationDispatchStatus,
  ZCodeAutomationLifecycleStatus,
  ZCodeAutomationRunDispatchStatus,
  ZCodeAutomationRunOutcome,
  ZCodeAutomationTrigger,
} from "./automation-types.js";
import { TODO_STATUSES } from "./todo-types.js";

/**
 * 私有 stdio 帧 `nativePlugin/readWorkspaceTodos` 与 `nativePlugin/readWorkspaceAutomations`
 * （OpenSpec `add-native-plugin-platform` 4.4 的待办与自动化只读接线）。
 *
 * 帧只承载两件事：CLI 绑定当前工作区的 identity/path，以及原样的插件载荷。工作区字段只用于与 Host
 * 已连接客户端的工作区比对——读取目标始终取 Host 侧的托管工作区，插件既不能指定也不能覆盖；载荷
 * 是不透明的，字段白名单与上限由宿主投影裁决。
 *
 * 结果与 Git/文件帧同构：`unavailable`、投影的稳定错误码，或一次**有界**投影。投影里没有提示词、
 * 路径、会话引用、模型选择与错误原文。
 */

/**
 * 帧边界上限。作者与宿主仍以投影常量为准（Host 交付前用本文件的契约复验一次）；这里只是同一组
 * 数字的 wire 镜像，`packages/services/src/picode-agent/nativePluginWorkspaceTodos.test.ts` 守住
 * 两边一致。
 */
export const NATIVE_PLUGIN_TASK_SERVICE_LIMITS = {
  /** 一次待办列表交付的条目上限。 */
  maxTodoItems: 100,
  /** 一次交付的定时任务定义上限，与领域层 AUTOMATION_CREATE_LIMIT 同值。 */
  maxAutomations: 20,
  /** 一次交付的运行记录上限。 */
  maxAutomationRuns: 20,
  /** 标题字符上限。 */
  maxTitleChars: 200,
  /** 单个标签字符上限。 */
  maxTagChars: 32,
  /** 一条待办交付的标签上限，与领域层 MAX_TODO_TAGS 一致。 */
  maxTags: 8,
  /** 兼容展示用的 cron 表达式字符上限。 */
  maxCronChars: 100,
  /** 待办与自动化 id 的字符上限。 */
  maxTaskIdChars: 100,
  /** 运行 id 字符上限（`automationId:scheduledAt` / `automationId:manual:uuid`）。 */
  maxRunIdChars: 200,
} as const;

/**
 * 自动化的四组领域枚举。宿主投影的状态集从这份镜像派生，所以「投影认识的值」与「帧接受的值」
 * 不会分叉；领域 union 增删时这里跟着编译失败。
 */
export const PLUGIN_AUTOMATION_LIFECYCLE_STATUSES = [
  "active",
  "completed",
  "failed",
  "paused",
] as const satisfies readonly ZCodeAutomationLifecycleStatus[];

export const PLUGIN_AUTOMATION_DISPATCH_STATUSES = [
  "idle",
  "claimed",
  "dispatched",
  "failed_to_dispatch",
] as const satisfies readonly ZCodeAutomationDispatchStatus[];

export const PLUGIN_AUTOMATION_RUN_DISPATCH_STATUSES = [
  "claimed",
  "dispatched",
  "failed_to_dispatch",
  "skipped",
] as const satisfies readonly ZCodeAutomationRunDispatchStatus[];

export const PLUGIN_AUTOMATION_RUN_OUTCOMES = [
  "running",
  "succeeded",
  "failed",
  "stopped",
] as const satisfies readonly ZCodeAutomationRunOutcome[];

export const PLUGIN_AUTOMATION_TRIGGERS = [
  "schedule",
  "manual",
] as const satisfies readonly ZCodeAutomationTrigger[];

/** 待办投影的稳定失败码；`state_conflict` 只由完成动作产生，读取路径不会出现。 */
export const PLUGIN_TODO_SERVICE_ERROR_CODES = [
  "invalid_request",
  "out_of_scope",
  "state_conflict",
  "unavailable",
] as const;

export type PluginTodoServiceErrorCode = (typeof PLUGIN_TODO_SERVICE_ERROR_CODES)[number];

/** 自动化只有读取，因此没有 `state_conflict`。 */
export const PLUGIN_AUTOMATION_SERVICE_ERROR_CODES = [
  "invalid_request",
  "out_of_scope",
  "unavailable",
] as const;

export type PluginAutomationServiceErrorCode =
  (typeof PLUGIN_AUTOMATION_SERVICE_ERROR_CODES)[number];

const boundedText = (maxChars: number) => z.string().max(maxChars);
const counter = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const optionalTimestamp = counter.nullable();

export const zcodeNativePluginTodoSummarySchema = z.strictObject({
  id: z.string().min(1).max(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTaskIdChars),
  title: boundedText(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTitleChars),
  // 待办状态只有一份来源：领域常量本身。
  status: z.enum(TODO_STATUSES),
  tags: z
    .array(boundedText(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTagChars))
    .max(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTags),
  attachmentCount: counter,
  createdAt: counter,
  updatedAt: counter,
});

export type ZCodeNativePluginTodoSummary = z.infer<typeof zcodeNativePluginTodoSummarySchema>;

/**
 * 待办列表视图。`total` 是作用域内的完整条数，`truncated` 只说明 `items` 被截断：两者与 `items`
 * 不自洽就是宿主映射 bug，按协议错误拒绝。
 */
export const zcodeNativePluginTodoListViewSchema = z
  .strictObject({
    kind: z.literal("list"),
    items: z
      .array(zcodeNativePluginTodoSummarySchema)
      .max(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTodoItems),
    total: counter,
    truncated: z.boolean(),
  })
  .refine(
    (view) => view.total >= view.items.length && view.truncated === view.total > view.items.length,
    {
      message: "total and truncated must agree with the delivered items",
      path: ["total"],
    },
  );

export type ZCodeNativePluginTodoListView = z.infer<typeof zcodeNativePluginTodoListViewSchema>;

const taskWorkspaceSchema = z.strictObject({
  workspacePath: z.string().trim().min(1),
  workspaceIdentity: z.string().trim().min(1).optional(),
});

/**
 * 请求帧：CLI 绑定工作区 + 原样插件载荷。两个能力共用同一形状——能力取舍发生在宿主授权与投影，
 * 不在帧结构里。
 */
export const zcodeNativePluginWorkspaceTaskReadParamsSchema = z.strictObject({
  workspace: taskWorkspaceSchema,
  input: z.unknown(),
});

export type ZCodeNativePluginWorkspaceTaskReadParams = z.infer<
  typeof zcodeNativePluginWorkspaceTaskReadParamsSchema
>;

/**
 * 完成写帧：CLI 已校验的工作区绑定 + 唯一 todo id。没有 `input`、`view`、能力或 `commandId`；
 * id 的完整形态由宿主投影的 `parsePluginTaskId` 裁决，帧不复制第二套正则。
 */
export const zcodeNativePluginWorkspaceTodoCompleteParamsSchema = z.strictObject({
  workspace: taskWorkspaceSchema,
  todoId: z.string(),
});

export type ZCodeNativePluginWorkspaceTodoCompleteParams = z.infer<
  typeof zcodeNativePluginWorkspaceTodoCompleteParamsSchema
>;

/** 响应帧：有界视图、投影稳定码或不可用；不回传校验细节、路径或异常文本。 */
export const zcodeNativePluginTodoReadResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("available"),
    view: zcodeNativePluginTodoListViewSchema,
  }),
  z.strictObject({
    status: z.literal("failed"),
    code: z.enum(PLUGIN_TODO_SERVICE_ERROR_CODES),
  }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginTodoReadResult = z.infer<typeof zcodeNativePluginTodoReadResultSchema>;

/**
 * 完成后的那一行。与列表里的同一行同形，只是视图名不同；不接受 list 视图混用，也不接受
 * 尚未落成 `done` 的行（领域服务返回非 `done` 属于宿主映射 bug）。
 */
export const zcodeNativePluginTodoCompleteViewSchema = z
  .strictObject({
    kind: z.literal("complete"),
    todo: zcodeNativePluginTodoSummarySchema,
  })
  .refine((view) => view.todo.status === "done", {
    message: "a completed view must carry a done row",
    path: ["todo", "status"],
  });

export type ZCodeNativePluginTodoCompleteView = z.infer<
  typeof zcodeNativePluginTodoCompleteViewSchema
>;

/**
 * 完成写帧的响应：恰好一个终态。`completed` 表示领域服务已确认这一行；`failed` 是投影稳定码；
 * `unavailable` 覆盖帧不合格、客户端不受信、工作区不匹配、无写端口或写路径抛错。
 */
export const zcodeNativePluginTodoCompleteResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("completed"),
    view: zcodeNativePluginTodoCompleteViewSchema,
  }),
  z.strictObject({
    status: z.literal("failed"),
    code: z.enum(PLUGIN_TODO_SERVICE_ERROR_CODES),
  }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginTodoCompleteResult = z.infer<
  typeof zcodeNativePluginTodoCompleteResultSchema
>;

export const zcodeNativePluginAutomationSummarySchema = z.strictObject({
  automationId: z.string().min(1).max(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTaskIdChars),
  title: boundedText(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTitleChars),
  cronExpr: boundedText(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxCronChars),
  enabled: z.boolean(),
  lifecycleStatus: z.enum(PLUGIN_AUTOMATION_LIFECYCLE_STATUSES),
  dispatchStatus: z.enum(PLUGIN_AUTOMATION_DISPATCH_STATUSES),
  runCount: counter,
  /** 有限次任务的上限；无限循环为 null。 */
  maxRuns: optionalTimestamp,
  nextRunAt: optionalTimestamp,
  lastRunAt: optionalTimestamp,
  updatedAt: counter,
});

export type ZCodeNativePluginAutomationSummary = z.infer<
  typeof zcodeNativePluginAutomationSummarySchema
>;

export const zcodeNativePluginAutomationRunSummarySchema = z.strictObject({
  /** 运行 id，不含会话引用。 */
  runId: z.string().min(1).max(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxRunIdChars),
  automationId: z.string().min(1).max(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTaskIdChars),
  trigger: z.enum(PLUGIN_AUTOMATION_TRIGGERS),
  dispatchStatus: z.enum(PLUGIN_AUTOMATION_RUN_DISPATCH_STATUSES),
  /** 尚未产出结果时为 null。 */
  outcome: z.enum(PLUGIN_AUTOMATION_RUN_OUTCOMES).nullable(),
  attempts: counter,
  /** manual 触发没有理论调度时刻。 */
  scheduledAt: optionalTimestamp,
  createdAt: counter,
  updatedAt: counter,
});

export type ZCodeNativePluginAutomationRunSummary = z.infer<
  typeof zcodeNativePluginAutomationRunSummarySchema
>;

const totalsAgreeWithItems = <T extends { items: unknown[]; total: number; truncated: boolean }>(
  view: T,
): boolean => view.total >= view.items.length && view.truncated === view.total > view.items.length;

export const zcodeNativePluginAutomationListViewSchema = z
  .strictObject({
    kind: z.literal("list"),
    items: z
      .array(zcodeNativePluginAutomationSummarySchema)
      .max(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxAutomations),
    total: counter,
    truncated: z.boolean(),
  })
  .refine(totalsAgreeWithItems, {
    message: "total and truncated must agree with the delivered items",
    path: ["total"],
  });

export type ZCodeNativePluginAutomationListView = z.infer<
  typeof zcodeNativePluginAutomationListViewSchema
>;

export const zcodeNativePluginAutomationRunsViewSchema = z
  .strictObject({
    kind: z.literal("runs"),
    items: z
      .array(zcodeNativePluginAutomationRunSummarySchema)
      .max(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxAutomationRuns),
    total: counter,
    truncated: z.boolean(),
  })
  .refine(totalsAgreeWithItems, {
    message: "total and truncated must agree with the delivered items",
    path: ["total"],
  });

export type ZCodeNativePluginAutomationRunsView = z.infer<
  typeof zcodeNativePluginAutomationRunsViewSchema
>;

export const zcodeNativePluginAutomationViewSchema = z.union([
  zcodeNativePluginAutomationListViewSchema,
  zcodeNativePluginAutomationRunsViewSchema,
]);

export type ZCodeNativePluginAutomationView = z.infer<typeof zcodeNativePluginAutomationViewSchema>;

export const zcodeNativePluginAutomationReadResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("available"),
    view: zcodeNativePluginAutomationViewSchema,
  }),
  z.strictObject({
    status: z.literal("failed"),
    code: z.enum(PLUGIN_AUTOMATION_SERVICE_ERROR_CODES),
  }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginAutomationReadResult = z.infer<
  typeof zcodeNativePluginAutomationReadResultSchema
>;
