import {
  getPluginUiCapability,
  isPluginLegacyCapabilityKind,
  type PluginLegacyCapabilityKind,
  type PluginUiScopeKind,
} from "@picode/contracts";

/**
 * 原生插件授权的公开契约：目标、绑定、附件、帧与作用域比较。
 *
 * 这里只有类型与纯函数，不含状态；`native-plugin-authority.ts` 负责签发与复核。
 * 绑定不是身份凭据：插件请求里的 `pluginId`、工作区、会话、附件与手势都不进入绑定。
 */

export const NATIVE_PLUGIN_AUTHORITY_VERSION = 1 as const;

/** Host 级 `app` 授权与 app 作用域的工作区 key：与授权库存的 Host 级条目一致。 */
export const NATIVE_PLUGIN_HOST_WIDE_WORKSPACE_KEY = "";

/**
 * 一次绑定的授权目标：只证明一个授权单元。
 * `legacy` 是 kind 级授权（`ask`/`status`/`toolPolicy` 等），`capability` 是成形状的
 * 原生 UI 能力 ID。两族代次各自独立：只撤 kind 级不得让 UI 绑定失效，反之亦然。
 */
export type NativePluginGrantTarget =
  | { family: "legacy"; kind: PluginLegacyCapabilityKind }
  | { family: "capability"; id: string; version: number }
  | { family: "self" };

/** 一次权威读取的目标：能力身份加上由 Host 从目标推导出的工作区 key。 */
export interface NativePluginAuthorityQuery {
  pluginId: string;
  target: NativePluginGrantTarget;
  /** 非 `app` 作用域是 `workspaceIdentity?.trim() || workspacePath`，`app` 是空串。 */
  workspaceKey: string;
  /**
   * 该请求所属附件的工作区（`workspaceIdentity?.trim() || workspacePath`）。
   * `app` 目标的授权 key 是 Host 级空串，不能拿它当装配归属：装配代次按附件工作区选择，
   * 否则同 Host 上没装配该插件的工作区会借用别的安装代次。
   */
  attachmentWorkspaceKey: string;
}

/**
 * 该目标当前的授权与安装视图。
 * `granted: false` 与读不到描述符是两件事：撤销 vs 未安装/无记录。
 */
export type NativePluginAuthorityDenial =
  | "not_granted"
  | "revoked"
  | "stale_install"
  | "untrusted_source"
  | "unsupported";

export interface NativePluginAuthorityDescriptor {
  pluginId: string;
  /** 由持久安装代次推导；同内容重导入也会变化。 */
  installIdentity: string;
  installDigest: string;
  /** 安装视图 identity+digest：资源与入口必须来自同一代次。 */
  viewId: string;
  /** 同一安装重新装配必须换代，即便安装和物理副本原样复用。 */
  assemblyId?: string;
  /** 目标所属授权族的当前代次（kind 级 epoch 或成形状 epoch）。 */
  epoch: number;
  granted: boolean;
  /** 成形状授权的拒绝原因；旧 kind 授权没有逐项目标状态。 */
  denial?: NativePluginAuthorityDenial;
}

export type NativePluginClientKind = "desktop" | "mobile" | "web";

/** 既有两条交付链路：桌面连续流与手机可恢复流共用同一套绑定校验。 */
export type NativePluginDeliveryProfile = "desktop-continuous" | "web-remote-replayable";

/** 已认证的客户端附件：由 Host 从既有连接推导，页面与子进程不能自报。 */
export interface NativePluginClientAttachment {
  /** 认证该附件的 Host；跨 Host 复制附件值不算身份。 */
  hostId: string;
  attachmentId: string;
  kind: NativePluginClientKind;
  profile: NativePluginDeliveryProfile;
  /** 重连、配对轮换或连接换代后前进，旧帧与旧租约失效。 */
  generation: number;
  workspaceKey: string;
}

/** 作用域的 owner 租约：谁代表这个工作区/会话/资源提交写入。 */
export interface NativePluginOwnerLease {
  leaseId: string;
  ownerId: string;
  generation: number;
}

export interface NativePluginScope {
  kind: PluginUiScopeKind;
  workspaceKey?: string;
  sessionId?: string;
  resourceRef?: string;
}

export interface NativePluginBinding {
  version: typeof NATIVE_PLUGIN_AUTHORITY_VERSION;
  hostId: string;
  bindingId: string;
  pluginId: string;
  target: NativePluginGrantTarget;
  /** 签发时该目标所属授权族的代次；复核只比对同一族。 */
  epoch: number;
  installIdentity: string;
  installDigest: string;
  viewId: string;
  assemblyId?: string;
  scope: NativePluginScope;
  attachment: NativePluginClientAttachment;
  lease: NativePluginOwnerLease;
  /** 绑定代次：每次签发单调前进，帧与页面令牌按它比较。 */
  generation: number;
}

/** 插件事件帧：绑定、代次与作用域都必须与当前绑定逐项一致。 */
export interface NativePluginEventFrame {
  pluginId: string;
  bindingId: string;
  eventId: string;
  generation: number;
  /** 订阅作用域：必须逐字段等于绑定作用域，不按绑定回填缺省字段。 */
  scope: NativePluginScope;
}

export type NativePluginAuthorityErrorCode =
  | "plugin_authority_unavailable"
  | "plugin_authority_revoked"
  | "plugin_authority_stale_install"
  | "plugin_authority_target"
  | "plugin_authority_scope"
  | "plugin_authority_attachment"
  | "plugin_authority_lease"
  | "plugin_authority_binding"
  | "plugin_authority_frame";

export interface NativePluginAuthorityError extends Error {
  code: NativePluginAuthorityErrorCode;
  denial?: NativePluginAuthorityDenial;
}

/** 作用域的唯一键：租约与绑定按它做代次比较。 */
export function pluginScopeKey(scope: NativePluginScope): string {
  return [
    scope.kind,
    scope.workspaceKey ?? "",
    scope.sessionId ?? "",
    scope.resourceRef ?? "",
  ].join("\u0000");
}

/**
 * 请求作用域是否与绑定作用域逐字段一致。
 * 作用域是选择器而不是身份来源：缺省的会话、工作区或资源引用不会按绑定回填，
 * 因为「请求没写」证明不了调用方真的在说同一个目标。
 */
export function pluginScopeCovers(
  bindingScope: NativePluginScope,
  requested: NativePluginScope,
): boolean {
  return pluginScopeKey(bindingScope) === pluginScopeKey(requested);
}
/** 结构化错误：调用方按 code 分支，不解析文案。 */
export function authorityError(
  code: NativePluginAuthorityErrorCode,
  message: string,
  denial?: NativePluginAuthorityDenial,
): NativePluginAuthorityError {
  return Object.assign(new Error(message), { code, ...(denial ? { denial } : {}) });
}

/** 两条交付链路不能混用：桌面连桌面连续流，手机/Web 连可恢复流。 */
export function deliveryProfileForKind(kind: NativePluginClientKind): NativePluginDeliveryProfile {
  return kind === "desktop" ? "desktop-continuous" : "web-remote-replayable";
}

/** 附件逐字段比较：只有认证记录完全一致才算同一个附件代次。 */
export function sameAttachment(
  left: NativePluginClientAttachment,
  right: NativePluginClientAttachment,
): boolean {
  return (
    left.hostId === right.hostId &&
    left.attachmentId === right.attachmentId &&
    left.kind === right.kind &&
    left.profile === right.profile &&
    left.generation === right.generation &&
    left.workspaceKey === right.workspaceKey
  );
}

export function sameTarget(left: NativePluginGrantTarget, right: NativePluginGrantTarget): boolean {
  if (left.family !== right.family) return false;
  if (left.family === "self" && right.family === "self") return true;
  if (left.family === "legacy" && right.family === "legacy") return left.kind === right.kind;
  if (left.family === "capability" && right.family === "capability") {
    return left.id === right.id && left.version === right.version;
  }
  return false;
}

/** 公开目录里该能力声明的授权作用域；legacy kind 沿用既有会话装配语义。 */
export function grantTargetScope(target: NativePluginGrantTarget): PluginUiScopeKind | undefined {
  return target.family === "capability" ? getPluginUiCapability(target.id)?.scope : undefined;
}

export function normalizeGrantTarget(target: NativePluginGrantTarget): NativePluginGrantTarget {
  if (target.family === "self") return { family: "self" };
  if (target.family === "capability") {
    const declared = getPluginUiCapability(target.id);
    // 公开目录不认识的 ID 不可授权；旧契约版本的批准只适用于旧契约。
    if (!declared || declared.contractVersion !== target.version) {
      throw authorityError(
        "plugin_authority_target",
        `Unknown or outdated plugin capability: ${target.id}@${target.version}`,
      );
    }
    return { family: "capability", id: declared.id, version: declared.contractVersion };
  }
  if (!isPluginLegacyCapabilityKind(target.kind)) {
    throw authorityError(
      "plugin_authority_target",
      `Unknown plugin capability kind: ${target.kind}`,
    );
  }
  return { family: "legacy", kind: target.kind };
}
