// OpenSpec `add-native-plugin-platform` 3.4 的会话内容源。
//
// 只回答一个问题：某个会话的 `MessageWithParts` 投影从哪里来。
// - 会话归属、工作区 key 与 rewind 事实仍由 `SessionStorePort.getSession` 提供（权威元数据）。
// - 正文源与 3.3 历史同一优先级：有 rewind 事实或已有导入转录（`metadata.migrationSource`）
//   的会话以持久消息为准；其余（Pi 原生会话）以工作区限定的 Pi JSONL 为准——Pi 原生会话在
//   SQLite 里只有会话元数据，真实 transcript 归 Pi JSONL 所有。
// - 消息身份就是 Pi JSONL 的 entry id，也就是 3.3 历史发布给插件的 `entityId`：`session.read`
//   给出的消息 id 能直接用于附件与工具读取，不需要第二套映射。
// - 只投影内容部件（附件 `FilePart`、工具 `ToolPart`），不复制可见正文；正文只由 3.3 历史交付。
//   因此这里既不需要正文脱敏，也不会把 `<zcode-file>` 块、图片提示或工具 `details` 带进 3.4。
// - 不新增字节路径：附件仍交给既有内容资产端口（`readSessionAttachment`）按 `ref` 读取，
//   `ref` 只出现在内部 `FilePart.url`，不进任何 DTO。
import type {
  AssistantMessageInfo,
  FilePart,
  MessageId,
  MessageWithParts,
  PartId,
  SessionId,
  SessionInfo,
  ToolPart,
} from "@picode/contracts";
import {
  readPiJsonl,
  toolResultText,
  type PiHostEvent,
  type PiScopedSessionHistoryRead,
} from "@picode/pi-host";
import { isRemoteWorkspaceIdentity } from "@picode/shared";
import { authoritativeSessionWorkspaceKey } from "./native-plugin-history-dispatch.js";
import type { PersistedSessionHistorySource } from "./plugin-session-history.js";

/** 已通过归属校验的 Pi 转录读口：`HostSessionRegistry.readScopedSessionHistory`。 */
export type PiTranscriptReader = (input: {
  sessionId: string;
  identity: string;
}) => Promise<PiScopedSessionHistoryRead>;

export interface SessionContentSourceOptions {
  /** 权威会话元数据与持久消息读口；`SessionStorePort` 直接满足它。 */
  store: PersistedSessionHistorySource;
  /** 工作区限定 Pi 转录读口；缺省时只有持久消息可用。 */
  readPiTranscript?: PiTranscriptReader;
}

/**
 * 装配生产内容源。
 *
 * `messages` 与 3.3 历史同一优先级：持久消息是导入转录与 rewind 收口的权威正文，只有在
 * 这两条都不成立时才读 Pi 转录。这样两条读取路径永远看同一份正文，身份不会跨源错位。
 */
export function createSessionContentSource(
  options: SessionContentSourceOptions,
): PersistedSessionHistorySource {
  const store = options.store;
  // 一次派发内的会话元数据复用：seam 总是先 `getSession` 再 `messages`，因此不重复读库。
  const sessions = new Map<string, SessionInfo | null>();

  const readSession = async (sessionID: SessionId): Promise<SessionInfo | null> => {
    const session = await store.getSession(sessionID);
    sessions.set(String(sessionID), session);
    return session;
  };

  return {
    getSession: readSession,
    async messages(input) {
      const sessionId = String(input.sessionID);
      const cached = sessions.get(sessionId);
      const session = cached !== undefined ? cached : await store.getSession(input.sessionID);
      const durable = await store.messages(input);
      if (!session) return durable;
      // rewind 与导入转录只认持久消息：与 3.3 历史同一判据，避免同一会话两条路径不同源。
      if (session.revert) return durable;
      if (durable.some(({ info }) => info.metadata?.migrationSource !== undefined)) return durable;
      const identity = authoritativeSessionWorkspaceKey(session);
      // 远端身份没有可交付的本地转录；读口缺失时保持持久消息（通常为空）。
      if (!identity || isRemoteWorkspaceIdentity(identity) || !options.readPiTranscript) {
        return durable;
      }
      const transcript = await options.readPiTranscript({ identity, sessionId });
      // 读失败必须上抛：读不到不等于没有内容。
      if (transcript.status !== "found") return durable;
      return projectPiTranscriptMessages({ content: transcript.content, sessionId });
    },
  };
}

export interface PiTranscriptMessagesInput {
  /** 目标会话 id；只用于合成投影的会话归属，不由载荷或插件提供。 */
  sessionId: string;
  /** 工作区限定读口返回的整份 Pi JSONL 原文。 */
  content: string;
}

/**
 * Pi JSONL → 内容投影。
 *
 * 顺序与身份都取自既有重放（`readPiJsonl`）：它已经选出活跃分支（树条目从叶回溯到根）、
 * 把 `bashExecution` 记录成 bash 工具调用，并保留每条消息的 entry id 与用户附件的
 * `picodeInput.attachments`。本函数只做形状转换，不重新解释转录。
 *
 * 部件 id 派生规则（稳定引用的一部分）：
 * - 附件：`<entryId>:attachment:<index>`，index 是该消息附件投影内的序号；
 * - 工具：`tool:<pi tool call id>`（`bashExecution` 用其 entry id）。
 */
export function projectPiTranscriptMessages(
  input: PiTranscriptMessagesInput,
): MessageWithParts[] {
  const { events } = readPiJsonl(input.content, { settle: false });
  const sessionID = input.sessionId as SessionId;
  const messages: MessageWithParts[] = [];
  const toolParts = new Map<string, ToolPart>();
  // 只有 `message_start` → `message_end` 之间的助手条目接收工具调用；条目外的工具事件
  // （`bashExecution` 自己的记录）落成一条以该 entry id 为身份的消息，不挂到上一轮。
  let openAssistant: MessageWithParts | undefined;
  let previousEntryId = "";
  let clock = 0;

  const append = (message: MessageWithParts): MessageWithParts => {
    messages.push(message);
    previousEntryId = String(message.info.id);
    return message;
  };

  for (const event of events) {
    if (event.type === "message_start") {
      const entryId = event.message.id?.trim();
      if (event.message.role === "user") {
        openAssistant = undefined;
        // 没有 entry id 的消息没有可发布身份：不合成占位 id，也不让插件引用到它。
        if (!entryId) continue;
        append({
          info: {
            agent: "pi",
            id: entryId as MessageId,
            role: "user",
            sessionID,
            time: { created: ++clock },
          },
          parts: attachmentParts(sessionID, entryId, event.message.picodeInput?.attachments),
        });
        continue;
      }
      if (event.message.role === "assistant") {
        openAssistant = entryId
          ? append({
              info: assistantInfo(sessionID, entryId, previousEntryId, ++clock),
              parts: [],
            })
          : undefined;
      }
      continue;
    }
    if (event.type === "message_end") {
      if (event.message.role === "assistant") openAssistant = undefined;
      continue;
    }
    if (event.type === "tool_execution_start") {
      const owner =
        openAssistant ??
        append({
          info: assistantInfo(sessionID, event.toolCallId, previousEntryId, ++clock),
          parts: [],
        });
      const part = toolPart(sessionID, owner, event, ++clock);
      owner.parts.push(part);
      toolParts.set(event.toolCallId, part);
      continue;
    }
    if (event.type === "tool_execution_end") {
      const part = toolParts.get(event.toolCallId);
      if (!part) continue;
      const startedAt = part.state.status === "running" ? part.state.time.start : clock;
      part.state = toolStateOf(startedAt, part.state.input, event, ++clock);
    }
  }

  return messages;
}

function assistantInfo(
  sessionID: SessionId,
  entryId: string,
  parentEntryId: string,
  created: number,
): AssistantMessageInfo {
  return {
    agent: "pi",
    // 会话内容读取不展示消息元数据；路径与模型成本留空，避免任何宿主事实进入投影。
    cost: 0,
    id: entryId as MessageId,
    mode: "",
    parentID: (parentEntryId || entryId) as MessageId,
    path: { cwd: "", root: "" },
    role: "assistant",
    sessionID,
    time: { completed: created, created },
    tokens: { cache: { read: 0, write: 0 }, input: 0, output: 0, reasoning: 0 },
  };
}

function attachmentParts(
  sessionID: SessionId,
  entryId: string,
  attachments:
    | readonly { ref: string; fileName: string; mime: string; bytes: number }[]
    | undefined,
): FilePart[] {
  const parts: FilePart[] = [];
  for (const [index, attachment] of (attachments ?? []).entries()) {
    // 空 ref 无法证明来源也无字节可读：不发布成附件。
    if (!attachment.ref.trim()) continue;
    parts.push({
      filename: attachment.fileName,
      id: `${entryId}:attachment:${index}` as PartId,
      messageID: entryId as MessageId,
      metadata:
        Number.isFinite(attachment.bytes) && attachment.bytes >= 0
          ? { sizeBytes: attachment.bytes }
          : {},
      mime: attachment.mime,
      sessionID,
      type: "file",
      // 资产引用只交给内容资产端口；不出现在任何 DTO。
      url: attachment.ref,
    });
  }
  return parts;
}

function toolPart(
  sessionID: SessionId,
  owner: MessageWithParts,
  event: Extract<PiHostEvent, { type: "tool_execution_start" }>,
  startedAt: number,
): ToolPart {
  return {
    callID: event.toolCallId,
    id: `tool:${event.toolCallId}` as PartId,
    messageID: owner.info.id,
    sessionID,
    state: {
      input: recordOf(event.args),
      status: "running",
      time: { start: startedAt },
    },
    tool: event.toolName,
    type: "tool",
  };
}

function toolStateOf(
  startedAt: number,
  input: Record<string, unknown>,
  event: Extract<PiHostEvent, { type: "tool_execution_end" }>,
  endedAt: number,
): ToolPart["state"] {
  const output = toolResultText(event.result);
  if (event.isError === true) {
    return {
      error: output,
      input,
      status: "error",
      time: { end: endedAt, start: startedAt },
    };
  }
  return {
    input,
    metadata: {},
    output,
    status: "completed",
    time: { end: endedAt, start: startedAt },
    // 工具结果里的内联图片没有可读资产引用，Pi 会话不发布这类附件。
    title: "",
  };
}

/** Pi 的工具参数是 JSON 对象；非对象按空参数处理，不伪造结构。 */
function recordOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}