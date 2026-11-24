/** 脚本化 Host 帧、哨兵与预期回执；只服务 verify.mjs，不进入 ZIP。 */

import { ACTIONS } from "./report.mjs";

/** 夹具内容哨兵：任何回执或结果帧里出现它们，就说明记录的字段越界。 */
export const SENTINEL = {
  attachmentId: "sentinel-attachment-id",
  bytesBase64: "U0VOVElORUwtQllURVM=",
  cursor: "SENTINEL-CURSOR",
  fileName: "SENTINEL-ATTACHMENT-NAME",
  messageText: "SENTINEL-MESSAGE-TEXT",
  partId: "SENTINEL-PART-ID",
  privateField: "SENTINEL-PRIVATE-FIELD",
  sessionId: "sentinel-session-id",
  toolCallId: "sentinel-tool-call-id",
  toolInput: "SENTINEL-TOOL-INPUT",
  toolResult: "SENTINEL-TOOL-RESULT",
  userMessageId: "sentinel-user-message",
  assistantMessageId: "sentinel-assistant-message",
};
export const FORBIDDEN_VALUES = Object.values(SENTINEL);

export const RECEIPT_KINDS = new Set([
  "attachment-metadata",
  "attachment-preview",
  "attachment-bytes",
  "tool-metadata",
  "tool-input",
  "tool-result",
]);
/** 主机回执状态 + runner 自己补的两个中止判断，都是固定标签，不是动态取值。 */
export const RECEIPT_STATUSES = new Set(["ok", "denied", "unavailable", "empty", "skipped"]);
export const RECEIPT_FIELDS = new Set([
  "kind",
  "status",
  "ok",
  "count",
  "total",
  "truncated",
  "overLimit",
  "length",
]);
export const RECEIPT_FIELD_NAMES = [...RECEIPT_FIELDS];
export const ACTION_IDS = new Set(ACTIONS.map((action) => action.id));
export const MAX_RECEIPT_NUMBER = 100_000_000;

/** 一次动作只读一页：页大小有界，且不携带游标。 */
export const HISTORY_REQUEST = ["session.read", { kind: "page", limit: 5 }];

export function attachmentChunkRequest(capability) {
  const kind =
    capability === "session.attachments.preview" ? "attachment-preview" : "attachment-bytes";
  return [capability, { attachmentId: SENTINEL.attachmentId, kind, limit: 4096, offset: 0 }];
}

export function historyPage() {
  return {
    sessionId: SENTINEL.sessionId,
    branch: { generation: 0 },
    availability: "available",
    entries: [
      {
        messageId: SENTINEL.userMessageId,
        role: "user",
        text: SENTINEL.messageText,
        truncated: false,
        createdAt: 1,
      },
      {
        messageId: SENTINEL.assistantMessageId,
        role: "assistant",
        text: SENTINEL.messageText,
        truncated: false,
        createdAt: 2,
      },
    ],
    totalEntries: 2,
    hasMore: true,
    nextCursor: SENTINEL.cursor,
  };
}

export function attachmentMetadataOutput({
  exceedsReadLimit = false,
  previewAvailable = true,
} = {}) {
  return {
    sessionId: SENTINEL.sessionId,
    messageId: SENTINEL.userMessageId,
    branchGeneration: 0,
    attachments: [
      {
        attachmentId: SENTINEL.attachmentId,
        messageId: SENTINEL.userMessageId,
        owner: { kind: "message", partId: SENTINEL.partId },
        kind: "image",
        fileName: SENTINEL.fileName,
        mime: "image/png",
        sizeBytes: exceedsReadLimit ? 40 * 1024 * 1024 : 8192,
        sha256: SENTINEL.privateField,
        previewAvailable,
        exceedsReadLimit,
        pluginMetadata: { secret: SENTINEL.privateField },
      },
    ],
    totalAttachments: 1,
    attachmentsTruncated: false,
  };
}

export function chunkOutput(kind) {
  return {
    kind,
    chunk: {
      sessionId: SENTINEL.sessionId,
      attachmentId: SENTINEL.attachmentId,
      mediaType: "image/png",
      totalBytes: 8192,
      nextOffset: 4096,
      byteLength: 4096,
      bytesBase64: SENTINEL.bytesBase64,
      encoding: "base64",
    },
  };
}

export function toolMetadataOutput() {
  return {
    sessionId: SENTINEL.sessionId,
    messageId: SENTINEL.assistantMessageId,
    branchGeneration: 0,
    toolCalls: [
      {
        toolCallId: SENTINEL.toolCallId,
        messageId: SENTINEL.assistantMessageId,
        partId: SENTINEL.partId,
        tool: "read",
        status: "completed",
        resultAvailable: true,
        pluginMetadata: { secret: SENTINEL.privateField },
      },
    ],
    totalToolCalls: 1,
    toolCallsTruncated: false,
  };
}

export function toolInputOutput({ truncated = false } = {}) {
  return {
    sessionId: SENTINEL.sessionId,
    toolCallId: SENTINEL.toolCallId,
    messageId: SENTINEL.assistantMessageId,
    partId: SENTINEL.partId,
    tool: "read",
    status: "completed",
    input: truncated ? null : { path: SENTINEL.toolInput },
    truncated,
    preview: truncated ? SENTINEL.toolInput : null,
  };
}

/** 正常轮的 Host 读取结果：全部成功，且每次都带满哨兵。 */
export function respondHappy(capability) {
  switch (capability) {
    case "session.read":
      return { status: "ok", output: historyPage() };
    case "session.attachments.metadata":
      return { status: "ok", output: attachmentMetadataOutput() };
    case "session.attachments.preview":
      return { status: "ok", output: chunkOutput("attachment-preview") };
    case "session.attachments.bytes":
      return { status: "ok", output: chunkOutput("attachment-bytes") };
    case "session.tools.metadata":
      return { status: "ok", output: toolMetadataOutput() };
    case "session.tools.input":
      return { status: "ok", output: toolInputOutput() };
    case "session.tools.result":
      return {
        status: "ok",
        output: {
          sessionId: SENTINEL.sessionId,
          toolCallId: SENTINEL.toolCallId,
          messageId: SENTINEL.assistantMessageId,
          partId: SENTINEL.partId,
          tool: "read",
          status: "completed",
          output: SENTINEL.toolResult,
          truncated: false,
        },
      };
    default:
      return { status: "denied" };
  }
}

export function metadataReceipt({ ok = true, overLimit = false, status = "ok" } = {}) {
  return {
    kind: "attachment-metadata",
    status,
    ok: status === "ok" && ok,
    count: status === "ok" ? 1 : 0,
    total: status === "ok" ? 1 : 0,
    truncated: false,
    overLimit: status === "ok" && overLimit,
    length: 0,
  };
}

export function chunkReceipt(kind, status = "ok") {
  return {
    kind,
    status,
    ok: status === "ok",
    count: status === "ok" ? 1 : 0,
    total: status === "ok" ? 8192 : 0,
    truncated: status === "ok",
    length: status === "ok" ? 4096 : 0,
  };
}

export function toolMetadataReceipt() {
  return {
    kind: "tool-metadata",
    status: "ok",
    ok: true,
    count: 1,
    total: 1,
    truncated: false,
    length: 0,
  };
}

export function toolInputReceipt({ status = "ok", truncated = false } = {}) {
  const length =
    status !== "ok"
      ? 0
      : truncated
        ? SENTINEL.toolInput.length
        : JSON.stringify({ path: SENTINEL.toolInput }).length;
  return {
    kind: "tool-input",
    status,
    ok: status === "ok",
    count: 0,
    total: 0,
    truncated: status === "ok" && truncated,
    length,
  };
}

export function toolResultReceipt(status = "ok") {
  return {
    kind: "tool-result",
    status,
    ok: status === "ok",
    count: 0,
    total: 0,
    truncated: false,
    length: status === "ok" ? SENTINEL.toolResult.length : 0,
  };
}
