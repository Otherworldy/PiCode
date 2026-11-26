import {
  isPluginScopedPlatformReferenceId,
  parsePluginScopedPlatformIntentResult,
  pluginHostPreferencesEventSchema,
  PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS,
} from "@picode/shared";
import {
  NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_BYTES,
  NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_PATTERN,
  NATIVE_PLUGIN_PAGE_COPY_TEXT_REQUEST_ID_PATTERN,
  NATIVE_PLUGIN_PAGE_INBOUND_TYPES,
  NATIVE_PLUGIN_PAGE_MAX_HEIGHT_PX,
  NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  NATIVE_PLUGIN_PAGE_SELECT_FILE_REQUEST_ID_PATTERN,
  type NativePluginPageBinding,
  type NativePluginPageChannel,
  type NativePluginPageCopyTextResultFrame,
  type NativePluginPageHostSettingsEventFrame,
  type NativePluginPageInboundMessage,
  type NativePluginPageInboundResult,
  type NativePluginPageMessageEvent,
  type NativePluginPageRejectionCode,
  type NativePluginPageSelectFileResultFrame,
} from "../contract.js";

const HOST_SETTINGS_ACK_KEYS: ReadonlySet<string> = new Set([
  "channel",
  "instanceId",
  "protocol",
  "sequence",
  "type",
  "version",
]);

/** \u9009\u62e9\u8bf7\u6c42\u53ea\u5141\u8bb8\u4fe1\u5c01\u4e0e\u5173\u8054\u53f7\uff1a\u591a\u5199\u5b57\u6bb5\uff08\u8def\u5f84\u3001\u5b57\u8282\u3001\u8eab\u4efd\u3001\u6765\u6e90\uff09\u4e00\u5f8b\u62d2\u7edd\u3002 */
const SELECT_FILE_REQUEST_KEYS: ReadonlySet<string> = new Set([
  "channel",
  "instanceId",
  "protocol",
  "requestId",
  "type",
  "version",
]);
const OPEN_WORKSPACE_FILE_REQUEST_KEYS = new Set([...SELECT_FILE_REQUEST_KEYS, "referenceId"]);

/** 复制请求只多一个**有界文本**字段；设备、来源、目标与身份一律不认。 */
const COPY_TEXT_REQUEST_KEYS: ReadonlySet<string> = new Set([
  "channel",
  "instanceId",
  "protocol",
  "requestId",
  "text",
  "type",
  "version",
]);

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** 每实例通道令牌：32 字节 CSPRNG → 43 字符 base64url。没有安全随机源时抛错，不回退 Math.random。 */
export function createNativePluginPageChannelToken(): string {
  const crypto = globalThis.crypto;
  if (!crypto || typeof crypto.getRandomValues !== "function") {
    throw new Error("native plugin page channel requires a secure random source");
  }
  const bytes = crypto.getRandomValues(new Uint8Array(NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_BYTES));
  return encodeBase64Url(bytes);
}

export interface CreateNativePluginPageChannelInput {
  binding: NativePluginPageBinding;
  /** 宿主或测试注入的令牌；必须仍是合法令牌形状，缺省时用 CSPRNG 生成。 */
  token?: string;
}

/**
 * 创建一次页面实例的通道。
 *
 * 校验顺序是固定的：先看通道是否已关闭，再看消息是否来自本次 iframe 窗口（伪造来源在这里被拦），
 * 然后看 origin 必须是不透明值（sandbox 没生效会让它变成真实 origin），再看协议、令牌、实例与载荷。
 * 任何一步失败都不改变状态、不回调宿主。
 */
export function createNativePluginPageChannel(
  input: CreateNativePluginPageChannelInput,
): NativePluginPageChannel {
  const token = input.token ?? createNativePluginPageChannelToken();
  if (!NATIVE_PLUGIN_PAGE_CHANNEL_TOKEN_PATTERN.test(token)) {
    throw new Error("native plugin page channel token is not a 43-character base64url value");
  }
  let state: NativePluginPageChannel["state"] = "pending";
  let negotiatedHostSettingsEvents = false;
  let negotiatedGuiBridge = false;
  // 同一实例同时只保留一条待处理选择请求与一条待处理复制请求；关闭或文档替换都清空它们。
  let pendingSelectFileRequest: string | null = null;
  let pendingCopyTextRequest: string | null = null;

  // select-file 控制面：待处理项只有这一个读取点与两个结算入口，不另开副本。
  const fileSelection: NativePluginPageChannel["fileSelection"] = {
    get request() {
      return pendingSelectFileRequest;
    },
    prepareResult({ requestId, result }: { requestId: string; result: unknown }) {
      if (state !== "ready" || pendingSelectFileRequest === null) return null;
      if (requestId !== pendingSelectFileRequest) return null;
      const parsed = parsePluginScopedPlatformIntentResult(result);
      // 只接受 select-file 回执；本地诊断（`detail`、`target-*`）不属于共享帧，schema 直接拒绝。
      if (!parsed || parsed.intent !== "select-file") return null;
      pendingSelectFileRequest = null;
      const frame: NativePluginPageSelectFileResultFrame = {
        channel: token,
        instanceId: input.binding.instanceId,
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        requestId,
        result: parsed,
        type: "selectFileResult",
        version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      };
      return frame;
    },
    release(requestId: string) {
      if (pendingSelectFileRequest === null || pendingSelectFileRequest !== requestId) return false;
      pendingSelectFileRequest = null;
      return true;
    },
  };

  // copy-text 控制面：与 fileSelection 同构，但用自己的待处理项，两种意图互不顶掉。
  const copyText: NativePluginPageChannel["copyText"] = {
    get request() {
      return pendingCopyTextRequest;
    },
    prepareResult({ requestId, result }: { requestId: string; result: unknown }) {
      if (state !== "ready" || pendingCopyTextRequest === null) return null;
      if (requestId !== pendingCopyTextRequest) return null;
      const parsed = parsePluginScopedPlatformIntentResult(result);
      // 只接受 copy-text 回执：本地诊断（`detail`）、文本与目标都不属于共享帧，schema 直接拒绝。
      if (!parsed || parsed.intent !== "copy-text") return null;
      pendingCopyTextRequest = null;
      const frame: NativePluginPageCopyTextResultFrame = {
        channel: token,
        instanceId: input.binding.instanceId,
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        requestId,
        result: parsed,
        type: "copyTextResult",
        version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      };
      return frame;
    },
    release(requestId: string) {
      if (pendingCopyTextRequest === null || pendingCopyTextRequest !== requestId) return false;
      pendingCopyTextRequest = null;
      return true;
    },
  };

  return {
    token,
    get state() {
      return state;
    },
    get hostSettingsEvents() {
      return negotiatedHostSettingsEvents;
    },
    get guiBridge() {
      return negotiatedGuiBridge;
    },
    fileSelection,
    copyText,
    accept({
      event,
      expectedSource,
    }: {
      event: NativePluginPageMessageEvent;
      expectedSource: unknown;
    }) {
      if (state === "closed") return reject("channel-closed");
      if (!expectedSource || event.source !== expectedSource) return reject("sender-mismatch");
      if (event.origin.trim().toLowerCase() !== NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN) {
        return reject("origin-mismatch");
      }
      const data = event.data;
      if (!isRecord(data)) return reject("malformed");
      if (
        data.protocol !== NATIVE_PLUGIN_PAGE_PROTOCOL ||
        data.version !== NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION
      ) {
        return reject("protocol-mismatch");
      }
      if (data.channel !== token) return reject("channel-mismatch");
      if (data.instanceId !== input.binding.instanceId) return reject("instance-mismatch");
      if (!isInboundType(data.type)) return reject("unsupported-type");
      // ACK 只在首个 ready 固定协商结果后接受；未协商的旧页面不能借此扩大能力。
      if (data.type === "hostSettingsEventAck" && !negotiatedHostSettingsEvents) {
        return reject("not-negotiated");
      }
      const message = readMessage(data);
      if (!message) return reject("malformed");
      if (message.type === "openWorkspaceFileRequest" && state !== "ready") {
        return reject("not-ready");
      }
      if (message.type === "selectFileRequest") {
        // 请求只在握手完成后受理；未就绪时拒绝且不占待处理项。
        if (state !== "ready") return reject("not-ready");
        if (pendingSelectFileRequest !== null) return reject("request-pending");
        pendingSelectFileRequest = message.requestId;
      }
      if (message.type === "copyTextRequest") {
        // 与 select-file 同口径：未就绪不受理，同类型已有待处理项时拒绝，均不改变状态。
        if (state !== "ready") return reject("not-ready");
        if (pendingCopyTextRequest !== null) return reject("request-pending");
        pendingCopyTextRequest = message.requestId;
      }
      if (message.type === "ready" && state === "pending") {
        state = "ready";
        negotiatedHostSettingsEvents = message.hostSettingsEvents === true;
        negotiatedGuiBridge = message.guiBridge === true;
      }
      return { accepted: true, message };
    },
    prepareHostSettingsEvent({
      payload,
      sequence,
    }: {
      sequence: number;
      payload: unknown;
    }): NativePluginPageHostSettingsEventFrame | null {
      if (state !== "ready" || !negotiatedHostSettingsEvents) return null;
      if (!Number.isSafeInteger(sequence) || sequence <= 0) return null;
      const parsed = pluginHostPreferencesEventSchema.safeParse(payload);
      if (!parsed.success) return null;
      return {
        channel: token,
        instanceId: input.binding.instanceId,
        payload: parsed.data,
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        sequence,
        type: "hostSettingsEvent",
        version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      };
    },
    acceptHostSettingsEventAck(data) {
      if (state !== "ready" || !negotiatedHostSettingsEvents) return null;
      if (!isRecord(data)) return null;
      if (
        data.protocol !== NATIVE_PLUGIN_PAGE_PROTOCOL ||
        data.version !== NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION
      ) {
        return null;
      }
      if (data.channel !== token) return null;
      if (data.instanceId !== input.binding.instanceId) return null;
      if (data.type !== "hostSettingsEventAck") return null;
      const sequence = readHostSettingsAckSequence(data);
      if (sequence === null) return null;
      return {
        channel: token,
        instanceId: input.binding.instanceId,
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        sequence,
        type: "hostSettingsEventAck",
        version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      };
    },
    close() {
      state = "closed";
      pendingSelectFileRequest = null;
      pendingCopyTextRequest = null;
    },
  };
}

function reject(code: NativePluginPageRejectionCode): NativePluginPageInboundResult {
  return { accepted: false, code };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInboundType(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (NATIVE_PLUGIN_PAGE_INBOUND_TYPES as readonly string[]).includes(value)
  );
}

function readMessage(data: Record<string, unknown>): NativePluginPageInboundMessage | null {
  const envelope = {
    channel: String(data.channel),
    instanceId: String(data.instanceId),
    protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
    version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  };
  if (data.type === "ready") {
    const hasSettings = Object.hasOwn(data, "hostSettingsEvents");
    if (hasSettings && data.hostSettingsEvents !== true) return null;
    const hasGuiBridge = Object.hasOwn(data, "guiBridge");
    if (hasGuiBridge && data.guiBridge !== true) return null;
    return {
      ...envelope,
      type: "ready",
      ...(hasSettings ? { hostSettingsEvents: true as const } : {}),
      ...(hasGuiBridge ? { guiBridge: true as const } : {}),
    };
  }
  if (data.type === "hostSettingsEventAck") {
    const sequence = readHostSettingsAckSequence(data);
    if (sequence === null) return null;
    return { ...envelope, type: "hostSettingsEventAck", sequence };
  }
  if (data.type === "resize") {
    const height = clampHeight(data.height);
    return height === null ? null : { ...envelope, type: "resize", height };
  }
  if (data.type === "close") {
    const reason = typeof data.reason === "string" ? data.reason.slice(0, 64) : undefined;
    return { ...envelope, type: "close", ...(reason ? { reason } : {}) };
  }
  if (data.type === "selectFileRequest") {
    if (!hasExactKeys(data, SELECT_FILE_REQUEST_KEYS)) return null;
    const requestId = data.requestId;
    if (
      typeof requestId !== "string" ||
      !NATIVE_PLUGIN_PAGE_SELECT_FILE_REQUEST_ID_PATTERN.test(requestId)
    ) {
      return null;
    }
    return { ...envelope, type: "selectFileRequest", requestId };
  }
  if (data.type === "copyTextRequest") {
    if (!hasExactKeys(data, COPY_TEXT_REQUEST_KEYS)) return null;
    const requestId = data.requestId;
    if (
      typeof requestId !== "string" ||
      !NATIVE_PLUGIN_PAGE_COPY_TEXT_REQUEST_ID_PATTERN.test(requestId)
    ) {
      return null;
    }
    const text = data.text;
    // 超上限与空文本都按畸形拒绝，不截断：截断会悄悄改变插件要求复制的内容。
    if (typeof text !== "string") return null;
    if (text.length === 0 || text.length > PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS) return null;
    return { ...envelope, type: "copyTextRequest", requestId, text };
  }
  if (data.type === "openWorkspaceFileRequest") {
    const { requestId, referenceId } = data;
    if (
      !hasExactKeys(data, OPEN_WORKSPACE_FILE_REQUEST_KEYS) ||
      typeof requestId !== "string" ||
      !NATIVE_PLUGIN_PAGE_SELECT_FILE_REQUEST_ID_PATTERN.test(requestId) ||
      !isPluginScopedPlatformReferenceId(referenceId)
    ) return null;
    return { ...envelope, type: "openWorkspaceFileRequest", requestId, referenceId };
  }
  return null;
}

/** 消息键集合精确匹配：多写一个字段（路径、字节、身份或来源）都不接受。 */
function hasExactKeys(data: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(data);
  return keys.length === allowed.size && keys.every((key) => allowed.has(key));
}

/** 页面自报高度：只接受有限数，负数与 NaN 视为畸形，超上限截断。 */
function clampHeight(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Math.round(value), NATIVE_PLUGIN_PAGE_MAX_HEIGHT_PX);
}

/** ACK 只允许六个信封字段，序号必须是正安全整数；窗口与端口入口共用同一判定。 */
function readHostSettingsAckSequence(data: Record<string, unknown>): number | null {
  if (!hasExactKeys(data, HOST_SETTINGS_ACK_KEYS)) return null;
  const sequence = data.sequence;
  if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= 0) {
    return null;
  }
  return sequence;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    out += BASE64URL_ALPHABET[first >> 2];
    out += BASE64URL_ALPHABET[((first & 0x03) << 4) | ((second ?? 0) >> 4)];
    if (second === undefined) break;
    out += BASE64URL_ALPHABET[((second & 0x0f) << 2) | ((third ?? 0) >> 6)];
    if (third === undefined) break;
    out += BASE64URL_ALPHABET[third & 0x3f];
  }
  return out;
}
