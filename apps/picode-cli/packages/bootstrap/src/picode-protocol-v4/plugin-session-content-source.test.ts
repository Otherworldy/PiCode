// OpenSpec 3.4 内容源的生产形状验收：真实 `SqliteSessionStore`（只写会话元数据，与 Host
// 落盘一致）+ 真实 `HostSessionRegistry`（工作区限定 JSONL 读口）+ 真实 `NativePluginAuthority`。
//
// 证明：
// - Pi 会话的附件元数据/字节与工具元数据/参数/结果都能读到（SQLite 里没有正文，旧接线
//   `source = deps.sessionStore` 对这些读取一律 `content_message_not_found`）；
// - 消息 id 与 3.3 历史发布给插件的 `entityId` 相同，`session.read` 得到的 id 可直接使用；
// - 引用稳定（重复读取同一 attachmentId / toolCallId）且分支切换后旧引用失效；
// - 导入转录与 rewind 收口仍以持久消息为准，与 3.3 历史同源；
// - 结果不含资产 ref、转录路径或工作区路径；归属校验先于转录读取。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SqliteSessionStore } from "@picode/adapters/storage";
import type {
  MessageId,
  MessagePart,
  MessageWithParts,
  ProjectId,
  SessionId,
  WorkspaceId,
} from "@picode/contracts";
import {
  HostSessionRegistry,
  NativePluginAuthority,
  type NativePluginAuthoritySource,
  type NativePluginBinding,
  type NativePluginGrantTarget,
  type NativePluginScope,
} from "@picode/pi-host";
import {
  dispatchNativePluginContent,
  NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS,
} from "./native-plugin-content-dispatch.js";
import { dispatchNativePluginHistory } from "./native-plugin-history-dispatch.js";
import type { PersistedSessionHistorySource } from "./plugin-session-history.js";
import type {
  PluginSessionAttachmentChunk,
  PluginSessionAttachmentContentPort,
  PluginSessionMessageAttachments,
  PluginSessionMessageToolCalls,
  PluginSessionToolInput,
  PluginSessionToolResult,
} from "./plugin-session-content.js";
import {
  createSessionContentSource,
  projectPiTranscriptMessages,
} from "./plugin-session-content-source.js";

const BASE = process.platform === "win32" ? "D:/tmp" : tmpdir();
const WORKSPACE = process.platform === "win32" ? "D:/work/app" : "/work/app";
const OTHER_WORKSPACE = process.platform === "win32" ? "D:/work/other" : "/work/other";
const SESSION_ID = "pi-session-1" as SessionId;
const PROJECT_ID = "pi-project" as ProjectId;
const PLUGIN_ID = "sample@fixture-market";
const OTHER_PLUGIN_ID = "other@fixture-market";
const DIGEST = "d".repeat(64);
const IMAGE_NAME = "shot.png";
const IMAGE_BYTES = "png-bytes";
const NOTE_NAME = "notes.txt";
const NOTE_BYTES = "note-body";

// ---- 真实授权（可控库存） ----

function createAuthority(input?: { workspaceKey?: string }) {
  const workspaceKey = input?.workspaceKey ?? WORKSPACE;
  const source: NativePluginAuthoritySource = {
    hostId: "host-a",
    read: (query) => ({
      epoch: 3,
      granted: query.workspaceKey === workspaceKey,
      installDigest: DIGEST,
      installIdentity: "identity-1",
      pluginId: query.pluginId,
      viewId: `identity-1:${DIGEST}`,
    }),
  };
  return new NativePluginAuthority(source);
}

function grantBinding(
  authority: NativePluginAuthority,
  target: NativePluginGrantTarget,
  scope: NativePluginScope,
): NativePluginBinding {
  const attachment = authority.attachClient({
    attachmentId: `attachment-${target.id}`,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: scope.workspaceKey ?? WORKSPACE,
  });
  if (!authority.readLease(scope)) authority.acquireLease({ ownerId: "session-host", scope });
  return authority.issueBinding({
    attachmentId: attachment.attachmentId,
    pluginId: PLUGIN_ID,
    scope,
    target,
  });
}

function issue(
  authority: NativePluginAuthority,
  kind: keyof typeof NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS,
  scope: NativePluginScope = SCOPE,
): NativePluginBinding {
  return grantBinding(
    authority,
    {
      family: "capability",
      id: NATIVE_PLUGIN_CONTENT_CAPABILITY_IDS[kind],
      version: 1,
    },
    scope,
  );
}

const SESSION_READ: NativePluginGrantTarget = { family: "capability", id: "session.read", version: 1 };

const SCOPE: NativePluginScope = {
  kind: "session",
  sessionId: SESSION_ID,
  workspaceKey: WORKSPACE,
};

// ---- 真实存储 + 真实 Pi 转录 ----

interface Harness {
  root: string;
  store: SqliteSessionStore;
  registry: HostSessionRegistry;
  transcriptPath: string;
  imagePath: string;
  notePath: string;
  /** 与生产一致的资产端口：按投影里的 ref 读字节，路径不出现在 DTO。 */
  attachments: PluginSessionAttachmentContentPort & { reads: string[] };
}

function entries(lines: unknown[]): string {
  return lines.map((line) => JSON.stringify(line)).join("\n");
}

function piUser(input: {
  id: string;
  parentId: string | null;
  text: string;
  attachments?: Array<{ ref: string; fileName: string; mime: string; bytes: number }>;
}) {
  return {
    id: input.id,
    message: {
      content: [{ text: input.text, type: "text" }],
      role: "user",
      ...(input.attachments
        ? {
            picodeInput: {
              attachments: input.attachments,
              clientId: "client-1",
              sourceCommandId: `command-${input.id}`,
            },
          }
        : {}),
    },
    parentId: input.parentId,
    timestamp: "2026-03-01T00:00:01Z",
    type: "message",
  };
}

function piAssistant(input: { id: string; parentId: string; toolCalls: Array<Record<string, unknown>> }) {
  return {
    id: input.id,
    message: {
      content: [{ text: "checking", type: "text" }, ...input.toolCalls],
      role: "assistant",
    },
    parentId: input.parentId,
    timestamp: "2026-03-01T00:00:02Z",
    type: "message",
  };
}

function piToolResult(input: { id: string; parentId: string; toolCallId: string; text: string; isError?: boolean }) {
  return {
    id: input.id,
    message: {
      content: [{ text: input.text, type: "text" }],
      isError: input.isError === true,
      role: "toolResult",
      toolCallId: input.toolCallId,
      toolName: "read",
    },
    parentId: input.parentId,
    timestamp: "2026-03-01T00:00:03Z",
    type: "message",
  };
}

/** 主分支：user-1 → user-old → assistant-old → result-old；`user-new` 是待切换的另一分支。 */
function mainBranchTranscript(input: { imagePath: string; notePath: string }): string {
  return entries([
    { cwd: WORKSPACE, id: SESSION_ID, timestamp: "2026-03-01T00:00:00Z", type: "session" },
    piUser({
      attachments: [
        { bytes: IMAGE_BYTES.length, fileName: IMAGE_NAME, mime: "image/png", ref: input.imagePath },
      ],
      id: "user-1",
      parentId: null,
      text: "look at this",
    }),
    piUser({ id: "user-new", parentId: "user-1", text: "other branch" }),
    piUser({
      attachments: [
        { bytes: NOTE_BYTES.length, fileName: NOTE_NAME, mime: "text/plain", ref: input.notePath },
      ],
      id: "user-old",
      parentId: "user-1",
      text: "and this",
    }),
    piAssistant({
      id: "assistant-old",
      parentId: "user-old",
      toolCalls: [{ arguments: { path: `${WORKSPACE}/a.ts` }, id: "call-1", name: "read", type: "toolCall" }],
    }),
    piToolResult({ id: "result-old", parentId: "assistant-old", text: "file body", toolCallId: "call-1" }),
  ]);
}

/** 切到 `user-new`：`user-old` / `assistant-old` / `result-old` 离开活跃分支。 */
function switchedBranchTranscript(input: { imagePath: string; notePath: string }): string {
  return entries([
    { cwd: WORKSPACE, id: SESSION_ID, timestamp: "2026-03-01T00:00:00Z", type: "session" },
    piUser({
      attachments: [
        { bytes: IMAGE_BYTES.length, fileName: IMAGE_NAME, mime: "image/png", ref: input.imagePath },
      ],
      id: "user-1",
      parentId: null,
      text: "look at this",
    }),
    piUser({
      attachments: [
        { bytes: NOTE_BYTES.length, fileName: NOTE_NAME, mime: "text/plain", ref: input.notePath },
      ],
      id: "user-old",
      parentId: "user-1",
      text: "and this",
    }),
    piAssistant({
      id: "assistant-old",
      parentId: "user-old",
      toolCalls: [{ arguments: { path: `${WORKSPACE}/a.ts` }, id: "call-1", name: "read", type: "toolCall" }],
    }),
    piToolResult({ id: "result-old", parentId: "assistant-old", text: "file body", toolCallId: "call-1" }),
    piUser({ id: "user-new", parentId: "user-1", text: "other branch" }),
  ]);
}

async function createHarness(t: { after: (fn: () => Promise<void>) => void }): Promise<Harness> {
  await mkdir(BASE, { recursive: true });
  const root = await mkdtemp(join(BASE, "picode-content-source-"));
  const store = new SqliteSessionStore({ dbPath: join(root, "sessions.db") });
  // Host 打开 Pi 会话时只写会话元数据（`persistHostedSession`），不写消息。
  await store.createSession({
    directory: WORKSPACE,
    id: SESSION_ID,
    path: WORKSPACE,
    projectID: PROJECT_ID,
    slug: "pi-session-1",
    title: "Pi session",
    version: "1",
    workspaceID: WORKSPACE as WorkspaceId,
  });
  const workspaceDir = join(root, "pi-host-sessions", Buffer.from(WORKSPACE).toString("base64url"));
  await mkdir(workspaceDir, { recursive: true });
  const imagePath = join(root, IMAGE_NAME);
  const notePath = join(root, NOTE_NAME);
  await writeFile(imagePath, IMAGE_BYTES);
  await writeFile(notePath, NOTE_BYTES);
  const transcriptPath = join(workspaceDir, `${SESSION_ID}.jsonl`);
  await writeFile(transcriptPath, mainBranchTranscript({ imagePath, notePath }));
  const registry = new HostSessionRegistry({
    createSession: async () => {
      throw new Error("content reads must not start Pi");
    },
    nativeSessionsRoot: join(root, "unused"),
    storageRoot: root,
  });
  const reads: string[] = [];
  const attachments: Harness["attachments"] = {
    reads,
    async read(asset) {
      reads.push(asset.attachmentIndex.toString());
      return { bytes: await readFile(asset.ref), mediaType: asset.mime };
    },
  };
  t.after(async () => {
    store.close();
    await rm(root, { force: true, recursive: true });
  });
  return { attachments, imagePath, notePath, registry, root, store, transcriptPath };
}

function sourceOf(harness: Harness): PersistedSessionHistorySource {
  return createSessionContentSource({
    readPiTranscript: harness.registry.readScopedSessionHistory.bind(harness.registry),
    store: harness.store,
  });
}

async function content(
  harness: Harness,
  binding: NativePluginBinding,
  payload: unknown,
  authority: NativePluginAuthority,
) {
  return dispatchNativePluginContent(
    {
      attachments: harness.attachments,
      authority,
      binding,
      source: sourceOf(harness),
    },
    payload,
  );
}

// ---- 用例 ----

test("a real Pi transcript serves attachments and tools through the content source", async (t) => {
  const harness = await createHarness(t);
  const authority = createAuthority();

  const listed = (await content(
    harness,
    issue(authority, "attachment-metadata", SCOPE),
    { kind: "attachment-metadata", messageId: "user-1" },
    authority,
  )) as { attachments: PluginSessionMessageAttachments; kind: "attachment-metadata" };
  assert.equal(listed.kind, "attachment-metadata");
  assert.equal(listed.attachments.sessionId, SESSION_ID);
  assert.equal(listed.attachments.messageId, "user-1");
  assert.equal(listed.attachments.totalAttachments, 1);
  const [image] = listed.attachments.attachments;
  assert.ok(image);
  assert.equal(image.fileName, IMAGE_NAME);
  assert.equal(image.mime, "image/png");
  assert.equal(image.kind, "image");
  assert.equal(image.sizeBytes, IMAGE_BYTES.length);
  assert.equal(image.sha256, null);
  assert.equal(image.previewAvailable, true);
  assert.equal(image.owner.kind, "message");

  // 资产 ref、转录路径与工作区路径都不进结果。
  const serialized = JSON.stringify(listed);
  for (const secret of [harness.imagePath, harness.root, WORKSPACE]) {
    assert.equal(serialized.includes(secret), false, `metadata leaked ${secret}`);
  }

  const chunk = (await content(
    harness,
    issue(authority, "attachment-bytes", SCOPE),
    { attachmentId: image.attachmentId, kind: "attachment-bytes", limit: 64, offset: 0 },
    authority,
  )) as { chunk: PluginSessionAttachmentChunk; kind: "attachment-bytes" };
  assert.equal(chunk.kind, "attachment-bytes");
  assert.equal(Buffer.from(chunk.chunk.bytesBase64, "base64").toString("utf8"), IMAGE_BYTES);
  assert.equal(chunk.chunk.byteLength, IMAGE_BYTES.length);
  assert.equal(chunk.chunk.totalBytes, IMAGE_BYTES.length);
  assert.equal(chunk.chunk.nextOffset, null);
  assert.equal(JSON.stringify(chunk).includes(harness.imagePath), false);

  // 引用稳定：同一转录重复读取得到同一 attachmentId。
  const again = (await content(
    harness,
    issue(authority, "attachment-metadata", SCOPE),
    { kind: "attachment-metadata", messageId: "user-1" },
    authority,
  )) as { attachments: PluginSessionMessageAttachments };
  assert.equal(again.attachments.attachments[0]?.attachmentId, image.attachmentId);

  const tools = (await content(
    harness,
    issue(authority, "tool-metadata", SCOPE),
    { kind: "tool-metadata", messageId: "assistant-old" },
    authority,
  )) as { kind: "tool-metadata"; toolCalls: PluginSessionMessageToolCalls };
  assert.equal(tools.kind, "tool-metadata");
  assert.equal(tools.toolCalls.totalToolCalls, 1);
  const [call] = tools.toolCalls.toolCalls;
  assert.ok(call);
  assert.equal(call.tool, "read");
  assert.equal(call.status, "completed");
  assert.equal(call.resultAvailable, true);
  // 元数据不含参数与输出。
  const toolWire = JSON.stringify(tools);
  assert.equal(toolWire.includes("file body"), false);
  assert.equal(toolWire.includes("a.ts"), false);

  const input = (await content(
    harness,
    issue(authority, "tool-input", SCOPE),
    { kind: "tool-input", toolCallId: call.toolCallId },
    authority,
  )) as { input: PluginSessionToolInput; kind: "tool-input" };
  assert.equal(input.kind, "tool-input");
  assert.deepEqual(input.input.input, { path: `${WORKSPACE}/a.ts` });
  assert.equal(input.input.truncated, false);
  assert.equal(input.input.messageId, "assistant-old");

  const result = (await content(
    harness,
    issue(authority, "tool-result", SCOPE),
    { kind: "tool-result", toolCallId: call.toolCallId },
    authority,
  )) as { kind: "tool-result"; result: PluginSessionToolResult };
  assert.equal(result.kind, "tool-result");
  assert.equal(result.result.output, "file body");
  assert.equal(result.result.truncated, false);
});

test("message ids published by session.read address the same Pi messages", async (t) => {
  const harness = await createHarness(t);
  const authority = createAuthority();
  const history = await dispatchNativePluginHistory(
    {
      authority,
      binding: grantBinding(authority, SESSION_READ, SCOPE),
      readPiHistory: harness.registry.readScopedSessionHistory.bind(harness.registry),
      source: harness.store,
    },
    { kind: "page" },
  );
  assert.equal(history.kind, "page");
  const entries = history.kind === "page" ? history.page.entries : [];
  assert.deepEqual(
    entries.map((entry) => [entry.messageId, entry.role]),
    [
      ["user-1", "user"],
      ["user-old", "user"],
      ["assistant-old", "assistant"],
    ],
  );

  // 每个发布的 id 都能用于内容读取（正文为空的 user-new 不在历史里，也不可寻址）。
  for (const entry of entries) {
    const payload =
      entry.role === "user"
        ? { kind: "attachment-metadata", messageId: entry.messageId }
        : { kind: "tool-metadata", messageId: entry.messageId };
    const binding = issue(
      authority,
      entry.role === "user" ? "attachment-metadata" : "tool-metadata",
      SCOPE,
    );
    const result = await content(harness, binding, payload, authority);
    assert.ok(result.kind === "attachment-metadata" || result.kind === "tool-metadata");
  }
});

test("a branch switch invalidates old Pi references before any asset read", async (t) => {
  const harness = await createHarness(t);
  const authority = createAuthority();
  const listed = (await content(
    harness,
    issue(authority, "attachment-metadata", SCOPE),
    { kind: "attachment-metadata", messageId: "user-old" },
    authority,
  )) as { attachments: PluginSessionMessageAttachments };
  const staleAttachmentId = listed.attachments.attachments[0]?.attachmentId;
  assert.ok(staleAttachmentId);
  const tools = (await content(
    harness,
    issue(authority, "tool-metadata", SCOPE),
    { kind: "tool-metadata", messageId: "assistant-old" },
    authority,
  )) as { toolCalls: PluginSessionMessageToolCalls };
  const staleToolCallId = tools.toolCalls.toolCalls[0]?.toolCallId;
  assert.ok(staleToolCallId);

  await writeFile(
    harness.transcriptPath,
    switchedBranchTranscript({ imagePath: harness.imagePath, notePath: harness.notePath }),
  );
  const readsBefore = harness.attachments.reads.length;
  await assert.rejects(
    () =>
      content(
        harness,
        issue(authority, "attachment-bytes", SCOPE),
        { attachmentId: staleAttachmentId, kind: "attachment-bytes", limit: 64, offset: 0 },
        authority,
      ),
    (error: { code?: string }) => error.code === "content_reference_not_bound",
  );
  assert.equal(harness.attachments.reads.length, readsBefore);
  await assert.rejects(
    () =>
      content(
        harness,
        issue(authority, "tool-input", SCOPE),
        { kind: "tool-input", toolCallId: staleToolCallId },
        authority,
      ),
    (error: { code?: string }) => error.code === "content_reference_not_bound",
  );

  // 新分支可见的消息仍可读，旧分支的正文也不再出现在投影里。
  const still = (await content(
    harness,
    issue(authority, "attachment-metadata", SCOPE),
    { kind: "attachment-metadata", messageId: "user-1" },
    authority,
  )) as { attachments: PluginSessionMessageAttachments };
  assert.equal(still.attachments.totalAttachments, 1);
  await assert.rejects(
    () =>
      content(
        harness,
        issue(authority, "attachment-metadata", SCOPE),
        { kind: "attachment-metadata", messageId: "assistant-old" },
        authority,
      ),
    (error: { code?: string }) => error.code === "content_message_not_found",
  );
});

test("an imported durable transcript wins over the Pi file, exactly like history", async (t) => {
  const harness = await createHarness(t);
  const authority = createAuthority();
  const durable = durableMessage(harness);
  await harness.store.saveMessage(durable.info);
  for (const part of durable.parts) await harness.store.savePart(part);

  // 历史与内容源同源：导入转录优先，Pi 条目 id 不再出现。
  const source = sourceOf(harness);
  const history = await dispatchNativePluginHistory(
    {
      authority,
      binding: grantBinding(authority, SESSION_READ, SCOPE),
      readPiHistory: harness.registry.readScopedSessionHistory.bind(harness.registry),
      source: harness.store,
    },
    { kind: "page" },
  );
  assert.equal(history.kind, "page");
  assert.deepEqual(
    history.kind === "page" ? history.page.entries.map((entry) => entry.messageId) : [],
    ["imported-user"],
  );

  const imported = (await dispatchNativePluginContent(
    {
      attachments: harness.attachments,
      authority,
      binding: issue(authority, "attachment-metadata", SCOPE),
      source,
    },
    { kind: "attachment-metadata", messageId: "imported-user" },
  )) as { attachments: PluginSessionMessageAttachments };
  assert.equal(imported.attachments.totalAttachments, 1);
  assert.equal(imported.attachments.attachments[0]?.fileName, NOTE_NAME);

  await assert.rejects(
    () =>
      dispatchNativePluginContent(
        {
          attachments: harness.attachments,
          authority,
          binding: issue(authority, "attachment-metadata", SCOPE),
          source,
        },
        { kind: "attachment-metadata", messageId: "user-1" },
      ),
    (error: { code?: string }) => error.code === "content_message_not_found",
  );
});

function durableMessage(harness: Harness): MessageWithParts {
  const parts: MessagePart[] = [
    {
      id: "imported-part" as MessagePart["id"],
      messageID: "imported-user" as MessageId,
      sessionID: SESSION_ID,
      text: "imported",
      type: "text",
    },
    {
      filename: NOTE_NAME,
      id: "imported-file" as MessagePart["id"],
      messageID: "imported-user" as MessageId,
      mime: "text/plain",
      sessionID: SESSION_ID,
      type: "file",
      url: harness.notePath,
    },
  ];
  return {
    info: {
      agent: "pi",
      id: "imported-user" as MessageId,
      metadata: { migrationSource: "share" },
      role: "user",
      sessionID: SESSION_ID,
      time: { created: 1_000 },
    },
    parts,
  };
}

test("ownership is checked before the transcript is read", async (t) => {
  const harness = await createHarness(t);
  let transcriptReads = 0;
  const source = createSessionContentSource({
    readPiTranscript: async (input) => {
      transcriptReads += 1;
      return harness.registry.readScopedSessionHistory(input);
    },
    store: harness.store,
  });
  // 授权与绑定都指向另一个工作区：派发器必须按会话自身的权威工作区拒绝。
  const authority = createAuthority({ workspaceKey: OTHER_WORKSPACE });

  // 工作区不一致：派发器在读取转录前拒绝。
  const mismatched = issue(authority, "attachment-metadata", {
    kind: "session",
    sessionId: SESSION_ID,
    workspaceKey: OTHER_WORKSPACE,
  });
  await assert.rejects(
    () =>
      dispatchNativePluginContent(
        { attachments: harness.attachments, authority, binding: mismatched, source },
        { kind: "attachment-metadata", messageId: "user-1" },
      ),
    (error: { code?: string }) => error.code === "content_workspace_mismatch",
  );
  assert.equal(transcriptReads, 0);

  // 远端工作区身份：没有可交付的本地转录，按没有可见内容结束，不读文件。
  const remote = `remote:wsl:Ubuntu:${WORKSPACE}`;
  await harness.store.createSession({
    directory: remote,
    id: "remote-session" as SessionId,
    path: remote,
    projectID: PROJECT_ID,
    slug: "remote-session",
    title: "Remote session",
    version: "1",
    workspaceID: remote as WorkspaceId,
  });
  const remoteSource = createSessionContentSource({
    readPiTranscript: async (input) => {
      transcriptReads += 1;
      return harness.registry.readScopedSessionHistory(input);
    },
    store: harness.store,
  });
  assert.deepEqual(await remoteSource.messages({ sessionID: "remote-session" as SessionId }), []);
  assert.equal(transcriptReads, 0);
});

test("the Pi projector keeps entry identity, is deterministic, and skips unattributable rows", () => {
  const fixture = entries([
    { cwd: WORKSPACE, id: SESSION_ID, timestamp: "2026-03-01T00:00:00Z", type: "session" },
    piUser({
      attachments: [
        { bytes: 3, fileName: "a.png", mime: "image/png", ref: "/tmp/a.png" },
        { bytes: 3, fileName: "", mime: "", ref: "  " },
      ],
      id: "user-1",
      parentId: null,
      text: "hi",
    }),
    // 没有 entry id 的消息没有可发布身份。
    { id: undefined, message: { content: "orphan", role: "user" }, parentId: "user-1", type: "message" },
    piAssistant({
      id: "assistant-1",
      parentId: "user-1",
      toolCalls: [
        { arguments: { command: "ls" }, id: "call-1", name: "bash", type: "toolCall" },
        { arguments: "not-an-object", id: "call-2", name: "read", type: "toolCall" },
      ],
    }),
    piToolResult({ id: "result-1", parentId: "assistant-1", text: "boom", toolCallId: "call-2", isError: true }),
    // bashExecution 记录没有 message_start：落成以自己 entry id 为身份的消息。
    {
      id: "bash-1",
      message: { command: "pwd", output: "/work/app", role: "bashExecution" },
      parentId: "result-1",
      timestamp: "2026-03-01T00:00:04Z",
      type: "message",
    },
    { customType: "picode-subagent-settlement", data: { status: "success", title: "x" }, id: "settle-1", parentId: "bash-1", type: "custom" },
  ]);

  const first = projectPiTranscriptMessages({ content: fixture, sessionId: String(SESSION_ID) });
  assert.deepEqual(
    first.map((message) => [String(message.info.id), message.info.role]),
    [
      ["user-1", "user"],
      ["assistant-1", "assistant"],
      ["bash-1", "assistant"],
    ],
  );
  // 空 ref 的附件不发布；有效附件 id 由（entry id，序号）确定。
  const userParts = first[0]?.parts ?? [];
  assert.deepEqual(
    userParts.map((part) => part.id),
    ["user-1:attachment:0"],
  );
  assert.deepEqual(
    (first[1]?.parts ?? []).map((part) => [String(part.type), String(part.id)]),
    [
      ["tool", "tool:call-1"],
      ["tool", "tool:call-2"],
    ],
  );
  const [completed, failed] = (first[1]?.parts ?? []) as Array<{ state: Record<string, unknown> }>;
  assert.equal(completed?.state["status"], "running");
  assert.deepEqual(completed?.state["input"], { command: "ls" });
  assert.equal(failed?.state["status"], "error");
  assert.equal(failed?.state["error"], "boom");
  assert.deepEqual(failed?.state["input"], {});
  assert.deepEqual(
    (first[2]?.parts ?? []).map((part) => {
      const state = part.state as { time?: unknown } & Record<string, unknown>;
      const { time: _time, ...rest } = state;
      return rest;
    }),
    [
      {
        input: { command: "pwd" },
        metadata: {},
        output: "/work/app",
        status: "completed",
        title: "",
      },
    ],
  );

  // 同一转录重复投影得到同样的身份与部件 id。
  const second = projectPiTranscriptMessages({ content: fixture, sessionId: String(SESSION_ID) });
  assert.deepEqual(
    second.map((message) => [String(message.info.id), message.parts.map((part) => part.id)]),
    first.map((message) => [String(message.info.id), message.parts.map((part) => part.id)]),
  );
});

test("plugin private metadata slices stay out of Pi content results", async (t) => {
  const harness = await createHarness(t);
  const authority = createAuthority();
  const listed = (await content(
    harness,
    issue(authority, "attachment-metadata", SCOPE),
    { kind: "attachment-metadata", messageId: "user-1" },
    authority,
  )) as { attachments: PluginSessionMessageAttachments };
  assert.equal(listed.attachments.attachments[0]?.pluginMetadata, undefined);
  assert.equal(JSON.stringify(listed).includes(OTHER_PLUGIN_ID), false);
  assert.equal(JSON.stringify(listed).includes(PLUGIN_ID), false);
});

void ({} as SessionInfo);