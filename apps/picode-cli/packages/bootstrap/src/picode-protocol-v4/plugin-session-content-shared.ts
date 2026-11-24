// OpenSpec `add-native-plugin-platform` 3.4 的共享内容视图。
//
// 只经权威持久读口取数（`SessionStorePort.getSession` + `messages`），
// 因此活会话与「会话未加载」的冷历史共用同一投影；不 resume Agent、
// 不建 runtime record、不读取物理路径、不启动插件进程。
// 可见范围与 3.3 历史一致：只投影 `realUserInput` / `visibleAssistant`，
// 活跃分支复用 `selectActiveConversationBranch`。
//
// 授权不在这里推导：能力/作用域判定属于 Host 的 native-plugin authority 绑定，
// 由调用方注入独立的 `authorize` seam。本模块在读取前、投影后各复核一次；
// 异步字节读取的交付前复核由附件读取方完成后执行。
import {
  selectActiveConversationBranch,
  type MessageWithParts,
  type SessionId,
} from "@picode/contracts";
import { getConversationMessageProjectionPolicy } from "@picode/shared";
import type { PersistedSessionHistorySource } from "./plugin-session-history.js";

/**
 * 插件私有字段的承载约定：`metadata.pluginPrivate[pluginId]`。
 * 投影只放行读取插件自己的切片，其余键（宿主诊断、其他插件）全部丢弃。
 */
export const PLUGIN_PRIVATE_METADATA_KEY = "pluginPrivate";

/** 每类内容各自的授权 seam：宿主据此分别判定能力、作用域与撤权。 */
export type PluginSessionContentTarget =
  | { kind: "attachment-metadata"; messageId: string }
  | { kind: "attachment-preview"; attachmentId: string }
  | { kind: "attachment-bytes"; attachmentId: string }
  | { kind: "tool-metadata"; messageId: string }
  | { kind: "tool-input"; toolCallId: string }
  | { kind: "tool-result"; toolCallId: string };

export interface PluginSessionContentAuthorizationRequest {
  sessionId: string;
  /** 会话自身持久化的 rewind 代次；分支切换后旧引用不再匹配投影。 */
  branchGeneration: number;
  target: PluginSessionContentTarget;
}

export type PluginSessionContentAuthorize = (
  request: PluginSessionContentAuthorizationRequest,
) => boolean;

export type PluginSessionContentErrorCode =
  | "content_session_not_found"
  | "content_scope_denied"
  | "content_message_not_found"
  | "content_reference_invalid"
  | "content_reference_not_bound"
  | "content_preview_unsupported"
  | "content_too_large"
  | "content_range_invalid"
  | "content_tool_result_unavailable"
  | "content_asset_unreadable";

export class PluginSessionContentError extends Error {
  constructor(
    readonly code: PluginSessionContentErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PluginSessionContentError";
  }
}

export interface PluginSessionContentOptions {
  source: PersistedSessionHistorySource;
  /**
   * 授权门禁：由 Host 用既有 native-plugin authority 绑定实现。
   * 本模块在读取前、投影后、异步读取完成后各复核一次。
   */
  authorize: PluginSessionContentAuthorize;
  /** 读取插件自己的 id；只用于放行该插件自己的私有字段切片。 */
  pluginId?: string;
}

export interface ContentView {
  sessionId: string;
  branchGeneration: number;
  /** 活跃分支上可见（realUserInput / visibleAssistant）的消息，按投影顺序。 */
  messages: MessageWithParts[];
  request: PluginSessionContentAuthorizationRequest;
}

export async function openContentView(
  options: PluginSessionContentOptions,
  sessionId: string,
  target: PluginSessionContentTarget,
): Promise<ContentView> {
  const session = await options.source.getSession(sessionId as SessionId);
  if (!session) {
    throw new PluginSessionContentError(
      "content_session_not_found",
      `Session is not persisted: ${sessionId}`,
    );
  }

  // 分支代次来自会话自身持久化事实，不需要先读正文。
  const branchGeneration = session.revert?.branchGeneration ?? 0;
  const request: PluginSessionContentAuthorizationRequest = {
    sessionId,
    branchGeneration,
    target,
  };
  // 读取前复核：撤权/换代时连正文都不读。
  assertAuthorized(options.authorize, request);

  const raw = await options.source.messages({ sessionID: session.id });
  const active = selectActiveConversationBranch(raw, {
    branchCutAfterMessageId: session.revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: session.revert?.createdMessageID,
    rewindKeptMessageIds: session.revert?.keptMessageIDs,
    rewindTargetMessageId: session.revert?.targetMessageID,
  });
  const messages = active.filter(isVisibleContentMessage);

  // 投影后、交付前复核：读取正文期间发生的撤权同样生效。
  assertAuthorized(options.authorize, request);

  return { sessionId, branchGeneration, messages, request };
}

export function assertAuthorized(
  authorize: PluginSessionContentAuthorize,
  request: PluginSessionContentAuthorizationRequest,
): void {
  if (!authorize(request)) {
    throw new PluginSessionContentError(
      "content_scope_denied",
      `Session content is outside the authorized scope: ${request.sessionId}`,
    );
  }
}

function isVisibleContentMessage(message: MessageWithParts): boolean {
  const policy = getConversationMessageProjectionPolicy(message);
  return policy === "realUserInput" || policy === "visibleAssistant";
}

export function requireVisibleMessage(
  view: ContentView,
  messageId: string,
  errorCode: "content_message_not_found" | "content_reference_not_bound",
): MessageWithParts {
  const message = view.messages.find((candidate) => String(candidate.info.id) === messageId);
  if (!message) {
    throw new PluginSessionContentError(
      errorCode,
      `Message is not part of the visible active branch: ${messageId}`,
    );
  }
  return message;
}

/**
 * 只放行 `metadata.pluginPrivate[pluginId]`。宿主诊断、provider 上下文与
 * 其他插件的私有切片都不进入 DTO；没有插件身份时一律不放行。
 */
export function pluginMetadataOf(metadata: unknown, pluginId: string | undefined): unknown {
  if (!pluginId || !metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return undefined;
  }
  const slices = (metadata as Record<string, unknown>)[PLUGIN_PRIVATE_METADATA_KEY];
  if (!slices || typeof slices !== "object" || Array.isArray(slices)) return undefined;
  return (slices as Record<string, unknown>)[pluginId];
}

export function truncateText(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  let end = limit;
  // 不把代理对切成半个字符。
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  return { text: text.slice(0, end), truncated: true };
}
