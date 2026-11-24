// OpenSpec `add-native-plugin-platform` 2.1 的「会话消息操作栏」归属证明。
//
// 只回答一个问题：Host 派生帧里的（工作区 key，sessionId，messageId）是否真的属于同一会话的
// 当前活跃对话。消息身份沿用 3.3 历史与 3.4 内容读的同一表达式（Pi JSONL entry id，也就是
// 历史发布给插件的 `entityId`），因此这里不引入第二套映射，也不复制 DTO。
//
// 两条事实缺一即按「这条消息不属于这个会话」结束（fail closed）：会话元数据的工作区归属，
// 与权威对话源里实际存在的消息 id。读失败原样上抛，由调用方按自己的稳定错误码收口——读不到
// 不等于没有这条消息，也不回落到别的会话或工作区。
//
// 全程只读：`SessionStorePort.getSession` 读元数据，内容源按既有优先级选持久消息或工作区限定
// Pi JSONL；不建会话记录、不恢复 Agent、不启动扩展、runner 或 MCP。
import type { SessionId } from "@picode/contracts";
import { isRemoteWorkspaceIdentity } from "@picode/shared";
import { authoritativeSessionWorkspaceKey } from "../picode-protocol-v4/native-plugin-history-dispatch.js";
import {
  createSessionContentSource,
  type PiTranscriptReader,
} from "../picode-protocol-v4/plugin-session-content-source.js";
import type { PersistedSessionHistorySource } from "../picode-protocol-v4/plugin-session-history.js";

/** 不透明消息 id 的形状上限：路径形态、空白与超长值不进入内容读取。 */
const SESSION_MESSAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u;

/** 会话 id 与限定定位器同一表达式（见 `native-plugin-stored-session.ts`）。 */
const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/u;

/** 解析失败的稳定原因：只用于 Host 侧判定与测试，不进入客户端回执。 */
export type NativePluginSessionMessageUnverifiedReason =
  | "session_message_scope_unsupported"
  | "session_message_metadata_missing"
  | "session_message_workspace_mismatch"
  | "session_message_workspace_unverifiable"
  | "session_message_not_found";

export type NativePluginSessionMessageResolution =
  | { status: "verified"; messageId: string }
  | { status: "unverified"; reason: NativePluginSessionMessageUnverifiedReason };

/** 证明归属所需的两个只读端口；`SessionStorePort` 与 Pi 限定读口直接满足它们。 */
export interface NativePluginSessionMessagePorts {
  /** 权威会话元数据与持久消息源：没有登记记录的会话无法核对工作区归属。 */
  store: PersistedSessionHistorySource;
  /** 工作区限定 Pi 转录读口；缺省时只有持久消息可用（Pi 原生会话随之不可证明）。 */
  readPiTranscript?: PiTranscriptReader;
}

/** 面板侧的证明口：只接受 Host 派生的工作区 key、会话 ID 与冻结的消息 ID。 */
export type NativePluginSessionMessageResolver = (input: {
  sessionId: string;
  workspaceKey: string;
  messageId: string;
}) => Promise<NativePluginSessionMessageResolution>;

export function createNativePluginSessionMessageResolver(
  ports: NativePluginSessionMessagePorts,
): NativePluginSessionMessageResolver {
  return (input) => resolveNativePluginSessionMessageScope({ ...ports, ...input });
}

/**
 * 解析一次消息归属。
 *
 * 顺序：形状与远端判定 → 会话元数据 → 工作区归属 → 权威对话源里的消息 id。
 * 每一步不一致都以 `unverified` 结束，不读取正文；IO 失败原样抛出。
 */
export async function resolveNativePluginSessionMessageScope(
  input: NativePluginSessionMessagePorts & {
    sessionId: string;
    workspaceKey: string;
    messageId: string;
  },
): Promise<NativePluginSessionMessageResolution> {
  const workspaceKey = input.workspaceKey.trim();
  const sessionId = input.sessionId.trim();
  const messageId = input.messageId.trim();
  // 远端工作区没有可交付的本地转录，也不套用本机授权；形状不对的选择器不进入读取。
  if (
    !workspaceKey ||
    !sessionId ||
    !messageId ||
    isRemoteWorkspaceIdentity(workspaceKey) ||
    !SESSION_ID_PATTERN.test(sessionId) ||
    !SESSION_MESSAGE_ID_PATTERN.test(messageId)
  ) {
    return unverified("session_message_scope_unsupported");
  }

  const session = await input.store.getSession(sessionId as SessionId);
  if (!session) return unverified("session_message_metadata_missing");
  if (session.id.trim() !== sessionId) return unverified("session_message_metadata_missing");
  const recorded = authoritativeSessionWorkspaceKey(session);
  // 三个字段都为空：无法证明归属，fail closed，不放行也不猜。
  if (!recorded) return unverified("session_message_workspace_unverifiable");
  if (
    recorded !== workspaceKey ||
    isRemoteWorkspaceIdentity(recorded) ||
    isRemoteWorkspaceIdentity(session.directory?.trim() ?? "")
  ) {
    return unverified("session_message_workspace_mismatch");
  }

  // 与 3.4 内容读同一份内容源与同一份活跃分支：消息 id 来自持久消息或工作区限定 Pi 转录。
  const source = createSessionContentSource({
    store: input.store,
    ...(input.readPiTranscript ? { readPiTranscript: input.readPiTranscript } : {}),
  });
  const messages = await source.messages({ sessionID: sessionId as SessionId });
  return messages.some(({ info }) => String(info.id) === messageId)
    ? { messageId, status: "verified" }
    : unverified("session_message_not_found");
}

function unverified(
  reason: NativePluginSessionMessageUnverifiedReason,
): NativePluginSessionMessageResolution {
  return { reason, status: "unverified" };
}
