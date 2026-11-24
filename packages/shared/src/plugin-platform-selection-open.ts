/**
 * 原生插件受控打开（`open-workspace-file`）的私有帧契约。
 *
 * 从 `plugin-platform-selection-handover.ts` 抽出，形状不变：这里只有打开命令的载荷、
 * Host 侧稳定拒绝码与结果类型。载荷里没有路径、工作区 key、附件、连接代次、`bindingId`
 * 或来源，`referenceId` 仍是 Host 签发的不透明 base64url。
 */
import { z } from "zod";
import { zcodeWorkspaceRefSchema } from "./picode-protocol-legacy-types.js";
import { zcodeNativePluginSelectionInstanceHandleSchema } from "./picode-protocol/native-plugin-platform-selection.js";
import {
  PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_PATTERN,
  pluginScopedPlatformFileReferenceSchema,
} from "./plugin-scoped-platform-intents.js";

/**
 * 打开命令的载荷：工作区 + 实例句柄 + 受管引用。
 *
 * 形状里没有路径、工作区 key、附件、连接代次、`bindingId` 或来源：这些只能由 Host 从真实连接与
 * 引用记录推导。`referenceId` 仍是 Host 签发的不透明 base64url，既不是路径也不是 URL。
 */
export const pluginPlatformOpenWorkspaceFileRequestSchema = z.strictObject({
  workspace: zcodeWorkspaceRefSchema,
  instance: zcodeNativePluginSelectionInstanceHandleSchema,
  referenceId: z.string().regex(PLUGIN_SCOPED_PLATFORM_REFERENCE_ID_PATTERN),
});
export type PluginPlatformOpenWorkspaceFileRequest = z.infer<
  typeof pluginPlatformOpenWorkspaceFileRequestSchema
>;

/**
 * 受控打开在 Host 侧被拒的稳定原因。与共享 `open-workspace-file` 回执码分开：这里给 Host 日志、
 * 服务层与测试看，插件可见帧只拿共享码。
 */
export const PLUGIN_PLATFORM_OPEN_REJECTIONS = [
  "invalid-request",
  "attachment-not-attested",
  "attachment-not-authorized",
  "reference-unknown",
  "reference-expired",
  "reference-scope-mismatch",
  "reference-not-openable",
  "open-not-authorized",
  "target-outside-workspace",
  "target-not-regular-file",
  "target-unreadable",
  "target-path-replaced",
] as const;
export type PluginPlatformOpenRejectionReason = (typeof PLUGIN_PLATFORM_OPEN_REJECTIONS)[number];

/** 该客户端到不了目标工作区宿主时的稳定原因；与共享可用性表同值。 */
export const PLUGIN_PLATFORM_OPEN_UNAVAILABLE_REASONS = [
  "workspace-host-requires-desktop-client",
] as const;
export type PluginPlatformOpenUnavailableReason =
  (typeof PLUGIN_PLATFORM_OPEN_UNAVAILABLE_REASONS)[number];

/**
 * 受控打开的 Host 结果。
 *
 * `resolved` 带锚定工作区根与绝对路径，只能交给**当前已认证客户端**：它需要这两个值才能调用既有的
 * `IPlatformService.openExternalFile()`，并且仍会再用同一个词法边界复核一次。插件帧永远看不到它们。
 */
export const pluginPlatformOpenHostResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("resolved"),
    reference: pluginScopedPlatformFileReferenceSchema,
    workspaceRoot: z.string().min(1).max(4_096),
    path: z.string().min(1).max(4_096),
  }),
  z.strictObject({
    status: z.literal("unavailable"),
    reason: z.enum(PLUGIN_PLATFORM_OPEN_UNAVAILABLE_REASONS),
  }),
  z.strictObject({
    status: z.literal("rejected"),
    reason: z.enum(PLUGIN_PLATFORM_OPEN_REJECTIONS),
  }),
]);
export type PluginPlatformOpenHostResult = z.infer<typeof pluginPlatformOpenHostResultSchema>;
