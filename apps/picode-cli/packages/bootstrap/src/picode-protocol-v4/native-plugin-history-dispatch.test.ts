// OpenSpec 3.3 授权交付适配器的验收场景。
//
// 用真实 `NativePluginAuthority`（可控授权库存）签发绑定，证明：
// - 目标只来自绑定，载荷里的会话/工作区/插件/附件字段一律按无效请求拒绝；
// - 工作区核对按 `SessionInfo` 的权威目录规则，越界与无法核对都 fail closed；
// - 读取前、读取后（撤权/附件换代发生在异步读取期间）各复核一次，期间变化不交付；
// - 冷读只经 `getSession` + `messages`，没有 runtime 恢复入口，活跃投影行时连正文都不读。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  MessageId,
  MessagePart,
  MessageWithParts,
  PartId,
  ProjectId,
  SessionId,
  SessionInfo,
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
import { conversationRowSchema } from "@picode/shared/picode-protocol-v4";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import {
  dispatchNativePluginHistory,
  NativePluginHistoryDispatchError,
  type NativePluginHistoryAuthority,
  type NativePluginHistoryDispatchErrorCode,
  type NativePluginHistoryResult,
} from "./native-plugin-history-dispatch.js";
import type {
  PersistedSessionHistorySource,
  PluginSessionHistoryPage,
  PluginSessionHistorySearchPage,
} from "./plugin-session-history.js";

const WORKSPACE = "D:/work/app";
const OTHER_WORKSPACE = "D:/work/other";
const SESSION_ID = "session-1" as SessionId;
const OTHER_SESSION_ID = "session-2" as SessionId;
const PLUGIN_ID = "sample@fixture-market";
const DIGEST = "d".repeat(64);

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

/** 按 Host 已有的附件与 owner 租约签发绑定；作用域与目标由调用方选。 */
function issue(
  host: Host,
  input: { scope?: NativePluginScope; target?: NativePluginGrantTarget } = {},
): NativePluginBinding {
  const scope = input.scope ?? SESSION_SCOPE;
  const attachment = host.authority.attachClient({
    attachmentId: "attachment-1",
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: scope.workspaceKey ?? WORKSPACE,
  });
  // 同一作用域已有 owner 时复用它的租约：本用例只关心绑定。
  if (!host.authority.readLease(scope)) {
    host.authority.acquireLease({ ownerId: "session-host", scope });
  }
  return host.authority.issueBinding({
    attachmentId: attachment.attachmentId,
    pluginId: PLUGIN_ID,
    scope,
    target: input.target ?? SESSION_READ,
  });
}

/** 记录授权端口的调用：既证明校验顺序，也证明无效请求与门禁失败不触发任何授权工作。 */
function recordingAuthority(authority: NativePluginAuthority): {
  calls: string[];
  port: NativePluginHistoryAuthority;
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

function sessionInfo(patch: Partial<SessionInfo> = {}): SessionInfo {
  return {
    directory: WORKSPACE,
    id: SESSION_ID,
    projectID: "project-1" as ProjectId,
    slug: "session-1",
    taskType: "interactive",
    time: { created: 1_000, updated: 2_000 },
    title: "Bound session",
    version: "1.0.0",
    ...patch,
  };
}

function textPart(messageID: string, text: string): MessagePart {
  return {
    id: `${messageID}-text` as PartId,
    messageID: messageID as MessageId,
    sessionID: SESSION_ID,
    text,
    type: "text",
  };
}

function userMessage(id: string, text: string): MessageWithParts {
  return {
    info: {
      agent: "picode",
      id: id as MessageId,
      role: "user",
      sessionID: SESSION_ID,
      time: { created: 1_000 },
    },
    parts: [textPart(id, text)],
  } as MessageWithParts;
}

function assistantMessage(id: string, text: string): MessageWithParts {
  return {
    info: {
      agent: "picode",
      cost: 0,
      id: id as MessageId,
      mode: "code",
      parentID: "msg-user-1" as MessageId,
      path: { cwd: WORKSPACE, root: WORKSPACE },
      role: "assistant",
      sessionID: SESSION_ID,
      time: { created: 2_000 },
      tokens: { cache: { read: 0, write: 0 }, input: 0, output: 0, reasoning: 0 },
    },
    parts: [textPart(id, text)],
  } as MessageWithParts;
}

interface FakeSource extends PersistedSessionHistorySource {
  calls: string[];
}

/**
 * 只暴露两个权威读口，并留一个会抛错的 runtime 恢复入口：
 * 任何从历史路径恢复会话的实现都会立刻炸掉，而不是悄悄通过。
 */
function fakeSource(input: {
  messages: MessageWithParts[];
  sessions?: Record<string, SessionInfo>;
  beforeMessages?: () => void;
}): FakeSource {
  const sessions: Record<string, SessionInfo> = input.sessions ?? { [SESSION_ID]: sessionInfo() };
  const calls: string[] = [];
  const source = {
    calls,
    async getSession(sessionID: SessionId) {
      calls.push("getSession");
      return sessions[sessionID] ?? null;
    },
    async messages() {
      calls.push("messages");
      input.beforeMessages?.();
      return input.messages;
    },
    async resumePersistedSession() {
      throw new Error("history delivery must not resume the session runtime");
    },
  };
  return source as unknown as FakeSource;
}

// ---- 结果/错误断言 ----

function overviewOf(result: NativePluginHistoryResult) {
  assert.equal(result.kind, "overview");
  if (result.kind !== "overview") throw new Error("expected overview");
  return result.overview;
}

function pageOf(result: NativePluginHistoryResult): PluginSessionHistoryPage {
  assert.equal(result.kind, "page");
  if (result.kind !== "page") throw new Error("expected page");
  return result.page;
}

function searchOf(result: NativePluginHistoryResult): PluginSessionHistorySearchPage {
  assert.equal(result.kind, "search");
  if (result.kind !== "search") throw new Error("expected search");
  return result.page;
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

function expectDispatchError(code: NativePluginHistoryDispatchErrorCode) {
  return (error: unknown): boolean => {
    assert.ok(
      error instanceof NativePluginHistoryDispatchError,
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

// ---- 成功交付 ----

test("a durable read is delivered for the bound session only", async () => {
  const host = createHost();
  const binding = issue(host);
  const { calls, port } = recordingAuthority(host.authority);
  const source = fakeSource({
    messages: [
      userMessage("msg-user-1", "first question"),
      assistantMessage("msg-assistant-1", "first answer"),
      userMessage("msg-user-2", "second question"),
    ],
  });

  const overview = overviewOf(
    await dispatchNativePluginHistory({ authority: port, binding, source }, { kind: "overview" }),
  );

  assert.equal(overview.sessionId, SESSION_ID);
  assert.equal(overview.title, "Bound session");
  assert.equal(overview.totalEntries, 3);
  assert.equal(overview.userEntries, 2);
  assert.equal(overview.assistantEntries, 1);
  assert.equal(overview.availability.content, "visible-text-only");
  // 绑定会话是唯一被读取的会话；冷读只用两个权威读口，没有 runtime 恢复入口。
  assert.deepEqual(source.calls, ["getSession", "messages"]);
  // 读取前复核一次，`deliver` 再包住读取前后两次。
  assert.deepEqual(calls, ["verify", "deliver"]);
});

test("cold Pi pages preserve older entries and reject cursors from a replaced branch", async (t) => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({ messages: [] });
  const storageRoot = await mkdtemp(
    join(process.platform === "win32" ? "D:/tmp" : tmpdir(), "picode-history-dispatch-"),
  );
  t.after(() => rm(storageRoot, { recursive: true, force: true }));
  const workspaceDir = join(
    storageRoot,
    "pi-host-sessions",
    Buffer.from(WORKSPACE).toString("base64url"),
  );
  await mkdir(workspaceDir, { recursive: true });
  const file = join(workspaceDir, `${SESSION_ID}.jsonl`);
  const registry = new HostSessionRegistry({
    storageRoot,
    nativeSessionsRoot: join(storageRoot, "unused"),
    createSession: async () => {
      throw new Error("cold history must not start Pi");
    },
  });
  const header = { type: "session", id: SESSION_ID, cwd: WORKSPACE };
  const message = (id: string, parentId: string | null) => ({
    id,
    parentId,
    type: "message",
    timestamp: "2026-03-01T00:00:00Z",
    message: { role: "user", content: [{ type: "text", text: id }] },
  });
  const root = message("root", null);
  const branch = message("old-leaf", "root");
  const tail = Array.from({ length: 160 }, (_, at) =>
    message(`tail-${at}`, at ? `tail-${at - 1}` : "old-leaf"),
  );
  const writeBranch = (entries: unknown[]) =>
    writeFile(
      file,
      [header, root, branch, ...entries].map((item) => JSON.stringify(item)).join("\n"),
    );
  await writeBranch(tail);
  const options = {
    authority: host.authority,
    binding,
    source,
    async readPiHistory(target: { sessionId: string; identity: string }) {
      assert.deepEqual(target, { sessionId: SESSION_ID, identity: WORKSPACE });
      return registry.readScopedSessionHistory(target);
    },
  };
  const first = pageOf(await dispatchNativePluginHistory(options, { kind: "page", limit: 2 }));
  assert.deepEqual(
    first.entries.map((entry) => entry.messageId),
    ["root", "old-leaf"],
  );
  assert.equal(first.totalEntries, 162);
  assert.ok(first.nextCursor);
  const second = pageOf(
    await dispatchNativePluginHistory(options, {
      kind: "page",
      cursor: first.nextCursor,
      limit: 1,
    }),
  );
  assert.deepEqual(
    second.entries.map((entry) => entry.messageId),
    ["tail-0"],
  );
  const prefix = pageOf(await dispatchNativePluginHistory(options, { kind: "page", limit: 1 }));
  assert.ok(prefix.nextCursor);
  const appended = [...tail, message("append", "tail-159")];
  await writeBranch(appended);
  const stillValid = pageOf(
    await dispatchNativePluginHistory(options, {
      kind: "page",
      limit: 1,
      cursor: prefix.nextCursor,
    }),
  );
  assert.equal(stillValid.entries[0]?.messageId, "old-leaf");
  await writeBranch([...appended, message("new-leaf", "root")]);
  await assert.rejects(
    dispatchNativePluginHistory(options, { kind: "page", cursor: prefix.nextCursor }),
    {
      code: "history_cursor_branch_changed",
    },
  );
  assert.equal(registry.get(SESSION_ID), undefined);

  const longId = "x".repeat(8_192);
  await writeBranch([message(longId, "old-leaf"), message("after-long-id", longId)]);
  const longIdPage = pageOf(await dispatchNativePluginHistory(options, { kind: "page", limit: 3 }));
  assert.equal(longIdPage.entries.at(-1)?.messageId, longId);
  assert.ok(longIdPage.nextCursor);
  const afterLongId = pageOf(
    await dispatchNativePluginHistory(options, { kind: "page", cursor: longIdPage.nextCursor }),
  );
  assert.deepEqual(
    afterLongId.entries.map(({ messageId }) => messageId),
    ["after-long-id"],
  );
});

test("every marked import reads durable content without consulting Pi", async () => {
  const host = createHost();
  const message = userMessage("imported", "imported text");
  const source = fakeSource({
    messages: [
      { ...message, info: { ...message.info, metadata: { migrationSource: "sharedContext" } } },
    ],
  });
  const page = pageOf(
    await dispatchNativePluginHistory(
      {
        authority: host.authority,
        binding: issue(host),
        source,
        async readPiHistory() {
          assert.fail("marked imports must not read Pi");
        },
      },
      { kind: "page" },
    ),
  );
  assert.deepEqual(
    page.entries.map(({ messageId }) => messageId),
    ["imported"],
  );
});

test("a persisted rewind reads its retained prefix without consulting a stale Pi file", async () => {
  const host = createHost();
  const kept = userMessage("kept", "kept text");
  const abandoned = userMessage("abandoned", "abandoned text");
  const source = fakeSource({
    messages: [kept, abandoned],
    sessions: {
      [SESSION_ID]: sessionInfo({
        revert: {
          keptMessageIDs: [kept.info.id],
          messageID: abandoned.info.id,
          targetMessageID: abandoned.info.id,
          branchCutAfterMessageID: abandoned.info.id,
          branchGeneration: 1,
        },
      }),
    },
  });
  const page = pageOf(
    await dispatchNativePluginHistory(
      {
        authority: host.authority,
        binding: issue(host),
        source,
        async readPiHistory() {
          assert.fail("committed rewind must not read stale Pi history");
        },
      },
      { kind: "page" },
    ),
  );
  assert.deepEqual(
    page.entries.map(({ messageId }) => messageId),
    ["kept"],
  );
  assert.equal(page.branch.generation, 1);
});

test("Pi read errors retain the internal cause without exposing it in the message", async () => {
  const host = createHost();
  const cause = new Error("internal file details");
  await assert.rejects(
    dispatchNativePluginHistory(
      {
        authority: host.authority,
        binding: issue(host),
        source: fakeSource({ messages: [] }),
        async readPiHistory() {
          throw cause;
        },
      },
      { kind: "page" },
    ),
    { code: "history_jsonl_unreadable", message: "Pi session history unavailable", cause },
  );
});

test("page and search cursors stay bound to the delivered session", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [
      userMessage("msg-user-1", "first question"),
      assistantMessage("msg-assistant-1", "second answer"),
      userMessage("msg-user-2", "third question"),
    ],
  });
  const options = { authority: host.authority, binding, source };

  const first = pageOf(await dispatchNativePluginHistory(options, { kind: "page", limit: 2 }));
  assert.deepEqual(
    first.entries.map((entry) => entry.text),
    ["first question", "second answer"],
  );
  assert.equal(first.hasMore, true);
  assert.ok(first.nextCursor);

  const second = pageOf(
    await dispatchNativePluginHistory(options, {
      cursor: first.nextCursor ?? undefined,
      kind: "page",
      limit: 2,
    }),
  );
  assert.deepEqual(
    second.entries.map((entry) => entry.text),
    ["third question"],
  );
  assert.equal(second.hasMore, false);
  assert.equal(second.nextCursor, null);

  const found = searchOf(
    await dispatchNativePluginHistory(options, { kind: "search", query: "QUESTION" }),
  );
  assert.equal(found.query, "question");
  assert.equal(found.totalMatches, 2);
  assert.deepEqual(
    found.matches.map((entry) => entry.role),
    ["user", "user"],
  );

  // 同一工作区的另一个会话不能借用上一条查询的游标。
  const otherHost = createHost();
  const otherBinding = issue(otherHost, { scope: OTHER_SESSION_SCOPE });
  await assert.rejects(
    dispatchNativePluginHistory(
      {
        authority: otherHost.authority,
        binding: otherBinding,
        source: fakeSource({
          messages: [userMessage("msg-user-1", "other question")],
          sessions: { [OTHER_SESSION_ID]: sessionInfo({ id: OTHER_SESSION_ID }) },
        }),
      },
      { cursor: first.nextCursor ?? undefined, kind: "page" },
    ),
    expectCode("history_cursor_query_mismatch"),
  );
});

test("the loaded projection rows replace the durable read", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({ messages: [userMessage("msg-user-1", "persisted text")] });
  const rows: ConversationRow[] = [
    liveRow({
      createdAt: 1_001,
      createdAtSeq: 1,
      entityId: "msg-user-live",
      kind: "userInput",
      origin: "realUser",
      rowId: 1,
      text: "live question",
      turnId: "turn-1",
    }),
    liveRow({
      createdAt: 1_002,
      createdAtSeq: 2,
      entityId: "msg-assistant-live",
      kind: "assistantText",
      rowId: 2,
      state: "complete",
      text: "live answer",
      turnId: "turn-1",
    }),
  ];

  const page = pageOf(
    await dispatchNativePluginHistory(
      { activeRows: () => rows, authority: host.authority, binding, source },
      { kind: "page" },
    ),
  );

  assert.deepEqual(
    page.entries.map((entry) => [entry.role, entry.text]),
    [
      ["user", "live question"],
      ["assistant", "live answer"],
    ],
  );
  // 会话事实仍走持久读口（工作区核对需要它），正文不再读持久消息。
  assert.deepEqual(source.calls, ["getSession"]);
});

function liveRow(row: ConversationRow): ConversationRow {
  return conversationRowSchema.parse(row) as ConversationRow;
}

// ---- 严格输入 ----

test("identity fields in the payload are refused before any authorization or read", async () => {
  const host = createHost();
  const binding = issue(host);
  const { calls, port } = recordingAuthority(host.authority);
  const source = fakeSource({ messages: [userMessage("msg-user-1", "text")] });
  const options = { authority: port, binding, source };

  const payloads: unknown[] = [
    undefined,
    null,
    "overview",
    [],
    {},
    { kind: "transcript" },
    { kind: "overview", limit: 5 },
    { kind: "overview", sessionId: OTHER_SESSION_ID },
    { kind: "overview", sessionPath: "/tmp/other" },
    { kind: "overview", workspacePath: OTHER_WORKSPACE },
    { kind: "overview", pluginId: "other@fixture-market" },
    { kind: "overview", attachmentId: "attachment-2" },
    { kind: "page", limit: 2, sessionId: OTHER_SESSION_ID },
    { kind: "search" },
    { kind: "search", query: "text", workspaceKey: OTHER_WORKSPACE },
    { cursor: "cursor", kind: "page", query: "text" },
  ];

  for (const payload of payloads) {
    await assert.rejects(
      dispatchNativePluginHistory(options, payload),
      expectDispatchError("history_request_invalid"),
    );
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(source.calls, []);
});

// ---- 能力与作用域 ----

test("a binding for another capability or another scope cannot read history", async () => {
  const host = createHost();
  const source = fakeSource({ messages: [userMessage("msg-user-1", "text")] });

  const listBinding = issue(host, { scope: WORKSPACE_SCOPE, target: SESSION_LIST });
  const { calls: listCalls, port: listPort } = recordingAuthority(host.authority);
  await assert.rejects(
    dispatchNativePluginHistory(
      { authority: listPort, binding: listBinding, source },
      { kind: "overview" },
    ),
    expectDispatchError("history_capability_invalid"),
  );

  const legacyBinding = issue(host, { target: LEGACY_ASK });
  await assert.rejects(
    dispatchNativePluginHistory(
      { authority: host.authority, binding: legacyBinding, source },
      { kind: "overview" },
    ),
    expectDispatchError("history_capability_invalid"),
  );

  // 伪造/替换作用域：能力对，但不是带会话与工作区的会话作用域。
  const binding = issue(host);
  const forgedScopes: NativePluginScope[] = [
    { kind: "workspace", workspaceKey: WORKSPACE },
    { kind: "session", sessionId: SESSION_ID },
    { kind: "session", workspaceKey: WORKSPACE },
  ];
  for (const scope of forgedScopes) {
    await assert.rejects(
      dispatchNativePluginHistory(
        { authority: host.authority, binding: { ...binding, scope }, source },
        { kind: "overview" },
      ),
      expectDispatchError("history_scope_invalid"),
    );
  }

  assert.deepEqual(listCalls, []);
  assert.deepEqual(source.calls, []);
});

// ---- 工作区核对 ----

test("a session outside the bound workspace is refused before the body read", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [userMessage("msg-user-1", "secret")],
    sessions: { [SESSION_ID]: sessionInfo({ directory: OTHER_WORKSPACE }) },
  });

  await assert.rejects(
    dispatchNativePluginHistory({ authority: host.authority, binding, source }, { kind: "page" }),
    expectDispatchError("history_workspace_mismatch"),
  );
  assert.deepEqual(source.calls, ["getSession"]);
});

test("the session workspace key follows identity first, then the path mirror", async () => {
  const host = createHost();
  const binding = issue(host);
  // 远端会话以身份隔离：目录字符串与绑定工作区相同也不认亲。
  const remote = fakeSource({
    messages: [userMessage("msg-user-1", "secret")],
    sessions: {
      [SESSION_ID]: sessionInfo({ workspaceID: "remote:wsl:ubuntu:/work/app" as WorkspaceId }),
    },
  });
  await assert.rejects(
    dispatchNativePluginHistory(
      { authority: host.authority, binding, source: remote },
      {
        kind: "overview",
      },
    ),
    expectDispatchError("history_workspace_mismatch"),
  );
  assert.deepEqual(remote.calls, ["getSession"]);

  // 旧版远端会话把 identity 写进了 directory，不能按镜像 path 认成本地会话。
  const legacy = fakeSource({
    messages: [userMessage("msg-user-1", "text")],
    sessions: {
      [SESSION_ID]: sessionInfo({
        directory: "remote:wsl:ubuntu:/work/app",
        path: WORKSPACE,
      }),
    },
  });
  await assert.rejects(
    dispatchNativePluginHistory(
      { authority: host.authority, binding, source: legacy },
      {
        kind: "page",
      },
    ),
    expectDispatchError("history_workspace_mismatch"),
  );
  assert.deepEqual(legacy.calls, ["getSession"]);

  // 三个字段都没有可用 key：无法证明归属，fail closed 且不读正文。
  const unverifiable = fakeSource({
    messages: [userMessage("msg-user-1", "text")],
    sessions: { [SESSION_ID]: sessionInfo({ directory: "", path: "" }) },
  });
  await assert.rejects(
    dispatchNativePluginHistory(
      { authority: host.authority, binding, source: unverifiable },
      {
        kind: "overview",
      },
    ),
    expectDispatchError("history_workspace_unverifiable"),
  );
  assert.deepEqual(unverifiable.calls, ["getSession"]);
});

// ---- 撤权 ----

test("a revocation before the read refuses the request without reading", async () => {
  const host = createHost();
  const binding = issue(host);
  host.state.current = grants({ ui: [], uiEpoch: 4 });
  const source = fakeSource({ messages: [userMessage("msg-user-1", "text")] });

  await assert.rejects(
    dispatchNativePluginHistory({ authority: host.authority, binding, source }, { kind: "page" }),
    expectCode("plugin_authority_revoked"),
  );
  assert.deepEqual(source.calls, []);
});

test("a revocation during the asynchronous read is not delivered", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    beforeMessages: () => {
      // 读取开始后撤权：本次读取已经发生，但交付前的复核必须失败。
      host.state.current = grants({ ui: [], uiEpoch: 4 });
    },
    messages: [userMessage("msg-user-1", "text")],
  });

  await assert.rejects(
    dispatchNativePluginHistory({ authority: host.authority, binding, source }, { kind: "page" }),
    expectCode("plugin_authority_revoked"),
  );
  assert.deepEqual(source.calls, ["getSession", "messages"]);
});

// ---- 取消 ----

test("an aborted request neither reads nor delivers", async () => {
  const host = createHost();
  const binding = issue(host);
  const { calls, port } = recordingAuthority(host.authority);
  const source = fakeSource({ messages: [userMessage("msg-user-1", "text")] });

  const before = new AbortController();
  before.abort();
  await assert.rejects(
    dispatchNativePluginHistory(
      { authority: port, binding, signal: before.signal, source },
      { kind: "overview" },
    ),
    (error: unknown) => (error as Error | undefined)?.name === "AbortError",
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(source.calls, []);

  // 读取期间取消：已开始的存储读取原地完成，但不交付迟到结果。
  const during = new AbortController();
  const cancelled = fakeSource({
    beforeMessages: () => during.abort(),
    messages: [userMessage("msg-user-1", "text")],
  });
  await assert.rejects(
    dispatchNativePluginHistory(
      { authority: host.authority, binding, signal: during.signal, source: cancelled },
      { kind: "page" },
    ),
    (error: unknown) => (error as Error | undefined)?.name === "AbortError",
  );
  assert.deepEqual(cancelled.calls, ["getSession", "messages"]);
});

test("an attachment generation change during the read is not delivered", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    beforeMessages: () => {
      // 同一连接重连换代：旧绑定的附件不再是当前代次。
      host.authority.attachClient({
        attachmentId: "attachment-1",
        kind: "desktop",
        profile: "desktop-continuous",
        workspaceKey: WORKSPACE,
      });
    },
    messages: [userMessage("msg-user-1", "text")],
  });

  await assert.rejects(
    dispatchNativePluginHistory(
      { authority: host.authority, binding, source },
      { kind: "search", query: "text" },
    ),
    expectCode("plugin_authority_attachment"),
  );
  assert.deepEqual(source.calls, ["getSession", "messages"]);
});
