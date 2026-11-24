// 真实持久层契约验证：用实际 `SqliteSessionStore`（会话内容的权威所有者）
// 走一遍冷历史读取路径，证明 port 形状与磁盘 transcript 一致，且读取不经过任何
// runtime/registry。这里不创建 Host 记录，等价于「会话未加载」场景。
// 末尾用例把同一份磁盘 transcript 写成活跃 V4 投影行，校验两种内容源产出同一份 DTO。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SqliteSessionStore } from "@picode/adapters/storage";
import type {
  MessageId,
  MessagePart,
  MessageWithParts,
  PartId,
  ProjectId,
  SessionId,
} from "@picode/contracts";
import { conversationRowSchema } from "@picode/shared/picode-protocol-v4";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import {
  readPluginSessionHistoryOverview,
  readPluginSessionHistoryPage,
  searchPluginSessionHistory,
  type PersistedSessionHistorySource,
} from "./plugin-session-history.js";

const SESSION_ID = "history-session" as SessionId;
const PROJECT_ID = "history-project" as ProjectId;

function userMessage(id: string, created: number, parts: MessagePart[]): MessageWithParts {
  return {
    info: {
      id: id as MessageId,
      sessionID: SESSION_ID,
      role: "user",
      time: { created },
      agent: "picode",
    },
    parts,
  };
}

function assistantMessage(id: string, created: number, parts: MessagePart[]): MessageWithParts {
  return {
    info: {
      id: id as MessageId,
      sessionID: SESSION_ID,
      role: "assistant",
      parentID: "msg-user-1" as MessageId,
      time: { created },
      mode: "code",
      agent: "picode",
      path: { cwd: "/workspace", root: "/workspace" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    parts,
  };
}

function textPart(messageID: string, text: string): MessagePart {
  return {
    id: `${messageID}-text` as PartId,
    sessionID: SESSION_ID,
    messageID: messageID as MessageId,
    type: "text",
    text,
  };
}

/** 活跃投影行：用真实行 schema 校验，确认活跃源拿到的是线上 DTO 形状。 */
function liveRow(row: ConversationRow): ConversationRow {
  return conversationRowSchema.parse(row) as ConversationRow;
}

function liveUserRow(rowId: number, messageId: string, createdAt: number, text: string) {
  return liveRow({
    rowId,
    turnId: `turn-${rowId}`,
    entityId: messageId,
    createdAt,
    createdAtSeq: rowId,
    kind: "userInput",
    text,
    origin: "realUser",
  });
}

function liveAssistantRow(rowId: number, messageId: string, createdAt: number, text: string) {
  return liveRow({
    rowId,
    turnId: `turn-${rowId}`,
    entityId: messageId,
    createdAt,
    createdAtSeq: rowId,
    kind: "assistantText",
    text,
    state: "complete",
  });
}

test("a real sqlite store serves cold visible history through the read port", async () => {
  const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "picode-plugin-history-"));
  const store = new SqliteSessionStore({ dbPath: join(root, "sessions.db") });

  try {
    await store.createSession({
      id: SESSION_ID,
      projectID: PROJECT_ID,
      slug: "history-session",
      directory: root,
      title: "Deploy script",
      version: "1",
    });

    const user = userMessage("msg-user-1", 1_000, [textPart("msg-user-1", "deploy 就绪了吗")]);
    const assistant = assistantMessage("msg-assistant-1", 2_000, [
      textPart("msg-assistant-1", "已部署，等待冒烟测试"),
      {
        id: "msg-assistant-1-reasoning" as PartId,
        sessionID: SESSION_ID,
        messageID: "msg-assistant-1" as MessageId,
        type: "reasoning",
        text: "RAW-THOUGHT",
        time: { start: 1_500 },
      },
      {
        id: "msg-assistant-1-tool" as PartId,
        sessionID: SESSION_ID,
        messageID: "msg-assistant-1" as MessageId,
        type: "tool",
        callID: "call-1",
        tool: "bash",
        state: {
          status: "completed",
          input: { command: "deploy" },
          output: "TOOL-OUTPUT-SECRET",
          title: "bash",
          metadata: {},
          time: { start: 1_600, end: 1_900 },
        },
      },
    ]);
    for (const message of [user, assistant]) {
      await store.saveMessage(message.info);
      for (const part of message.parts) {
        await store.savePart(part);
      }
    }

    const source: PersistedSessionHistorySource = store;
    const page = await readPluginSessionHistoryPage({
      source,
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
    });

    assert.deepEqual(
      page.entries.map((entry) => [entry.role, entry.text]),
      [
        ["user", "deploy 就绪了吗"],
        ["assistant", "已部署，等待冒烟测试"],
      ],
    );
    const serialized = JSON.stringify(page);
    assert.equal(serialized.includes("RAW-THOUGHT"), false);
    assert.equal(serialized.includes("TOOL-OUTPUT-SECRET"), false);
    assert.equal(page.branch.generation, 0);

    const search = await searchPluginSessionHistory({
      source,
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
      query: "冒烟",
    });
    assert.deepEqual(
      search.matches.map((entry) => entry.messageId),
      ["msg-assistant-1"],
    );

    // 真实 rewind 事实（setRevert）驱动分支代次与游标失效。
    const first = await readPluginSessionHistoryPage({
      source,
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
      limit: 1,
    });
    await store.setRevert({
      sessionID: SESSION_ID,
      revert: {
        messageID: "msg-user-1" as MessageId,
        targetMessageID: "msg-user-1" as MessageId,
        keptMessageIDs: ["msg-user-1" as MessageId],
        branchCutAfterMessageID: "msg-assistant-1" as MessageId,
        branchGeneration: 1,
      },
    });
    const overview = await readPluginSessionHistoryOverview({
      source,
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
    });
    assert.equal(overview.branch.generation, 1);
    assert.equal(overview.branch.cutAfterMessageId, "msg-assistant-1");
    assert.deepEqual(
      overview.branch.version === page.branch.version,
      false,
      "branch version must change when the active branch changes",
    );
    assert.ok(first.nextCursor);
    await assert.rejects(
      () =>
        readPluginSessionHistoryPage({
          source,
          authorizeSession: () => true,
          sessionId: String(SESSION_ID),
          limit: 1,
          cursor: first.nextCursor,
        }),
      (error: unknown) => (error as { code?: string }).code === "history_cursor_branch_changed",
    );
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("the same sqlite transcript and its live projection rows yield one DTO", async () => {
  const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "picode-plugin-history-live-"));
  const store = new SqliteSessionStore({ dbPath: join(root, "sessions.db") });

  try {
    await store.createSession({
      id: SESSION_ID,
      projectID: PROJECT_ID,
      slug: "history-session",
      directory: root,
      title: "Deploy script",
      version: "1",
    });

    const user = userMessage("msg-user-1", 1_000, [textPart("msg-user-1", "deploy 就绪了吗")]);
    const assistant = assistantMessage("msg-assistant-1", 2_000, [
      textPart("msg-assistant-1", "已部署，等待冒烟测试"),
    ]);
    for (const message of [user, assistant]) {
      await store.saveMessage(message.info);
      for (const part of message.parts) {
        await store.savePart(part);
      }
    }

    // 活跃源只允许用会话事实读口 + 投影行：`messages` 被调用即说明又走了一遍持久内容。
    const factsOnly: PersistedSessionHistorySource = {
      getSession: (sessionID) => store.getSession(sessionID),
      messages: () => {
        throw new Error("active history must not read durable messages");
      },
    };
    const rows = [
      liveUserRow(1, "msg-user-1", 1_000, "deploy 就绪了吗"),
      liveAssistantRow(2, "msg-assistant-1", 2_000, "已部署，等待冒烟测试"),
    ];

    const durable = await readPluginSessionHistoryPage({
      source: store,
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
    });
    const live = await readPluginSessionHistoryPage({
      source: factsOnly,
      content: { kind: "active", rows },
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
    });
    assert.deepEqual(live.entries, durable.entries);
    assert.equal(live.totalEntries, durable.totalEntries);
    assert.equal(live.branch.generation, durable.branch.generation);
    assert.equal(live.availability.content, durable.availability.content);

    const liveSearch = await searchPluginSessionHistory({
      source: factsOnly,
      content: { kind: "active", rows },
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
      query: "冒烟",
    });
    assert.deepEqual(
      liveSearch.matches.map((entry) => entry.messageId),
      ["msg-assistant-1"],
    );

    // 过期/越界游标：磁盘游标不得续到活跃页上。
    const durableFirst = await readPluginSessionHistoryPage({
      source: store,
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
      limit: 1,
    });
    assert.ok(durableFirst.nextCursor);
    await assert.rejects(
      () =>
        readPluginSessionHistoryPage({
          source: factsOnly,
          content: { kind: "active", rows },
          authorizeSession: () => true,
          sessionId: String(SESSION_ID),
          limit: 1,
          cursor: durableFirst.nextCursor,
        }),
      (error: unknown) => (error as { code?: string }).code === "history_cursor_query_mismatch",
    );

    // 实际分支切换：磁盘 rewind 代次 + 投影裁行，活跃游标同样失效。
    const liveFirst = await readPluginSessionHistoryPage({
      source: factsOnly,
      content: { kind: "active", rows },
      authorizeSession: () => true,
      sessionId: String(SESSION_ID),
      limit: 1,
    });
    assert.ok(liveFirst.nextCursor);
    await store.setRevert({
      sessionID: SESSION_ID,
      revert: {
        messageID: "msg-assistant-1" as MessageId,
        targetMessageID: "msg-assistant-1" as MessageId,
        keptMessageIDs: ["msg-user-1" as MessageId, "msg-assistant-1" as MessageId],
        branchCutAfterMessageID: "msg-assistant-1" as MessageId,
        branchGeneration: 1,
      },
    });
    await assert.rejects(
      () =>
        readPluginSessionHistoryPage({
          source: factsOnly,
          content: { kind: "active", rows },
          authorizeSession: () => true,
          sessionId: String(SESSION_ID),
          limit: 1,
          cursor: liveFirst.nextCursor,
        }),
      (error: unknown) => (error as { code?: string }).code === "history_cursor_branch_changed",
    );
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
