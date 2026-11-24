// OpenSpec 2.1「工具附页」的归属证明验收（见
// docs/specs/picode-native-plugin-session-tool-detail.md）。
//
// 真实 `SqliteSessionStore`（只写会话元数据，与 Host 落盘一致）+ 真实 `HostSessionRegistry`
// （工作区限定 JSONL 读口），证明：
// - 消息段复用 `session.message.actions` 的归属证明，工具段复用 3.4 工具元数据的可见投影；
// - 冻结的 `(messageId, toolCallId)` 必须同时命中同一条消息里可见的工具调用；别的消息、
//   别的调用、旧分支与非工具 part 一律 `unverified`；
// - 形状不对的选择器不进入任何读取；读失败上抛，不降级成"没有这次调用"。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SqliteSessionStore } from "@picode/adapters/storage";
import type { ProjectId, SessionId, WorkspaceId } from "@picode/contracts";
import { HostSessionRegistry, PiToV4Projector, replayPiJsonl } from "@picode/pi-host";
import {
  applyConversationDeltas,
  conversationDeltaSchema,
  conversationSnapshotSchema,
} from "@picode/shared/picode-protocol-v4";
import type { PersistedSessionHistorySource } from "../picode-protocol-v4/plugin-session-history.js";
import { resolveNativePluginSessionToolScope } from "./native-plugin-session-tool.js";

const BASE = process.platform === "win32" ? "D:/tmp" : tmpdir();
const WORKSPACE = process.platform === "win32" ? "D:/work/tool-detail" : "/work/tool-detail";
const OTHER_WORKSPACE =
  process.platform === "win32" ? "D:/work/tool-detail-other" : "/work/tool-detail-other";
const SESSION_ID = "tool-detail-session-1";
const OTHER_SESSION_ID = "tool-detail-session-2";
const PROJECT_ID = "tool-detail-project" as ProjectId;

/**
 * 最小 Pi JSONL：用户消息 + 一条带工具调用的助手消息 + 一条没有工具调用的助手消息。
 * 条目形状与 3.4 内容源夹具一致：`type: "message"` + `message.role` + `parentId`；
 * 工具调用写成 `content[].type: "toolCall"`，`readPiJsonl` 会把它投影成 tool part。
 */
function transcript(input: { sessionId: string; userId: string }): string {
  return [
    { cwd: WORKSPACE, id: input.sessionId, timestamp: "2026-03-01T00:00:00Z", type: "session" },
    {
      id: input.userId,
      message: { content: [{ text: "hello", type: "text" }], role: "user" },
      parentId: null,
      timestamp: "2026-03-01T00:00:01Z",
      type: "message",
    },
    {
      id: "assistant-1",
      message: {
        content: [
          {
            arguments: { path: "README.md" },
            id: "tool-1",
            name: "Read",
            type: "toolCall",
          },
        ],
        role: "assistant",
      },
      parentId: input.userId,
      timestamp: "2026-03-01T00:00:02Z",
      type: "message",
    },
    {
      id: "assistant-2",
      message: { content: [{ text: "done", type: "text" }], role: "assistant" },
      parentId: "assistant-1",
      timestamp: "2026-03-01T00:00:03Z",
      type: "message",
    },
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n")
    .concat("\n");
}

interface Harness {
  ports: Parameters<typeof resolveNativePluginSessionToolScope>[0];
  store: SqliteSessionStore;
}

async function createHarness(t: { after: (fn: () => Promise<void>) => void }): Promise<Harness> {
  await mkdir(BASE, { recursive: true });
  const root = await mkdtemp(join(BASE, "picode-tool-detail-"));
  const store = new SqliteSessionStore({ dbPath: join(root, "sessions.db") });
  for (const [sessionId, slug] of [
    [SESSION_ID, "tool-detail-session-1"],
    [OTHER_SESSION_ID, "tool-detail-session-2"],
  ] as const) {
    await store.createSession({
      directory: WORKSPACE,
      id: sessionId as SessionId,
      path: WORKSPACE,
      projectID: PROJECT_ID,
      slug,
      title: slug,
      version: "1",
      workspaceID: WORKSPACE as WorkspaceId,
    });
  }
  const workspaceDir = join(root, "pi-host-sessions", Buffer.from(WORKSPACE).toString("base64url"));
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(
    join(workspaceDir, `${SESSION_ID}.jsonl`),
    transcript({ sessionId: SESSION_ID, userId: "user-1" }),
  );
  await writeFile(
    join(workspaceDir, `${OTHER_SESSION_ID}.jsonl`),
    transcript({ sessionId: OTHER_SESSION_ID, userId: "other-user" }),
  );
  const registry = new HostSessionRegistry({
    createSession: async () => {
      throw new Error("tool verification must not start Pi");
    },
    nativeSessionsRoot: join(root, "unused"),
    storageRoot: root,
  });
  t.after(async () => {
    store.close();
    await rm(root, { force: true, recursive: true });
  });
  return {
    ports: {
      readPiTranscript: registry.readScopedSessionHistory.bind(registry),
      store,
    },
    store,
  };
}

function resolve(
  harness: Harness,
  input: { messageId: string; sessionId?: string; toolCallId: string; workspaceKey?: string },
) {
  return resolveNativePluginSessionToolScope({
    ...harness.ports,
    messageId: input.messageId,
    sessionId: input.sessionId ?? SESSION_ID,
    toolCallId: input.toolCallId,
    workspaceKey: input.workspaceKey ?? WORKSPACE,
  });
}

test("proves a tool call that belongs to the frozen message on the active branch", async (t) => {
  const harness = await createHarness(t);
  assert.deepEqual(await resolve(harness, { messageId: "assistant-1", toolCallId: "tool-1" }), {
    messageId: "assistant-1",
    status: "verified",
    toolCallId: "tool-1",
  });
  // 消息存在但那次调用不在它下面：不接受"消息对就行"的放宽。
  assert.deepEqual(await resolve(harness, { messageId: "assistant-2", toolCallId: "tool-1" }), {
    reason: "session_tool_not_found",
    status: "unverified",
  });
  // 调用 id 不存在。
  assert.deepEqual(await resolve(harness, { messageId: "assistant-1", toolCallId: "tool-other" }), {
    reason: "session_tool_not_found",
    status: "unverified",
  });
  // 别的会话的调用 id（同一份转录形状）也不属于本会话。
  assert.deepEqual(
    await resolve(harness, {
      messageId: "other-user",
      sessionId: SESSION_ID,
      toolCallId: "tool-1",
    }),
    { reason: "session_tool_message_unverified", status: "unverified" },
  );
});

for (const profile of ["continuous", "replayable"] as const) {
  test(`${profile}: live and replayed tool rows select the same persisted message`, async (t) => {
    const harness = await createHarness(t);
    const live = new PiToV4Projector(SESSION_ID, "live", { profile });
    const content = [
      { type: "toolCall", id: "tool-1", name: "read", arguments: { path: "README.md" } },
      { type: "toolCall", id: "late-tool", name: "read", arguments: {} },
    ];
    live.apply({ type: "agent_start" });
    live.apply({ type: "message_start", message: { role: "assistant" } });
    live.apply({
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_end", toolCall: content[0] },
    });
    live.apply({ type: "message_end", message: { role: "assistant", content } });
    let client = conversationSnapshotSchema.parse(live.getSnapshot());
    const row = (id: string) =>
      client.rows.window.find((item) => item.kind === "toolCall" && item.toolCallId === id);
    const before = row("tool-1");
    assert.ok(before?.kind === "toolCall");
    assert.equal(before.assistantTranscriptMessageId, undefined);
    const groupingId = before.assistantResponseId;
    assert.ok(groupingId?.startsWith("response:"));
    assert.equal(
      (await resolve(harness, { messageId: groupingId, toolCallId: before.toolCallId })).status,
      "unverified",
    );

    const receive = (deltas: ReturnType<PiToV4Projector["apply"]>) => {
      client = applyConversationDeltas(client, deltas.map((delta) => conversationDeltaSchema.parse(delta)));
    };
    receive(live.bindPersistedEntry("assistant-1", ["tool-1", "late-tool"]));
    assert.deepEqual(live.bindPersistedEntry("assistant-1", ["tool-1", "late-tool"]), []);
    assert.deepEqual(row("tool-1"), { ...before, assistantTranscriptMessageId: "assistant-1" });
    for (const id of ["tool-1", "late-tool", "orphan-tool"]) {
      receive(live.apply({ type: "tool_execution_start", toolCallId: id, toolName: "read" }));
      receive(live.apply({ type: "tool_execution_update", toolCallId: id, toolName: "read" }));
      receive(live.apply({ type: "tool_execution_end", toolCallId: id, toolName: "read" }));
    }
    for (const id of ["late-tool", "orphan-tool"]) {
      const tool = row(id);
      assert.ok(tool?.kind === "toolCall");
      assert.equal(tool.assistantTranscriptMessageId, id === "late-tool" ? "assistant-1" : undefined);
    }
    const replayed = new PiToV4Projector(SESSION_ID, "replayed", { profile });
    replayed.replay(replayPiJsonl(transcript({ sessionId: SESSION_ID, userId: "user-1" })));
    for (const item of [row("tool-1"), ...replayed.getSnapshot().rows.window.filter((row) => row.kind === "toolCall")]) {
      assert.ok(item?.kind === "toolCall");
      assert.equal(item.assistantTranscriptMessageId, "assistant-1");
      assert.deepEqual(
        await resolve(harness, { messageId: item.assistantTranscriptMessageId, toolCallId: item.toolCallId }),
        { messageId: "assistant-1", status: "verified", toolCallId: "tool-1" },
      );
    }
  });
}

test("refuses a tool call whose message or workspace cannot be proven", async (t) => {
  const harness = await createHarness(t);
  // 消息段失败：别的工作区、未登记会话、远端身份都不进入工具投影。
  assert.deepEqual(
    await resolve(harness, {
      messageId: "assistant-1",
      toolCallId: "tool-1",
      workspaceKey: OTHER_WORKSPACE,
    }),
    { reason: "session_tool_message_unverified", status: "unverified" },
  );
  assert.deepEqual(
    await resolve(harness, {
      messageId: "assistant-1",
      sessionId: "unknown-session",
      toolCallId: "tool-1",
    }),
    { reason: "session_tool_message_unverified", status: "unverified" },
  );
  assert.deepEqual(
    await resolve(harness, {
      messageId: "assistant-1",
      toolCallId: "tool-1",
      workspaceKey: "remote:ssh:example:22:demo:/work/tool-detail",
    }),
    { reason: "session_tool_message_unverified", status: "unverified" },
  );
});

test("keeps the tool selector bounded and never reads on a malformed id", async () => {
  const reads: string[] = [];
  const store: PersistedSessionHistorySource = {
    getSession: async (id) => {
      reads.push(String(id));
      return null;
    },
    messages: async () => {
      throw new Error("messages must not be read");
    },
  };
  for (const toolCallId of ["", "  ", "tool 1", "x".repeat(257)]) {
    assert.deepEqual(
      await resolveNativePluginSessionToolScope({
        messageId: "assistant-1",
        sessionId: SESSION_ID,
        store,
        toolCallId,
        workspaceKey: WORKSPACE,
      }),
      { reason: "session_tool_scope_unsupported", status: "unverified" },
      `toolCallId ${JSON.stringify(toolCallId)}`,
    );
  }
  assert.deepEqual(reads, []);
});

test("propagates read failures instead of reporting a missing tool call", async (t) => {
  const harness = await createHarness(t);
  await assert.rejects(
    resolveNativePluginSessionToolScope({
      ...harness.ports,
      messageId: "assistant-1",
      sessionId: SESSION_ID,
      store: {
        getSession: async () => {
          throw new Error("store unavailable");
        },
        messages: async () => [],
      },
      toolCallId: "tool-1",
      workspaceKey: WORKSPACE,
    }),
    /store unavailable/u,
  );
  await assert.rejects(
    resolveNativePluginSessionToolScope({
      messageId: "assistant-1",
      readPiTranscript: async () => {
        throw new Error("transcript unavailable");
      },
      sessionId: SESSION_ID,
      store: harness.store,
      toolCallId: "tool-1",
      workspaceKey: WORKSPACE,
    }),
    /transcript unavailable/u,
  );
});
