// ConversationRow：行类型自包含。
// 三条结构性规则：row 自包含（渲染任一行不需看别的行）；
// 结构变化换整行（row.upserted），文本增长用 append（row.delta）；turn 是 row 上的标签不是容器。
import { z } from "zod";
import { executionOutputPreviewSchema } from "../execution-output-preview.js";
import { timestampSchema } from "./core.js";
import { conversationInputSourceSchema } from "./input-intent.js";
import { subagentSettlementSchema } from "./subagentSettlement.js";

// RowBase。rowId：session 内单调、永不复用、事件日志的确定性纯函数。
const rowBaseFields = {
  rowId: z.number(),
  turnId: z.string(),
  // canonical identity：新 CLI 每行必传；optional 只用于兼容旧版帧。
  // entityId 定位持久实体，productTurnId 是产品轮次，不得由 UI 重猜。
  entityId: z.string().min(1).optional(),
  productTurnId: z.string().min(1).optional(),
  visibility: z.literal("visible").optional(),
  createdAt: timestampSchema,
  createdAtSeq: z.number(),
  // 缺省全 false；只下发为 true 的键。canRewind 不在载荷内（rewind = editUserQuery 的 UI 入口）。
  actions: z
    .object({
      canFork: z.literal(true).optional(),
      canEdit: z.literal(true).optional(),
      canRetry: z.literal(true).optional(),
      canRewindFiles: z.literal(true).optional(),
      editDisposition: z.enum(["rewind", "fork"]).optional(),
    })
    .optional(),
} as const;

export const rowActionsSchema = rowBaseFields.actions;
export type RowActions = NonNullable<z.infer<typeof rowActionsSchema>>;

// 后台结果来源元数据（bash / subagent）。
export const backgroundResultOriginMetaSchema = z.object({
  backgroundSource: z.enum(["bash", "subagent"]),
  workId: z.string().min(1),
  title: z.string().min(1),
});
export type BackgroundResultOriginMeta = z.infer<typeof backgroundResultOriginMetaSchema>;

export const turnWorkSegmentSchema = z.object({
  segmentId: z.string().min(1),
  triggerEntityId: z.string().min(1).optional(),
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  activeMs: z.number().nonnegative().optional(),
  // 段内已结束的等待累计毫秒数（权限审批、用户提问、hook 审核）。
  waitedMs: z.number().nonnegative().optional(),
  // 当前仍在进行的那段等待的起点。没有等待时不写。
  waitingSince: timestampSchema.optional(),
});
export type TurnWorkSegment = z.infer<typeof turnWorkSegmentSchema>;

// turnHeader：product turn 边界 + 权威工时 + 每轮文件摘要。
// guide 产生的内部折叠边界由 workSegments 表达；行归属仍由 CLI 决定，客户端零归属逻辑。
/**
 * 本轮模型调用的用量汇总。Pi 的 `usage.input` 不含 cache，三类互不相交，
 * 相加才是这一轮的 prompt 总量。命中率不能拿 `cacheRead / input` 算：
 * 实测 input=22、cacheRead=3840 会得出 17400%。
 */
export const turnUsageSchema = z.object({
  providerId: z.string().optional(),
  modelId: z.string().optional(),
  inputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  cacheWriteTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  /** 本轮所有模型调用的时长之和（含首 token 等待），Pi 的单调钟 durationMs。
   * 任一次调用缺时长就不写：缺了当 0 会让吐字速度偏大。 */
  llmDurationMs: z.number().nonnegative().optional(),
  /** 首 token 等待之和。历史重放没有这个数，缺省时吐字速度退回总时长。 */
  ttftMs: z.number().nonnegative().optional(),
});

export type TurnUsage = z.infer<typeof turnUsageSchema>;

export const turnHeaderRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("turnHeader"),
  origin: z.enum(["userInput", "backgroundResult", "editRerun"]),
  // 执行语义由 CLI 投影裁决；UI 不得根据输入文本或 duration 反推。
  // optional 仅用于兼容旧 snapshot，新的 turnHeader 一律显式写入。
  executionKind: z.enum(["agent", "controlOnly"]).optional(),
  // 当前 query 的命令归因与历史轮次数；optional 兼容旧 transcript/snapshot。
  sourceCommandId: z.string().optional(),
  historyRoundCount: z.number().int().nonnegative().optional(),
  state: z.enum(["running", "completedSuccess", "completedInterrupted", "failed"]),
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  // 权威工时：排除权限等待/用户输入等待。
  activeMs: z.number().optional(),
  // 本轮已结束的等待累计毫秒数。运行中客户端用 waitedMs + (now - waitingSince) 扣秒数，
  // 免得「工作中 N 秒」把审批和提问的等待算成干活时间。
  waitedMs: z.number().nonnegative().optional(),
  // 当前仍在进行的那段等待的起点。没有等待时不写。
  waitingSince: timestampSchema.optional(),
  // guide 不切 product turn，但每条 accepted guide 都开启独立视觉工作段。
  // 普通 turn 缺省以保持旧 snapshot 兼容；一旦出现 guide，CLI 负责完整投影首段与后续段。
  workSegments: z.array(turnWorkSegmentSchema).optional(),
  // Pi 最近一次对话请求所用的物理模型。旧记录或尚未路由时缺省。
  lastRequestModel: z.object({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
    thinkingLevel: z.string().min(1).optional(),
  }).optional(),
  // 本轮用量。缺省表示这一轮没有发生过模型调用，客户端不画用量卡。
  usage: turnUsageSchema.optional(),
  originMeta: backgroundResultOriginMetaSchema.optional(),
  fileChanges: z
    .object({
      additions: z.number(),
      deletions: z.number(),
      files: z.number(),
      state: z.enum(["active", "reverted"]).optional(),
    })
    .optional(),
});
export type TurnHeaderRow = z.infer<typeof turnHeaderRowSchema>;

// userInput。originMeta 消灭文本嗅探。
export const userInputRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("userInput"),
  text: z.string(),
  origin: z.enum(["realUser", "backgroundResult", "mailbox", "synthetic"]),
  originMeta: z
    .object({
      backgroundSource: z.enum(["bash", "subagent"]).optional(),
      workId: z.string().optional(),
      senderSessionId: z.string().optional(),
      senderLabel: z.string().optional(),
    })
    .optional(),
  // 经 turn-steer 注入（guideModeTurnSteer）。
  guided: z.literal(true).optional(),
  // realUser/guided 必带；系统来源缺省。overlay 收口锚点。
  sourceCommandId: z.string().optional(),
  // edit/retry 会生成新的 sourceCommandId；该字段固定指向 canonical input 根，
  // 用于一次性恢复预算等跨重跑 lineage 判定。旧 transcript 可缺省。
  rootSourceCommandId: z.string().optional(),
  // 提交端身份由 CLI admission 写入；旧 transcript 可缺省。
  clientId: z.string().optional(),
  attachments: z
    .array(
      z.object({
        ref: z.string(),
        fileName: z.string(),
        mime: z.string(),
        bytes: z.number(),
        previewRef: z.string().optional(),
      }),
    )
    .optional(),
  // 插件 UI 代发的消息带来源；卡片显示"来自插件 X"。旧 transcript 可缺省。
  source: conversationInputSourceSchema.optional(),
});
export type UserInputRow = z.infer<typeof userInputRowSchema>;

// assistantText / reasoning。
// 不变量：追加只能进 state="streaming" 的行；普通新 response 必然新 rowId。唯一例外是
// ProductProjection 已由 length/zero-tool 事实确认的 output-token Continue，会重新打开同 turn
// 且视觉紧邻的 assistantText row；客户端仍只观察标准 row.upserted + row.delta。
export const assistantTextRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("assistantText"),
  // 同一模型 response 的正文与工具共享此 ID；optional 兼容旧 snapshot。
  assistantResponseId: z.string().min(1).optional(),
  // assistant 请求起止事实；completed rows 用 duration，streaming rows 用 startedAt ticker。
  assistantResponseStartedAt: timestampSchema.optional(),
  assistantResponseDurationMs: z.number().nonnegative().optional(),
  // 本次模型请求到首个有效内容的耗时；同 response 共享，历史缺测不回填。
  assistantResponseTtftMs: z.number().nonnegative().optional(),
  text: z.string(),
  state: z.enum(["streaming", "complete", "interrupted", "failed"]),
  model: z.string().optional(),
  feedback: z.enum(["like", "dislike"]).optional(),
  /** 存在时这行是一条子代理结算通知，UI 用工具卡样式渲染，不当普通正文。 */
  subagentSettlement: subagentSettlementSchema.optional(),
});
export type AssistantTextRow = z.infer<typeof assistantTextRowSchema>;

export const reasoningRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("reasoning"),
  // 同一模型 response 的思考、正文与工具共享此 ID；optional 兼容旧 snapshot。
  assistantResponseId: z.string().min(1).optional(),
  // 与 reasoning block 自身的 durationMs 区分；这是整个 assistant 请求耗时。
  assistantResponseStartedAt: timestampSchema.optional(),
  assistantResponseDurationMs: z.number().nonnegative().optional(),
  // 本次模型请求到首个有效内容的耗时；同 response 共享，历史缺测不回填。
  assistantResponseTtftMs: z.number().nonnegative().optional(),
  text: z.string(),
  state: z.enum(["streaming", "complete", "interrupted"]),
  durationMs: z.number().optional(),
});
export type ReasoningRow = z.infer<typeof reasoningRowSchema>;

// toolCall 展示层 schema 已拆至 ./toolDisplay.ts（rows.ts 受 max-lines 约束）。
import { toolCallDisplaySchema, toolOutputSchema, toolProgressSchema } from "./toolDisplay.js";

export const cuaAppIdentitySchema = z
  .object({
    pid: z.number().int().positive(),
    name: z.string().trim().min(1).max(256),
    bundleId: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type CuaAppIdentity = z.infer<typeof cuaAppIdentitySchema>;

// V4 工具行与 Host 消息选择器共用形状，校验不等同于归属证明。
export const assistantTranscriptMessageIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u);

/** Read-only answer history: no executable handles, paths or attachment bytes. */
export const interactionSummarySchema = z.strictObject({
  version:z.literal(1),title:z.string().min(1).max(65536),status:z.enum(["submitted","cancelled"]),
  delivery:z.enum(["unconfirmed","returned","failed"]),
  fields:z.array(z.strictObject({label:z.string().max(65536),selected:z.array(z.string().max(65536)).max(32).optional(),
    text:z.string().max(65536).optional(),images:z.array(z.strictObject({ref:z.string().regex(/^ta_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u),displayName:z.string().max(200),mime:z.enum(["image/png","image/jpeg","image/webp"])})).max(8).optional()})).max(32),
});
export type InteractionSummary = z.infer<typeof interactionSummarySchema>;
export const toolCallRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("toolCall"),
  assistantTranscriptMessageId: assistantTranscriptMessageIdSchema.optional(),
  // 同一模型 response 的正文与工具共享此 ID；optional 兼容旧 snapshot。
  assistantResponseId: z.string().min(1).optional(),
  // 工具共享模型响应的 TTFT；总耗时在响应与工具执行阶段之间切换。
  assistantResponseStartedAt: timestampSchema.optional(),
  assistantResponseDurationMs: z.number().nonnegative().optional(),
  // 本次模型请求到首个有效内容的耗时；同 response 共享，历史缺测不回填。
  assistantResponseTtftMs: z.number().nonnegative().optional(),
  toolCallId: z.string(),
  toolName: z.string(),
  status: z.enum(["inputStreaming", "pendingApproval", "running", "success", "error", "cancelled"]),
  inputText: z.string(),
  input: z.unknown().optional(),
  interactionSummary: interactionSummarySchema.optional(),
  cuaApp: cuaAppIdentitySchema.optional(),
  output: toolOutputSchema.optional(),
  // display 解析失败只丢这张卡的载荷，不拒整条 row（理由见 toolDisplay.ts 的 toolOutputSchema
  // 注释：装饰载荷不得决定 row/帧/订阅的生死）。
  display: toolCallDisplaySchema.optional().catch(undefined),
  // （2026-09-12）：原 widgetState / widgetStateVisibility 已删除，插件 UI 界面状态不再进 row。
  // status=error 时必带。
  error: z.object({ code: z.string(), message: z.string() }).optional(),
  // 运行中出现（ToolCallProgress 事件），终态清除。
  progress: toolProgressSchema.optional(),
  // continuous/replayable 共用的有界 Bash 内容，终态或后台移交时清除。
  outputPreview: executionOutputPreviewSchema.optional(),
  // status=pendingApproval 时指向 pendingInteractions 项。
  approvalInteractionId: z.string().optional(),
  backgrounded: z.literal(true).optional(),
  workId: z.string().optional(),
  // 保留 startedAt 供既有累计 toolMs 使用，执行边界单独记录，避免改写聚合口径。
  executionStartedAt: timestampSchema.optional(),
  startedAt: timestampSchema.optional(),
  endedAt: timestampSchema.optional(),
});
export type ToolCallRow = z.infer<typeof toolCallRowSchema>;

// 分享结果物是会话正式投影的一部分；ref 在本地投影中是受 Host 授权的读取引用，
// 公开分享投影必须将其替换为 zcode-artifact://share/:id，禁止透传本地路径。
export const conversationArtifactTypeSchema = z.enum([
  "pdf",
  "pptx",
  "docx",
  "xlsx",
  "image",
  "html",
  "md",
  "text",
]);
export type ConversationArtifactType = z.infer<typeof conversationArtifactTypeSchema>;

export const artifactRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("artifact"),
  artifactVersionId: z.string().trim().min(1),
  logicalArtifactKey: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  artifactType: conversationArtifactTypeSchema,
  mimeType: z.string().trim().min(1),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  ref: z.string().trim().min(1),
  state: z.literal("current"),
});
export type ArtifactRow = z.infer<typeof artifactRowSchema>;

// subagent。前提：subagent 镜像事件必须进事件日志。
export const subagentRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("subagent"),
  // 触发该子智能体的 Agent/Task 工具调用；并发 spawn 顺序不可作为关联依据。
  parentToolCallId: z.string().optional(),
  subagentType: z.string(),
  status: z.enum(["running", "success", "failed", "cancelled"]),
  summaryText: z.string(),
  // 存在 → UI 可下钻订阅 conversation/<childSessionId>（不内嵌 child rows）。
  childSessionId: z.string().optional(),
  backgrounded: z.literal(true).optional(),
  workId: z.string().optional(),
  startedAt: timestampSchema.optional(),
  endedAt: timestampSchema.optional(),
});
export type SubagentRow = z.infer<typeof subagentRowSchema>;

// Hook runtime descriptor 只用于 CLI event/projection 输入兼容。对话 wire row 使用下方
// client-safe summary，不携带命令、绝对路径、stdin/stdout/stderr/tool input 或环境变量。
export const hookExecutionDescriptorSchema = z
  .object({
    clientVisible: z.literal(true),
    sourceKind: z.enum(["user", "plugin", "project", "internal"]),
    sourcePath: z.string().optional(),
    pluginId: z.string().optional(),
    pluginName: z.string().optional(),
    statusMessage: z.string().optional(),
    executionType: z.enum(["process", "command"]),
    executionMode: z.enum(["foreground", "background"]),
    commandDisplay: z.string(),
    timeoutMs: z.number().int().positive(),
  })
  .strict();
export type HookExecutionDescriptor = z.infer<typeof hookExecutionDescriptorSchema>;

export const hookExecutionProjectionSchema = z
  .object({
    hookRunId: z.string().min(1),
    hookIndex: z.number().int().nonnegative(),
    // 同一 runId 已观察到 HookRunStarted 才为 true；admission-only blocked 为 false。
    didExecute: z.boolean(),
    state: z.enum(["running", "completed", "failed"]),
    outcome: z.enum(["success", "blocked", "failed", "cancelled", "timed_out"]).optional(),
    blockReason: z.string().trim().min(1).optional(),
    startedAt: timestampSchema,
    endedAt: timestampSchema.optional(),
    durationMs: z.number().nonnegative().optional(),
    displayName: z.string().trim().min(1),
    sourceKind: z.enum(["user", "plugin", "project"]),
    pluginName: z.string().optional(),
    toolName: z.string().optional(),
  })
  .strict();
export type HookExecutionProjection = z.infer<typeof hookExecutionProjectionSchema>;

export const hookInvocationRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("hookInvocation"),
  hookInvocationId: z.string().min(1),
  hookEventName: z.enum([
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
  ]),
  hookCount: z.number().int().positive(),
  state: z.enum(["running", "completed", "failed"]),
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  durationMs: z.number().nonnegative().optional(),
  lane: z.enum(["assistantWork", "toolBefore", "toolAfter"]),
  anchorToolCallId: z.string().optional(),
  executions: z.array(hookExecutionProjectionSchema),
});
export type HookInvocationRow = z.infer<typeof hookInvocationRowSchema>;

// timelineMarker。
// compact.status=cancelled 表示 auto compact 被 stop；失败终态为 failed。
export const timelineMarkerPayloadSchema = z.union([
  z.object({
    type: z.literal("compact"),
    origin: z.enum(["manual", "auto"]),
    status: z.enum(["running", "success", "failed", "noop", "cancelled"]),
    tokensBefore: z.number().optional(),
    tokensAfter: z.number().optional(),
    summary: z.string().optional(),
    summaryRef: z.string().optional(),
    // Pi 拒绝或模型失败时的原因。成功压缩没有这个字段。
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("branchSummary"),
    summary: z.string(),
    // running：正在总结被裁掉的分支。done 或缺省：摘要已写入。
    status: z.enum(["running", "done"]).optional(),
  }),
  // 扩展斜杠命令的 notify。不是用户消息，也不进模型上下文。
  z.object({
    type: z.literal("extensionOutput"),
    command: z.string(),
    text: z.string(),
  }),
  // 出现在 child 会话首部（forkTimelineIsBoundary）。
  z.object({
    type: z.literal("forkNotice"),
    parentSessionId: z.string(),
    parentRowId: z.number(),
  }),
  // 出现在 parent（可选展示）。
  z.object({
    type: z.literal("forkCreated"),
    childSessionId: z.string(),
    atRowId: z.number(),
  }),
  z.object({
    type: z.literal("modelChange"),
    fromProvider: z.string(),
    fromModel: z.string(),
    toProvider: z.string(),
    toModel: z.string(),
    toThought: z.string(),
  }),
  z.object({
    type: z.literal("modelChange"),
    // 显式 ∅→X 模型边界没有来源；never 保证两个来源字段不能只出现一个，
    // 避免 renderer 接收到半个 provider/model 元组。
    fromProvider: z.never().optional(),
    fromModel: z.never().optional(),
    toProvider: z.string(),
    toModel: z.string(),
    toThought: z.string(),
  }),
  z.object({
    type: z.literal("retryNotice"),
    attempt: z.number(),
    reasonCode: z.string(),
    failures: z
      .array(
        z.object({
          attempt: z.number(),
          message: z.string(),
        }),
      )
      .optional(),
  }),
  // workspace 域动作在时间线上的回执。
  z.object({
    type: z.literal("checkpointRestored"),
    checkpointId: z.string(),
  }),
]);
export type TimelineMarkerPayload = z.infer<typeof timelineMarkerPayloadSchema>;

/**
 * marker 泳道：
 * 落位语义由 CLI 投影裁决，UI 只按 lane 装配、不得按 marker type 自行推断。
 * - assistantWork：assistant 工作活动（compact），进「已工作」折叠组；
 * - turnTailBoundary：轮尾边界（forkNotice），留轮结尾不折叠；
 * - lightBoundary：轮顶轻边界（modelChange），渲染在 user 输入之前。
 * optional = 老 snapshot 兼容（缺省时 UI 按 marker type 回落映射）。
 */
export const timelineMarkerLaneSchema = z.enum([
  "assistantWork",
  "turnTailBoundary",
  "lightBoundary",
]);
export type TimelineMarkerLane = z.infer<typeof timelineMarkerLaneSchema>;

export const timelineMarkerRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("timelineMarker"),
  // 用户触发的 marker 必带。
  sourceCommandId: z.string().optional(),
  lane: timelineMarkerLaneSchema.optional(),
  marker: timelineMarkerPayloadSchema,
});
export type TimelineMarkerRow = z.infer<typeof timelineMarkerRowSchema>;

export const conversationRowSchema = z.discriminatedUnion("kind", [
  turnHeaderRowSchema,
  userInputRowSchema,
  assistantTextRowSchema,
  reasoningRowSchema,
  toolCallRowSchema,
  artifactRowSchema,
  subagentRowSchema,
  hookInvocationRowSchema,
  timelineMarkerRowSchema,
]);
export type ConversationRow = z.infer<typeof conversationRowSchema>;
export type ConversationRowKind = ConversationRow["kind"];
