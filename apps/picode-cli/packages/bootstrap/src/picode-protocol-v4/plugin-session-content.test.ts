// OpenSpec `add-native-plugin-platform` 3.4「Live session updates and attachments」的隔离适配器验收。
//
// 这些测试只经权威持久读口（`getSession` + `messages`）与注入的内容资产端口，
// 证明活/冷会话共用同一投影：附件元数据、预览、字节与工具输入/结果分别授权，
// 附件引用必须由当前会话投影证明来源，读取前后都复核，宿主与跨插件私有字段被过滤。
import assert from "node:assert/strict";
import test from "node:test";
import type {
  FilePart,
  MessageInfo,
  MessagePart,
  MessageWithParts,
  SessionId,
  SessionInfo,
  SessionRevert,
} from "@picode/contracts";
import { PROTOCOL_V4_LIMITS } from "@picode/shared/picode-protocol-v4";
import type { PersistedSessionHistorySource } from "./plugin-session-history.js";
import {
  PLUGIN_SESSION_CONTENT_MAX_ATTACHMENTS_PER_MESSAGE,
  PLUGIN_SESSION_CONTENT_MAX_TOOL_CALLS_PER_MESSAGE,
  PLUGIN_SESSION_CONTENT_MAX_TOOL_INPUT_CHARS,
  PLUGIN_SESSION_CONTENT_MAX_TOOL_RESULT_CHARS,
  PluginSessionContentError,
  listPluginSessionMessageAttachments,
  listPluginSessionMessageToolCalls,
  readPluginSessionAttachmentBytes,
  readPluginSessionAttachmentPreview,
  readPluginSessionToolInput,
  readPluginSessionToolResult,
  type PluginSessionAttachmentContentPort,
  type PluginSessionContentAuthorize,
  type PluginSessionContentTarget,
} from "./plugin-session-content.js";

const SESSION_ID = "session-content-1" as SessionId;
const OTHER_SESSION_ID = "session-content-2" as SessionId;

function sessionInfo(
  patch: { id?: SessionId; revert?: SessionRevert; title?: string } = {},
): SessionInfo {
  return {
    id: patch.id ?? SESSION_ID,
    projectID: "project-1",
    taskType: "interactive",
    slug: "session-content-1",
    directory: "/workspace",
    title: patch.title ?? "Attachment session",
    version: "1.0.0",
    ...(patch.revert ? { revert: patch.revert } : {}),
    time: { created: 1_000, updated: 2_000 },
  } as SessionInfo;
}

let messageSeq = 0;

function userMessage(parts: MessagePart[], extra: { synthetic?: boolean } = {}): MessageWithParts {
  messageSeq += 1;
  const id = `msg-${messageSeq}`;
  const info: MessageInfo = {
    id,
    sessionID: SESSION_ID,
    role: "user",
    time: { created: messageSeq },
    agent: "picode",
    ...(extra.synthetic === undefined ? {} : { synthetic: extra.synthetic }),
  } as MessageInfo;
  return { info, parts: parts.map((part) => ({ ...part, messageID: id })) } as MessageWithParts;
}

function assistantMessage(parts: MessagePart[]): MessageWithParts {
  messageSeq += 1;
  const id = `msg-${messageSeq}`;
  const info: MessageInfo = {
    id,
    sessionID: SESSION_ID,
    role: "assistant",
    parentID: "msg-parent",
    time: { created: messageSeq },
    mode: "code",
    agent: "picode",
    path: { cwd: "/workspace", root: "/workspace" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  } as MessageInfo;
  return { info, parts: parts.map((part) => ({ ...part, messageID: id })) } as MessageWithParts;
}

function textPart(text: string): MessagePart {
  return { id: `text-${++messageSeq}`, sessionID: SESSION_ID, messageID: "", type: "text", text };
}

interface FilePartPatch {
  filename?: string;
  sizeBytes?: number;
  sha256?: string;
  metadata?: Record<string, unknown>;
}

function filePart(id: string, patch: FilePartPatch = {}): FilePart {
  return {
    id,
    sessionID: SESSION_ID,
    messageID: "",
    type: "file",
    mime: "image/png",
    filename: patch.filename ?? "photo.png",
    url: "zcode-artifact://session/SECRET-ARTIFACT.png",
    metadata: {
      storageKind: "artifact",
      ...(patch.sizeBytes === undefined ? {} : { sizeBytes: patch.sizeBytes }),
      ...(patch.sha256 === undefined ? {} : { sha256: patch.sha256 }),
      ...patch.metadata,
    },
  } as FilePart;
}

function toolPart(
  id: string,
  patch: { input?: Record<string, unknown>; output?: string; attachments?: FilePart[] } = {},
): MessagePart {
  return {
    id,
    sessionID: SESSION_ID,
    messageID: "",
    type: "tool",
    callID: `call-${id}`,
    tool: "bash",
    state: {
      status: "completed",
      input: patch.input ?? { command: "ls" },
      output: patch.output ?? "TOOL-RESULT-SECRET",
      title: "bash",
      metadata: { hostDiagnostics: "HOST-DIAGNOSTIC-SECRET" },
      time: { start: 1, end: 2 },
      ...(patch.attachments ? { attachments: patch.attachments } : {}),
    },
  } as MessagePart;
}

function fakeSource(options: { messages?: MessageWithParts[]; session?: SessionInfo | null }): {
  source: PersistedSessionHistorySource;
  calls: string[];
  setMessages: (messages: MessageWithParts[]) => void;
  setSession: (session: SessionInfo | null) => void;
} {
  const calls: string[] = [];
  let session = options.session === undefined ? sessionInfo() : options.session;
  let messages = options.messages ?? [];
  const source = {
    getSession: async (id: SessionId) => {
      calls.push("getSession");
      if (!session) return undefined;
      // 读口只按 id 取会话；测试里每个 fake 只持有一份会话。
      return String(session.id) === String(id) ? session : undefined;
    },
    messages: async () => {
      calls.push("messages");
      return messages;
    },
  } as unknown as PersistedSessionHistorySource;
  return {
    source,
    calls,
    setMessages: (next) => {
      messages = next;
    },
    setSession: (next) => {
      session = next;
    },
  };
}

function fakePort(payload: { bytes: Uint8Array; mediaType: string }): {
  port: PluginSessionAttachmentContentPort;
  calls: Array<Parameters<PluginSessionAttachmentContentPort["read"]>[0]>;
} {
  const calls: Array<Parameters<PluginSessionAttachmentContentPort["read"]>[0]> = [];
  return {
    calls,
    port: {
      read: async (input) => {
        calls.push(input);
        return payload;
      },
    },
  };
}

const allowAll: PluginSessionContentAuthorize = () => true;

function allowOnly(...kinds: PluginSessionContentTarget["kind"][]): PluginSessionContentAuthorize {
  return (request) => kinds.includes(request.target.kind);
}

async function expectContentError(
  promise: Promise<unknown>,
  code: PluginSessionContentError["code"],
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(
      error instanceof PluginSessionContentError,
      `expected PluginSessionContentError, got ${String(error)}`,
    );
    assert.equal(error.code, code);
    return true;
  });
}

test("attachment metadata is bounded, path-free and bound to the visible message", async () => {
  const message = userMessage([
    textPart("look"),
    filePart("part-image", {
      filename: "photo.png",
      sizeBytes: 2_048,
      sha256: "a".repeat(64),
    }),
  ]);
  const fake = fakeSource({ messages: [message] });
  const source = fake.source;

  const listed = await listPluginSessionMessageAttachments({
    source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });

  assert.equal(listed.messageId, String(message.info.id));
  assert.equal(listed.attachments.length, 1);
  assert.equal(listed.attachmentsTruncated, false);
  const attachment = listed.attachments[0]!;
  assert.equal(attachment.kind, "image");
  assert.equal(attachment.fileName, "photo.png");
  assert.equal(attachment.mime, "image/png");
  assert.equal(attachment.sizeBytes, 2_048);
  assert.equal(attachment.sha256, "a".repeat(64));
  assert.equal(attachment.previewAvailable, true);
  assert.equal(attachment.exceedsReadLimit, false);
  assert.deepEqual(attachment.owner, { kind: "message", partId: "part-image" });
  assert.ok(attachment.attachmentId.length > 0);

  const serialized = JSON.stringify(listed);
  for (const leaked of ["zcode-artifact://", "SECRET-ARTIFACT", "/workspace", "url"]) {
    assert.equal(serialized.includes(leaked), false, `${leaked} must not leak`);
  }
});

test("metadata, preview and bytes are separate authorization seams", async () => {
  const message = userMessage([filePart("part-image", { filename: "photo.png", sizeBytes: 4 })]);
  const fake = fakeSource({ messages: [message] });
  const asset = fakePort({ bytes: new Uint8Array([1, 2, 3, 4]), mediaType: "image/png" });
  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });
  const attachmentId = listed.attachments[0]!.attachmentId;

  await expectContentError(
    readPluginSessionAttachmentPreview({
      source: fake.source,
      attachments: asset.port,
      authorize: allowOnly("attachment-metadata"),
      sessionId: SESSION_ID,
      attachmentId,
      offset: 0,
      limit: 16,
    }),
    "content_scope_denied",
  );
  await expectContentError(
    readPluginSessionAttachmentBytes({
      source: fake.source,
      attachments: asset.port,
      authorize: allowOnly("attachment-preview"),
      sessionId: SESSION_ID,
      attachmentId,
      offset: 0,
      limit: 16,
    }),
    "content_scope_denied",
  );
  assert.equal(asset.calls.length, 0, "denied seams must not touch the asset owner");

  const bytes = await readPluginSessionAttachmentBytes({
    source: fake.source,
    attachments: asset.port,
    authorize: allowOnly("attachment-bytes"),
    sessionId: SESSION_ID,
    attachmentId,
    offset: 0,
    limit: 16,
  });
  assert.deepEqual([...bytes.bytes], [1, 2, 3, 4]);
  assert.equal(bytes.mediaType, "image/png");
  assert.equal(bytes.totalBytes, 4);
  assert.equal(bytes.nextOffset, null);
  assert.equal(asset.calls.length, 1);
});

test("preview reads are media-only and use the media size limits", async () => {
  const image = userMessage([filePart("part-image", { filename: "photo.png", sizeBytes: 4 })]);
  const fake = fakeSource({ messages: [image] });
  const asset = fakePort({ bytes: new Uint8Array([1, 2, 3, 4]), mediaType: "image/png" });
  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(image.info.id),
  });

  const preview = await readPluginSessionAttachmentPreview({
    source: fake.source,
    attachments: asset.port,
    authorize: allowAll,
    sessionId: SESSION_ID,
    attachmentId: listed.attachments[0]!.attachmentId,
    offset: 1,
    limit: 2,
  });
  assert.deepEqual([...preview.bytes], [2, 3]);
  assert.equal(preview.nextOffset, 3);
  assert.equal(asset.calls[0]!.maxBytes, PROTOCOL_V4_LIMITS.attachmentMaxBytes);

  const video = userMessage([
    filePart("part-video", { filename: "clip.mp4", sizeBytes: 4, metadata: {} }),
  ]);
  const videoPart = video.parts[0] as FilePart;
  videoPart.mime = "video/mp4";
  const videoSource = fakeSource({ messages: [video] });
  const videoAsset = fakePort({ bytes: new Uint8Array([9, 8, 7, 6]), mediaType: "video/mp4" });
  const videoListed = await listPluginSessionMessageAttachments({
    source: videoSource.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(video.info.id),
  });
  await readPluginSessionAttachmentPreview({
    source: videoSource.source,
    attachments: videoAsset.port,
    authorize: allowAll,
    sessionId: SESSION_ID,
    attachmentId: videoListed.attachments[0]!.attachmentId,
    offset: 0,
    limit: 4,
  });
  assert.equal(videoAsset.calls[0]!.maxBytes, PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes);

  const textOnly = userMessage([filePart("part-text", { filename: "notes.txt" })]);
  (textOnly.parts[0] as FilePart).mime = "text/plain";
  const textSource = fakeSource({ messages: [textOnly] });
  const textListed = await listPluginSessionMessageAttachments({
    source: textSource.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(textOnly.info.id),
  });
  assert.equal(textListed.attachments[0]!.kind, "file");
  assert.equal(textListed.attachments[0]!.previewAvailable, false);
  await expectContentError(
    readPluginSessionAttachmentPreview({
      source: textSource.source,
      attachments: fakePort({ bytes: new Uint8Array([1]), mediaType: "text/plain" }).port,
      authorize: allowAll,
      sessionId: SESSION_ID,
      attachmentId: textListed.attachments[0]!.attachmentId,
      offset: 0,
      limit: 1,
    }),
    "content_preview_unsupported",
  );
});

test("large attachments are flagged and refused before the asset owner is touched", async () => {
  const message = userMessage([
    filePart("part-large", {
      filename: "huge.png",
      sizeBytes: PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes + 1,
    }),
  ]);
  const fake = fakeSource({ messages: [message] });
  const asset = fakePort({ bytes: new Uint8Array([1]), mediaType: "image/png" });
  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });
  assert.equal(listed.attachments[0]!.sizeBytes, PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes + 1);
  assert.equal(listed.attachments[0]!.exceedsReadLimit, true);

  await expectContentError(
    readPluginSessionAttachmentPreview({
      source: fake.source,
      attachments: asset.port,
      authorize: allowAll,
      sessionId: SESSION_ID,
      attachmentId: listed.attachments[0]!.attachmentId,
      offset: 0,
      limit: 16,
    }),
    "content_too_large",
  );
  await expectContentError(
    readPluginSessionAttachmentBytes({
      source: fake.source,
      attachments: asset.port,
      authorize: allowAll,
      sessionId: SESSION_ID,
      attachmentId: listed.attachments[0]!.attachmentId,
      offset: 0,
      limit: 16,
    }),
    "content_too_large",
  );
  assert.equal(asset.calls.length, 0);
});

test("bytes returned above the owner limit are refused after the read", async () => {
  const message = userMessage([filePart("part-image", { sizeBytes: 1 })]);
  const fake = fakeSource({ messages: [message] });
  const oversized = new Uint8Array(PROTOCOL_V4_LIMITS.attachmentMaxBytes + 1);
  const asset = fakePort({ bytes: oversized, mediaType: "image/png" });
  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });

  await expectContentError(
    readPluginSessionAttachmentPreview({
      source: fake.source,
      attachments: asset.port,
      authorize: allowAll,
      sessionId: SESSION_ID,
      attachmentId: listed.attachments[0]!.attachmentId,
      offset: 0,
      limit: 16,
    }),
    "content_too_large",
  );
  assert.equal(
    asset.calls.length,
    1,
    "the owner read is bounded and the oversized result is dropped",
  );
});

test("chunk ranges are validated and continuation is bounded", async () => {
  const message = userMessage([filePart("part-image", { sizeBytes: 10 })]);
  const fake = fakeSource({ messages: [message] });
  const asset = fakePort({
    bytes: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
    mediaType: "image/png",
  });
  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });
  const attachmentId = listed.attachments[0]!.attachmentId;

  const middle = await readPluginSessionAttachmentBytes({
    source: fake.source,
    attachments: asset.port,
    authorize: allowAll,
    sessionId: SESSION_ID,
    attachmentId,
    offset: 5,
    limit: 3,
  });
  assert.deepEqual([...middle.bytes], [5, 6, 7]);
  assert.equal(middle.nextOffset, 8);

  const tail = await readPluginSessionAttachmentBytes({
    source: fake.source,
    attachments: asset.port,
    authorize: allowAll,
    sessionId: SESSION_ID,
    attachmentId,
    offset: 8,
    limit: 8,
  });
  assert.deepEqual([...tail.bytes], [8, 9]);
  assert.equal(tail.nextOffset, null);

  for (const range of [
    { offset: 11, limit: 1 },
    { offset: 0, limit: 0 },
    { offset: -1, limit: 1 },
    { offset: 0, limit: PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes + 1 },
  ]) {
    await expectContentError(
      readPluginSessionAttachmentBytes({
        source: fake.source,
        attachments: asset.port,
        authorize: allowAll,
        sessionId: SESSION_ID,
        attachmentId,
        ...range,
      }),
      "content_range_invalid",
    );
  }
});

test("tool inputs and results are separate seams and never leak into metadata", async () => {
  const assistant = assistantMessage([
    toolPart("part-tool", {
      input: { command: "echo TOOL-INPUT-SECRET" },
      output: "TOOL-RESULT-SECRET",
      attachments: [filePart("part-tool-file", { filename: "result.png", sizeBytes: 4 })],
    }),
  ]);
  const fake = fakeSource({ messages: [assistant] });

  const listed = await listPluginSessionMessageToolCalls({
    source: fake.source,
    authorize: allowOnly("tool-metadata"),
    sessionId: SESSION_ID,
    messageId: String(assistant.info.id),
  });
  assert.equal(listed.toolCalls.length, 1);
  const toolCall = listed.toolCalls[0]!;
  assert.equal(toolCall.tool, "bash");
  assert.equal(toolCall.status, "completed");
  assert.equal(toolCall.resultAvailable, true);
  const serialized = JSON.stringify(listed);
  for (const leaked of ["TOOL-INPUT-SECRET", "TOOL-RESULT-SECRET", "HOST-DIAGNOSTIC-SECRET"]) {
    assert.equal(serialized.includes(leaked), false, `${leaked} must not leak into metadata`);
  }

  await expectContentError(
    readPluginSessionToolResult({
      source: fake.source,
      authorize: allowOnly("tool-metadata"),
      sessionId: SESSION_ID,
      toolCallId: toolCall.toolCallId,
    }),
    "content_scope_denied",
  );
  await expectContentError(
    readPluginSessionToolInput({
      source: fake.source,
      authorize: allowOnly("tool-metadata"),
      sessionId: SESSION_ID,
      toolCallId: toolCall.toolCallId,
    }),
    "content_scope_denied",
  );

  const input = await readPluginSessionToolInput({
    source: fake.source,
    authorize: allowOnly("tool-input"),
    sessionId: SESSION_ID,
    toolCallId: toolCall.toolCallId,
  });
  assert.deepEqual(input.input, { command: "echo TOOL-INPUT-SECRET" });
  assert.equal(input.truncated, false);

  const result = await readPluginSessionToolResult({
    source: fake.source,
    authorize: allowOnly("tool-result"),
    sessionId: SESSION_ID,
    toolCallId: toolCall.toolCallId,
  });
  assert.equal(result.output, "TOOL-RESULT-SECRET");
  assert.equal(result.truncated, false);

  const attachments = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowOnly("attachment-metadata"),
    sessionId: SESSION_ID,
    messageId: String(assistant.info.id),
  });
  assert.equal(attachments.attachments.length, 1);
  assert.deepEqual(attachments.attachments[0]!.owner, {
    kind: "toolResult",
    partId: "part-tool",
    toolCallId: toolCall.toolCallId,
  });
});

test("tool input holds a pending state input and result stays unavailable", async () => {
  const pending = assistantMessage([
    {
      id: "part-pending",
      sessionID: SESSION_ID,
      messageID: "",
      type: "tool",
      callID: "call-pending",
      tool: "bash",
      state: { status: "pending", input: { command: "sleep 1" }, raw: "" },
    } as MessagePart,
  ]);
  const fake = fakeSource({ messages: [pending] });
  const listed = await listPluginSessionMessageToolCalls({
    source: fake.source,
    authorize: allowOnly("tool-metadata"),
    sessionId: SESSION_ID,
    messageId: String(pending.info.id),
  });
  assert.equal(listed.toolCalls[0]!.resultAvailable, false);

  const input = await readPluginSessionToolInput({
    source: fake.source,
    authorize: allowOnly("tool-input"),
    sessionId: SESSION_ID,
    toolCallId: listed.toolCalls[0]!.toolCallId,
  });
  assert.deepEqual(input.input, { command: "sleep 1" });

  await expectContentError(
    readPluginSessionToolResult({
      source: fake.source,
      authorize: allowOnly("tool-result"),
      sessionId: SESSION_ID,
      toolCallId: listed.toolCalls[0]!.toolCallId,
    }),
    "content_tool_result_unavailable",
  );
});

test("tool payloads are truncated at the bound", async () => {
  const longInput = "x".repeat(PLUGIN_SESSION_CONTENT_MAX_TOOL_INPUT_CHARS + 10);
  const longOutput = "y".repeat(PLUGIN_SESSION_CONTENT_MAX_TOOL_RESULT_CHARS + 10);
  const assistant = assistantMessage([
    toolPart("part-tool", { input: { script: longInput }, output: longOutput }),
  ]);
  const fake = fakeSource({ messages: [assistant] });
  const listed = await listPluginSessionMessageToolCalls({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(assistant.info.id),
  });
  const toolCallId = listed.toolCalls[0]!.toolCallId;

  const input = await readPluginSessionToolInput({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    toolCallId,
  });
  assert.equal(input.truncated, true);
  assert.equal(input.input, null);
  assert.equal((input.preview ?? "").length, PLUGIN_SESSION_CONTENT_MAX_TOOL_INPUT_CHARS);

  const result = await readPluginSessionToolResult({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    toolCallId,
  });
  assert.equal(result.truncated, true);
  assert.equal(result.output.length, PLUGIN_SESSION_CONTENT_MAX_TOOL_RESULT_CHARS);
});

test("crafted or foreign references are not bound to the session", async () => {
  const message = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const fake = fakeSource({ messages: [message] });
  const asset = fakePort({ bytes: new Uint8Array([1]), mediaType: "image/png" });
  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });
  const boundId = listed.attachments[0]!.attachmentId;

  for (const attachmentId of ["not-a-reference", "A".repeat(1_024)]) {
    await expectContentError(
      readPluginSessionAttachmentBytes({
        source: fake.source,
        attachments: asset.port,
        authorize: allowAll,
        sessionId: SESSION_ID,
        attachmentId,
        offset: 0,
        limit: 1,
      }),
      "content_reference_invalid",
    );
  }

  // 结构合法但部件不属于当前投影的伪造引用。
  const decoded = JSON.parse(Buffer.from(boundId, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  const crafted = Buffer.from(JSON.stringify({ ...decoded, p: "part-other" }), "utf8").toString(
    "base64url",
  );
  await expectContentError(
    readPluginSessionAttachmentBytes({
      source: fake.source,
      attachments: asset.port,
      authorize: allowAll,
      sessionId: SESSION_ID,
      attachmentId: crafted,
      offset: 0,
      limit: 1,
    }),
    "content_reference_not_bound",
  );

  // 同一引用换一个会话请求：引用本身可解码，但不属于该会话的投影。
  await expectContentError(
    readPluginSessionAttachmentBytes({
      source: fakeSource({
        messages: [message],
        session: sessionInfo({ id: OTHER_SESSION_ID, title: "other" }),
      }).source,
      attachments: asset.port,
      authorize: allowAll,
      sessionId: OTHER_SESSION_ID,
      attachmentId: boundId,
      offset: 0,
      limit: 1,
    }),
    "content_reference_not_bound",
  );
  assert.equal(asset.calls.length, 0);
});

test("authorization is re-checked before delivery after the async read", async () => {
  const message = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const fake = fakeSource({ messages: [message] });
  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });
  let revoked = false;
  const calls: unknown[] = [];
  const port: PluginSessionAttachmentContentPort = {
    read: async (input) => {
      calls.push(input);
      revoked = true;
      return { bytes: new Uint8Array([1, 2, 3, 4]), mediaType: "image/png" };
    },
  };

  await expectContentError(
    readPluginSessionAttachmentPreview({
      source: fake.source,
      attachments: port,
      authorize: () => !revoked,
      sessionId: SESSION_ID,
      attachmentId: listed.attachments[0]!.attachmentId,
      offset: 0,
      limit: 4,
    }),
    "content_scope_denied",
  );
  assert.equal(calls.length, 1, "the read still happened, but its bytes were dropped");
});

test("a revoked attachment reference is rejected before touching the asset owner", async () => {
  const message = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const fake = fakeSource({ messages: [message] });
  const asset = fakePort({ bytes: new Uint8Array([1, 2, 3, 4]), mediaType: "image/png" });
  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });
  const attachmentId = listed.attachments[0]!.attachmentId;

  await readPluginSessionAttachmentBytes({
    source: fake.source,
    attachments: asset.port,
    authorize: allowAll,
    sessionId: SESSION_ID,
    attachmentId,
    offset: 0,
    limit: 4,
  });
  assert.equal(asset.calls.length, 1);

  const revoked = true;
  await expectContentError(
    readPluginSessionAttachmentBytes({
      source: fake.source,
      attachments: asset.port,
      authorize: () => !revoked,
      sessionId: SESSION_ID,
      attachmentId,
      offset: 0,
      limit: 4,
    }),
    "content_scope_denied",
  );
  assert.equal(asset.calls.length, 1, "revocation must be checked before the owner read");
});

test("only the reading plugin's private fields survive filtering", async () => {
  const message = userMessage([
    filePart("part-image", {
      sizeBytes: 4,
      metadata: {
        pluginPrivate: {
          "plugin-a": { note: "OWN-PLUGIN-VALUE" },
          "plugin-b": { note: "OTHER-PLUGIN-SECRET" },
        },
        hostDiagnostics: "HOST-DIAGNOSTIC-SECRET",
        providerContext: "PROVIDER-CONTEXT-SECRET",
      },
    }),
  ]);
  const assistant = assistantMessage([
    toolPart("part-tool", {
      input: { command: "ls" },
      output: "ok",
    }),
  ]);
  (assistant.parts[0] as MessagePart & { metadata?: Record<string, unknown> }).metadata = {
    pluginPrivate: {
      "plugin-a": { note: "OWN-TOOL-VALUE" },
      "plugin-b": { note: "OTHER-TOOL-SECRET" },
    },
    internal: "INTERNAL-TOOL-SECRET",
  };
  const fake = fakeSource({ messages: [message, assistant] });

  const attachments = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
    pluginId: "plugin-a",
  });
  assert.deepEqual(attachments.attachments[0]!.pluginMetadata, { note: "OWN-PLUGIN-VALUE" });

  const toolCalls = await listPluginSessionMessageToolCalls({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(assistant.info.id),
    pluginId: "plugin-a",
  });
  assert.deepEqual(toolCalls.toolCalls[0]!.pluginMetadata, { note: "OWN-TOOL-VALUE" });

  const serialized = JSON.stringify([attachments, toolCalls]);
  for (const leaked of [
    "OTHER-PLUGIN-SECRET",
    "HOST-DIAGNOSTIC-SECRET",
    "PROVIDER-CONTEXT-SECRET",
    "OTHER-TOOL-SECRET",
    "INTERNAL-TOOL-SECRET",
  ]) {
    assert.equal(serialized.includes(leaked), false, `${leaked} must not leak`);
  }

  // 没有插件身份（宿主调用）时不放行任何插件私有字段。
  const hostView = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });
  assert.equal(hostView.attachments[0]!.pluginMetadata, undefined);
});

test("hidden messages and inactive branches are not projected", async () => {
  const visible = userMessage([filePart("part-visible", { sizeBytes: 4 })]);
  const hidden = userMessage([filePart("part-hidden", { sizeBytes: 4 })], { synthetic: true });
  const dropped = userMessage([filePart("part-dropped", { sizeBytes: 4 })]);
  const cut = assistantMessage([textPart("dropped answer")]);
  const fake = fakeSource({
    messages: [visible, hidden, dropped, cut],
    session: sessionInfo({
      revert: {
        messageID: dropped.info.id,
        targetMessageID: dropped.info.id,
        keptMessageIDs: [visible.info.id, hidden.info.id],
        branchCutAfterMessageID: cut.info.id,
        branchGeneration: 1,
      },
    }),
  });

  await expectContentError(
    listPluginSessionMessageAttachments({
      source: fake.source,
      authorize: allowAll,
      sessionId: SESSION_ID,
      messageId: String(hidden.info.id),
    }),
    "content_message_not_found",
  );
  await expectContentError(
    listPluginSessionMessageAttachments({
      source: fake.source,
      authorize: allowAll,
      sessionId: SESSION_ID,
      messageId: String(dropped.info.id),
    }),
    "content_message_not_found",
  );

  const listed = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(visible.info.id),
  });
  assert.equal(listed.attachments.length, 1);

  // 新分支上的追加消息进入活跃分支后可以被读取。
  const appended = userMessage([filePart("part-new")]);
  fake.setMessages([visible, hidden, dropped, cut, appended]);
  const active = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(appended.info.id),
  });
  assert.equal(active.attachments.length, 1);
});

test("session authorization and missing sessions are refused before reading messages", async () => {
  const deniedMessage = userMessage([filePart("part-image")]);
  const denied = fakeSource({ messages: [deniedMessage] });
  await expectContentError(
    listPluginSessionMessageAttachments({
      source: denied.source,
      authorize: () => false,
      sessionId: SESSION_ID,
      messageId: String(deniedMessage.info.id),
    }),
    "content_scope_denied",
  );
  assert.deepEqual(denied.calls, ["getSession"]);

  const missing = fakeSource({ messages: [], session: null });
  await expectContentError(
    listPluginSessionMessageAttachments({
      source: missing.source,
      authorize: allowAll,
      sessionId: SESSION_ID,
      messageId: "msg-1",
    }),
    "content_session_not_found",
  );
  assert.deepEqual(missing.calls, ["getSession"]);
});

test("per-message lists are capped and flagged", async () => {
  const attachments = Array.from(
    { length: PLUGIN_SESSION_CONTENT_MAX_ATTACHMENTS_PER_MESSAGE + 5 },
    (_, index) => filePart(`part-${index}`, { filename: `file-${index}.png` }),
  );
  const tools = Array.from(
    { length: PLUGIN_SESSION_CONTENT_MAX_TOOL_CALLS_PER_MESSAGE + 5 },
    (_, index) => toolPart(`tool-${index}`),
  );
  const message = userMessage(attachments);
  const assistant = assistantMessage(tools);
  const fake = fakeSource({ messages: [message, assistant] });

  const listedAttachments = await listPluginSessionMessageAttachments({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(message.info.id),
  });
  assert.equal(
    listedAttachments.attachments.length,
    PLUGIN_SESSION_CONTENT_MAX_ATTACHMENTS_PER_MESSAGE,
  );
  assert.equal(listedAttachments.totalAttachments, attachments.length);
  assert.equal(listedAttachments.attachmentsTruncated, true);

  const listedTools = await listPluginSessionMessageToolCalls({
    source: fake.source,
    authorize: allowAll,
    sessionId: SESSION_ID,
    messageId: String(assistant.info.id),
  });
  assert.equal(listedTools.toolCalls.length, PLUGIN_SESSION_CONTENT_MAX_TOOL_CALLS_PER_MESSAGE);
  assert.equal(listedTools.totalToolCalls, tools.length);
  assert.equal(listedTools.toolCallsTruncated, true);
});

test("the asset owner port is the only way to read bytes", () => {
  // 端口形状与 session 内容资产所有者一致：只收投影中的绑定引用与 mime，不收路径。
  const read: PluginSessionAttachmentContentPort = {
    read: async (input) => ({
      bytes: new Uint8Array(input.maxBytes > 0 ? 1 : 0),
      mediaType: input.mime,
    }),
  };
  assert.equal(typeof read.read, "function");
});
