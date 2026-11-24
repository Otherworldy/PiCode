// OpenSpec 3.4 会话内容读取派发的验收场景。
//
// 用真实 `NativePluginAuthority`（可控授权库存）签发绑定，证明：
// - 每个操作只接受目标恰为本次操作能力的绑定（六个点号目录 ID）；没有 `grants` 数组，
//   `session.read` 不隐含任何内容读取，一次授权也不覆盖其他五项；
// - 身份只来自绑定，载荷里的会话/工作区/插件/mime/能力字段一律按无效请求拒绝；
// - 工作区核对按 `SessionInfo` 的权威目录规则，越界与无法核对都 fail closed；
// - 读取前、投影后（撤权/附件换代发生在异步读取期间）与异步字节读取后各复核一次；
// - 旧绑定引用在 rewind 后不再属于活跃分支，字节与工具读取都拒绝；
// - 字节以有界 base64 交付，分片范围越界在解析阶段拒绝；结果不含资产 ref、路径或宿主诊断。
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
  WorkspaceId,
} from "@picode/contracts";
import {
  NativePluginAuthority,
  type NativePluginAuthoritySource,
  type NativePluginBinding,
  type NativePluginGrantTarget,
  type NativePluginScope,
} from "@picode/pi-host";
import { PROTOCOL_V4_LIMITS } from "@picode/shared/picode-protocol-v4";
import {
  dispatchNativePluginContent,
  NativePluginContentDispatchError,
  NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS,
  NATIVE_PLUGIN_CONTENT_MAX_CHUNK_BYTES,
  type NativePluginContentAuthority,
  type NativePluginContentChunk,
  type NativePluginContentDispatchErrorCode,
  type NativePluginContentResult,
} from "./native-plugin-content-dispatch.js";
import type { PersistedSessionHistorySource } from "./plugin-session-history.js";
import type {
  PluginSessionAttachmentContentPort,
  PluginSessionMessageAttachments,
  PluginSessionMessageToolCalls,
  PluginSessionToolInput,
  PluginSessionToolResult,
} from "./plugin-session-content.js";

const WORKSPACE = "D:/work/app";
const OTHER_WORKSPACE = "D:/work/other";
const SESSION_ID = "session-content-1" as SessionId;
const OTHER_SESSION_ID = "session-content-2" as SessionId;
const PLUGIN_ID = "sample@fixture-market";
const OTHER_PLUGIN_ID = "other@fixture-market";
const DIGEST = "d".repeat(64);

type ContentKind = keyof typeof NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS;

const CONTENT_KINDS = Object.keys(
  NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS,
) as ContentKind[];

function contentTarget(kind: ContentKind): NativePluginGrantTarget {
  return { family: "capability", id: NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS[kind], version: 1 };
}

const SESSION_READ: NativePluginGrantTarget = {
  family: "capability",
  id: "session.read",
  version: 1,
};
const SESSION_LIST: NativePluginGrantTarget = {
  family: "capability",
  id: "session.list",
  version: 1,
};
const LEGACY_ASK: NativePluginGrantTarget = { family: "legacy", kind: "ask" };

const SESSION_SCOPE: NativePluginScope = {
  kind: "session",
  sessionId: SESSION_ID,
  workspaceKey: WORKSPACE,
};
const OTHER_SESSION_SCOPE: NativePluginScope = {
  kind: "session",
  sessionId: OTHER_SESSION_ID,
  workspaceKey: WORKSPACE,
};
const WORKSPACE_SCOPE: NativePluginScope = { kind: "workspace", workspaceKey: WORKSPACE };

// ---- 授权库存（真实授权的可控替身） ----

interface FakeGrants {
  uiEpoch: number;
  ui: Array<{ id: string; version: number; workspaceKey: string }>;
  legacyEpoch: number;
  legacyKinds: string[];
}

function grants(patch: Partial<FakeGrants> = {}): FakeGrants {
  return {
    legacyEpoch: 1,
    legacyKinds: ["ask", "status"],
    uiEpoch: 3,
    ui: [
      { id: "session.read", version: 1, workspaceKey: WORKSPACE },
      { id: "session.list", version: 1, workspaceKey: WORKSPACE },
      ...CONTENT_KINDS.map((kind) => ({
        id: NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS[kind],
        version: 1,
        workspaceKey: WORKSPACE,
      })),
    ],
    ...patch,
  };
}

function createHost(input?: { grants?: FakeGrants }) {
  const state: { current?: FakeGrants } = { current: input?.grants ?? grants() };
  const source: NativePluginAuthoritySource = {
    hostId: "host-a",
    read(query) {
      const current = state.current;
      if (!current) return undefined;
      const base = {
        installDigest: DIGEST,
        installIdentity: "identity-1",
        pluginId: query.pluginId,
        viewId: `identity-1:${DIGEST}`,
      };
      if (query.target.family === "legacy") {
        return {
          ...base,
          epoch: current.legacyEpoch,
          granted: current.legacyKinds.includes(query.target.kind),
        };
      }
      const capabilityTarget = query.target;
      const granted = current.ui.some(
        (item) =>
          item.id === capabilityTarget.id &&
          item.version === capabilityTarget.version &&
          item.workspaceKey === query.workspaceKey,
      );
      return { ...base, epoch: current.uiEpoch, granted };
    },
  };
  return { authority: new NativePluginAuthority(source), state };
}

type Host = ReturnType<typeof createHost>;

/** 同一附件、同一租约上签发多个目标：绑定之间不互相作废旧代次。 */
function bind(
  host: Host,
  targets: readonly NativePluginGrantTarget[],
  scope: NativePluginScope = SESSION_SCOPE,
): NativePluginBinding[] {
  const attachment = host.authority.attachClient({
    attachmentId: "attachment-1",
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: scope.workspaceKey ?? WORKSPACE,
  });
  if (!host.authority.readLease(scope)) {
    host.authority.acquireLease({ ownerId: "session-host", scope });
  }
  return targets.map((target) =>
    host.authority.issueBinding({
      attachmentId: attachment.attachmentId,
      pluginId: PLUGIN_ID,
      scope,
      target,
    }),
  );
}

/** 按 Host 已有的附件与 owner 租约签发单个绑定。 */
function issue(
  host: Host,
  input: { scope?: NativePluginScope; target?: NativePluginGrantTarget } = {},
): NativePluginBinding {
  return bind(host, [input.target ?? SESSION_READ], input.scope)[0]!;
}

/** 六个内容读授权各自的绑定，供一次测试内连续读取。 */
function contentBindings(
  host: Host,
  scope: NativePluginScope = SESSION_SCOPE,
): Record<ContentKind, NativePluginBinding> {
  const bindings = bind(host, CONTENT_KINDS.map(contentTarget), scope);
  return Object.fromEntries(
    CONTENT_KINDS.map((kind, index) => [kind, bindings[index]!]),
  ) as Record<ContentKind, NativePluginBinding>;
}

/** 记录授权端口的调用：既证明校验顺序，也证明无效请求与门禁失败不触发任何授权工作。 */
function recordingAuthority(authority: NativePluginAuthority): {
  calls: string[];
  port: NativePluginContentAuthority;
} {
  const calls: string[] = [];
  return {
    calls,
    port: {
      deliver: (binding, input) => {
        calls.push("deliver");
        return authority.deliver(binding, input);
      },
      verifyBinding: (binding) => {
        calls.push("verify");
        return authority.verifyBinding(binding);
      },
    },
  };
}

// ---- 会话与持久读口 ----

function sessionInfo(
  patch: Partial<SessionInfo> & { revert?: SessionRevert } = {},
): SessionInfo {
  return {
    directory: WORKSPACE,
    id: SESSION_ID,
    projectID: "project-1",
    slug: "session-content-1",
    taskType: "interactive",
    time: { created: 1_000, updated: 2_000 },
    title: "Content session",
    version: "1.0.0",
    ...patch,
  } as SessionInfo;
}

interface FakeSource {
  source: PersistedSessionHistorySource;
  calls: string[];
  setMessages: (next: MessageWithParts[]) => void;
  setSession: (next: SessionInfo | null) => void;
}

function fakeSource(input: {
  messages: MessageWithParts[];
  session?: SessionInfo | null;
  beforeMessages?: () => void;
}): FakeSource {
  const calls: string[] = [];
  let session = input.session === undefined ? sessionInfo() : input.session;
  let messages = input.messages;
  const source = {
    async getSession(sessionID: SessionId) {
      calls.push("getSession");
      if (!session) return null;
      return String(session.id) === String(sessionID) ? session : null;
    },
    async messages() {
      calls.push("messages");
      input.beforeMessages?.();
      return messages;
    },
  } as unknown as PersistedSessionHistorySource;
  return {
    calls,
    source,
    setMessages: (next) => {
      messages = next;
    },
    setSession: (next) => {
      session = next;
    },
  };
}

let messageSeq = 0;

function userMessage(parts: MessagePart[]): MessageWithParts {
  messageSeq += 1;
  const id = `msg-${messageSeq}`;
  const info: MessageInfo = {
    agent: "picode",
    id,
    role: "user",
    sessionID: SESSION_ID,
    time: { created: messageSeq },
  } as MessageInfo;
  return { info, parts: parts.map((part) => ({ ...part, messageID: id })) } as MessageWithParts;
}

function assistantMessage(parts: MessagePart[]): MessageWithParts {
  messageSeq += 1;
  const id = `msg-${messageSeq}`;
  const info: MessageInfo = {
    agent: "picode",
    cost: 0,
    id,
    mode: "code",
    parentID: "msg-parent",
    path: { cwd: WORKSPACE, root: WORKSPACE },
    role: "assistant",
    sessionID: SESSION_ID,
    time: { created: messageSeq },
    tokens: { cache: { read: 0, write: 0 }, input: 0, output: 0, reasoning: 0 },
  } as MessageInfo;
  return { info, parts: parts.map((part) => ({ ...part, messageID: id })) } as MessageWithParts;
}

function textPart(text: string): MessagePart {
  return {
    id: `text-${++messageSeq}`,
    messageID: "",
    sessionID: SESSION_ID,
    text,
    type: "text",
  } as unknown as MessagePart;
}

function filePart(id: string, patch: { sizeBytes?: number; metadata?: object } = {}): FilePart {
  return {
    filename: "photo.png",
    id,
    messageID: "",
    mime: "image/png",
    sessionID: SESSION_ID,
    type: "file",
    url: "zcode-artifact://session/SECRET-ARTIFACT.png",
    metadata: {
      storageKind: "artifact",
      ...(patch.sizeBytes === undefined ? {} : { sizeBytes: patch.sizeBytes }),
      ...patch.metadata,
    },
  } as unknown as FilePart;
}

function toolPart(
  id: string,
  patch: { input?: Record<string, unknown>; output?: string } = {},
): MessagePart {
  return {
    callID: `call-${id}`,
    id,
    messageID: "",
    sessionID: SESSION_ID,
    state: {
      input: patch.input ?? { command: "ls" },
      metadata: { hostDiagnostics: "HOST-DIAGNOSTIC-SECRET" },
      output: patch.output ?? "TOOL-RESULT-SECRET",
      status: "completed",
      time: { start: 1, end: 2 },
      title: "bash",
    },
    tool: "bash",
    type: "tool",
  } as unknown as MessagePart;
}

interface FakeAssetPort {
  calls: Array<Parameters<PluginSessionAttachmentContentPort["read"]>[0]>;
  port: PluginSessionAttachmentContentPort;
}

function fakeAssetPort(input: {
  bytes: Uint8Array;
  mediaType?: string;
  beforeReturn?: (call: Parameters<PluginSessionAttachmentContentPort["read"]>[0]) => void;
}): FakeAssetPort {
  const calls: Array<Parameters<PluginSessionAttachmentContentPort["read"]>[0]> = [];
  return {
    calls,
    port: {
      async read(params) {
        calls.push(params);
        input.beforeReturn?.(params);
        return { bytes: input.bytes, mediaType: input.mediaType ?? "image/png" };
      },
    },
  };
}

// ---- 结果/错误断言 ----

function attachmentsOf(result: NativePluginContentResult): PluginSessionMessageAttachments {
  assert.equal(result.kind, "attachment-metadata");
  if (result.kind !== "attachment-metadata") throw new Error("expected attachment metadata");
  return result.attachments;
}

function chunkOf(result: NativePluginContentResult): NativePluginContentChunk {
  if (result.kind !== "attachment-preview" && result.kind !== "attachment-bytes") {
    throw new Error(`expected a chunk, got ${result.kind}`);
  }
  return result.chunk;
}

function toolCallsOf(result: NativePluginContentResult): PluginSessionMessageToolCalls {
  assert.equal(result.kind, "tool-metadata");
  if (result.kind !== "tool-metadata") throw new Error("expected tool metadata");
  return result.toolCalls;
}

function toolInputOf(result: NativePluginContentResult): PluginSessionToolInput {
  assert.equal(result.kind, "tool-input");
  if (result.kind !== "tool-input") throw new Error("expected tool input");
  return result.input;
}

function toolResultOf(result: NativePluginContentResult): PluginSessionToolResult {
  assert.equal(result.kind, "tool-result");
  if (result.kind !== "tool-result") throw new Error("expected tool result");
  return result.result;
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

function expectDispatchError(code: NativePluginContentDispatchErrorCode) {
  return (error: unknown): boolean => {
    assert.ok(
      error instanceof NativePluginContentDispatchError,
      `expected dispatch error, got ${String(error)}`,
    );
    assert.equal(error.code, code);
    return true;
  };
}

function expectCode(code: string) {
  return (error: unknown): boolean => {
    assert.equal(codeOf(error), code);
    return true;
  };
}

function isAbortError(error: unknown): boolean {
  return (error as Error | undefined)?.name === "AbortError";
}

// ---- 成功交付 ----

test("each operation reads through its own issued capability binding", async () => {
  const host = createHost();
  const bindings = contentBindings(host);
  const user = userMessage([
    textPart("look"),
    filePart("part-image", {
      metadata: {
        pluginPrivate: {
          [OTHER_PLUGIN_ID]: { note: "OTHER-PLUGIN-SECRET" },
          [PLUGIN_ID]: { note: "OWN-PLUGIN-VALUE" },
        },
      },
      sizeBytes: 4,
    }),
  ]);
  const assistant = assistantMessage([toolPart("part-tool")]);
  const source = fakeSource({ messages: [user, assistant] });
  const asset = fakeAssetPort({ bytes: new Uint8Array([1, 2, 3, 4]) });
  const { calls, port } = recordingAuthority(host.authority);
  const options = { attachments: asset.port, authority: port, source: source.source };

  const listed = attachmentsOf(
    await dispatchNativePluginContent(
      { ...options, binding: bindings["attachment-metadata"] },
      { kind: "attachment-metadata", messageId: String(user.info.id) },
    ),
  );
  assert.equal(listed.sessionId, SESSION_ID);
  assert.equal(listed.attachments.length, 1);
  assert.equal(listed.attachments[0]!.fileName, "photo.png");
  assert.equal(listed.attachments[0]!.mime, "image/png");
  assert.equal(listed.attachments[0]!.sizeBytes, 4);
  // 只放行绑定插件自己的私有切片，宿主诊断与其他插件字段都不进入结果。
  assert.deepEqual(listed.attachments[0]!.pluginMetadata, { note: "OWN-PLUGIN-VALUE" });
  const serialized = JSON.stringify(listed);
  for (const leaked of ["zcode-artifact://", "SECRET-ARTIFACT", OTHER_PLUGIN_ID, WORKSPACE]) {
    assert.equal(serialized.includes(leaked), false, `${leaked} must not leak`);
  }
  const attachmentId = listed.attachments[0]!.attachmentId;

  const preview = chunkOf(
    await dispatchNativePluginContent(
      { ...options, binding: bindings["attachment-preview"] },
      { attachmentId, kind: "attachment-preview", limit: 2, offset: 1 },
    ),
  );
  assert.deepEqual(
    [...Buffer.from(preview.bytesBase64, "base64")],
    [2, 3],
    "the chunk is bounded by offset/limit",
  );
  assert.equal(preview.byteLength, 2);
  assert.equal(preview.totalBytes, 4);
  assert.equal(preview.nextOffset, 3);
  assert.equal(preview.encoding, "base64");
  assert.equal(preview.mediaType, "image/png");

  const bytes = chunkOf(
    await dispatchNativePluginContent(
      { ...options, binding: bindings["attachment-bytes"] },
      { attachmentId, kind: "attachment-bytes", limit: 4, offset: 0 },
    ),
  );
  assert.deepEqual([...Buffer.from(bytes.bytesBase64, "base64")], [1, 2, 3, 4]);
  assert.equal(bytes.nextOffset, null);
  assert.equal(asset.calls.length, 2);

  const toolCalls = toolCallsOf(
    await dispatchNativePluginContent(
      { ...options, binding: bindings["tool-metadata"] },
      { kind: "tool-metadata", messageId: String(assistant.info.id) },
    ),
  );
  assert.equal(toolCalls.toolCalls.length, 1);
  assert.equal(toolCalls.toolCalls[0]!.tool, "bash");
  assert.equal(toolCalls.toolCalls[0]!.resultAvailable, true);
  assert.equal(JSON.stringify(toolCalls).includes("TOOL-RESULT-SECRET"), false);
  assert.equal(JSON.stringify(toolCalls).includes("HOST-DIAGNOSTIC-SECRET"), false);
  const toolCallId = toolCalls.toolCalls[0]!.toolCallId;

  const input = toolInputOf(
    await dispatchNativePluginContent(
      { ...options, binding: bindings["tool-input"] },
      { kind: "tool-input", toolCallId },
    ),
  );
  assert.deepEqual(input.input, { command: "ls" });
  assert.equal(input.truncated, false);

  const result = toolResultOf(
    await dispatchNativePluginContent(
      { ...options, binding: bindings["tool-result"] },
      { kind: "tool-result", toolCallId },
    ),
  );
  assert.equal(result.output, "TOOL-RESULT-SECRET");
  assert.equal(result.truncated, false);

  // 读取只走权威持久读口；每次派发都先复核绑定，最后经 deliver 的前后两次复核收尾。
  assert.ok(source.calls.length > 0);
  assert.equal(calls[0], "verify");
  assert.ok(calls.includes("deliver"));
  assert.equal(calls.at(-1), "verify");
});

test("a binding for one content capability cannot read another operation", async () => {
  const host = createHost();
  const metadata = issue(host, { target: contentTarget("attachment-metadata") });
  const user = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const assistant = assistantMessage([toolPart("part-tool")]);
  const source = fakeSource({ messages: [user, assistant] });
  const asset = fakeAssetPort({ bytes: new Uint8Array([1, 2, 3, 4]) });
  const { calls, port } = recordingAuthority(host.authority);
  const options = { attachments: asset.port, authority: port, binding: metadata, source: source.source };

  // 同一绑定只覆盖元数据：其余五项在复核与任何读取之前拒绝。
  const denied: unknown[] = [
    { attachmentId: "reference", kind: "attachment-preview", limit: 4, offset: 0 },
    { attachmentId: "reference", kind: "attachment-bytes", limit: 4, offset: 0 },
    { kind: "tool-metadata", messageId: String(assistant.info.id) },
    { kind: "tool-input", toolCallId: "reference" },
    { kind: "tool-result", toolCallId: "reference" },
  ];
  for (const payload of denied) {
    await assert.rejects(
      dispatchNativePluginContent(options, payload),
      expectDispatchError("content_capability_invalid"),
    );
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(source.calls, []);
  assert.deepEqual(asset.calls, []);

  // 本操作自己的绑定照常可用。
  const attachments = attachmentsOf(
    await dispatchNativePluginContent(
      { ...options, binding: metadata },
      { kind: "attachment-metadata", messageId: String(user.info.id) },
    ),
  );
  assert.equal(attachments.attachments.length, 1);
});

test("session.read or another target does not imply a content read", async () => {
  const host = createHost();
  const user = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const source = fakeSource({ messages: [user] });
  const asset = fakeAssetPort({ bytes: new Uint8Array([1, 2, 3, 4]) });
  const { calls, port } = recordingAuthority(host.authority);

  // session.read、session.list 与 legacy kind 都不是内容能力。
  const nonContentTargets: Array<{ target: NativePluginGrantTarget; scope: NativePluginScope }> = [
    { scope: SESSION_SCOPE, target: SESSION_READ },
    { scope: WORKSPACE_SCOPE, target: SESSION_LIST },
    { scope: SESSION_SCOPE, target: LEGACY_ASK },
  ];
  for (const { scope, target } of nonContentTargets) {
    const binding = issue(host, { scope, target });
    await assert.rejects(
      dispatchNativePluginContent(
        { attachments: asset.port, authority: port, binding, source: source.source },
        { attachmentId: "reference", kind: "attachment-bytes", limit: 4, offset: 0 },
      ),
      expectDispatchError("content_capability_invalid"),
    );
  }
  // 伪造的旧契约版本同样不接受。
  const current = issue(host, { target: contentTarget("attachment-metadata") });
  await assert.rejects(
    dispatchNativePluginContent(
      {
        attachments: asset.port,
        authority: port,
        binding: { ...current, target: { ...current.target, version: 2 } },
        source: source.source,
      },
      { kind: "attachment-metadata", messageId: String(user.info.id) },
    ),
    expectDispatchError("content_capability_invalid"),
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(source.calls, []);
  assert.deepEqual(asset.calls, []);
});

test("attachments are read through the bound port only, with the requested range", async () => {
  const host = createHost();
  const bindings = contentBindings(host);
  const user = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const source = fakeSource({ messages: [user] });
  const asset = fakeAssetPort({ bytes: new Uint8Array([5, 6, 7, 8]), mediaType: "image/png" });
  const listed = attachmentsOf(
    await dispatchNativePluginContent(
      { attachments: asset.port, authority: host.authority, binding: bindings["attachment-metadata"], source: source.source },
      { kind: "attachment-metadata", messageId: String(user.info.id) },
    ),
  );
  const chunk = chunkOf(
    await dispatchNativePluginContent(
      { attachments: asset.port, authority: host.authority, binding: bindings["attachment-bytes"], source: source.source },
      {
        attachmentId: listed.attachments[0]!.attachmentId,
        kind: "attachment-bytes",
        limit: 2,
        offset: 2,
      },
    ),
  );
  assert.deepEqual([...Buffer.from(chunk.bytesBase64, "base64")], [7, 8]);
  // 端口只拿到投影里证明过的 ref、mime 与本次上限，不拿到路径。
  assert.equal(asset.calls.length, 1);
  assert.equal(asset.calls[0]!.maxBytes, PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes);
  assert.deepEqual(
    Object.keys(asset.calls[0]!).toSorted(),
    ["attachmentIndex", "maxBytes", "messageId", "mime", "ref", "sessionId"],
  );
});

// ---- 严格输入 ----

test("identity fields in the payload are refused before any authorization or read", async () => {
  const host = createHost();
  const binding = issue(host, { target: contentTarget("attachment-metadata") });
  const user = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const source = fakeSource({ messages: [user] });
  const asset = fakeAssetPort({ bytes: new Uint8Array([1]) });
  const { calls, port } = recordingAuthority(host.authority);
  const options = { attachments: asset.port, authority: port, binding, source: source.source };

  const payloads: unknown[] = [
    undefined,
    null,
    "attachment-metadata",
    [],
    {},
    { kind: "content" },
    { kind: "attachment-metadata" },
    { kind: "attachment-metadata", messageId: "" },
    { kind: "attachment-metadata", messageId: "m".repeat(513) },
    { kind: "attachment-metadata", messageId: "msg-1", sessionId: OTHER_SESSION_ID },
    { kind: "attachment-metadata", messageId: "msg-1", workspaceKey: OTHER_WORKSPACE },
    { kind: "attachment-metadata", messageId: "msg-1", workspacePath: OTHER_WORKSPACE },
    { kind: "attachment-metadata", messageId: "msg-1", pluginId: OTHER_PLUGIN_ID },
    { kind: "attachment-metadata", messageId: "msg-1", attachmentId: "reference" },
    { kind: "attachment-metadata", messageId: "msg-1", capability: "session.read" },
    { attachmentId: "reference", kind: "attachment-preview", limit: 4, offset: 0, mime: "image/png" },
    { attachmentId: "reference", kind: "attachment-bytes", limit: 4, offset: 0, path: "/tmp/a" },
    { kind: "tool-metadata", messageId: "msg-1", toolCallId: "reference" },
    { kind: "tool-input" },
    { kind: "tool-input", toolCallId: "reference", sessionPath: "/tmp/a" },
    { kind: "tool-result", toolCallId: "reference", sessionId: SESSION_ID },
  ];

  for (const payload of payloads) {
    await assert.rejects(
      dispatchNativePluginContent(options, payload),
      expectDispatchError("content_request_invalid"),
    );
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(source.calls, []);
  assert.deepEqual(asset.calls, []);
});

test("out-of-range chunk requests are refused at the payload boundary", async () => {
  const host = createHost();
  const binding = issue(host, { target: contentTarget("attachment-bytes") });
  const source = fakeSource({ messages: [userMessage([filePart("part-image", { sizeBytes: 4 })])] });
  const asset = fakeAssetPort({ bytes: new Uint8Array([1]) });
  const options = { attachments: asset.port, authority: host.authority, binding, source: source.source };

  const payloads: unknown[] = [
    { attachmentId: "reference", kind: "attachment-bytes", limit: 0, offset: 0 },
    {
      attachmentId: "reference",
      kind: "attachment-bytes",
      limit: NATIVE_PLUGIN_CONTENT_MAX_CHUNK_BYTES + 1,
      offset: 0,
    },
    { attachmentId: "reference", kind: "attachment-bytes", limit: 4, offset: -1 },
    { attachmentId: "reference", kind: "attachment-bytes", limit: 4, offset: 1.5 },
    { attachmentId: "reference", kind: "attachment-bytes", limit: "4", offset: 0 },
    { attachmentId: "reference", kind: "attachment-preview", limit: 4, offset: 0, sessionId: "s" },
  ];
  for (const payload of payloads) {
    await assert.rejects(
      dispatchNativePluginContent(options, payload),
      expectDispatchError("content_request_invalid"),
    );
  }
  assert.deepEqual(source.calls, []);
  assert.deepEqual(asset.calls, []);
});

// ---- 作用域 ----

test("a binding without a session scope cannot read content", async () => {
  const host = createHost();
  const source = fakeSource({ messages: [userMessage([filePart("part-image")])] });

  // 能力对，但作用域不是带会话与工作区的会话作用域。授权签发本身就拒绝这种组合，
  // 因此用已签发绑定的伪造作用域证明派发器在复核之前就按作用域拒绝。
  const capability = contentTarget("tool-input");
  const workspaceBinding = { ...issue(host, { target: capability }), scope: WORKSPACE_SCOPE };
  await assert.rejects(
    dispatchNativePluginContent(
      { authority: host.authority, binding: workspaceBinding, source: source.source },
      { kind: "tool-input", toolCallId: "reference" },
    ),
    expectDispatchError("content_scope_invalid"),
  );

  const binding = issue(host, { target: capability });
  const forgedScopes: NativePluginScope[] = [
    { kind: "session", sessionId: SESSION_ID },
    { kind: "session", workspaceKey: " " },
    { kind: "resource", workspaceKey: WORKSPACE, resourceRef: "selection" },
  ];
  for (const scope of forgedScopes) {
    await assert.rejects(
      dispatchNativePluginContent(
        { authority: host.authority, binding: { ...binding, scope }, source: source.source },
        { kind: "tool-input", toolCallId: "reference" },
      ),
      expectDispatchError("content_scope_invalid"),
    );
  }
  assert.deepEqual(source.calls, []);
});

// ---- 工作区核对 ----

test("a session outside the bound workspace is refused before the body read", async () => {
  const host = createHost();
  const binding = issue(host, { target: contentTarget("attachment-metadata") });

  const outside = fakeSource({
    messages: [userMessage([filePart("part-image")])],
    session: sessionInfo({ directory: OTHER_WORKSPACE }),
  });
  await assert.rejects(
    dispatchNativePluginContent(
      { authority: host.authority, binding, source: outside.source },
      { kind: "attachment-metadata", messageId: "msg-1" },
    ),
    expectDispatchError("content_workspace_mismatch"),
  );
  assert.deepEqual(outside.calls, ["getSession"]);

  // 远端会话以身份隔离：目录字符串与绑定工作区相同也不认亲。
  const remote = fakeSource({
    messages: [userMessage([filePart("part-image")])],
    session: sessionInfo({ workspaceID: "remote:wsl:ubuntu:/work/app" as WorkspaceId }),
  });
  await assert.rejects(
    dispatchNativePluginContent(
      { authority: host.authority, binding, source: remote.source },
      { kind: "attachment-metadata", messageId: "msg-1" },
    ),
    expectDispatchError("content_workspace_mismatch"),
  );
  assert.deepEqual(remote.calls, ["getSession"]);

  // 三个字段都没有可用 key：无法证明归属，fail closed 且不读正文。
  const unverifiable = fakeSource({
    messages: [userMessage([filePart("part-image")])],
    session: sessionInfo({ directory: "", path: "" }),
  });
  await assert.rejects(
    dispatchNativePluginContent(
      { authority: host.authority, binding, source: unverifiable.source },
      { kind: "attachment-metadata", messageId: "msg-1" },
    ),
    expectDispatchError("content_workspace_unverifiable"),
  );
  assert.deepEqual(unverifiable.calls, ["getSession"]);
});

// ---- 旧引用失效 ----

test("references issued before a rewind are no longer bound to the session", async () => {
  const host = createHost();
  const bindings = contentBindings(host);
  const kept = assistantMessage([textPart("kept answer")]);
  const droppedAttachment = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const droppedTool = assistantMessage([toolPart("part-tool")]);
  const cut = assistantMessage([textPart("cut answer")]);
  const rewind: SessionRevert = {
    branchCutAfterMessageID: cut.info.id,
    branchGeneration: 1,
    keptMessageIDs: [kept.info.id],
    messageID: droppedAttachment.info.id,
    targetMessageID: droppedAttachment.info.id,
  };
  const source = fakeSource({ messages: [kept, droppedAttachment, droppedTool, cut] });
  const asset = fakeAssetPort({ bytes: new Uint8Array([1, 2, 3, 4]) });
  const options = { attachments: asset.port, authority: host.authority, source: source.source };

  const listed = attachmentsOf(
    await dispatchNativePluginContent(
      { ...options, binding: bindings["attachment-metadata"] },
      { kind: "attachment-metadata", messageId: String(droppedAttachment.info.id) },
    ),
  );
  const attachmentId = listed.attachments[0]!.attachmentId;
  const toolCalls = toolCallsOf(
    await dispatchNativePluginContent(
      { ...options, binding: bindings["tool-metadata"] },
      { kind: "tool-metadata", messageId: String(droppedTool.info.id) },
    ),
  );
  const toolCallId = toolCalls.toolCalls[0]!.toolCallId;

  // rewind 提交：消息离开活跃分支，之前签发的引用不再属于当前投影。
  source.setSession(sessionInfo({ revert: rewind }));

  await assert.rejects(
    dispatchNativePluginContent(
      { ...options, binding: bindings["attachment-bytes"] },
      { attachmentId, kind: "attachment-bytes", limit: 4, offset: 0 },
    ),
    expectCode("content_reference_not_bound"),
  );
  await assert.rejects(
    dispatchNativePluginContent(
      { ...options, binding: bindings["attachment-metadata"] },
      { kind: "attachment-metadata", messageId: String(droppedAttachment.info.id) },
    ),
    expectCode("content_message_not_found"),
  );
  await assert.rejects(
    dispatchNativePluginContent(
      { ...options, binding: bindings["tool-input"] },
      { kind: "tool-input", toolCallId },
    ),
    expectCode("content_reference_not_bound"),
  );
  await assert.rejects(
    dispatchNativePluginContent(
      { ...options, binding: bindings["tool-result"] },
      { kind: "tool-result", toolCallId },
    ),
    expectCode("content_reference_not_bound"),
  );
  // 越界引用与失效引用都不触及资产端口。
  assert.deepEqual(asset.calls, []);
});

test("references from another session cannot be read through this binding", async () => {
  const host = createHost();
  const assistant = assistantMessage([toolPart("part-tool")]);
  const source = fakeSource({ messages: [assistant] });
  const toolCalls = toolCallsOf(
    await dispatchNativePluginContent(
      { authority: host.authority, binding: issue(host, { target: contentTarget("tool-metadata") }), source: source.source },
      { kind: "tool-metadata", messageId: String(assistant.info.id) },
    ),
  ).toolCalls;
  const toolCallId = toolCalls[0]!.toolCallId;

  // 同一工作区的另一个会话：引用可解码，但它不属于该会话的投影。
  const otherSource = fakeSource({
    messages: [assistant],
    session: sessionInfo({ id: OTHER_SESSION_ID }),
  });
  const otherHost = createHost();
  const otherBindings = contentBindings(otherHost, OTHER_SESSION_SCOPE);
  await assert.rejects(
    dispatchNativePluginContent(
      { authority: otherHost.authority, binding: otherBindings["tool-result"], source: otherSource.source },
      { kind: "tool-result", toolCallId },
    ),
    expectCode("content_reference_not_bound"),
  );
});

// ---- 撤权与换代 ----

test("a revocation before the read refuses the request without reading", async () => {
  const host = createHost();
  const binding = issue(host, { target: contentTarget("attachment-metadata") });
  host.state.current = grants({ ui: [], uiEpoch: 4 });
  const source = fakeSource({ messages: [userMessage([filePart("part-image")])] });

  await assert.rejects(
    dispatchNativePluginContent(
      { authority: host.authority, binding, source: source.source },
      { kind: "attachment-metadata", messageId: "msg-1" },
    ),
    expectCode("plugin_authority_revoked"),
  );
  assert.deepEqual(source.calls, []);
});

test("a revocation during the asynchronous read is not delivered", async () => {
  const host = createHost();
  const binding = issue(host, { target: contentTarget("attachment-metadata") });
  const user = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const source = fakeSource({
    beforeMessages: () => {
      // 读取开始后撤权：本次读取已经发生，但投影后的复核必须失败。
      host.state.current = grants({ ui: [], uiEpoch: 4 });
    },
    messages: [user],
  });

  await assert.rejects(
    dispatchNativePluginContent(
      { authority: host.authority, binding, source: source.source },
      { kind: "attachment-metadata", messageId: String(user.info.id) },
    ),
    expectCode("plugin_authority_revoked"),
  );
  assert.deepEqual(source.calls, ["getSession", "messages"]);
});

test("a client attachment generation change during the read is not delivered", async () => {
  const host = createHost();
  const bindings = contentBindings(host);
  const user = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const source = fakeSource({ messages: [user] });
  const listed = attachmentsOf(
    await dispatchNativePluginContent(
      { authority: host.authority, binding: bindings["attachment-metadata"], source: source.source },
      { kind: "attachment-metadata", messageId: String(user.info.id) },
    ),
  );
  const asset = fakeAssetPort({
    beforeReturn: () => {
      // 同一连接重连换代：旧绑定的附件不再是当前代次。
      host.authority.attachClient({
        attachmentId: "attachment-1",
        kind: "desktop",
        profile: "desktop-continuous",
        workspaceKey: WORKSPACE,
      });
    },
    bytes: new Uint8Array([1, 2, 3, 4]),
  });

  await assert.rejects(
    dispatchNativePluginContent(
      { attachments: asset.port, authority: host.authority, binding: bindings["attachment-bytes"], source: source.source },
      {
        attachmentId: listed.attachments[0]!.attachmentId,
        kind: "attachment-bytes",
        limit: 4,
        offset: 0,
      },
    ),
    expectCode("plugin_authority_attachment"),
  );
  assert.equal(asset.calls.length, 1);
});

// ---- 取消 ----

test("an aborted request neither reads nor delivers", async () => {
  const host = createHost();
  const user = userMessage([filePart("part-image", { sizeBytes: 4 })]);
  const source = fakeSource({ messages: [user] });
  const asset = fakeAssetPort({ bytes: new Uint8Array([1, 2, 3, 4]) });
  const { calls, port } = recordingAuthority(host.authority);
  const metadataBinding = issue(host, { target: contentTarget("attachment-metadata") });

  const before = new AbortController();
  before.abort();
  await assert.rejects(
    dispatchNativePluginContent(
      {
        attachments: asset.port,
        authority: port,
        binding: metadataBinding,
        signal: before.signal,
        source: source.source,
      },
      { kind: "attachment-metadata", messageId: String(user.info.id) },
    ),
    isAbortError,
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(source.calls, []);
  assert.deepEqual(asset.calls, []);

  // 异步资产读取期间取消：已开始的读取原地完成，迟到的分片不交付。
  const duringBytes = new AbortController();
  const cancellingAsset = fakeAssetPort({
    beforeReturn: () => duringBytes.abort(),
    bytes: new Uint8Array([1, 2, 3, 4]),
  });
  const listed = attachmentsOf(
    await dispatchNativePluginContent(
      { authority: host.authority, binding: metadataBinding, source: source.source },
      { kind: "attachment-metadata", messageId: String(user.info.id) },
    ),
  );
  await assert.rejects(
    dispatchNativePluginContent(
      {
        attachments: cancellingAsset.port,
        authority: host.authority,
        binding: issue(host, { target: contentTarget("attachment-bytes") }),
        signal: duringBytes.signal,
        source: source.source,
      },
      {
        attachmentId: listed.attachments[0]!.attachmentId,
        kind: "attachment-bytes",
        limit: 4,
        offset: 0,
      },
    ),
    isAbortError,
  );
  assert.equal(cancellingAsset.calls.length, 1);

  // 会话正文读取期间取消：投影后的检查点失败。
  const duringMessages = new AbortController();
  const cancelled = fakeSource({
    beforeMessages: () => duringMessages.abort(),
    messages: [user],
  });
  await assert.rejects(
    dispatchNativePluginContent(
      {
        authority: host.authority,
        binding: issue(host, { target: contentTarget("tool-metadata") }),
        signal: duringMessages.signal,
        source: cancelled.source,
      },
      { kind: "tool-metadata", messageId: String(user.info.id) },
    ),
    isAbortError,
  );
  assert.deepEqual(cancelled.calls, ["getSession", "messages"]);
});

// ---- 诊断不含载荷值 ----

test("dispatch errors never echo payload values", async () => {
  const host = createHost();
  const binding = issue(host, { target: contentTarget("attachment-metadata") });
  const source = fakeSource({ messages: [userMessage([filePart("part-image")])] });
  const secrets = ["msg-SECRET", "session-SECRET", "SECRET-PATH", "SECRET-PLUGIN", "ref-SECRET"];

  const invalid = [
    { kind: "attachment-metadata", messageId: secrets[0], sessionId: secrets[1] },
    { kind: "attachment-metadata", messageId: secrets[0], workspacePath: secrets[2] },
    { kind: "attachment-metadata", messageId: secrets[0], pluginId: secrets[3] },
    { attachmentId: secrets[4], kind: "attachment-bytes", limit: 4, offset: 0, sessionId: secrets[1] },
    { kind: "tool-input", toolCallId: secrets[4], workspaceKey: secrets[2] },
  ];
  for (const payload of invalid) {
    await assert.rejects(
      dispatchNativePluginContent(
        { authority: host.authority, binding, source: source.source },
        payload,
      ),
      (error: unknown) => {
        assert.ok(error instanceof NativePluginContentDispatchError);
        for (const secret of secrets) {
          assert.equal(
            error.message.includes(secret),
            false,
            `${secret} must not appear in ${error.message}`,
          );
        }
        return true;
      },
    );
  }

  // 能力不匹配同样不回显选择器值或绑定目标。
  await assert.rejects(
    dispatchNativePluginContent(
      { authority: host.authority, binding, source: source.source },
      { kind: "tool-input", toolCallId: secrets[4] },
    ),
    (error: unknown) => {
      assert.ok(error instanceof NativePluginContentDispatchError);
      assert.equal(error.code, "content_capability_invalid");
      assert.equal(error.message.includes(secrets[4]), false);
      return true;
    },
  );
});

test("byte reads without an attachment port fail closed", async () => {
  const host = createHost();
  const binding = issue(host, { target: contentTarget("attachment-bytes") });
  const source = fakeSource({ messages: [userMessage([filePart("part-image")])] });
  await assert.rejects(
    dispatchNativePluginContent(
      { authority: host.authority, binding, source: source.source },
      { attachmentId: "reference", kind: "attachment-bytes", limit: 4, offset: 0 },
    ),
    expectDispatchError("content_asset_unavailable"),
  );
});