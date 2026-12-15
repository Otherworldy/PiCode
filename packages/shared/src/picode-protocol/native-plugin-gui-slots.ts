import { z } from "zod";

export const NATIVE_PLUGIN_GUI_ID_MAX_CHARS = 256;
export const NATIVE_PLUGIN_GUI_CONTRIBUTION_ID_MAX_CHARS = 64;
export const NATIVE_PLUGIN_GUI_MAX_CONTRIBUTIONS = 128;
export const NATIVE_PLUGIN_GUI_MAX_PARAMS_BYTES = 65_536;
export const NATIVE_PLUGIN_GUI_MAX_STATE_BYTES = 131_072;
export const NATIVE_PLUGIN_GUI_MAX_STREAM_BYTES = 65_536;
export const NATIVE_PLUGIN_GUI_MAX_SELECTED_TEXT_CHARS = 16_000;
export const NATIVE_PLUGIN_GUI_MAX_FILE_PATH_CHARS = 1024;
export const NATIVE_PLUGIN_GUI_HOLD_MS = 10_000;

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
  "session.composer.modelMenu",
  "session.composer.modelPopup",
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

const modelIdentity = {
  providerId: z.string().min(1).max(200),
  modelId: z.string().min(1).max(500),
};
export const zcodeNativePluginGuiModelMenuSchema = z.strictObject({
  selected: z.strictObject({
    ...modelIdentity,
    options: z.strictObject({
      reasoningLevel: z.string().min(1).max(64).optional(),
      pluginConfiguration: z.string().min(1).max(4096).optional(),
    }).optional(),
  }).nullable(),
  models: z.array(z.strictObject({
    ...modelIdentity,
    label: z.string().min(1).max(300),
    thoughtLevels: z.array(z.string().min(1).max(64)).max(16).optional(),
  })).max(256),
});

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

export function isRelativePluginFilePath(value: string): boolean {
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
