// OpenSpec `add-native-plugin-platform` 3.4 的工具内容投影：参数与结果分权。
//
// 元数据只给出绑定引用与状态，不携带参数或输出；读取参数与读取结果各有独立 seam。
// 参数/结果按上限截断，`metadata` 只放行读取插件自己的私有切片；宿主诊断、
// provider 上下文与其他插件的私有字段不进入 DTO。
import type { MessageWithParts, ToolPart } from "@picode/contracts";
import { shouldHideInvalidToolCallFromProduct } from "../tool-call-product-visibility.js";
import {
  PluginSessionContentError,
  openContentView,
  pluginMetadataOf,
  truncateText,
  type PluginSessionContentOptions,
} from "./plugin-session-content-shared.js";
import { decodeToolReference, encodeToolReference } from "./plugin-session-content-refs.js";

/** 单条消息最多列出的工具调用数。 */
export const PLUGIN_SESSION_CONTENT_MAX_TOOL_CALLS_PER_MESSAGE = 32;
/** 工具参数超过该序列化长度时只给有界前缀。 */
export const PLUGIN_SESSION_CONTENT_MAX_TOOL_INPUT_CHARS = 8_000;
/** 工具结果超过该长度时截断并标记。 */
export const PLUGIN_SESSION_CONTENT_MAX_TOOL_RESULT_CHARS = 16_000;

export type PluginSessionToolCallStatus = "pending" | "running" | "completed" | "error";

export interface PluginSessionToolCallMetadata {
  /** 宿主签发的绑定引用：只编码投影身份，不是路径。 */
  toolCallId: string;
  messageId: string;
  partId: string;
  tool: string;
  status: PluginSessionToolCallStatus;
  /** 该调用是否已有可读结果（completed / error）；参数与结果仍分别授权。 */
  resultAvailable: boolean;
  pluginMetadata?: unknown;
}

export interface PluginSessionMessageToolCalls {
  sessionId: string;
  messageId: string;
  branchGeneration: number;
  toolCalls: PluginSessionToolCallMetadata[];
  totalToolCalls: number;
  toolCallsTruncated: boolean;
}

export interface PluginSessionToolInput {
  sessionId: string;
  toolCallId: string;
  messageId: string;
  partId: string;
  tool: string;
  status: PluginSessionToolCallStatus;
  /** 序列化长度在上限内时为结构化参数；超限时为 null。 */
  input: Record<string, unknown> | null;
  truncated: boolean;
  /** 超限时给出有界前缀，避免插件为了提示而复制整份大参数。 */
  preview: string | null;
}

export interface PluginSessionToolResult {
  sessionId: string;
  toolCallId: string;
  messageId: string;
  partId: string;
  tool: string;
  status: PluginSessionToolCallStatus;
  output: string;
  truncated: boolean;
}

export interface PluginSessionToolReadInput extends PluginSessionContentOptions {
  sessionId: string;
  toolCallId: string;
}

/**
 * Host 侧的工具归属证明：与工具元数据 DTO 用同一份可见投影（同一份活跃分支、同一份
 * `shouldHideInvalidToolCallFromProduct` 过滤），但只回答身份，不携带参数或结果。
 * 工具附页的打开靠它证明冻结的 `(messageId, toolCallId)` 仍是这条消息里的可见工具调用。
 */
export interface PluginSessionToolCallProof {
  messageId: string;
  toolCallId: string;
  partId: string;
  tool: string;
  status: PluginSessionToolCallStatus;
  resultAvailable: boolean;
}

/**
 * 在当前活跃分支投影里证明一次工具调用：消息必须存在，工具调用必须属于该消息。
 * 两者任何一个不成立都返回 `undefined`；不读参数/结果，也不把载荷带出本模块。
 */
export function findPluginSessionToolCallProof(input: {
  messages: readonly MessageWithParts[];
  messageId: string;
  toolCallId: string;
}): PluginSessionToolCallProof | undefined {
  const message = input.messages.find(
    (candidate) => String(candidate.info.id) === input.messageId,
  );
  if (!message) return undefined;
  const part = collectToolParts(message).find(
    (candidate) => String(candidate.callID) === input.toolCallId,
  );
  if (!part) return undefined;
  return {
    messageId: input.messageId,
    toolCallId: input.toolCallId,
    partId: String(part.id),
    tool: part.tool,
    status: part.state.status,
    resultAvailable: part.state.status === "completed" || part.state.status === "error",
  };
}

export async function listPluginSessionMessageToolCalls(
  input: PluginSessionContentOptions & { sessionId: string; messageId: string },
): Promise<PluginSessionMessageToolCalls> {
  const view = await openContentView(input, input.sessionId, {
    kind: "tool-metadata",
    messageId: input.messageId,
  });
  const message = view.messages.find((candidate) => String(candidate.info.id) === input.messageId);
  if (!message) {
    throw new PluginSessionContentError(
      "content_message_not_found",
      `Message is not part of the visible active branch: ${input.messageId}`,
    );
  }
  const parts = collectToolParts(message);
  const page = parts.slice(0, PLUGIN_SESSION_CONTENT_MAX_TOOL_CALLS_PER_MESSAGE);

  return {
    sessionId: view.sessionId,
    messageId: String(message.info.id),
    branchGeneration: view.branchGeneration,
    toolCalls: page.map((part) =>
      toolCallMetadataOf(view.sessionId, String(message.info.id), part, input.pluginId),
    ),
    totalToolCalls: parts.length,
    toolCallsTruncated: parts.length > page.length,
  };
}

export async function readPluginSessionToolInput(
  input: PluginSessionToolReadInput,
): Promise<PluginSessionToolInput> {
  const view = await openContentView(input, input.sessionId, {
    kind: "tool-input",
    toolCallId: input.toolCallId,
  });
  const part = resolveToolPart(view.sessionId, view.messages, input.toolCallId);
  const serialized = stringifyToolInput(part.state.input);
  const truncated = serialized.length > PLUGIN_SESSION_CONTENT_MAX_TOOL_INPUT_CHARS;

  return {
    sessionId: view.sessionId,
    toolCallId: input.toolCallId,
    messageId: String(part.messageID),
    partId: String(part.id),
    tool: part.tool,
    status: part.state.status,
    input: truncated ? null : part.state.input,
    truncated,
    preview: truncated
      ? truncateText(serialized, PLUGIN_SESSION_CONTENT_MAX_TOOL_INPUT_CHARS).text
      : null,
  };
}

export async function readPluginSessionToolResult(
  input: PluginSessionToolReadInput,
): Promise<PluginSessionToolResult> {
  const view = await openContentView(input, input.sessionId, {
    kind: "tool-result",
    toolCallId: input.toolCallId,
  });
  const part = resolveToolPart(view.sessionId, view.messages, input.toolCallId);
  const output = toolResultText(part);
  if (output === null) {
    throw new PluginSessionContentError(
      "content_tool_result_unavailable",
      `Tool call has no readable result yet: ${input.toolCallId}`,
    );
  }
  const truncated = truncateText(output, PLUGIN_SESSION_CONTENT_MAX_TOOL_RESULT_CHARS);

  return {
    sessionId: view.sessionId,
    toolCallId: input.toolCallId,
    messageId: String(part.messageID),
    partId: String(part.id),
    tool: part.tool,
    status: part.state.status,
    output: truncated.text,
    truncated: truncated.truncated,
  };
}

function collectToolParts(message: MessageWithParts): ToolPart[] {
  return message.parts.filter(
    (part): part is ToolPart =>
      part.type === "tool" && !shouldHideInvalidToolCallFromProduct(part.tool, part.metadata),
  );
}

function toolCallMetadataOf(
  sessionId: string,
  messageId: string,
  part: ToolPart,
  pluginId: string | undefined,
): PluginSessionToolCallMetadata {
  const pluginMetadata = pluginMetadataOf(part.metadata, pluginId);
  return {
    toolCallId: encodeToolReference({ sessionId, messageId, partId: String(part.id) }),
    messageId,
    partId: String(part.id),
    tool: part.tool,
    status: part.state.status,
    resultAvailable: part.state.status === "completed" || part.state.status === "error",
    ...(pluginMetadata === undefined ? {} : { pluginMetadata }),
  };
}

function resolveToolPart(
  sessionId: string,
  messages: MessageWithParts[],
  toolCallId: string,
): ToolPart {
  const reference = decodeToolReference(toolCallId);
  if (!reference) {
    throw new PluginSessionContentError(
      "content_reference_invalid",
      "toolCallId is not a readable tool reference",
    );
  }
  if (reference.sessionId !== sessionId) {
    throw new PluginSessionContentError(
      "content_reference_not_bound",
      "toolCallId was not issued for this session",
    );
  }
  const message = messages.find((candidate) => String(candidate.info.id) === reference.messageId);
  if (!message) {
    throw new PluginSessionContentError(
      "content_reference_not_bound",
      "Message is not part of the visible active branch",
    );
  }
  const part = collectToolParts(message).find(
    (candidate) =>
      encodeToolReference({
        sessionId,
        messageId: reference.messageId,
        partId: String(candidate.id),
      }) === toolCallId,
  );
  if (!part) {
    throw new PluginSessionContentError(
      "content_reference_not_bound",
      "toolCallId does not match any tool call in the visible projection",
    );
  }
  return part;
}

function toolResultText(part: ToolPart): string | null {
  if (part.state.status === "completed") return part.state.output;
  if (part.state.status === "error") return part.state.error;
  return null;
}

function stringifyToolInput(input: Record<string, unknown>): string {
  try {
    return JSON.stringify(input) ?? "";
  } catch {
    return "";
  }
}
