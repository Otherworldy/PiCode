import { z } from "zod";
import {handoffSession,inspectSessionHandoffs,sessionHandoffs} from "./native-plugin-session-handoff.js";
import {authorizeContextInputSchema,contextReferenceResultSchema,listContextProvidersSchema,queryContextReferenceSchema} from "./native-plugin-context-reference.js";
import { zcodeWorkspaceRefSchema } from "../picode-protocol-legacy-types.js";
import { NATIVE_PLUGIN_CLIENT_KINDS } from "./native-plugin-attachment.js";
import {
  isRelativePluginFilePath,
  NATIVE_PLUGIN_GUI_HOLD_MS,
  NATIVE_PLUGIN_GUI_MAX_CONTRIBUTIONS,
  NATIVE_PLUGIN_GUI_MAX_FILE_PATH_CHARS,
  NATIVE_PLUGIN_GUI_MAX_SELECTED_TEXT_CHARS,
  NATIVE_PLUGIN_GUI_MAX_STREAM_BYTES,
  zcodeNativePluginGuiContainerSchema,
  zcodeNativePluginGuiModelMenuSchema,
  zcodeNativePluginGuiParamsObjectSchema,
  zcodeNativePluginGuiScopeKindSchema,
  zcodeNativePluginGuiSlotSchema,
} from "./native-plugin-gui-slots.js";
import { guiId as id, guiContributionId as contributionId, zcodeNativePluginGuiWorkspaceSchema, observeSessionSurfaceSchema } from "./native-plugin-gui-target.js";

export {
  NATIVE_PLUGIN_GUI_ACTION_SLOTS,
  NATIVE_PLUGIN_GUI_CONTRIBUTION_ID_MAX_CHARS,
  NATIVE_PLUGIN_GUI_HOLD_MS,
  NATIVE_PLUGIN_GUI_ID_MAX_CHARS,
  NATIVE_PLUGIN_GUI_MAX_CONTRIBUTIONS,
  NATIVE_PLUGIN_GUI_MAX_FILE_PATH_CHARS,
  NATIVE_PLUGIN_GUI_MAX_PARAMS_BYTES,
  NATIVE_PLUGIN_GUI_MAX_SELECTED_TEXT_CHARS,
  NATIVE_PLUGIN_GUI_MAX_STATE_BYTES,
  NATIVE_PLUGIN_GUI_MAX_STREAM_BYTES,
  NATIVE_PLUGIN_GUI_MENTION_SLOTS,
  NATIVE_PLUGIN_GUI_PANEL_SLOTS,
  NATIVE_PLUGIN_GUI_RESERVED_INPUT_KEYS,
  NATIVE_PLUGIN_GUI_SECTION_SLOTS,
  NATIVE_PLUGIN_GUI_SLOTS,
  zcodeNativePluginGuiContainerSchema,
  zcodeNativePluginGuiParamsObjectSchema,
  zcodeNativePluginGuiScopeKindSchema,
  zcodeNativePluginGuiSlotSchema,
  type ZCodeNativePluginGuiContainer,
  type ZCodeNativePluginGuiScopeKind,
  type ZCodeNativePluginGuiSlot,
} from "./native-plugin-gui-slots.js";

/**
 * 统一原生插件 GUI Bridge 协议（`nativePlugin/gui`）。
 *
 * 收敛替代分散的 `nativePlugin/panel`、`Sections` 与 `nativePlugin/sessionMenu`，
 * 统一服务桌面 `desktop-continuous` 实时推送与配对手机 `web-remote-replayable` 水位重放。
 */

const codeSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/u)
  .max(64);
const watermarkSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/u)
  .max(128);

/** 由宿主 UI 在真实手势时刻捕获并冻结的目标上下文；Host 复核归属。 */
export const zcodeNativePluginGuiFrozenContextSchema = z.strictObject({
  filePath: z
    .string()
    .min(1)
    .max(NATIVE_PLUGIN_GUI_MAX_FILE_PATH_CHARS)
    .refine(isRelativePluginFilePath, "filePath must stay inside workspace")
    .optional(),
  selectedText: z.string().min(1).max(NATIVE_PLUGIN_GUI_MAX_SELECTED_TEXT_CHARS).optional(),
  messageId: id.optional(),
  toolCallId: id.optional(),
  taskId: id.optional(),
  installedPluginId: id.optional(),
  surfaceId: contributionId.optional(),
  slot: zcodeNativePluginGuiSlotSchema.optional(),
  modelMenu: zcodeNativePluginGuiModelMenuSchema.optional(),
});
export type ZCodeNativePluginGuiFrozenContext = z.infer<
  typeof zcodeNativePluginGuiFrozenContextSchema
>;

export const zcodeNativePluginDirectoryChangedParamsSchema = z.strictObject({
  workspace: zcodeWorkspaceRefSchema,
});
export const zcodeNativePluginDirectoryChangedResultSchema = z.strictObject({
  acknowledged: z.literal(true),
});

export { zcodeNativePluginGuiWorkspaceSchema } from "./native-plugin-gui-target.js";

const guiOperations = [
  listContextProvidersSchema, queryContextReferenceSchema, authorizeContextInputSchema,
  z.strictObject({
    kind: z.enum(["listContributions","listPublicContributions"]),
    includeModelPopup: z.literal(true).optional(),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    sessionId: id.optional(),
    slot: zcodeNativePluginGuiSlotSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("subscribeSurface"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    surfaceId: contributionId,
    sessionId: id.optional(),
    sinceStateRevision: z.number().int().nonnegative().optional(),
    sinceStreamWatermark: watermarkSchema.optional(),
    holdMs: z.number().int().min(0).max(NATIVE_PLUGIN_GUI_HOLD_MS).optional(),
  }),
  observeSessionSurfaceSchema, inspectSessionHandoffs,handoffSession,
  z.strictObject({
    kind: z.literal("unsubscribeSurface"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    surfaceId: contributionId,
    sessionId: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("call"),
    expectedViewId:id.optional(),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    method: contributionId,
    sessionId: id.optional(),
    commandId: id,
    params: zcodeNativePluginGuiParamsObjectSchema.optional(),
    frozenContext: zcodeNativePluginGuiFrozenContextSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("startJob"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    method: contributionId,
    sessionId: id.optional(),
    commandId: id,
    params: zcodeNativePluginGuiParamsObjectSchema.optional(),
    frozenContext: zcodeNativePluginGuiFrozenContextSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("getJob"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    jobId: id,
  }),
  z.strictObject({
    kind: z.literal("cancelJob"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    jobId: id,
  }),
  z.strictObject({
    kind: z.literal("openSurface"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    surfaceId: contributionId,
    sessionId: id.optional(),
    params: zcodeNativePluginGuiParamsObjectSchema.optional(),
    frozenContext: zcodeNativePluginGuiFrozenContextSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("resolveInteraction"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    sessionId: id,
    interactionId: id,
    outcome: z.enum(["submitted", "cancelled"]),
    values: zcodeNativePluginGuiParamsObjectSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("pollEvents"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    sessionId: id.optional(),
    sinceSequence: z.number().int().nonnegative().optional(),
    holdMs: z.number().int().min(0).max(NATIVE_PLUGIN_GUI_HOLD_MS).optional(),
  }),
] as const;

export const zcodeNativePluginGuiTargetSchema = z.discriminatedUnion("kind", guiOperations);
export type ZCodeNativePluginGuiTarget = z.infer<typeof zcodeNativePluginGuiTargetSchema>;

/** Host → CLI 私有帧：连接与附件身份只能由 Host 写入。 */
export const zcodeNativePluginGuiParamsSchema = z.strictObject({
  attachmentId: id,
  clientKind: z.enum(NATIVE_PLUGIN_CLIENT_KINDS),
  connectionGeneration: z.number().int().positive(),
  workspace: zcodeWorkspaceRefSchema,
  operation: zcodeNativePluginGuiTargetSchema,
});
export type ZCodeNativePluginGuiParams = z.infer<typeof zcodeNativePluginGuiParamsSchema>;

const localizedMapSchema = z.record(z.string().min(1).max(32), z.string().max(2000));

export const zcodeNativePluginGuiToolLabelSchema = z.strictObject({
  title: z.string().min(1).max(200),
  titleI18n: localizedMapSchema.optional(),
});
export type ZCodeNativePluginGuiToolLabel = z.infer<typeof zcodeNativePluginGuiToolLabelSchema>;

export const zcodeNativePluginModeDescriptorSchema = z.strictObject({
  pluginId: id,
  contributionId,
  modeId: contributionId,
  title: z.string().min(1).max(200),
  titleI18n: localizedMapSchema.optional(),
  description: z.string().min(1).max(240).optional(),
  descriptionI18n: localizedMapSchema.optional(),
  icon: z.string().min(1).max(64).optional(),
  exclusive: z.boolean(),
  exclusiveGroup: z.string().min(1).max(64).optional(),
  slashCommand: z.string().min(1).max(32).optional(),
});
export type ZCodeNativePluginModeDescriptor = z.infer<typeof zcodeNativePluginModeDescriptorSchema>;

export const zcodeNativePluginGuiContributionDescriptorSchema = z.strictObject({
  pluginId: id,
  contributionId,
  surfaceId: contributionId,
  slot: zcodeNativePluginGuiSlotSchema,
  container: zcodeNativePluginGuiContainerSchema,
  scope: zcodeNativePluginGuiScopeKindSchema,
  renderer: z.enum(["native", "page"]),
  title: z.string().min(1).max(200),
  titleI18n: localizedMapSchema.optional(),
  icon: z.string().min(1).max(64).optional(),
  badge: z.union([z.string(), z.strictObject({ $bind: z.string(), fallback: z.string().optional() })]).optional(),
  shortcut: z.string().min(1).max(32).optional(),
  targetSurfaceId: contributionId.optional(),
  confirmActionId: contributionId.optional(),
  initialStateActionId: contributionId.optional(),
  shortcutCommandId:z.string().regex(/^plugin:[a-f0-9]{64}:[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u).optional(),
  contextReferenceVersion: z.literal(1).optional(),
  decisionReview:z.literal(true).optional(),
  configuredModel: z.strictObject({
    providerId: z.string().min(1).max(200),
    modelId: z.string().min(1).max(500),
    displayName: z.string().min(1).max(200).optional(),
    displayNameI18n: localizedMapSchema.optional(),
  }).optional(),
  toolNames: z.array(z.string().min(1).max(128)).max(32).optional(),
  view: z.json().optional(),
  pageEntry: z.string().min(1).max(512).optional(),
  actionIds: z.array(contributionId).max(32),
  hasBackend: z.boolean(),
  viewId: id.optional(),
});
export type ZCodeNativePluginGuiContributionDescriptor = z.infer<
  typeof zcodeNativePluginGuiContributionDescriptorSchema
>;

export const zcodeNativePluginGuiStreamSnapshotSchema = z.strictObject({
  streamId: id,
  watermark: watermarkSchema,
  reset: z.boolean(),
  text: z.string().max(NATIVE_PLUGIN_GUI_MAX_STREAM_BYTES),
});
export type ZCodeNativePluginGuiStreamSnapshot = z.infer<
  typeof zcodeNativePluginGuiStreamSnapshotSchema
>;

export const zcodeNativePluginGuiPendingInteractionSchema = z.strictObject({
  pluginId: id,
  sessionId: id,
  interactionId: id,
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  surfaceId: contributionId.optional(),
  view: z.json().optional(),
  fields: z.json().optional(),
  submitTitle: z.string().max(100).optional(),
  cancelTitle: z.string().max(100).optional(),
  createdAt: z.number().int().nonnegative(),
});
export type ZCodeNativePluginGuiPendingInteraction = z.infer<
  typeof zcodeNativePluginGuiPendingInteractionSchema
>;

export const zcodeNativePluginGuiJobStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type ZCodeNativePluginGuiJobStatus = z.infer<typeof zcodeNativePluginGuiJobStatusSchema>;

export const zcodeNativePluginGuiJobSnapshotSchema = z.strictObject({
  jobId: id,
  pluginId: id,
  method: contributionId,
  status: zcodeNativePluginGuiJobStatusSchema,
  data: z.json().optional(),
  code: codeSchema.optional(),
  message: z.string().max(2000).optional(),
  updatedAt: z.number().int().nonnegative(),
});
export type ZCodeNativePluginGuiJobSnapshot = z.infer<typeof zcodeNativePluginGuiJobSnapshotSchema>;

export const zcodeNativePluginGuiEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("state"),
    pluginId: id,
    surfaceId: contributionId,
    sessionId: id.optional(),
    stateRevision: z.number().int().nonnegative(),
    state: z.json(),
  }),
  z.strictObject({
    type: z.literal("stream"),
    pluginId: id,
    streamId: id,
    sessionId: id.optional(),
    watermark: watermarkSchema,
    reset: z.boolean(),
    chunk: z.string().max(NATIVE_PLUGIN_GUI_MAX_STREAM_BYTES),
  }),
  z.strictObject({
    type: z.literal("openSurface"),
    pluginId: id,
    surfaceId: contributionId,
    sessionId: id.optional(),
    params: z.json().optional(),
  }),
  z.strictObject({
    type: z.literal("closeSurface"),
    pluginId: id,
    surfaceId: contributionId,
    sessionId: id.optional(),
  }),
  z.strictObject({
    type: z.literal("interaction"),
    pluginId: id,
    sessionId: id,
    interaction: zcodeNativePluginGuiPendingInteractionSchema.nullable(),
    interactionId: id,
  }),
  z.strictObject({
    type: z.literal("contributionsChanged"),
    workspaceKey: z.string().min(1).max(4096),
  }),
  z.strictObject({
    type: z.literal("workspaceInvalidated"),
    pluginId: id,
    workspaceKey: z.string().min(1).max(4096),
    revision: z.number().int().positive(),
  }),
  z.strictObject({
    type: z.literal("jobUpdated"),
    pluginId: id,
    workspaceKey: z.string().min(1).max(4096),
    sessionId: id.optional(),
    job: zcodeNativePluginGuiJobSnapshotSchema,
  }),
]);
export type ZCodeNativePluginGuiEvent = z.infer<typeof zcodeNativePluginGuiEventSchema>;

export const zcodeNativePluginGuiResultSchema = z.discriminatedUnion("status", [
  sessionHandoffs,contextReferenceResultSchema, z.strictObject({status:z.literal("contextInputAuthorized"),authorized:z.boolean()}),
  z.strictObject({
    status: z.literal("contributions"),
    partial: z.literal(true).optional(),
    contributions: z
      .array(zcodeNativePluginGuiContributionDescriptorSchema)
      .max(NATIVE_PLUGIN_GUI_MAX_CONTRIBUTIONS),
    toolLabels: z.record(z.string().min(1).max(128), zcodeNativePluginGuiToolLabelSchema).optional(),
    modes: z.array(zcodeNativePluginModeDescriptorSchema).max(64).optional(),
  }),
  z.strictObject({
    status: z.literal("surfaceState"),
    pluginId: id,
    surfaceId: contributionId,
    sessionId: id.optional(),
    stateRevision: z.number().int().nonnegative(),
    state: z.json(),
    streams: z.array(zcodeNativePluginGuiStreamSnapshotSchema).max(16),
    pendingInteractions: z.array(zcodeNativePluginGuiPendingInteractionSchema).max(16),
  }),
  z.strictObject({ status: z.literal("sessionObservation"), active: z.boolean() }),
  z.strictObject({
    status: z.literal("unsubscribed"),
  }),
  z.strictObject({
    status: z.literal("called"),
    commandId: id,
    outcome: z.enum(["ok", "error", "rejected"]),
    data: z.json().optional(),
    code: codeSchema.optional(),
    message: z.string().max(2000).optional(),
  }),
  z.strictObject({
    status: z.literal("jobState"),
    job: zcodeNativePluginGuiJobSnapshotSchema,
  }),
  z.strictObject({
    status: z.literal("surfaceOpened"),
    pluginId: id,
    surfaceId: contributionId,
    params: z.json().optional(),
  }),
  z.strictObject({
    status: z.literal("interactionResolved"),
    interactionId: id,
  }),
  z.strictObject({
    status: z.literal("events"),
    sequence: z.number().int().nonnegative(),
    reset: z.boolean().optional(),
    events: z.array(zcodeNativePluginGuiEventSchema).max(256),
  }),
]);
export type ZCodeNativePluginGuiResult = z.infer<typeof zcodeNativePluginGuiResultSchema>;

export const ZCODE_NATIVE_PLUGIN_GUI_RESULT_STATUS = {
  listPublicContributions:"contributions",listContributions: "contributions",
  listContextProviders: "contributions", queryContextReference: "contextReference", authorizeContextInput:"contextInputAuthorized",
  subscribeSurface: "surfaceState",
  observeSessionSurface: "sessionObservation", inspectSessionHandoffs:"sessionHandoffs",handoffSession:"called",
  unsubscribeSurface: "unsubscribed",
  call: "called",
  startJob: "jobState",
  getJob: "jobState",
  cancelJob: "jobState",
  openSurface: "surfaceOpened",
  resolveInteraction: "interactionResolved",
  pollEvents: "events",
} as const satisfies Record<ZCodeNativePluginGuiTarget["kind"], ZCodeNativePluginGuiResult["status"]>;
