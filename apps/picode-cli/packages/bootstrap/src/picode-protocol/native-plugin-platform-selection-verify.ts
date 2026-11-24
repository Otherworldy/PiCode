/**
 * 原生插件 `select-file` 票据 `verify` 的后端前置核验（OpenSpec task 4.6）。
 *
 * 一次性票据与私有交接的所有者在 `@picode/services`：它们的 `verify` 端口只回答「这次选择
 * 仍属于同一个插件实例、同一条已认证连接、同一份授权」。这三个事实只有 Host 后端手上有，
 * 本模块把事实接起来，且不新建第二份实例表：
 *
 * ```text
 * 窗口 Host（票据 issue / consume）
 *   → verify({hostId, connection, instance})            ← 布尔答案，无状态、无表
 *       ├─ hostId === runtime.hostId                    Host 标识：只有一个来源
 *       ├─ clientAttachments.readConnectionGeneration(附件) === connectionGeneration
 *       ├─ authority.readAttachment(附件 id)            已认证连接的当前附件
 *       ├─ authority.readBinding(bindingId)             实例存活：关闭即释放
 *       ├─ binding.pluginId / generation / attachment    逐项相等
 *       ├─ authority.verifyBinding(binding)             撤权、重装、附件换代、租约轮换
 *       └─ 目录可用 + 逐目标授权（临时绑定，立即归还）
 * ```
 *
 * - 实例身份只认绑定：`instanceId` 与 `surface` 是现有页面/区块/面板实例登记里的句柄与来源，
 *   不是身份凭据。实例关闭时其所有者释放绑定，`readBinding()` 因此读不到；撤权、重装、
 *   附件换代与租约轮换由 `verifyBinding()` 抛错体现。这里不需要额外墓碑或第二张表。
 * - 连接身份只认 Host 派生的附件：`attachmentIdFor(连接 id, 工作区)` 与
 *   `readConnectionGeneration()` 是既有附件私有帧的同一套推导，帧里没有可以覆盖附件、
 *   工作区或客户端类别的字段。
 * - 授权只有一份：签发一次 `platform.select-file` 的临时绑定、复核、立即归还，不缓存、
 *   不落盘。目录里该能力当前 `supported: false`，所以第 4 步恒不通过：本模块存在不会让插件
 *   获得任何选择能力。
 */

import {
  getPluginUiCapability,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  type PluginUiCapabilityDescriptor,
} from "@picode/contracts";
import type {
  NativePluginAuthorityDescriptor,
  NativePluginBinding,
  NativePluginClientAttachment,
  NativePluginClientKind,
  NativePluginGrantTarget,
  NativePluginScope,
} from "@picode/pi-host";
import { NATIVE_PLUGIN_CLIENT_KINDS, type ZCodeWorkspaceRef } from "@picode/shared";
import { attachmentIdFor, isUnsupportedNativePluginScope } from "./native-plugin-attachment.js";

/** 选择来自哪个渲染面：现有实例登记的来源标签，不是身份凭据。 */
export const NATIVE_PLUGIN_PLATFORM_SELECTION_SURFACES = ["page", "section", "panel"] as const;
export type NativePluginPlatformSelectionSurface =
  (typeof NATIVE_PLUGIN_PLATFORM_SELECTION_SURFACES)[number];

/** 与现有实例登记同口径的上界：超长按无效请求拒绝，不截断。 */
const MAX_HOST_ID_CHARS = 256;
const MAX_PLUGIN_ID_CHARS = 256;
const MAX_INSTANCE_ID_CHARS = 128;
const MAX_BINDING_ID_CHARS = 256;
const MAX_CONNECTION_ATTACHMENT_CHARS = 512;
const MAX_WORKSPACE_PATH_CHARS = 4_096;

/**
 * 票据绑定的实例身份。`bindingId` / `bindingGeneration` 与 `NativePluginBinding` 同源：
 * 实例关闭或重签后同一次复核不再通过。
 */
export interface NativePluginPlatformSelectionInstance {
  pluginId: string;
  /** 现有实例登记里的不透明句柄；本模块不据此建表。 */
  instanceId: string;
  surface: NativePluginPlatformSelectionSurface;
  bindingId: string;
  /** `NativePluginBinding.generation`：每次签发单调前进。 */
  bindingGeneration: number;
}

/** 已认证连接：全部由 Host 从真实连接推导，帧里没有可以覆盖它的字段。 */
export interface NativePluginPlatformSelectionConnection {
  /** Host 建立的连接 id（与页面实例入口同口径，不含工作区后缀）。 */
  connectionAttachmentId: string;
  /** 该连接的实际代次：重连、配对轮换或端口换代必须前进。 */
  connectionGeneration: number;
  clientKind: NativePluginClientKind;
  /** Host 认证过的工作区；工作区 key 由 `attachmentIdFor` 用同一表达式重算。 */
  workspace: Pick<ZCodeWorkspaceRef, "workspacePath" | "workspaceIdentity" | "remoteSessionId">;
}

export interface NativePluginPlatformSelectionVerifyInput {
  /** 窗口 Host 手上的 Host 标识；与本 Host 不一致时不信任何票据。 */
  hostId: string;
  connection: NativePluginPlatformSelectionConnection;
  instance: NativePluginPlatformSelectionInstance;
}

/** 票据 `verify` 的答案：只有通过与否，不带原因——原因留给 Host 日志与测试。 */
export type NativePluginPlatformSelectionVerify = (
  input: NativePluginPlatformSelectionVerifyInput,
) => boolean;

/**
 * 只读事实与一次临时签发，全部来自既有授权 owner。`NativePluginRuntimeAuthority` 在结构上
 * 满足本端口：本模块不持有状态，也不替它保存附件、绑定或授权。
 */
export interface NativePluginPlatformSelectionRuntime {
  /** `NativePluginAuthoritySource.hostId`：同一安装路径的另一个 Host 不能复用。 */
  readonly hostId: string;
  readonly authority: {
    readAttachment(attachmentId: string): NativePluginClientAttachment | undefined;
    readBinding(bindingId: string): NativePluginBinding | undefined;
    releaseBinding(bindingId: string): boolean;
    verifyBinding(binding: NativePluginBinding): NativePluginAuthorityDescriptor;
  };
  readonly clientAttachments: {
    /** 该附件最新实际连接代次；未知时为 `undefined`。 */
    readConnectionGeneration(attachmentId: string): number | undefined;
  };
  issueBinding(input: {
    pluginId: string;
    target: NativePluginGrantTarget;
    scope: NativePluginScope;
    attachmentId: string;
  }): NativePluginBinding;
}

export interface NativePluginPlatformSelectionVerifyOptions {
  runtime: NativePluginPlatformSelectionRuntime;
  /** 目录项覆盖：只给测试验证「宣告可用后仍需逐目标授权」；生产读公开目录。 */
  capability?: PluginUiCapabilityDescriptor | undefined;
}

/**
 * 共用的能力复核工厂：票据、交接与受控打开都只回答「这条连接上的这个实例此刻是否持有该能力的
 * 逐目标授予」。差异只有能力 ID 与允许的客户端类别，逐项判断因此只有一份实现。
 */
export interface NativePluginCapabilityFrameVerifyOptions {
  runtime: NativePluginPlatformSelectionRuntime;
  /** 复核哪一条公开能力；缺省为 `platform.select-file`。 */
  capabilityId?: string | undefined;
  /** 目录项覆盖：只给测试验证「宣告可用后仍需逐目标授权」；生产读公开目录。 */
  capability?: PluginUiCapabilityDescriptor | undefined;
  /** 该能力只能在哪些客户端类别上成立；省略表示不限。 */
  clientKinds?: readonly NativePluginClientKind[] | undefined;
}

/** 票据 `verify` 的答案：只有通过与否，不带原因——原因留给 Host 日志与测试。 */
export type NativePluginPlatformCapabilityVerify = (
  input: NativePluginPlatformSelectionVerifyInput,
) => boolean;

export function createNativePluginPlatformSelectionVerify(
  options: NativePluginPlatformSelectionVerifyOptions,
): NativePluginPlatformSelectionVerify {
  return createNativePluginPlatformCapabilityVerify({
    runtime: options.runtime,
    ...(options.capability === undefined ? {} : { capability: options.capability }),
  });
}

export function createNativePluginPlatformCapabilityVerify(
  options: NativePluginCapabilityFrameVerifyOptions,
): NativePluginPlatformCapabilityVerify {
  const capabilityId = options.capabilityId ?? PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY;
  const published = options.capability ?? getPluginUiCapability(capabilityId);

  return (input) => {
    try {
      return verify(input as unknown);
    } catch {
      // 只给布尔答案：读不到、抛错与形状不合格一律不通过，票据因此不会被签发。
      return false;
    }
  };

  function verify(raw: unknown): boolean {
    if (typeof raw !== "object" || raw === null) return false;
    const input = raw as Partial<NativePluginPlatformSelectionVerifyInput>;
    // Host 标识：附件回执交付的是 `NativePluginAuthoritySource.hostId`，不一致即别的 Host。
    if (!isBoundedText(input.hostId, MAX_HOST_ID_CHARS)) return false;
    if (input.hostId !== options.runtime.hostId) return false;
    const instance = readInstance(input.instance);
    if (!instance) return false;
    const connection = readConnection(input.connection);
    if (!connection) return false;
    // 客户端类别门：受控打开只在能驱动工作区宿主系统默认应用的客户端上成立。
    if (options.clientKinds && !options.clientKinds.includes(connection.clientKind)) return false;
    // 目录未宣告可用：不签发临时绑定，也不承诺任何能力。
    if (!capabilityAvailable(published, capabilityId)) return false;
    return instanceOnCurrentAttachment(instance, connection, published);
  }

  function instanceOnCurrentAttachment(
    instance: NativePluginPlatformSelectionInstance,
    connection: NativePluginPlatformSelectionConnection,
    capability: PluginUiCapabilityDescriptor,
  ): boolean {
    const { runtime } = options;
    const { authority, clientAttachments } = runtime;
    const attachmentId = attachmentIdFor(connection.connectionAttachmentId, connection.workspace);
    // 实际连接代次：只有登记过的那一代算当前值；旧连接、已关闭与从未登记的连接都不通过。
    if (
      clientAttachments.readConnectionGeneration(attachmentId) !== connection.connectionGeneration
    )
      return false;
    const attachment = authority.readAttachment(attachmentId);
    if (!attachment || attachment.hostId !== runtime.hostId) return false;
    if (attachment.kind !== connection.clientKind) return false;
    // 实例存活只由它的绑定回答：关闭、撤权与换代都没了同一份绑定。
    const binding = authority.readBinding(instance.bindingId);
    if (!binding || binding.hostId !== runtime.hostId) return false;
    if (binding.pluginId !== instance.pluginId) return false;
    if (binding.generation !== instance.bindingGeneration) return false;
    // 绑定必须签发自这条连接的当前附件代次：重连后旧绑定不再代表同一个客户端。
    if (binding.attachment.attachmentId !== attachment.attachmentId) return false;
    if (binding.attachment.generation !== attachment.generation) return false;
    if (binding.attachment.kind !== attachment.kind) return false;
    if (binding.attachment.workspaceKey !== attachment.workspaceKey) return false;
    // 撤权、重装、附件换代与作用域租约轮换都在这里抛错。
    authority.verifyBinding(binding);
    return granted(binding.pluginId, attachment, capability);
  }

  /** 能力授权：临时签发一次目标绑定、复核、立即归还，不保存第二份授权状态。 */
  function granted(
    pluginId: string,
    attachment: NativePluginClientAttachment,
    capability: PluginUiCapabilityDescriptor,
  ): boolean {
    const scope: NativePluginScope = { kind: "workspace", workspaceKey: attachment.workspaceKey };
    const target: NativePluginGrantTarget = {
      family: "capability",
      id: capability.id,
      version: capability.contractVersion,
    };
    let binding: NativePluginBinding | undefined;
    try {
      binding = options.runtime.issueBinding({
        attachmentId: attachment.attachmentId,
        pluginId,
        scope,
        target,
      });
      options.runtime.authority.verifyBinding(binding);
      return true;
    } finally {
      if (binding) options.runtime.authority.releaseBinding(binding.bindingId);
    }
  }
}

/** 目录是唯一口径：注册了但没有装配（`supported: false`）的 ID 不能授权任何东西。 */
function capabilityAvailable(
  capability: PluginUiCapabilityDescriptor | undefined,
  capabilityId: string,
): capability is PluginUiCapabilityDescriptor {
  return (
    capability !== undefined &&
    capability.id === capabilityId &&
    capability.scope === "workspace" &&
    capability.supported === true
  );
}

function readInstance(raw: unknown): NativePluginPlatformSelectionInstance | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const value = raw as Partial<NativePluginPlatformSelectionInstance>;
  if (!isBoundedText(value.pluginId, MAX_PLUGIN_ID_CHARS)) return undefined;
  if (!isBoundedText(value.instanceId, MAX_INSTANCE_ID_CHARS)) return undefined;
  if (!isBoundedText(value.bindingId, MAX_BINDING_ID_CHARS)) return undefined;
  if (!isPositiveInteger(value.bindingGeneration)) return undefined;
  const surface = value.surface;
  if (surface === undefined || !NATIVE_PLUGIN_PLATFORM_SELECTION_SURFACES.includes(surface))
    return undefined;
  return {
    bindingGeneration: value.bindingGeneration,
    bindingId: value.bindingId,
    instanceId: value.instanceId,
    pluginId: value.pluginId,
    surface,
  };
}

function readConnection(raw: unknown): NativePluginPlatformSelectionConnection | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const value = raw as Partial<NativePluginPlatformSelectionConnection>;
  if (!isBoundedText(value.connectionAttachmentId, MAX_CONNECTION_ATTACHMENT_CHARS))
    return undefined;
  if (!isPositiveInteger(value.connectionGeneration)) return undefined;
  const clientKind = value.clientKind;
  if (!NATIVE_PLUGIN_CLIENT_KINDS.includes(clientKind as NativePluginClientKind)) return undefined;
  const workspace = value.workspace;
  if (typeof workspace !== "object" || workspace === null) return undefined;
  if (!isBoundedText(workspace.workspacePath, MAX_WORKSPACE_PATH_CHARS)) return undefined;
  // 远端 workspace 不在本机原生插件范围内：本机选择与引用都不能在这里发生。
  if (isUnsupportedNativePluginScope(workspace)) return undefined;
  return {
    clientKind: clientKind as NativePluginClientKind,
    connectionAttachmentId: value.connectionAttachmentId,
    connectionGeneration: value.connectionGeneration,
    workspace,
  };
}

function isBoundedText(value: unknown, maxChars: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxChars;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}
