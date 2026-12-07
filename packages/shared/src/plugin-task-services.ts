import { z } from "zod";
import type {
  ZCodeAutomationDispatchStatus,
  ZCodeAutomationLifecycleStatus,
  ZCodeAutomationRunDispatchStatus,
  ZCodeAutomationRunOutcome,
  ZCodeAutomationTrigger,
} from "./automation-types.js";

/**
 * 私有 stdio 帧 `nativePlugin/readWorkspaceAutomations`
 * （OpenSpec `add-native-plugin-platform` 4.4 的自动化只读接线）。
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
 * 数字的 wire 镜像，`packages/services/src/picode-agent/nativePluginWorkspaceAutomations.test.ts` 守住
 * 两边一致。
 */
export const NATIVE_PLUGIN_TASK_SERVICE_LIMITS = {
  /** 一次交付的定时任务定义上限，与领域层 AUTOMATION_CREATE_LIMIT 同值。 */
  maxAutomations: 20,
  /** 一次交付的运行记录上限。 */
  maxAutomationRuns: 20,
  /** 标题字符上限。 */
  maxTitleChars: 200,
  /** 兼容展示用的 cron 表达式字符上限。 */
  maxCronChars: 100,
  /** 自动化 id 的字符上限。 */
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

const taskWorkspaceSchema = z.strictObject({
  workspacePath: z.string().trim().min(1),
  workspaceIdentity: z.string().trim().min(1).optional(),
});

/**
 * 请求帧：CLI 绑定工作区 + 原样插件载荷。能力取舍发生在宿主授权与投影。
 */
export const zcodeNativePluginWorkspaceTaskReadParamsSchema = z.strictObject({
  workspace: taskWorkspaceSchema,
  input: z.unknown(),
});

export type ZCodeNativePluginWorkspaceTaskReadParams = z.infer<
  typeof zcodeNativePluginWorkspaceTaskReadParamsSchema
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
