import { z } from "zod";
import { NATIVE_PLUGIN_CLIENT_KINDS } from "./native-plugin-attachment.js";

/**
 * 原生插件 `select-file` 的两条私有帧（Host → CLI）wire 契约（OpenSpec task 4.6）。
 *
 * 票据、交接与引用三个所有者都在窗口 Host 进程里（`@picode/services`）；CLI 只持有
 * 实例绑定、附件与授权这些**事实**。因此这两条帧只承载「请复核这次选择仍属于同名实例、
 * 同一条已认证连接、同一种来源」，不承载票据本身，也不承载选中项：
 *
 * - 票据帧给的是实例句柄 `{pluginId, instanceId, surface}`，由 CLI 从既有页面/区块/面板
 *   实例登记解析出当前绑定，再交给 `platform.select-file` 的能力、附件与代次复核；
 *   回执只有解析出的实例身份，Host 据此把票据绑定到真实绑定代次。
 * - 交接帧给的是上一次回执里的同一份实例身份：能力、附件、连接代次与绑定仍未换代才回
 *   `attested`。Host 只有在 `attested` 之后才消费票据并读出选中项。
 *
 * 选中项本体（桌面绝对路径 / 手机字节）永远不进这两条帧：它们留在 Host 与已认证客户端
 * 之间的私有通道上，插件帧仍然只有意图 ID。帧里也没有可以覆盖附件、工作区、客户端类别、
 * 插件 id 或实例身份的字段——`strictObject` 对多写的字段整帧拒绝。
 */

/** 帧语义不兼容变化时递增；已发布的字段只做追加。 */
export const NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_VERSION = 1;

/** 选择来自哪个渲染面。它只是实例登记的来源标签，不是身份凭据。 */
export const NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_SURFACES = ["page", "section", "panel"] as const;
export type NativePluginPlatformSelectionFrameSurface =
  (typeof NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_SURFACES)[number];

/** 受管引用的来源：与共享设备表一致，Web 两个来源都不接受。 */
export const NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_SOURCES = [
  "workspace",
  "client-device",
] as const;
export type NativePluginPlatformSelectionFrameSource =
  (typeof NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_SOURCES)[number];

/**
 * 复核被拒的稳定原因。它只给 Host 日志、测试与合成器的布尔结论使用：
 * - `invalid-request`：形状不合格（缺字段、类型不符、多写字段）；
 * - `unsupported-scope`：远端工作区或未知客户端类别，本机不签发任何选择；
 * - `host-mismatch`：`hostId` 不是本 CLI 的 Host 标识；
 * - `source-mismatch`：来源与该客户端类别的设备表不一致；
 * - `instance-not-attested`：实例登记、活绑定、附件代次、能力授权或逐目标授予任一不通过。
 *
 * 最后一项刻意不细分：未装配的能力（`supported: false`）与已关闭的实例回答同一个码，
 * 调用方不会因为错误码差别而推断出「装好了但没授权」这类内部状态。
 */
export const NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_REJECTIONS = [
  "invalid-request",
  "unsupported-scope",
  "host-mismatch",
  "source-mismatch",
  "instance-not-attested",
] as const;
export type NativePluginPlatformSelectionFrameRejection =
  (typeof NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_REJECTIONS)[number];

const id = z.string().trim().min(1);
const connectionGeneration = z.number().int().positive();

/**
 * Host 认证过的连接与工作区。`connectionAttachmentId` 是 Main 建立的连接 id；
 * CLI 用同一个 `attachmentIdFor()` 重算附件，帧里没有可覆盖它的字段。
 */
export const zcodeNativePluginSelectionConnectionSchema = z.strictObject({
  connectionAttachmentId: id.max(512),
  connectionGeneration,
  clientKind: z.enum(NATIVE_PLUGIN_CLIENT_KINDS),
  workspace: z.strictObject({
    workspacePath: id.max(4_096),
    workspaceIdentity: id.max(4_096).optional(),
    remoteSessionId: id.max(512).optional(),
  }),
});
export type ZCodeNativePluginSelectionConnection = z.infer<
  typeof zcodeNativePluginSelectionConnectionSchema
>;

const sourceSchema = z.enum(NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_SOURCES);

/** 插件实例句柄：由持有该实例的渲染面给出，不是身份凭据（身份只由绑定回答）。 */
export const zcodeNativePluginSelectionInstanceHandleSchema = z.strictObject({
  pluginId: id.max(256),
  instanceId: id.max(128),
  surface: z.enum(NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_SURFACES),
});
export type ZCodeNativePluginSelectionInstanceHandle = z.infer<
  typeof zcodeNativePluginSelectionInstanceHandleSchema
>;

/** 实例身份：`bindingId` / `bindingGeneration` 与 `NativePluginBinding` 同源。 */
export const zcodeNativePluginSelectionInstanceSchema =
  zcodeNativePluginSelectionInstanceHandleSchema.extend({
    bindingId: id.max(256),
    bindingGeneration: connectionGeneration,
  });
export type ZCodeNativePluginSelectionInstance = z.infer<
  typeof zcodeNativePluginSelectionInstanceSchema
>;

/** 票据签发复核：Host 交出实例句柄与本机 Host 标识，换回当前实例身份。 */
export const zcodeNativePluginSelectionTicketParamsSchema = z.strictObject({
  hostId: id.max(256),
  connection: zcodeNativePluginSelectionConnectionSchema,
  instance: zcodeNativePluginSelectionInstanceHandleSchema,
  source: sourceSchema,
});
export type ZCodeNativePluginSelectionTicketParams = z.infer<
  typeof zcodeNativePluginSelectionTicketParamsSchema
>;

export const zcodeNativePluginSelectionTicketResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("attested"),
    instance: zcodeNativePluginSelectionInstanceSchema,
  }),
  z.strictObject({
    status: z.literal("rejected"),
    reason: z.enum(NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_REJECTIONS),
  }),
]);
export type ZCodeNativePluginSelectionTicketResult = z.infer<
  typeof zcodeNativePluginSelectionTicketResultSchema
>;

/** 交接复核：Host 交出票据绑定的同一份实例身份；通过后才消费票据并读选中项。 */
export const zcodeNativePluginSelectionHandoverParamsSchema = z.strictObject({
  hostId: id.max(256),
  connection: zcodeNativePluginSelectionConnectionSchema,
  instance: zcodeNativePluginSelectionInstanceSchema,
  source: sourceSchema,
});
export type ZCodeNativePluginSelectionHandoverParams = z.infer<
  typeof zcodeNativePluginSelectionHandoverParamsSchema
>;

export const zcodeNativePluginSelectionHandoverResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("attested") }),
  z.strictObject({
    status: z.literal("rejected"),
    reason: z.enum(NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_REJECTIONS),
  }),
]);
export type ZCodeNativePluginSelectionHandoverResult = z.infer<
  typeof zcodeNativePluginSelectionHandoverResultSchema
>;

/**
 * 打开授权的复核帧（受控打开，task 4.6）。
 *
 * 打开是另一项能力：持有 `platform.select-file` 不等于允许驱动系统默认应用。这条帧只承载
 * 同一份已认证连接与票据绑定的实例身份，**没有** `referenceId` 与路径：引用记录留在窗口 Host，
 * CLI 只回答「这条连接上的这个实例此刻是否被允许打开它签发的引用」。
 */
export const zcodeNativePluginOpenWorkspaceFileParamsSchema = z.strictObject({
  hostId: id.max(256),
  connection: zcodeNativePluginSelectionConnectionSchema,
  instance: zcodeNativePluginSelectionInstanceSchema,
});
export type ZCodeNativePluginOpenWorkspaceFileParams = z.infer<
  typeof zcodeNativePluginOpenWorkspaceFileParamsSchema
>;

export const zcodeNativePluginOpenWorkspaceFileResultSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("authorized") }),
  z.strictObject({
    status: z.literal("rejected"),
    reason: z.enum(NATIVE_PLUGIN_PLATFORM_SELECTION_FRAME_REJECTIONS),
  }),
]);
export type ZCodeNativePluginOpenWorkspaceFileResult = z.infer<
  typeof zcodeNativePluginOpenWorkspaceFileResultSchema
>;
