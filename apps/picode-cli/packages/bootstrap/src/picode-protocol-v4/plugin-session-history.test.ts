// OpenSpec 3.3「Session history and search」的验收场景。
// 冷源测试只用 `getSession` + `messages` 两个持久化读口，证明读取历史不需要
// 恢复 Agent、工具或插件进程；活跃源测试只喂真实 V4 投影行 DTO，证明同一份过滤/
// 分页/游标实现不需要重启 runtime 也能服务已加载会话。
import assert from "node:assert/strict";
import test from "node:test";
import type {
  MessageInfo,
  MessagePart,
  MessageWithParts,
  SessionId,
  SessionInfo,
  SessionRevert,
  SessionStorePort,
} from "@picode/contracts";
import { conversationRowSchema } from "@picode/shared/picode-protocol-v4";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import {
  PLUGIN_SESSION_HISTORY_DEFAULT_PAGE_SIZE,
  PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS,
  PLUGIN_SESSION_HISTORY_MAX_PAGE_SIZE,
  PluginSessionHistoryError,
  readPluginSessionHistoryOverview,
  readPluginSessionHistoryPage,
  searchPluginSessionHistory,
  type ActiveSessionHistoryContent,
  type PersistedSessionHistorySource,
} from "./plugin-session-history.js";

const SESSION_ID = "session-1" as SessionId;

function sessionInfo(patch: { revert?: SessionRevert; title?: string } = {}): SessionInfo {
  return {
    id: SESSION_ID,
    projectID: "project-1",
    taskType: "interactive",
    slug: "session-1",
    directory: "/workspace",
    title: patch.title ?? "Fix the deploy script",
    version: "1.0.0",
    ...(patch.revert ? { revert: patch.revert } : {}),
    time: { created: 1_000, updated: 2_000 },
  } as SessionInfo;
}

let messageSeq = 0;

function userMessage(text: string, extra: { synthetic?: boolean; source?: string } = {}) {
  messageSeq += 1;
  const id = `msg-${messageSeq}`;
  const info: MessageInfo = {
    id,
    sessionID: SESSION_ID,
    role: "user",
    time: { created: messageSeq },
    agent: "picode",
    ...(extra.synthetic === undefined ? {} : { synthetic: extra.synthetic }),
    ...(extra.source === undefined ? {} : { source: extra.source as MessageInfo["source"] }),
  };
  return { info, parts: [textPart(id, text)] } as MessageWithParts;
}

function assistantMessage(text: string, parts: MessagePart[] = []) {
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
  };
  return { info, parts: [textPart(id, text), ...parts] } as MessageWithParts;
}

function textPart(messageID: string, text: string): MessagePart {
  return { id: `${messageID}-text`, sessionID: SESSION_ID, messageID, type: "text", text };
}

function reasoningPart(messageID: string, text: string): MessagePart {
  return {
    id: `${messageID}-reasoning`,
    sessionID: SESSION_ID,
    messageID,
    type: "reasoning",
    text,
    time: { start: 1 },
  };
}

function toolPart(messageID: string): MessagePart {
  return {
    id: `${messageID}-tool`,
    sessionID: SESSION_ID,
    messageID,
    type: "tool",
    callID: "call-1",
    tool: "bash",
    state: {
      status: "completed",
      input: { command: "ls" },
      output: "TOOL-OUTPUT-SECRET",
      title: "bash",
      metadata: {},
      time: { start: 1, end: 2 },
    },
  };
}

function attachmentPart(messageID: string): MessagePart {
  return {
    id: `${messageID}-file`,
    sessionID: SESSION_ID,
    messageID,
    type: "file",
    mime: "image/png",
    filename: "ATTACHMENT-SECRET.png",
    url: "file:///tmp/ATTACHMENT-SECRET.png",
  };
}

/** 只记录读口调用：既证明没有走其它 store 方法，也证明没有 runtime 恢复入口。 */
function fakeSource(input: { session?: SessionInfo | null; messages: MessageWithParts[] }) {
  const calls: string[] = [];
  let stored = input.messages;
  const source: PersistedSessionHistorySource & {
    calls: string[];
    setMessages(next: MessageWithParts[]): void;
    setSession(next: SessionInfo | null): void;
  } = {
    calls,
    async getSession() {
      calls.push("getSession");
      return "session" in input ? (input.session ?? null) : sessionInfo();
    },
    async messages() {
      calls.push("messages");
      return stored;
    },
    setMessages(next) {
      stored = next;
    },
    setSession(next) {
      input.session = next;
    },
  };
  return source;
}

function allowAll() {
  return true;
}

/**
 * 活跃源行构造：用真实 `conversationRowSchema` 校验，喂给适配器的确实是线上 DTO 形状
 * （rowId / createdAtSeq / entityId / origin 一个不少），而不是测试自造的宽松对象。
 */
function liveRow(row: ConversationRow): ConversationRow {
  return conversationRowSchema.parse(row) as ConversationRow;
}

function liveUserRow(input: {
  rowId: number;
  text: string;
  messageId?: string;
  origin?: "realUser" | "backgroundResult" | "goalContinuation" | "mailbox" | "synthetic";
  guided?: boolean;
}): ConversationRow {
  return liveRow({
    rowId: input.rowId,
    turnId: `turn-${input.rowId}`,
    ...(input.messageId ? { entityId: input.messageId } : {}),
    createdAt: 1_000 + input.rowId,
    createdAtSeq: input.rowId,
    kind: "userInput",
    text: input.text,
    origin: input.origin ?? "realUser",
    ...(input.guided ? { guided: true as const } : {}),
  });
}

function liveAssistantRow(input: {
  rowId: number;
  text: string;
  messageId?: string;
  state?: "streaming" | "complete" | "interrupted" | "failed";
  settlement?: boolean;
}): ConversationRow {
  return liveRow({
    rowId: input.rowId,
    turnId: `turn-${input.rowId}`,
    ...(input.messageId ? { entityId: input.messageId } : {}),
    createdAt: 1_000 + input.rowId,
    createdAtSeq: input.rowId,
    kind: "assistantText",
    text: input.text,
    state: input.state ?? "complete",
    ...(input.settlement
      ? { subagentSettlement: { agent: "explore", status: "success" as const, text: "SETTLEMENT-BODY" } }
      : {}),
  });
}

function liveRowOfKind(rowId: number, kind: "turnHeader" | "toolCall" | "reasoning"): ConversationRow {
  const base = {
    rowId,
    turnId: `turn-${rowId}`,
    createdAt: 1_000 + rowId,
    createdAtSeq: rowId,
  };
  if (kind === "turnHeader") {
    return liveRow({
      ...base,
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state: "completedSuccess",
      startedAt: 1_000 + rowId,
    });
  }
  if (kind === "toolCall") {
    return liveRow({
      ...base,
      kind: "toolCall",
      toolCallId: `call-${rowId}`,
      toolName: "bash",
      status: "success",
      inputText: "ls",
      output: { text: "TOOL-OUTPUT-SECRET" },
    });
  }
  return liveRow({ ...base, kind: "reasoning", text: "RAW-THOUGHT", state: "complete" });
}

/** 活跃源调用：`content` 给投影行，持久读口只用于会话事实与授权门禁。 */
function activeContent(rows: readonly ConversationRow[]): ActiveSessionHistoryContent {
  return { kind: "active", rows };
}

async function expectHistoryError(
  run: () => Promise<unknown>,
  code: PluginSessionHistoryError["code"],
) {
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof PluginSessionHistoryError, `expected history error, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

test("cold read uses only the durable read port and never opens a runtime", async () => {
  const messages = [userMessage("first"), assistantMessage("answer")];
  const calls: string[] = [];
  const source = {
    resumePersistedSession: async () => {
      calls.push("resumePersistedSession");
      throw new Error("runtime must not be opened for cold history reads");
    },
    async getSession() {
      calls.push("getSession");
      return sessionInfo();
    },
    async messages() {
      calls.push("messages");
      return messages;
    },
  } as unknown as PersistedSessionHistorySource & { resumePersistedSession: () => Promise<void> };

  const page = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });

  assert.equal(page.entries.length, 2);
  assert.deepEqual(calls, ["getSession", "messages"]);
});

test("only regular user and assistant visible text is projected", async () => {
  const hiddenUser = userMessage("HIDDEN-CONTEXT", {
    synthetic: true,
    source: "goal-continuation",
  });
  const assistant = assistantMessage("visible answer", [
    reasoningPart("msg-x", "RAW-THOUGHT"),
    toolPart("msg-x"),
    attachmentPart("msg-x"),
  ]);
  const source = fakeSource({
    messages: [userMessage("real question"), hiddenUser, assistant],
  });

  const page = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });

  assert.deepEqual(
    page.entries.map((entry) => [entry.role, entry.text]),
    [
      ["user", "real question"],
      ["assistant", "visible answer"],
    ],
  );
  assert.equal(page.availability.content, "visible-text-only");
  assert.deepEqual(page.availability.excludedContent, ["reasoning", "tool", "attachment"]);
  assert.equal(page.availability.omittedMessageCount, 1);
  const serialized = JSON.stringify(page);
  for (const secret of [
    "HIDDEN-CONTEXT",
    "RAW-THOUGHT",
    "TOOL-OUTPUT-SECRET",
    "ATTACHMENT-SECRET",
  ]) {
    assert.equal(serialized.includes(secret), false, `${secret} must not leak`);
  }
});

test("paging is bounded and continues from the returned cursor", async () => {
  const source = fakeSource({
    messages: ["one", "two", "three", "four", "five"].map((text) => userMessage(text)),
  });

  const first = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 2,
  });
  assert.deepEqual(
    first.entries.map((entry) => entry.text),
    ["one", "two"],
  );
  assert.equal(first.totalEntries, 5);
  assert.equal(first.hasMore, true);
  assert.ok(first.nextCursor);

  const second = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 2,
    cursor: first.nextCursor,
  });
  assert.deepEqual(
    second.entries.map((entry) => entry.text),
    ["three", "four"],
  );
  assert.equal(second.hasMore, true);

  const third = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 2,
    cursor: second.nextCursor,
  });
  assert.deepEqual(
    third.entries.map((entry) => entry.text),
    ["five"],
  );
  assert.equal(third.hasMore, false);
  assert.equal(third.nextCursor, null);
});

test("page size defaults and clamps to the bound", async () => {
  const messages = Array.from({ length: PLUGIN_SESSION_HISTORY_MAX_PAGE_SIZE + 10 }, (_, index) =>
    userMessage(`entry-${index}`),
  );
  const source = fakeSource({ messages });

  const defaults = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });
  assert.equal(defaults.entries.length, PLUGIN_SESSION_HISTORY_DEFAULT_PAGE_SIZE);

  const clamped = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 10_000,
  });
  assert.equal(clamped.entries.length, PLUGIN_SESSION_HISTORY_MAX_PAGE_SIZE);
  assert.equal(clamped.hasMore, true);

  await expectHistoryError(
    () =>
      readPluginSessionHistoryPage({
        source,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        limit: 0,
      }),
    "history_query_invalid",
  );
});

test("a single oversized entry is truncated and flagged", async () => {
  const long = "x".repeat(PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS + 100);
  const source = fakeSource({ messages: [userMessage(long)] });

  const page = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });

  assert.equal(page.entries[0]?.truncated, true);
  assert.equal(page.entries[0]?.text.length, PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS);
});

test("appending new messages keeps an older-page cursor valid", async () => {
  const one = userMessage("one");
  const two = userMessage("two");
  const source = fakeSource({ messages: [one, two] });
  const first = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
  });

  // append-only 追加：可见前缀不变，旧游标仍然可续，不需要从头部重查。
  source.setMessages([one, two, userMessage("three"), userMessage("four")]);

  const second = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
    cursor: first.nextCursor,
  });
  assert.deepEqual(
    second.entries.map((entry) => entry.text),
    ["two"],
  );
  assert.equal(second.totalEntries, 4);
});

test("a stale cursor after a branch change is rejected with a recovery hint", async () => {
  const messages = [userMessage("first"), assistantMessage("answer"), userMessage("second")];
  const source = fakeSource({ messages, session: sessionInfo() });
  const first = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
  });

  source.setSession(
    sessionInfo({
      // 真实 rewind：kept = 目标之前的消息，cut = 提交时 transcript 尾部。
      revert: {
        messageID: messages[0]!.info.id,
        targetMessageID: messages[0]!.info.id,
        keptMessageIDs: [messages[0]!.info.id],
        branchCutAfterMessageID: messages[2]!.info.id,
        branchGeneration: 1,
      },
    }),
  );

  await assert.rejects(
    () =>
      readPluginSessionHistoryPage({
        source,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        limit: 1,
        cursor: first.nextCursor,
      }),
    (error: unknown) => {
      assert.ok(error instanceof PluginSessionHistoryError);
      assert.equal(error.code, "history_cursor_branch_changed");
      assert.deepEqual(error.recovery, { requery: true, cursor: null });
      return true;
    },
  );
});

test("a stale cursor after history mutation is rejected, not spliced", async () => {
  const source = fakeSource({
    messages: [userMessage("one"), userMessage("two"), userMessage("three")],
  });
  const first = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
  });

  // 同一分支代次内前缀被改写（例如裁剪重写）：锚点还在但前缀指纹变了。
  source.setMessages([userMessage("rewritten"), userMessage("one"), userMessage("two")]);

  await expectHistoryError(
    () =>
      readPluginSessionHistoryPage({
        source,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        limit: 1,
        cursor: first.nextCursor,
      }),
    "history_cursor_history_changed",
  );
});

test("a malformed or foreign cursor is rejected", async () => {
  const source = fakeSource({ messages: [userMessage("one"), userMessage("two")] });

  await expectHistoryError(
    () =>
      readPluginSessionHistoryPage({
        source,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        cursor: "not-a-cursor",
      }),
    "history_cursor_malformed",
  );

  // 插件可写的游标要有长度上限，不把超大 base64 串带入解码。
  await expectHistoryError(
    () =>
      readPluginSessionHistoryPage({
        source,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        cursor: "A".repeat(8_192),
      }),
    "history_cursor_malformed",
  );

  const first = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
  });
  // 分页游标不能当成搜索游标复用：查询绑定不同即拒绝拼接。
  await expectHistoryError(
    () =>
      searchPluginSessionHistory({
        source,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        query: "one",
        cursor: first.nextCursor,
      }),
    "history_cursor_query_mismatch",
  );
});

test("search is query bound, paged and reports totals", async () => {
  const source = fakeSource({
    messages: [
      userMessage("deploy the api"),
      assistantMessage("deployment finished"),
      userMessage("unrelated"),
      assistantMessage("deploy rollback"),
    ],
  });

  const first = await searchPluginSessionHistory({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    query: "Deploy",
    limit: 2,
  });
  assert.equal(first.query, "deploy");
  assert.equal(first.totalMatches, 3);
  assert.deepEqual(
    first.matches.map((entry) => entry.text),
    ["deploy the api", "deployment finished"],
  );
  assert.equal(first.hasMore, true);

  const second = await searchPluginSessionHistory({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    query: "deploy",
    limit: 2,
    cursor: first.nextCursor,
  });
  assert.deepEqual(
    second.matches.map((entry) => entry.text),
    ["deploy rollback"],
  );
  assert.equal(second.hasMore, false);

  await expectHistoryError(
    () =>
      searchPluginSessionHistory({
        source,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        query: "   ",
      }),
    "history_query_invalid",
  );
});

test("the overview reports the branch and published range", async () => {
  const messages = [
    userMessage("first"),
    assistantMessage("answer"),
    userMessage("cut"),
    assistantMessage("cut answer"),
  ];
  const source = fakeSource({
    messages,
    session: sessionInfo({
      title: "Deploy fix",
      revert: {
        messageID: messages[2]!.info.id,
        targetMessageID: messages[2]!.info.id,
        keptMessageIDs: [messages[0]!.info.id, messages[1]!.info.id],
        branchCutAfterMessageID: messages[3]!.info.id,
        branchGeneration: 2,
      },
    }),
  });

  const overview = await readPluginSessionHistoryOverview({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });

  assert.equal(overview.title, "Deploy fix");
  assert.equal(overview.branch.generation, 2);
  assert.equal(overview.branch.cutAfterMessageId, messages[3]!.info.id);
  assert.equal(overview.totalEntries, 2);
  assert.equal(overview.userEntries, 1);
  assert.equal(overview.assistantEntries, 1);
  assert.equal(overview.availability.content, "visible-text-only");
});

test("a rewound branch hides the messages that left the active branch", async () => {
  const kept = userMessage("kept");
  const keptAnswer = assistantMessage("kept answer");
  const dropped = userMessage("dropped");
  const cut = assistantMessage("dropped answer");
  const source = fakeSource({
    messages: [kept, keptAnswer, dropped, cut],
    session: sessionInfo({
      revert: {
        messageID: dropped.info.id,
        targetMessageID: dropped.info.id,
        keptMessageIDs: [kept.info.id, keptAnswer.info.id],
        branchCutAfterMessageID: cut.info.id,
        branchGeneration: 1,
      },
    }),
  });

  const page = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });

  assert.deepEqual(
    page.entries.map((entry) => entry.text),
    ["kept", "kept answer"],
  );

  // 新分支上的追加消息重新进入活跃分支，旧分支消息仍然不出现。
  source.setMessages([kept, keptAnswer, dropped, cut, userMessage("after rewind")]);
  const appended = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });
  assert.deepEqual(
    appended.entries.map((entry) => entry.text),
    ["kept", "kept answer", "after rewind"],
  );
});

test("authorization and missing sessions are refused before reading content", async () => {
  const deniedSource = fakeSource({ messages: [userMessage("secret")] });
  await expectHistoryError(
    () =>
      readPluginSessionHistoryPage({
        source: deniedSource,
        authorizeSession: () => false,
        sessionId: SESSION_ID,
      }),
    "history_scope_denied",
  );
  assert.deepEqual(deniedSource.calls, ["getSession"]);

  const missingSource = fakeSource({ messages: [], session: null });
  await expectHistoryError(
    () =>
      readPluginSessionHistoryOverview({
        source: missingSource,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
      }),
    "history_session_not_found",
  );
  assert.deepEqual(missingSource.calls, ["getSession"]);
});

test("the read port is satisfied by SessionStorePort", () => {
  const store = {} as SessionStorePort;
  const source: PersistedSessionHistorySource = store;
  assert.ok(source);
});

// —— 活跃源（已加载会话的 V4 投影行）——

test("an active session serves the same DTO from projection rows only", async () => {
  const rows = [
    liveRowOfKind(1, "turnHeader"),
    liveUserRow({ rowId: 2, text: "real question", messageId: "msg-user-1" }),
    // goal continuation 属于 provider context：冷路径是 providerContextOnly，活跃路径同样不发。
    liveUserRow({ rowId: 3, text: "HIDDEN-CONTEXT", origin: "goalContinuation" }),
    liveRowOfKind(4, "reasoning"),
    liveAssistantRow({ rowId: 5, text: "visible answer", messageId: "msg-assistant-1" }),
    liveRowOfKind(6, "toolCall"),
    // 子代理结算通知在 UI 里是工具卡，不算正文。
    liveAssistantRow({ rowId: 7, text: "SETTLEMENT-BODY", settlement: true }),
    liveAssistantRow({ rowId: 8, text: "   " }),
  ];
  const source = fakeSource({ messages: [userMessage("persisted must not be read")] });

  const page = await readPluginSessionHistoryPage({
    source,
    content: activeContent(rows),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });

  assert.deepEqual(
    page.entries.map((entry) => [entry.role, entry.text, entry.messageId]),
    [
      ["user", "real question", "msg-user-1"],
      ["assistant", "visible answer", "msg-assistant-1"],
    ],
  );
  assert.equal(page.availability.content, "visible-text-only");
  // 只统计被扣留的消息行（非 realUser 输入 + 无正文/结算通知的正文行）。
  assert.equal(page.availability.omittedMessageCount, 3);
  assert.equal(page.totalEntries, 2);
  // 活跃源不读持久消息：没有第二份数据源，也没有 runtime/冷投影重建入口。
  assert.deepEqual(source.calls, ["getSession"]);
  const serialized = JSON.stringify(page);
  for (const secret of ["HIDDEN-CONTEXT", "RAW-THOUGHT", "TOOL-OUTPUT-SECRET", "SETTLEMENT-BODY"]) {
    assert.equal(serialized.includes(secret), false, `${secret} must not leak`);
  }
});

test("a live page stays continuable while the assistant is still streaming", async () => {
  const rows = [
    liveUserRow({ rowId: 1, text: "one" }),
    liveAssistantRow({ rowId: 2, text: "partial", state: "streaming" }),
  ];
  const source = fakeSource({ messages: [] });

  const first = await readPluginSessionHistoryPage({
    source,
    content: activeContent(rows),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
  });
  assert.deepEqual(
    first.entries.map((entry) => entry.text),
    ["one"],
  );
  assert.ok(first.nextCursor);
  assert.equal(first.totalEntries, 2);
  const partial = await readPluginSessionHistoryPage({
    source,
    content: activeContent(rows),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    cursor: first.nextCursor,
    limit: 1,
  });
  assert.deepEqual(partial.entries.map((entry) => entry.text), ["partial"]);

  // 正文流式追加 + 新行追加入口：已发布前缀（行序号序列）不变，旧游标仍可续。
  const grown = [
    rows[0]!,
    liveAssistantRow({ rowId: 2, text: "partial and finished", state: "complete" }),
    liveUserRow({ rowId: 3, text: "two" }),
    liveAssistantRow({ rowId: 4, text: "answer two" }),
  ];

  const second = await readPluginSessionHistoryPage({
    source,
    content: activeContent(grown),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
    cursor: first.nextCursor,
  });
  assert.deepEqual(
    second.entries.map((entry) => entry.text),
    ["partial and finished"],
  );
  assert.equal(second.totalEntries, 4);
  assert.equal(second.hasMore, true);
});

test("a live cursor is rejected after the branch or the published prefix changes", async () => {
  const rows = [
    liveUserRow({ rowId: 1, text: "first" }),
    liveAssistantRow({ rowId: 2, text: "answer" }),
    liveUserRow({ rowId: 3, text: "second" }),
  ];
  const source = fakeSource({ messages: [], session: sessionInfo() });
  const first = await readPluginSessionHistoryPage({
    source,
    content: activeContent(rows),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 2,
  });
  assert.ok(first.nextCursor);

  // 实际分支切换：投影裁掉被放弃的行（row.removed），持久层 rewind 代次递增。
  source.setSession(
    sessionInfo({
      revert: {
        messageID: "msg-user-1",
        targetMessageID: "msg-user-1",
        keptMessageIDs: ["msg-user-1"],
        branchCutAfterMessageID: "msg-user-2",
        branchGeneration: 1,
      },
    }),
  );
  await assert.rejects(
    () =>
      readPluginSessionHistoryPage({
        source,
        content: activeContent([rows[0]!]),
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        limit: 1,
        cursor: first.nextCursor,
      }),
    (error: unknown) => {
      assert.ok(error instanceof PluginSessionHistoryError);
      assert.equal(error.code, "history_cursor_branch_changed");
      assert.deepEqual(error.recovery, { requery: true, cursor: null });
      return true;
    },
  );

  // 同一代次内锚点之前的行被换掉（不是 append）：不能把旧页接到新历史后面。
  source.setSession(sessionInfo());
  await expectHistoryError(
    () =>
      readPluginSessionHistoryPage({
        source,
        content: activeContent([
          liveUserRow({ rowId: 9, text: "rewritten" }),
          rows[1]!,
          rows[2]!,
        ]),
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        limit: 2,
        cursor: first.nextCursor,
      }),
    "history_cursor_history_changed",
  );
});

test("cursors are bound to their content source", async () => {
  const messages = [userMessage("one"), userMessage("two")];
  const source = fakeSource({ messages });

  const liveFirst = await readPluginSessionHistoryPage({
    source,
    content: activeContent([
      liveUserRow({ rowId: 1, text: "one", messageId: String(messages[0]!.info.id) }),
      liveUserRow({ rowId: 2, text: "two", messageId: String(messages[1]!.info.id) }),
    ]),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
  });
  // 活跃游标不能拼到持久页上（锚点身份不同：rowId vs messageId）。
  await expectHistoryError(
    () =>
      readPluginSessionHistoryPage({
        source,
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        limit: 1,
        cursor: liveFirst.nextCursor,
      }),
    "history_cursor_query_mismatch",
  );

  const durableFirst = await readPluginSessionHistoryPage({
    source,
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 1,
  });
  // 反向同理：持久游标不得续在活跃页后面。
  await expectHistoryError(
    () =>
      readPluginSessionHistoryPage({
        source,
        content: activeContent([
          liveUserRow({ rowId: 1, text: "one", messageId: String(messages[0]!.info.id) }),
          liveUserRow({ rowId: 2, text: "two", messageId: String(messages[1]!.info.id) }),
        ]),
        authorizeSession: allowAll,
        sessionId: SESSION_ID,
        limit: 1,
        cursor: durableFirst.nextCursor,
      }),
    "history_cursor_query_mismatch",
  );
});

test("live search and paging stay bounded", async () => {
  const rows = Array.from({ length: PLUGIN_SESSION_HISTORY_MAX_PAGE_SIZE + 10 }, (_, index) =>
    liveUserRow({ rowId: index + 1, text: `entry-${index}` }),
  );
  const source = fakeSource({ messages: [] });

  const defaults = await readPluginSessionHistoryPage({
    source,
    content: activeContent(rows),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });
  assert.equal(defaults.entries.length, PLUGIN_SESSION_HISTORY_DEFAULT_PAGE_SIZE);

  const clamped = await readPluginSessionHistoryPage({
    source,
    content: activeContent(rows),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    limit: 10_000,
  });
  assert.equal(clamped.entries.length, PLUGIN_SESSION_HISTORY_MAX_PAGE_SIZE);
  assert.equal(clamped.hasMore, true);

  const oversized = await readPluginSessionHistoryPage({
    source,
    content: activeContent([
      liveUserRow({ rowId: 1, text: "x".repeat(PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS + 100) }),
    ]),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
  });
  assert.equal(oversized.entries[0]?.truncated, true);
  assert.equal(oversized.entries[0]?.text.length, PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS);

  const search = await searchPluginSessionHistory({
    source,
    content: activeContent([
      liveUserRow({ rowId: 1, text: "deploy the api" }),
      liveAssistantRow({ rowId: 2, text: "deployed" }),
      liveUserRow({ rowId: 3, text: "unrelated" }),
    ]),
    authorizeSession: allowAll,
    sessionId: SESSION_ID,
    query: "DEPLOY",
  });
  assert.equal(search.query, "deploy");
  assert.deepEqual(
    search.matches.map((entry) => entry.text),
    ["deploy the api", "deployed"],
  );
});
