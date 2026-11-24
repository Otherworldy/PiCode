import { z } from "zod";
import { zcodeNativePluginSessionSummarySchema } from "./plugin-session-list.js";
import { zcodeTaskModeSchema } from "./picode-task-mode-schema.js";

/**
 * 私有 stdio 帧 `nativePlugin/writeSessionMetadata`（OpenSpec `add-native-plugin-platform` 3.2）。
 *
 * 工作区只用于与 Host 已托管工作区比对。会话行写的 `sessionId` 来自 CLI 冻结的目标；
 * 工作区创建没有 `sessionId`。`binding` 只作 Host 回执记忆的键，插件载荷没有目标字段。
 *
 * `commandId` 归 CLI：同一手势的重发沿用同一值，Host 按「绑定 + 代次 + 目标 + 动作 + `commandId`」
 * 记忆回执，因此这条字段必须原样透传，不能按请求号另外派生。
 *
 * 结果只有四种终态：`unavailable`（不可交付）、`rejected`/`failed`（适配器稳定码）、`unknown`
 * （已派发但这一次无法确认终态），以及一次**有界**回执（`ok`/`stale` + 领域确认后的会话元数据）。
 * 回执投影与列表帧的单条元数据同形：不含工作区路径、身份键、正文或列表成员关系（`pinned`/`archived`
 * 只由列表 `kind` 决定，置顶与归档的 `ok` 只表示领域确认）。
 * 回执没有「重放」位：面向调用方的重复去重由 CLI 在自己的实例上按 `commandId` 完成。
 *
 * `session.deleteArchived` 不走元数据回执，而是**独立的严格删除结果**（`deleted`/`conflict`/`failed`
 * + `deletion` 投影，`retryable: true`）：删除后那一行已不在列表里，回执不携带任何会话元数据；
 * 目标已恢复时是受归档 guard 保护的空操作（`conflict`），不是第二种成功。
 */

/** 会话行写必须带冻结目标；创建属于工作区，分组仍不接入。 */
const TARGETED_SESSION_WRITE_ACTIONS = [
  "session.rename",
  "session.unread",
  "session.pin",
  "session.archive",
  "session.deleteArchived",
] as const;

export const NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS = [
  "session.create",
  ...TARGETED_SESSION_WRITE_ACTIONS,
] as const;

export type ZCodeNativePluginSessionMetadataWriteAction =
  (typeof NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS)[number];

/** 帧边界上限。`commandId` 只用于同一手势的重发去重，不是持久幂等键。 */
export const NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS = {
  maxBindingIdChars: 200,
  maxCommandIdChars: 200,
  maxSessionIdChars: 200,
  /** 与 `PLUGIN_TASK_METADATA_MAX_TITLE_LENGTH`、列表投影同值：CLI 早退校验，Host 仍由领域复核。 */
  maxTitleChars: 200,
} as const;

/** 适配器交付过的全部失败码；帧上只回码，不回领域文案。 */
export const PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES = [
  "unknown-action",
  "invalid-target",
  "invalid-input",
  "gesture-missing",
  "task-state-conflict",
  "plugin_capability_unsupported",
  "task-service-failed",
] as const;

export type PluginSessionMetadataWriteErrorCode =
  (typeof PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES)[number];

/**
 * 请求帧：CLI 绑定工作区 + 动作 + 实例冻结的会话目标 + 写绑定身份 + 本次手势的 `commandId` + 原样载荷。
 * 没有能力集合、附件 ID 或插件自报的授权；顶层的额外字段一律整帧拒绝。
 */
export const zcodeNativePluginSessionCreateInputSchema = z.strictObject({
  mode: zcodeTaskModeSchema.optional(),
});

const writeParamsShape = {
  workspace: z.strictObject({
    workspacePath: z.string().trim().min(1),
    workspaceIdentity: z.string().trim().min(1).optional(),
  }),
  /** CLI 侧写绑定的身份：只用于 Host 的回执记忆，不参与授权判定。 */
  binding: z.strictObject({
    bindingId: z
      .string()
      .trim()
      .min(1)
      .max(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxBindingIdChars),
    generation: z.number().int().min(1),
  }),
  commandId: z
    .string()
    .trim()
    .min(1)
    .max(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxCommandIdChars),
};

export const zcodeNativePluginSessionMetadataWriteParamsSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...writeParamsShape,
    action: z.literal("session.create"),
    input: zcodeNativePluginSessionCreateInputSchema,
  }),
  z.strictObject({
    ...writeParamsShape,
    action: z.enum(TARGETED_SESSION_WRITE_ACTIONS),
    // 会话行写只认 CLI 冻结的目标。
    sessionId: z.string().trim().min(1).max(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxSessionIdChars),
    input: z.unknown(),
  }),
]);

export type ZCodeNativePluginSessionMetadataWriteParams = z.infer<
  typeof zcodeNativePluginSessionMetadataWriteParamsSchema
>;

/** 有界回执共有字段：只有领域确认后的单条会话元数据。 */
const writeReceiptShape = {
  /** 本帧只放行没有持久幂等表的动作，所以重发不是安全的补偿。 */
  retryable: z.literal(false),
  /** 与列表帧的单条投影同形：不带路径、身份键、正文，也不带列表成员关系。 */
  session: zcodeNativePluginSessionSummarySchema,
} as const;

/**
 * 响应帧：`ok`/`stale` 回执、适配器稳定码或不可用；不回传校验细节、路径或异常文本。
 * `stale` 表示已读 CAS 未命中（领域 `cleared` 为 false），回执里的 `unreadAt` 有值才是领域当前值——
 * 这一行已被别处清除时不带它，也不是第二种「已提交」。
 * `unknown` 是「已派发、但这一次无法确认终态」：既不当成功，也不能说没跑，调用方只能重读有界列表。
 */
export const zcodeNativePluginSessionMetadataWriteResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), ...writeReceiptShape }),
  z.strictObject({ status: z.literal("stale"), ...writeReceiptShape }),
  z.strictObject({
    status: z.literal("rejected"),
    retryable: z.literal(false),
    code: z.enum(PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES),
  }),
  z.strictObject({
    status: z.literal("failed"),
    retryable: z.literal(false),
    code: z.enum(PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES),
  }),
  /** 已派发但无法确认：没有稳定码，也不承诺任何会话数据。 */
  z.strictObject({ status: z.literal("unknown"), retryable: z.literal(false) }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginSessionMetadataWriteResult = z.infer<
  typeof zcodeNativePluginSessionMetadataWriteResultSchema
>;

/**
 * 归档删除的逐项结果，与适配器 `PluginTaskMetadataDeletion` 同形：
 * `deleted`/`conflict` 都保留会话历史，`failed` 表示领域两项都没确认。
 */
export const NATIVE_PLUGIN_SESSION_DELETION_OUTCOMES = ["deleted", "conflict", "failed"] as const;

export const zcodeNativePluginSessionDeletionSchema = z.strictObject({
  /** 回显实例冻结的目标：客户端据此确认删掉的是自己请求的那一行。 */
  sessionId: z
    .string()
    .trim()
    .min(1)
    .max(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxSessionIdChars),
  outcome: z.enum(NATIVE_PLUGIN_SESSION_DELETION_OUTCOMES),
});

export type ZCodeNativePluginSessionDeletion = z.infer<
  typeof zcodeNativePluginSessionDeletionSchema
>;

/** 每一条删除结果只接受与自己状态一致的 `outcome`：删除回执不自相矛盾。 */
const deletionReceipt = <Outcome extends (typeof NATIVE_PLUGIN_SESSION_DELETION_OUTCOMES)[number]>(
  outcome: Outcome,
) => zcodeNativePluginSessionDeletionSchema.extend({ outcome: z.literal(outcome) });

/**
 * 删除已归档的**独立严格删除结果**（`session.deleteArchived`）。
 *
 * 与元数据回执分开的两条理由：
 * - `deleted` 不携带任何会话元数据——这一行已经从列表里消失，插件只能重读有界列表；
 * - `conflict` 是目标已退出归档时受 guard 保护的空操作（会话与历史都保留），它是唯一
 *   `retryable: true` 的写结论，不能折成 `failed`。
 *
 * `rejected`/`unknown`/`unavailable` 与元数据回执同义且不可重发：`unknown` 不自动重试。
 */
export const zcodeNativePluginSessionDeletionResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("deleted"),
    /** 归档 guard + tombstone 让重发安全：这是唯一可重发的写动作。 */
    retryable: z.literal(true),
    deletion: deletionReceipt("deleted"),
  }),
  z.strictObject({
    status: z.literal("conflict"),
    retryable: z.literal(true),
    code: z.literal("task-state-conflict"),
    deletion: deletionReceipt("conflict"),
  }),
  z.strictObject({
    status: z.literal("failed"),
    retryable: z.literal(true),
    code: z.enum(PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES),
    deletion: deletionReceipt("failed"),
  }),
  z.strictObject({
    status: z.literal("rejected"),
    retryable: z.literal(false),
    code: z.enum(PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES),
  }),
  z.strictObject({ status: z.literal("unknown"), retryable: z.literal(false) }),
  z.strictObject({ status: z.literal("unavailable") }),
]);

export type ZCodeNativePluginSessionDeletionResult = z.infer<
  typeof zcodeNativePluginSessionDeletionResultSchema
>;

/**
 * 这条私有写帧的完整应答：元数据回执与删除结果是**两支互斥的严格形状**，共用一个 `status` 判别。
 * 两支都不接受对方的多余字段，因此不存在「既带会话元数据又带删除投影」的回执。
 */
export const zcodeNativePluginSessionMetadataWriteFrameResultSchema = z.union([
  zcodeNativePluginSessionMetadataWriteResultSchema,
  zcodeNativePluginSessionDeletionResultSchema,
]);

export type ZCodeNativePluginSessionMetadataWriteFrameResult = z.infer<
  typeof zcodeNativePluginSessionMetadataWriteFrameResultSchema
>;
