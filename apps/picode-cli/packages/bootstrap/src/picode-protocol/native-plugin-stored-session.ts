// OpenSpec 3.3「Session history and search」的只读存储会话作用域解析。
//
// 只回答一个问题：Host 派生帧里的（工作区 key，sessionId）是否被「会话元数据」与
// 「Pi JSONL 的实际路径」同时证明属于当前工作区。两个事实缺一即按「该工作区没有这个会话」
// 结束（fail closed）：不放宽到工作区作用域，不借用其它会话或附件，也不猜一份归一化 key。
//
// 全程只读：`SessionStorePort.getSession` 读元数据，`HostSessionRegistry` 的限定读口按工作区
// 命名空间定位并读出原文——不建会话记录、不恢复 Agent、不启动扩展、runner 或 MCP。正文可见性、
// 分页与游标仍归 `picode-protocol-v4/plugin-session-history.ts`，这里不复制一份 DTO。
import type { SessionId, SessionInfo } from "@picode/contracts";
import type { PiScopedSessionHistoryRead } from "@picode/pi-host";
import { isRemoteWorkspaceIdentity } from "@picode/shared";
import { authoritativeSessionWorkspaceKey } from "../picode-protocol-v4/native-plugin-history-dispatch.js";

/** `sessionId` 的形状与限定读口同一表达式：路径形态或超长 ID 不进入定位器。 */
const STORED_SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/u;

/** 解析失败的稳定原因：只用于 Host 侧判定与测试，不进入客户端回执。 */
export type NativePluginStoredSessionUnverifiedReason =
  | "stored_session_scope_unsupported"
  | "stored_session_metadata_missing"
  | "stored_session_metadata_unverifiable"
  | "stored_session_metadata_conflict"
  | "stored_session_transcript_missing"
  | "stored_session_transcript_mismatch";

/** 已验证的存储会话作用域：两个事实一致后才产生，不含任何正文。 */
export interface NativePluginStoredSessionScope {
  sessionId: string;
  workspaceKey: string;
  /** Pi 转录的实际路径：由工作区限定目录定位与 header `cwd` 共同证明归属。 */
  sessionFile: string;
  /** header 的 cwd；worktree 会话与工作区路径不同，不作为授权依据。 */
  workspacePath: string;
}

export type NativePluginStoredSessionResolution =
  | { status: "verified"; scope: NativePluginStoredSessionScope }
  | { status: "unverified"; reason: NativePluginStoredSessionUnverifiedReason };

/** 两个只读端口；`HostSessionRegistry` 与 `SessionStorePort` 直接满足它们。 */
export interface NativePluginStoredSessionPorts {
  /** 权威会话元数据：没有登记记录的会话无法核对工作区归属。 */
  readSession(sessionId: SessionId): Promise<SessionInfo | null>;
  /** 工作区限定 JSONL 读口：`HostSessionRegistry.readScopedSessionHistory`。 */
  readTranscript(input: {
    sessionId: string;
    identity: string;
  }): Promise<PiScopedSessionHistoryRead>;
}

/** 面板侧的解析口：只接受 Host 派生的工作区 key 与会话 ID，没有第二份覆盖入口。 */
export type NativePluginStoredSessionResolver = (input: {
  sessionId: string;
  workspaceKey: string;
}) => Promise<NativePluginStoredSessionResolution>;

export function createNativePluginStoredSessionResolver(
  ports: NativePluginStoredSessionPorts,
): NativePluginStoredSessionResolver {
  return (input) => resolveNativePluginStoredSessionScope({ ...ports, ...input });
}

/**
 * 解析一次只读存储会话作用域。
 *
 * 顺序：形状与远端判定 → 会话元数据 → 工作区归属 → Pi JSONL 限定读 → 交叉核对。
 * 每一步不一致都以 `unverified` 结束，不读取正文、不产生部分结果；IO 失败原样抛出，
 * 由调用方按自己的稳定错误码收口（读失败不是「没有历史」）。
 */
export async function resolveNativePluginStoredSessionScope(
  input: NativePluginStoredSessionPorts & { sessionId: string; workspaceKey: string },
): Promise<NativePluginStoredSessionResolution> {
  const workspaceKey = input.workspaceKey.trim();
  const sessionId = input.sessionId.trim();
  // 远端工作区（含旧版把远端身份写进路径的记录）没有可交付的本地转录，也不套用本机授权。
  if (
    !workspaceKey ||
    !sessionId ||
    isRemoteWorkspaceIdentity(workspaceKey) ||
    !STORED_SESSION_ID_PATTERN.test(sessionId)
  ) {
    return unverified("stored_session_scope_unsupported");
  }

  const session = await input.readSession(sessionId as SessionId);
  if (!session) return unverified("stored_session_metadata_missing");
  if (session.id.trim() !== sessionId) return unverified("stored_session_metadata_conflict");
  const recorded = authoritativeSessionWorkspaceKey(session);
  // 三个字段都为空：无法证明归属，fail closed，不放行也不猜。
  if (!recorded) return unverified("stored_session_metadata_unverifiable");
  const directory = session.directory?.trim();
  if (
    recorded !== workspaceKey ||
    isRemoteWorkspaceIdentity(recorded) ||
    (directory !== undefined && isRemoteWorkspaceIdentity(directory))
  ) {
    return unverified("stored_session_metadata_conflict");
  }

  // 只走工作区限定目录：目录命中或 header cwd 命中才证明归属，不回落全库查找。
  const transcript = await input.readTranscript({ identity: workspaceKey, sessionId });
  if (transcript.status !== "found") return unverified("stored_session_transcript_missing");
  if (
    transcript.sessionId !== sessionId ||
    transcript.identity !== workspaceKey ||
    !transcript.sessionFile.trim() ||
    isRemoteWorkspaceIdentity(transcript.workspacePath)
  ) {
    return unverified("stored_session_transcript_mismatch");
  }

  return {
    scope: {
      sessionFile: transcript.sessionFile,
      sessionId,
      workspaceKey,
      workspacePath: transcript.workspacePath,
    },
    status: "verified",
  };
}

function unverified(
  reason: NativePluginStoredSessionUnverifiedReason,
): NativePluginStoredSessionResolution {
  return { reason, status: "unverified" };
}