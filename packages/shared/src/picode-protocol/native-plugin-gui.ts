import { z } from "zod";
import { zcodeWorkspaceRefSchema } from "../picode-protocol-legacy-types.js";
import { NATIVE_PLUGIN_CLIENT_KINDS } from "./native-plugin-attachment.js";

/**
 * 统一原生插件 GUI Bridge 协议（`nativePlugin/gui`）。
 *
 * 收敛替代分散的 `nativePlugin/panel`、`Sections` 与 `nativePlugin/sessionMenu`，
 * 统一服务桌面 `desktop-continuous` 实时推送与配对手机 `web-remote-replayable` 水位重放。
 */

export const NATIVE_PLUGIN_GUI_ID_MAX_CHARS = 256;
export const NATIVE_PLUGIN_GUI_CONTRIBUTION_ID_MAX_CHARS = 64;
export const NATIVE_PLUGIN_GUI_MAX_CONTRIBUTIONS = 128;
export const NATIVE_PLUGIN_GUI_MAX_PARAMS_BYTES = 65_536;
export const NATIVE_PLUGIN_GUI_MAX_STATE_BYTES = 131_072;
export const NATIVE_PLUGIN_GUI_MAX_STREAM_BYTES = 65_536;
export const NATIVE_PLUGIN_GUI_MAX_SELECTED_TEXT_CHARS = 16_000;
export const NATIVE_PLUGIN_GUI_MAX_FILE_PATH_CHARS = 1024;
export const NATIVE_PLUGIN_GUI_HOLD_MS = 10_000;

const id = z.string().min(1).max(NATIVE_PLUGIN_GUI_ID_MAX_CHARS);
const contributionId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u)
  .max(NATIVE_PLUGIN_GUI_CONTRIBUTION_ID_MAX_CHARS);
const codeSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/u)
  .max(64);
const watermarkSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/u)
  .max(128);

export const NATIVE_PLUGIN_GUI_PANEL_SLOTS = [
  "app.mainView",
  "workspace.sidePane.tab",
  "workspace.bottomPane.tab",
  "app.dialog",
  "settings.tab",
] as const;

export const NATIVE_PLUGIN_GUI_SECTION_SLOTS = [
  "session.capsule.section",
  "session.header",
  "session.tool.renderer",
  "session.inline",
  "session.interaction",
  "session.composer.above",
  "workspace.git.actions",
  "workspace.todos.actions",
  "workspace.files.actions",
  "settings.section",
] as const;

export const NATIVE_PLUGIN_GUI_ACTION_SLOTS = [
  "app.sidebar.nav",
  "app.commandPalette",
  "workspace.header.actions",
  "workspace.menu",
  "session.menu",
  "session.row.badge",
  "workspace.files.menu",
  "session.capsule.badge",
  "session.tool.actions",
  "session.message.actions",
  "session.selection.actions",
  "session.composer.toolbar",
  "session.composer.actionMenu",
  "session.composer.footer",
] as const;

export const NATIVE_PLUGIN_GUI_MENTION_SLOTS = ["session.composer.contextProvider"] as const;

export const NATIVE_PLUGIN_GUI_SLOTS = [
  ...NATIVE_PLUGIN_GUI_PANEL_SLOTS,
  ...NATIVE_PLUGIN_GUI_SECTION_SLOTS,
  ...NATIVE_PLUGIN_GUI_ACTION_SLOTS,
  ...NATIVE_PLUGIN_GUI_MENTION_SLOTS,
] as const;

export const zcodeNativePluginGuiSlotSchema = z.enum(NATIVE_PLUGIN_GUI_SLOTS);
export type ZCodeNativePluginGuiSlot = z.infer<typeof zcodeNativePluginGuiSlotSchema>;

export const zcodeNativePluginGuiContainerSchema = z.enum([
  "panel",
  "section",
  "action",
  "mention",
]);
export type ZCodeNativePluginGuiContainer = z.infer<typeof zcodeNativePluginGuiContainerSchema>;

export const zcodeNativePluginGuiScopeKindSchema = z.enum([
  "app",
  "workspace",
  "session",
  "resource",
]);
export type ZCodeNativePluginGuiScopeKind = z.infer<typeof zcodeNativePluginGuiScopeKindSchema>;

/** 禁止插件参数与外部载荷伪造宿主持有字段（与旧 panel 保持同口径防冒充）。 */
export const NATIVE_PLUGIN_GUI_RESERVED_INPUT_KEYS: readonly string[] = Object.freeze([
  "attachmentId",
  "bindingId",
  "capabilities",
  "capability",
  "clientKind",
  "commandId",
  "connectionAttachmentId",
  "connectionGeneration",
  "contributionId",
  "generation",
  "hostId",
  "installDigest",
  "installGeneration",
  "installIdentity",
  "instanceId",
  "memberId",
  "pluginId",
  "principal",
  "profile",
  "remoteSessionId",
  "sessionId",
  "token",
  "workspaceIdentity",
  "workspaceKey",
  "workspacePath",
]);
const RESERVED_KEYS = new Set(NATIVE_PLUGIN_GUI_RESERVED_INPUT_KEYS);

function encodedByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function findReservedKeyDeep(value: unknown, depth = 0): string | undefined {
  if (depth > 8 || value === null || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findReservedKeyDeep(item, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (RESERVED_KEYS.has(key)) return key;
    const hit = findReservedKeyDeep(entry, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

function isRelativePluginFilePath(value: string): boolean {
  if (value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value)) return false;
  return !value.split(/[\\/]/).includes("..");
}

export const zcodeNativePluginGuiParamsObjectSchema = z
  .record(z.string().min(1).max(64), z.json())
  .superRefine((value, ctx) => {
    const reserved = findReservedKeyDeep(value);
    if (reserved) {
      ctx.addIssue({
        code: "custom",
        message: `Plugin GUI params must not contain host-owned key "${reserved}"`,
      });
    }
    if (encodedByteLength(value) > NATIVE_PLUGIN_GUI_MAX_PARAMS_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `Plugin GUI params exceed ${NATIVE_PLUGIN_GUI_MAX_PARAMS_BYTES} bytes`,
      });
    }
  });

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
});
export type ZCodeNativePluginGuiFrozenContext = z.infer<
  typeof zcodeNativePluginGuiFrozenContextSchema
>;

export const zcodeNativePluginGuiWorkspaceSchema = z.strictObject({
  workspacePath: z.string().min(1).max(4096),
  workspaceIdentity: z.string().trim().min(1).max(4096).optional(),
  remoteSessionId: id.optional(),
});

const guiOperations = [
  z.strictObject({
    kind: z.literal("listContributions"),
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
  z.strictObject({
    kind: z.literal("unsubscribeSurface"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    surfaceId: contributionId,
    sessionId: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("call"),
    workspace: zcodeNativePluginGuiWorkspaceSchema,
    pluginId: id,
    method: contributionId,
    sessionId: id.optional(),
    commandId: id,
    params: zcodeNativePluginGuiParamsObjectSchema.optional(),
    frozenContext: zcodeNativePluginGuiFrozenContextSchema.optional(),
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
]);
export type ZCodeNativePluginGuiEvent = z.infer<typeof zcodeNativePluginGuiEventSchema>;

export const zcodeNativePluginGuiResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("contributions"),
    contributions: z
      .array(zcodeNativePluginGuiContributionDescriptorSchema)
      .max(NATIVE_PLUGIN_GUI_MAX_CONTRIBUTIONS),
    toolLabels: z.record(z.string().min(1).max(128), zcodeNativePluginGuiToolLabelSchema).optional(),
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
  listContributions: "contributions",
  subscribeSurface: "surfaceState",
  unsubscribeSurface: "unsubscribed",
  call: "called",
  openSurface: "surfaceOpened",
  resolveInteraction: "interactionResolved",
  pollEvents: "events",
} as const satisfies Record<ZCodeNativePluginGuiTarget["kind"], ZCodeNativePluginGuiResult["status"]>;
