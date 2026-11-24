/**
 * 隔离页帧协议的线上形状：协议标识、版本、入站消息与出站设置事件帧。
 *
 * 只描述帧本身，不含通道身份判定；select-file 的线上形状与控制面在 `contract.fileSelection.ts`。
 */

import type { PluginHostPreferencesEvent } from "@picode/shared";

/** 页面帧协议标识；与 MCP Apps 的 JSON-RPC 帧互不兼容。 */
export const NATIVE_PLUGIN_PAGE_PROTOCOL = "picode-native-plugin-page" as const;

/** 宿主当前识别的帧协议版本。更高版本整体拒绝，不逐字段猜测。 */
export const NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION = 1;

/**
 * 不透明 sandbox 帧在 `MessageEvent.origin` 里报告的值。
 *
 * 帧只带 `allow-scripts`，因此文档永远是不透明 origin，浏览器一律报 `"null"`；出现真实 origin 只可能说明
 * sandbox 没生效（页面按交付 origin 与宿主同源），宿主按 `origin-mismatch` 拒绝。
 */
export const NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN = "null";

/** 宿主接受的页面消息类型；其它类型一律拒绝。 */
export const NATIVE_PLUGIN_PAGE_INBOUND_TYPES = [
  "ready",
  "resize",
  "close",
  "hostSettingsEventAck",
  "selectFileRequest",
  "copyTextRequest",
  "openWorkspaceFileRequest",
] as const;

export type NativePluginPageInboundType = (typeof NATIVE_PLUGIN_PAGE_INBOUND_TYPES)[number];

/** 页面自报内容高度上限（CSS px）；超出按上限截断，不信任页面给的值。 */
export const NATIVE_PLUGIN_PAGE_MAX_HEIGHT_PX = 20_000;

/** 页面 → 宿主的帧信封。`channel` 与 `instanceId` 都必须回显本次实例的值。 */
export interface NativePluginPageFrameEnvelope {
  protocol: typeof NATIVE_PLUGIN_PAGE_PROTOCOL;
  version: number;
  channel: string;
  instanceId: string;
}

export interface NativePluginPageReadyMessage extends NativePluginPageFrameEnvelope {
  type: "ready";
  /**
   * 可选能力协商：只有精确 `true` 启用；缺省表示旧页面。首个有效 ready 固定结果，
   * 重复 ready 不能升级或降级。带该字段但不是 `true` 的帧按畸形拒绝。
   */
  hostSettingsEvents?: true;
}

export interface NativePluginPageResizeMessage extends NativePluginPageFrameEnvelope {
  type: "resize";
  height: number;
}

export interface NativePluginPageCloseMessage extends NativePluginPageFrameEnvelope {
  type: "close";
  reason?: string;
}

/** 页面确认收到指定序号的事件；只允许既有信封字段与序号，不得携带偏好值或身份声明。 */
export interface NativePluginPageHostSettingsEventAckMessage extends NativePluginPageFrameEnvelope {
  type: "hostSettingsEventAck";
  sequence: number;
}

/**
 * 页面请求一次宿主侧的文件选择。载荷只有关联号：没有路径、字节、来源、插件/实例身份，
 * 也没有目标覆盖字段，因此插件写不出第二个实例或另一条连接的请求。
 */
export interface NativePluginPageSelectFileRequestMessage extends NativePluginPageFrameEnvelope {
  type: "selectFileRequest";
  requestId: string;
}

/**
 * 页面请求一次复制到本机剪贴板。载荷只有关联号与有界文本：没有设备、来源、目标覆盖字段或身份，
 * 文本容量由共享契约的上限决定（超限按畸形拒绝，不截断）。
 */
export interface NativePluginPageCopyTextRequestMessage extends NativePluginPageFrameEnvelope {
  type: "copyTextRequest";
  requestId: string;
  text: string;
}

export interface NativePluginPageOpenWorkspaceFileRequestMessage extends NativePluginPageFrameEnvelope {
  type: "openWorkspaceFileRequest";
  requestId: string;
  referenceId: string;
}

export type NativePluginPageInboundMessage =
  | NativePluginPageReadyMessage
  | NativePluginPageResizeMessage
  | NativePluginPageCloseMessage
  | NativePluginPageHostSettingsEventAckMessage
  | NativePluginPageSelectFileRequestMessage
  | NativePluginPageOpenWorkspaceFileRequestMessage
  | NativePluginPageCopyTextRequestMessage;

/**
 * 宿主 → 页面的设置事件帧。`sequence` 由调用方持有，通道只校验正安全整数，不递增、不去重。
 * 载荷是设置区块、隔离页与 runner 共用的公开投影，不包含 `AppSettings` 原始对象或内部字段。
 */
export interface NativePluginPageHostSettingsEventFrame extends NativePluginPageFrameEnvelope {
  type: "hostSettingsEvent";
  sequence: number;
  payload: PluginHostPreferencesEvent;
}
