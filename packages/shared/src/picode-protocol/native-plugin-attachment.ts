import { z } from "zod";
import { zcodeWorkspaceRefSchema } from "../picode-protocol-legacy-types.js";

/**
 * Host → CLI 的原生插件客户端附件帧（OpenSpec task 1.3）。
 *
 * 这是私有帧：只出现在 Desktop Host 到 CLI 的 stdio 通道上，不注册成任何 MessagePort
 * channel，也不作为 service 暴露给 Renderer 或插件页面。载荷里的身份全部由 Host 选择：
 * `attachmentId` 来自 Main 建立的实际连接，`clientKind` 来自该连接的 clientMode，
 * `connectionGeneration` 是该连接的实际代次，`workspace` 是 Host 为该端口选中的目标工作区。
 * 因此这里既没有「由调用方指定 principal」的字段，也没有可选的覆盖入口——多写一个字段
 * 就会因 strictObject 校验失败。
 */

const id = z.string().trim().min(1);
/** 实际连接代次：同一个 attachmentId 重连必须给出更大的值。 */
const connectionGeneration = z.number().int().positive();

export const NATIVE_PLUGIN_CLIENT_KINDS = ["desktop", "mobile", "web"] as const;

export const zcodeNativePluginAttachmentParamsSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("attach"),
    attachmentId: id,
    clientKind: z.enum(NATIVE_PLUGIN_CLIENT_KINDS),
    toolInteractionVersion:z.literal(1).optional(),
    connectionGeneration,
    workspace: zcodeWorkspaceRefSchema,
  }),
  z.strictObject({
    action: z.literal("detach"),
    attachmentId: id,
    connectionGeneration,
    // 附件按（连接，工作区）登记，断开也要指出同一目标工作区。
    workspace: zcodeWorkspaceRefSchema,
  }),
]);
export type ZCodeNativePluginAttachmentParams = z.infer<
  typeof zcodeNativePluginAttachmentParamsSchema
>;
export type ZCodeNativePluginAttachmentAttachParams = Extract<
  ZCodeNativePluginAttachmentParams,
  { action: "attach" }
>;
export type ZCodeNativePluginAttachmentDetachParams = Extract<
  ZCodeNativePluginAttachmentParams,
  { action: "detach" }
>;

/**
 * 附件帧的错误码：
 * - `unsupported-scope`：该工作区不在本 Host 的原生插件范围内（远端 workspace），不登记附件；
 * - `stale-generation`：attach 代次没有前进，或 detach 代次不是当前代次，不能回收新连接；
 * - `invalid-operation`：载荷不合法（多字段、缺字段、空 id）；
 * - `attachment-failed`：本 Host 没有运行时授权 owner 或登记失败。
 */
export const zcodeNativePluginAttachmentErrorCodeSchema = z.enum([
  "unsupported-scope",
  "stale-generation",
  "invalid-operation",
  "attachment-failed",
]);
export type ZCodeNativePluginAttachmentErrorCode = z.infer<
  typeof zcodeNativePluginAttachmentErrorCodeSchema
>;

export const zcodeNativePluginAttachmentResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ok"),
    // 成功 attach 回执交付本 Host 的标识（CLI 侧 `NativePluginRuntimeAuthority.hostId`）：
    // 窗口 Host 只凭这一处把引用作用域的 `hostId` 填上，不必猜、也不会拿到第二个来源。
    // 缺省是合法的：旧的 CLI 回执只有 `{status:"ok"}`，读方必须按「未知」处理。
    hostId: id.optional(),
  }),
  z.strictObject({
    status: z.literal("error"),
    code: zcodeNativePluginAttachmentErrorCodeSchema,
  }),
]);
export type ZCodeNativePluginAttachmentResult = z.infer<
  typeof zcodeNativePluginAttachmentResultSchema
>;
