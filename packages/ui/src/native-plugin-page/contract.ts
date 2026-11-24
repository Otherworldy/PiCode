/**
 * 原生插件包内隔离页面的客户端契约。
 *
 * 与 MCP Apps 无关：本模块不导入 `@picode/shared/mcp-apps`，不使用 JSON-RPC 或 MCP 凭证。
 * 隔离边界由宿主交付的独立 origin 文档承担，客户端不拼装文档：没有同源 iframe、`srcdoc`、`blob:`
 * 或 `data:` 通道，因此插件 HTML 不会变成宿主同源文档，也不会获得顶层导航能力。
 * 设置事件只走首个有效 ready 转移的 `MessagePort`，不改变上述隔离边界。
 */

import type { Event } from "@picode/rpc";
import type {
  ZCodeNativePluginPageNavigationEntry,
  ZCodeNativePluginPageSettingsDelivery,
  ZCodeNativePluginPageSettingsTarget,
} from "@picode/shared";
import type { NativePluginPageChannelCopyText } from "./contract.copyText.js";
import type { NativePluginPageChannelFileSelection } from "./contract.fileSelection.js";
import type {
  NativePluginPageHostSettingsEventAckMessage,
  NativePluginPageHostSettingsEventFrame,
  NativePluginPageInboundMessage,
} from "./contract.page.js";

// 线上形状在本地兄弟文件里维护，公开入口仍是本文件的 `export *`。
export * from "./contract.copyText.js";
export * from "./contract.fileSelection.js";
export * from "./contract.page.js";

/** 每实例通道令牌的熵：32 字节 → 43 字符 base64url。 */
export const NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_BYTES = 32;

/** 通道令牌形状；宿主把它写进帧文档 URL 的路径段，页面原样回显。 */
export const NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** 已校验的启动入口投影，由现有页面列表解析目标。 */
export type NativePluginPageNavigationEntry = ZCodeNativePluginPageNavigationEntry;

/**
 * 页面实例绑定：由宿主签发，页面只能通过消息确认自己是谁，不能用消息扩大范围。
 * `installGeneration` 变化即换代次，旧实例令牌与资源请求一并失效。
 */
export interface NativePluginPageBinding {
  pluginId: string;
  contributionId: string;
  installGeneration: number;
  /** `workspaceIdentity ?? workspacePath`；跨端隔离键。 */
  scopeKey: string;
  /** 本页面实例 ID，与通道令牌一起构成不可猜的实例身份。 */
  instanceId: string;
}

/**
 * 宿主交付的隔离帧来源。三者必须自洽：`url` 与 `origin` 同源、`origin` 与宿主应用不同源、
 * `csp` 满足 `assertNativePluginPageCsp`。客户端不修改其中的 URL，只校验后挂载。
 */
export interface NativePluginPageFrameSource {
  /** 隔离 origin（含 scheme 与端口，不含路径）；不得等于宿主应用 origin。 */
  origin: string;
  /** 该实例的文档 URL；令牌由宿主写进路径，客户端只读。 */
  url: string;
  /** 宿主必须随文档响应发送的 CSP 头值。 */
  csp: string;
}

/** 用本次实例的通道令牌换出隔离帧来源；宿主没有可用隔离 origin 时返回 `null`。 */
export type NativePluginPageFrameSourceFactory = (
  channelToken: string,
) => NativePluginPageFrameSource | null;

/** 帧来源校验失败原因；失败时客户端不挂载 iframe，也不回退到同源或内联文档。 */
export const NATIVE_PLUGIN_PAGE_FRAME_ISSUES = [
  "unavailable",
  "invalid-origin",
  "unsupported-scheme",
  "opaque-app-origin",
  "same-origin",
  "url-mismatch",
  "csp-relaxed",
] as const;

export type NativePluginPageFrameIssue = (typeof NATIVE_PLUGIN_PAGE_FRAME_ISSUES)[number];

export type NativePluginPageFrameResolution =
  | { ok: true; source: NativePluginPageFrameSource; sandbox: string }
  | { ok: false; issue: NativePluginPageFrameIssue; detail?: string };

/** 页面消息被拒绝的稳定原因；不携带正文、令牌或本地路径。 */
export const NATIVE_PLUGIN_PAGE_REJECTION_CODES = [
  "channel-closed",
  "sender-mismatch",
  "origin-mismatch",
  "protocol-mismatch",
  "instance-mismatch",
  "channel-mismatch",
  "unsupported-type",
  "malformed",
  "not-negotiated",
  "not-ready",
  "request-pending",
] as const;

export type NativePluginPageRejectionCode = (typeof NATIVE_PLUGIN_PAGE_REJECTION_CODES)[number];

/** 结构化消息事件：`source` 是实际投递窗口，`origin` 是浏览器给出的来源。 */
export interface NativePluginPageMessageEvent {
  source: unknown;
  origin: string;
  data: unknown;
}

export type NativePluginPageInboundResult =
  | { accepted: true; message: NativePluginPageInboundMessage }
  | { accepted: false; code: NativePluginPageRejectionCode };

/** 设置租约事件：正常交付，或宿主/传输已关闭该租约。 */
export type NativePluginPageHostSettingsEvent =
  | ZCodeNativePluginPageSettingsDelivery
  | { status: "closed" };

/**
 * 隔离页设置事件面：宿主服务可选提供，两个方法都存在才启用。
 *
 * Renderer 只转发当前端口的帧与 ACK，不缓存授权、不排队事件；`onHostSettings` 必须先于
 * `requestSettings({ action: "subscribe" })` 注册。
 */
export interface NativePluginPageHostSettingsService {
  requestSettings(target: ZCodeNativePluginPageSettingsTarget): Promise<void>;
  onHostSettings(instanceId: string): Event<NativePluginPageHostSettingsEvent>;
}

/** 已接管端口的最小形状；浏览器 `MessagePort` 结构兼容，测试可注入内存端口。 */
export interface NativePluginPageHostSettingsPort {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
  start?(): void;
}

/** 每实例通道：一次握手、来源校验、关闭后拒绝一切迟到帧。 */
export interface NativePluginPageChannel {
  readonly token: string;
  readonly state: "pending" | "ready" | "closed";
  /** 首个有效 ready 固定的能力协商结果；旧页面为 `false`，关闭后保持原值。 */
  readonly hostSettingsEvents: boolean;
  /** 只接受来自本次 iframe 窗口、origin 为不透明值、且回显本实例令牌的消息。 */
  accept(input: {
    event: NativePluginPageMessageEvent;
    expectedSource: unknown;
  }): NativePluginPageInboundResult;
  /**
   * 构造出站设置事件帧。只做协商判定与形状校验，**不授权披露**：
   * 调用方必须已持有当前 `app.settings.read` 绑定，并在发送前再次复核。返回 `null` 时不得发送。
   */
  prepareHostSettingsEvent(input: {
    sequence: number;
    payload: unknown;
  }): NativePluginPageHostSettingsEventFrame | null;
  /**
   * 校验从已接管 `MessagePort` 到达的设置 ACK。
   *
   * 端口来自通过 `accept` 的 ready，已绑定到本次文档；这里只复核通道状态、协商结果、
   * 精确信封与序号，不重复窗口来源判定。窗口控制帧仍必须走 `accept` 的完整来源检查。
   */
  acceptHostSettingsEventAck(data: unknown): NativePluginPageHostSettingsEventAckMessage | null;
  /**
   * select-file 控制面：待处理项、一次性结算与释放都在这个分组里，
   * 与窗口控制（`accept`/`close`）分开，避免通道接口继续膨胀。
   */
  readonly fileSelection: NativePluginPageChannelFileSelection;
  /**
   * copy-text 控制面：待处理项与一次性结算与 select-file 分开，两种意图各有自己的待处理项，
   * 复制请求不会顶掉在途的选择请求。
   */
  readonly copyText: NativePluginPageChannelCopyText;
  close(): void;
}

/** 已登记资源类型 → 响应类型；未登记的类型一律拒绝。 */
export const NATIVE_PLUGIN_PAGE_ASSET_CONTENT_TYPES: Readonly<Record<string, string>> =
  Object.freeze({
    ".css": "text/css; charset=utf-8",
    ".gif": "image/gif",
    ".html": "text/html; charset=utf-8",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
  });

/** 单份资源字节上限。 */
export const NATIVE_PLUGIN_PAGE_MAX_ASSET_BYTES = 8 * 1024 * 1024;
/** 单个页面实例累计交付字节上限。 */
export const NATIVE_PLUGIN_PAGE_MAX_INSTANCE_ASSET_BYTES = 32 * 1024 * 1024;
/** 单个页面实例资源请求次数上限。 */
export const NATIVE_PLUGIN_PAGE_MAX_ASSET_REQUESTS = 256;
/** 插件根内相对路径长度上限。 */
export const NATIVE_PLUGIN_PAGE_MAX_ASSET_PATH_CHARS = 512;

/**
 * 宿主注入的资源端口：唯一有权读取安装包字节的地方，按绑定校验安装代次与作用域。
 * 返回 `null` 表示未授权或不存在，两种情况对调用方不可区分。
 */
export interface NativePluginPageAssetPort {
  readAsset(request: {
    binding: NativePluginPageBinding;
    path: string;
    contentType: string;
  }): Promise<NativePluginPageAsset | null>;
}

export interface NativePluginPageAsset {
  /** 插件根内相对路径；必须与请求路径一致。 */
  path: string;
  contentType: string;
  bytes: Uint8Array;
}

/** 资源桥的稳定失败码；不区分「越权」与「不存在」。 */
export const NATIVE_PLUGIN_PAGE_ASSET_FAILURES = [
  "invalid-path",
  "unsupported-type",
  "too-large",
  "budget-exceeded",
  "unavailable",
] as const;

export type NativePluginPageAssetFailure = (typeof NATIVE_PLUGIN_PAGE_ASSET_FAILURES)[number];

export type NativePluginPageAssetReadResult =
  | { status: "ok"; asset: NativePluginPageAsset }
  | { status: "error"; code: NativePluginPageAssetFailure };

/** 有界资源桥：路径、类型、单份大小、实例累计字节与请求次数都在这里收口。 */
export interface NativePluginPageAssetBridge {
  read(path: string): Promise<NativePluginPageAssetReadResult>;
}

/** 帧来源校验时用到的 CSP 问题；返回具体指令与值，便于宿主修正。 */
export interface NativePluginPageCspIssue {
  directive: string;
  value: string;
}
