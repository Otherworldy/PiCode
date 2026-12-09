/**
 * 隔离页帧协议的线上形状：协议标识、版本、入站消息与出站设置事件帧。
 *
 * 只描述帧本身，不含通道身份判定；select-file 的线上形状与控制面在 `contract.fileSelection.ts`。
 */

import type { PluginHostPreferencesEvent, ZCodeNativePluginApiQuery, ZCodeNativePluginApiAvailability } from "@picode/shared";

import { NATIVE_PLUGIN_PAGE_PROTOCOL, NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION } from "@picode/plugin-sdk/page";

export { NATIVE_PLUGIN_PAGE_PROTOCOL, NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION };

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

import type { Event } from "@picode/rpc";
import type {
  ZCodeNativePluginGuiEvent,
  ZCodeNativePluginGuiFrozenContext,
  ZCodeNativePluginGuiJobSnapshot,
  ZCodeNativePluginGuiResult,
  ZCodeNativePluginGuiTarget,
} from "@picode/shared";

/** 统一 GUI Bridge 宿主服务最小端口（与 `INativePluginGuiService` 结构兼容）。 */
export interface NativePluginPageGuiBridgeService {
  request(target: ZCodeNativePluginGuiTarget): Promise<ZCodeNativePluginGuiResult>;
  onGuiEvent?(workspaceKey: string): Event<{
    sequence: number;
    workspaceKey: string;
    event: ZCodeNativePluginGuiEvent;
  }>;
}

export interface NativePluginPageUntrustedHtmlPreviewHost {
  bridgeScriptUrl?: string;
  register(
    html: string,
  ): Promise<
    | { ok: true; previewUrl: string; bridgeScriptUrl?: string }
    | { ok: false; code?: string }
  >;
}

export interface NativePluginPageGuiBridgeConfig {
  service: NativePluginPageGuiBridgeService;
  workspace: { workspacePath: string; workspaceIdentity?: string };
  surfaceId: string;
  sessionId?: string;
  frozenContext?: ZCodeNativePluginGuiFrozenContext;
  /** 仅可信组件在 iframe 真正挂载后调用，返回卸载清理；不接收 iframe 消息触发。 */
  onFrameMounted?: () => void | (() => void);
  onOpenSurface?: (surfaceId: string, params?: Record<string, unknown>) => void;
  untrustedHtmlPreview?: NativePluginPageUntrustedHtmlPreviewHost | null;
  /** Local draft only. A page can never request an upload or issue/consume Host confirmation tickets. */
  interaction?:(action:unknown)=>Promise<import("@picode/plugin-sdk/page").InteractionPageResponse>;
  resources?:import("./domain/guiBridgeResources.js").PageResourceAction;
  queryApi?: (query: ZCodeNativePluginApiQuery) => Promise<ZCodeNativePluginApiAvailability>;
}

export interface NativePluginPageReadyMessage extends NativePluginPageFrameEnvelope {
  type: "ready";
  hostSettingsEvents?: true;
  /** 协商统一 GUI Bridge MessagePort 通道（状态、流式日志、带返回值 call 与 openSurface）。 */
  guiBridge?: true;
}

export interface NativePluginPageGuiSubscribeMessage extends NativePluginPageFrameEnvelope {
  type: "guiSubscribe";
  includePageFeatures?: true;
  surfaceId?: string;
  sinceStateRevision?: number;
  sinceStreamWatermark?: string;
}

export interface NativePluginPageGuiQueryApiMessage extends NativePluginPageFrameEnvelope {
  type: "guiQueryApi";
  requestId: string;
  query: ZCodeNativePluginApiQuery;
}

export interface NativePluginPageGuiQueryApiResultFrame extends NativePluginPageFrameEnvelope {
  type: "guiQueryApiResult";
  requestId: string;
  result: ZCodeNativePluginApiAvailability;
}

export interface NativePluginPageGuiCallMessage extends NativePluginPageFrameEnvelope {
  type: "guiCall";
  requestId: string;
  method: string;
  params?: Record<string, unknown>;
}

export interface NativePluginPageGuiOpenSurfaceMessage extends NativePluginPageFrameEnvelope {
  type: "guiOpenSurface";
  surfaceId: string;
  params?: Record<string, unknown>;
}

export interface NativePluginPageGuiStateFrame extends NativePluginPageFrameEnvelope {
  type: "guiState";
  surfaceId: string;
  stateRevision: number;
  state: unknown;
  streams?: unknown[];
  pageFeatures?: { jobs: boolean; apiQuery?: boolean; interaction?: true; resources?: true };
}

export interface NativePluginPageGuiCallResultFrame extends NativePluginPageFrameEnvelope {
  type: "guiCallResult";
  requestId: string;
  result: unknown;
}

export interface NativePluginPageGuiWorkspaceInvalidatedFrame extends NativePluginPageFrameEnvelope {
  type: "guiWorkspaceInvalidated";
  revision: number;
}

export interface NativePluginPageGuiJobResultFrame extends NativePluginPageFrameEnvelope {
  type: "guiJobResult";
  requestId: string;
  result: unknown;
}

export interface NativePluginPageGuiJobUpdatedFrame extends NativePluginPageFrameEnvelope {
  type: "guiJobUpdated";
  job: ZCodeNativePluginGuiJobSnapshot;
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
