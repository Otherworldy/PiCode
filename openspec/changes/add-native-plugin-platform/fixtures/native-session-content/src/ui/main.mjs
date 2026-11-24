import { appendFile, realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/**
 * 会话内容夹具的共享 runner，服务于四个手势动作。
 *
 * 每个动作只走一页有界历史（不跟随游标），再从该页的消息里取部件 ID，按操作分别申请 Host
 * 读取。只经公开 runner v1 JSONL 协议通信：不读文件、不写仓库，也不缓存会话内容。
 * 回执只记录状态、布尔判断、条目数与长度，不落正文、ID、引用、路径或字节。
 */

const VERSION = 1;
/** 一次动作只读一页历史；页大小有界，不续页。 */
const HISTORY_PAGE_LIMIT = 5;
/** 夹具自己的分片长度，远小于 Host 的 512 KiB 分片上限。 */
const CHUNK_LIMIT = 4096;

const HISTORY = "session.read";
const ATTACHMENT_METADATA = "session.attachments.metadata";
const ATTACHMENT_PREVIEW = "session.attachments.preview";
const ATTACHMENT_BYTES = "session.attachments.bytes";
const TOOL_METADATA = "session.tools.metadata";
const TOOL_INPUT = "session.tools.input";
const TOOL_RESULT = "session.tools.result";

const ACTIONS = new Set([
  "inspect-attachments",
  "preview-attachment",
  "read-attachment-bytes",
  "inspect-tools",
]);

/** Windows 产品验收从固定的隔离目录取证。脚本化测试使用各自的回执文件。 */
const RECEIPTS =
  process.env.PICODE_NATIVE_SESSION_CONTENT_RECEIPTS ??
  (process.platform === "win32"
    ? "D:/tmp/picode-native-acceptance/session-content-product.jsonl"
    : undefined);

const send = (frame) => process.stdout.write(`${JSON.stringify({ version: VERSION, ...frame })}\n`);

const pending = new Map();

function readForCall(id) {
  let sequence = 0;
  return (capability, input) =>
    new Promise((settle) => {
      sequence += 1;
      pending.set(id, { sequence, settle });
      send({ type: "hostRead", id, sequence, capability, input });
    });
}

function count(value) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** 回执字段就是公开面：状态、布尔、计数与长度，没有可承载内容的字段。 */
function receipt(kind, status, ok, fields = {}) {
  return {
    kind,
    status,
    ok: status === "ok" && ok,
    count: 0,
    total: 0,
    truncated: false,
    length: 0,
    ...fields,
  };
}

async function record(action, entries) {
  if (!RECEIPTS) return;
  for (const entry of entries) {
    await appendFile(RECEIPTS, `${JSON.stringify({ action, ...entry })}\n`);
  }
}

function messageIdOf(output, role) {
  const entries = Array.isArray(output?.entries) ? output.entries : [];
  for (const entry of entries.slice(0, HISTORY_PAGE_LIMIT)) {
    if (entry?.role === role && typeof entry.messageId === "string" && entry.messageId.length > 0) {
      return entry.messageId;
    }
  }
  return null;
}

async function pageMessageId(requestRead, role) {
  const history = await requestRead(HISTORY, { kind: "page", limit: HISTORY_PAGE_LIMIT });
  if (history.status !== "ok") return { messageId: null, status: history.status };
  return { messageId: messageIdOf(history.output?.page, role), status: "ok" };
}

async function attachmentMetadata(requestRead, messageId) {
  const result = await requestRead(ATTACHMENT_METADATA, { kind: "attachment-metadata", messageId });
  if (result.status !== "ok") {
    return { attachments: [], entry: receipt("attachment-metadata", result.status, false) };
  }
  const projection = result.output?.attachments;
  const attachments = Array.isArray(projection?.attachments) ? projection.attachments : [];
  return {
    attachments,
    entry: receipt("attachment-metadata", "ok", Array.isArray(projection?.attachments), {
      count: count(attachments.length),
      overLimit: attachments.some((attachment) => attachment?.exceedsReadLimit === true),
      total: count(projection?.totalAttachments),
      truncated: projection?.attachmentsTruncated === true,
    }),
  };
}

async function attachmentChunk(requestRead, kind, capability, attachments) {
  const attachment = attachments.find(
    (candidate) =>
      typeof candidate?.attachmentId === "string" &&
      candidate.exceedsReadLimit !== true &&
      (kind === "attachment-preview" ? candidate.previewAvailable === true : true),
  );
  if (!attachment) return receipt(kind, "empty", false);
  const result = await requestRead(capability, {
    attachmentId: attachment.attachmentId,
    kind,
    limit: CHUNK_LIMIT,
    offset: 0,
  });
  if (result.status !== "ok") return receipt(kind, result.status, false);
  const chunk = result.output?.chunk ?? {};
  return receipt(kind, "ok", typeof chunk.bytesBase64 === "string" && chunk.encoding === "base64", {
    count: 1,
    length: count(chunk.byteLength),
    total: count(chunk.totalBytes),
    truncated: chunk.nextOffset !== null && chunk.nextOffset !== undefined,
  });
}

function toolInputEntry(result) {
  if (result.status !== "ok") return receipt("tool-input", result.status, false);
  const output = result.output?.input ?? {};
  const truncated = output.truncated === true;
  const previewLength = typeof output.preview === "string" ? output.preview.length : 0;
  const serializedLength =
    truncated || output.input === null || output.input === undefined
      ? previewLength
      : (JSON.stringify(output.input)?.length ?? 0);
  return receipt("tool-input", "ok", truncated || typeof output.input === "object", {
    length: count(serializedLength),
    truncated,
  });
}

function toolResultEntry(result) {
  if (result.status !== "ok") return receipt("tool-result", result.status, false);
  const output = result.output?.result ?? {};
  return receipt("tool-result", "ok", typeof output.output === "string", {
    length: count(typeof output.output === "string" ? output.output.length : 0),
    truncated: output.truncated === true,
  });
}

async function toolParts(requestRead, messageId) {
  const metadata = await requestRead(TOOL_METADATA, { kind: "tool-metadata", messageId });
  if (metadata.status !== "ok") return [receipt("tool-metadata", metadata.status, false)];
  const projection = metadata.output?.toolCalls;
  const calls = Array.isArray(projection?.toolCalls) ? projection.toolCalls : [];
  const entries = [
    receipt("tool-metadata", "ok", Array.isArray(projection?.toolCalls), {
      count: count(calls.length),
      total: count(projection?.totalToolCalls),
      truncated: projection?.toolCallsTruncated === true,
    }),
  ];
  const call = calls.find(
    (candidate) => typeof candidate?.toolCallId === "string" && candidate.resultAvailable === true,
  );
  if (!call) return entries;
  entries.push(
    toolInputEntry(
      await requestRead(TOOL_INPUT, { kind: "tool-input", toolCallId: call.toolCallId }),
    ),
  );
  entries.push(
    toolResultEntry(
      await requestRead(TOOL_RESULT, { kind: "tool-result", toolCallId: call.toolCallId }),
    ),
  );
  return entries;
}

async function handleCall(frame) {
  if (!ACTIONS.has(frame.action)) {
    send({
      type: "error",
      id: frame.id,
      code: "fixture_unknown_action",
      message: "Unknown fixture action",
    });
    return;
  }
  if (frame.hostRead !== true) {
    send({
      type: "error",
      id: frame.id,
      code: "fixture_host_read_required",
      message: "Host did not authorize reads for this action",
    });
    return;
  }
  try {
    const entries = await runAction(readForCall(frame.id), frame.action);
    await record(frame.action, entries);
    send({ type: "result", id: frame.id, output: { reads: entries } });
  } catch {
    send({
      type: "error",
      id: frame.id,
      code: "fixture_read_failed",
      message: "Fixture read failed",
    });
  }
}

export async function main() {
  send({ type: "ready" });
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    if (line.trim().length === 0) continue;
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      send({
        type: "error",
        id: "invalid-frame",
        code: "fixture_invalid_frame",
        message: "Runner received a non-JSON frame",
      });
      continue;
    }
    if (frame.type === "shutdown") {
      lines.close();
      return;
    }
    if (frame.type === "hostReadResult") {
      const read = pending.get(frame.id);
      if (read?.sequence === frame.sequence) {
        pending.delete(frame.id);
        read.settle({ output: frame.output, status: frame.status });
      }
      continue;
    }
    if (frame.type === "cancel") {
      const read = pending.get(frame.id);
      pending.delete(frame.id);
      read?.settle({ status: "unavailable" });
      continue;
    }
    if (frame.type !== "call") continue;
    // 不阻塞读循环：这次动作要等的主机回帧也从同一个 stdin 进来。
    void handleCall(frame);
  }
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  entry.endsWith(".mjs") &&
  (await realpath(entry)) === (await realpath(fileURLToPath(import.meta.url)))
) {
  await main();
}

async function runAction(requestRead, action) {
  if (action === "inspect-tools") {
    const history = await pageMessageId(requestRead, "assistant");
    if (history.status !== "ok") return [receipt("tool-metadata", history.status, false)];
    if (!history.messageId) return [receipt("tool-metadata", "empty", false)];
    return toolParts(requestRead, history.messageId);
  }

  const kind =
    action === "inspect-attachments"
      ? "attachment-metadata"
      : action === "preview-attachment"
        ? "attachment-preview"
        : "attachment-bytes";
  const history = await pageMessageId(requestRead, "user");
  if (history.status !== "ok") return [receipt(kind, history.status, false)];
  if (!history.messageId) return [receipt(kind, "empty", false)];

  const metadata = await attachmentMetadata(requestRead, history.messageId);
  const entries = [metadata.entry];
  if (action === "inspect-attachments") return entries;
  if (!metadata.entry.ok) {
    entries.push(receipt(kind, "skipped", false));
    return entries;
  }
  entries.push(
    await attachmentChunk(
      requestRead,
      kind,
      action === "preview-attachment" ? ATTACHMENT_PREVIEW : ATTACHMENT_BYTES,
      metadata.attachments,
    ),
  );
  return entries;
}
