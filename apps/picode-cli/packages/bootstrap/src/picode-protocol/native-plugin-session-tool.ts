// OpenSpec `add-native-plugin-platform` 2.1 的「工具附页」（`session.tool.detail`）归属证明。
//
// 只回答一个问题：Host 派生帧里的（工作区 key，sessionId，messageId，toolCallId）是否真的
// 指向同一会话当前活跃分支里的一次可见工具调用。实现刻意由两段既有证明拼成，不新开读口：
// - 消息段直接复用 `native-plugin-session-message.ts` 的归属证明（会话元数据 + 工作区 +
//   活跃分支消息 id），与 3.3 历史、3.4 内容读同一表达式；
// - 工具段复用 3.4 工具元数据的可见投影（`findPluginSessionToolCallProof`），只按
//   `part.callID` 证明调用属于该消息，不读参数或结果，也不复制 DTO。
//
// 两段缺一即按「这次工具调用不属于这个会话」结束（fail closed）。读失败原样上抛，由调用方
// 按自己的稳定错误码收口——读不到不等于没有这次调用，也不回落到别的消息或工作区。
//
// 全程只读：不建会话记录、不恢复 Agent、不启动扩展、runner 或 MCP。
import type { SessionId } from "@picode/contracts";
import { createSessionContentSource } from "../picode-protocol-v4/plugin-session-content-source.js";
import {
  findPluginSessionToolCallProof,
  type PluginSessionToolCallProof,
} from "../picode-protocol-v4/plugin-session-content.js";
import {
  resolveNativePluginSessionMessageScope,
  type NativePluginSessionMessagePorts,
} from "./native-plugin-session-message.js";

/**
 * 不透明工具调用 id 的形状上限：模型签发的调用 id（例如 `toolu_…`、`call_…`）。
 * 这里只挡住空白、控制字符与超长值；身份仍由当前投影重新证明，形状不承担安全边界。
 */
const SESSION_TOOL_CALL_ID_PATTERN = /^[^\s\u0000-\u001f]{1,256}$/u;

/** 解析失败的稳定原因：只用于 Host 侧判定与测试，不进入客户端回执。 */
export type NativePluginSessionToolUnverifiedReason =
  | "session_tool_scope_unsupported"
  | "session_tool_message_unverified"
  | "session_tool_not_found";

export type NativePluginSessionToolResolution =
  | { status: "verified"; messageId: string; toolCallId: string }
  | { status: "unverified"; reason: NativePluginSessionToolUnverifiedReason };

/** 证明归属所需的两个只读端口，与消息操作栏共用；`SessionStorePort` 直接满足它们。 */
export type NativePluginSessionToolPorts = NativePluginSessionMessagePorts;

/** 面板侧的证明口：只接受 Host 派生的工作区 key、会话 ID 与冻结的消息/工具调用 ID。 */
export type NativePluginSessionToolResolver = (input: {
  sessionId: string;
  workspaceKey: string;
  messageId: string;
  toolCallId: string;
}) => Promise<NativePluginSessionToolResolution>;

export function createNativePluginSessionToolResolver(
  ports: NativePluginSessionToolPorts,
): NativePluginSessionToolResolver {
  return (input) => resolveNativePluginSessionToolScope({ ...ports, ...input });
}

/**
 * 解析一次工具调用归属。
 *
 * 顺序：选择器形状 → 消息归属（复用消息操作栏证明）→ 工具元数据投影里的调用。
 * 每一步不一致都以 `unverified` 结束，不读取工具参数或结果；IO 失败原样抛出。
 */
export async function resolveNativePluginSessionToolScope(
  input: NativePluginSessionToolPorts & {
    sessionId: string;
    workspaceKey: string;
    messageId: string;
    toolCallId: string;
  },
): Promise<NativePluginSessionToolResolution> {
  const messageId = input.messageId.trim();
  const toolCallId = input.toolCallId.trim();
  // 形状不对的选择器不进入读取；消息段的远端/工作区判定仍由既有证明完成。
  if (!messageId || !SESSION_TOOL_CALL_ID_PATTERN.test(toolCallId)) {
    return unverified("session_tool_scope_unsupported");
  }

  const message = await resolveNativePluginSessionMessageScope({
    ...input,
    messageId,
  });
  if (message.status !== "verified" || message.messageId !== messageId) {
    return unverified("session_tool_message_unverified");
  }

  // 与 3.4 工具元数据同一份内容源与活跃分支：消息存在不代表调用一定属于它。
  const source = createSessionContentSource({
    store: input.store,
    ...(input.readPiTranscript ? { readPiTranscript: input.readPiTranscript } : {}),
  });
  const messages = await source.messages({ sessionID: input.sessionId as SessionId });
  const proof: PluginSessionToolCallProof | undefined = findPluginSessionToolCallProof({
    messageId,
    messages,
    toolCallId,
  });
  if (!proof) return unverified("session_tool_not_found");
  return { messageId, status: "verified", toolCallId };
}

function unverified(
  reason: NativePluginSessionToolUnverifiedReason,
): NativePluginSessionToolResolution {
  return { reason, status: "unverified" };
}
