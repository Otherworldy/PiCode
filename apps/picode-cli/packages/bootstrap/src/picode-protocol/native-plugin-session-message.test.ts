// OpenSpec 2.1「会话消息操作栏」的归属证明验收（见
// docs/specs/picode-native-plugin-session-message-actions.md）。
//
// 真实 `SqliteSessionStore`（只写会话元数据，与 Host 落盘一致）+ 真实 `HostSessionRegistry`
// （工作区限定 JSONL 读口），证明：
// - 消息 id 与 3.3 历史 / 3.4 内容读同一表达式（Pi JSONL entry id），活跃分支外的不算；
// - 别的会话的消息、别的工作区、缺工作区块与远端身份一律 `unverified`；
// - 形状不对的选择器不进入任何读取；读失败上抛，不降级成"没有这条消息"。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SqliteSessionStore } from "@picode/adapters/storage";
import type { ProjectId, SessionId, WorkspaceId } from "@picode/contracts";
import { HostSessionRegistry } from "@picode/pi-host";
import { resolveNativePluginSessionMessageScope } from "./native-plugin-session-message.js";
import type { PersistedSessionHistorySource } from "../picode-protocol-v4/plugin-session-history.js";

const BASE = process.platform === "win32" ? "D:/tmp" : tmpdir();
const WORKSPACE = process.platform === "win32" ? "D:/work/message-actions" : "/work/message-actions";
const OTHER_WORKSPACE =
  process.platform === "win32" ? "D:/work/message-other" : "/work/message-other";
const SESSION_ID = "message-session-1";
const OTHER_SESSION_ID = "message-session-2";
const PROJECT_ID = "message-project" as ProjectId;

/**
 * 最小 Pi JSONL：一条 session header + 用户与助手两条消息（父子相连，同一条活跃分支）。
 * 条目形状与 3.4 内容源夹具一致：`type: "message"` + `message.role` + `parentId`。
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
      message: { content: [{ text: "hi", type: "text" }], role: "assistant" },
      parentId: input.userId,
      timestamp: "2026-03-01T00:00:02Z",
      type: "message",
    },
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n")
    .concat("\n");
}

interface Harness {
  root: string;
  store: SqliteSessionStore;
  /** 只读端口：真实存储 + 真实工作区限定转录。 */
  ports: Parameters<typeof resolveNativePluginSessionMessageScope>[0];
}

async function createHarness(t: { after: (fn: () => Promise<void>) => void }): Promise<Harness> {
  await mkdir(BASE, { recursive: true });
  const root = await mkdtemp(join(BASE, "picode-message-actions-"));
  const store = new SqliteSessionStore({ dbPath: join(root, "sessions.db") });
  // Host 打开 Pi 会话时只写会话元数据，真实正文归 Pi JSONL。
  await store.createSession({
    directory: WORKSPACE,
    id: SESSION_ID as SessionId,
    path: WORKSPACE,
    projectID: PROJECT_ID,
    slug: "message-session-1",
    title: "Message session",
    version: "1",
    workspaceID: WORKSPACE as WorkspaceId,
  });
  await store.createSession({
    directory: WORKSPACE,
    id: OTHER_SESSION_ID as SessionId,
    path: WORKSPACE,
    projectID: PROJECT_ID,
    slug: "message-session-2",
    title: "Other message session",
    version: "1",
    workspaceID: WORKSPACE as WorkspaceId,
  });
  const workspaceDir = join(root, "pi-host-sessions", Buffer.from(WORKSPACE).toString("base64url"));
  await mkdir(workspaceDir, { recursive: true });
  await writeFile(
    join(workspaceDir, `${SESSION_ID}.jsonl`),
    transcript({ sessionId: SESSION_ID, userId: "user-1" }),
  );
  // 另一条会话只有它自己的消息 id：拿它的 id 去证明本会话必须失败。
  await writeFile(
    join(workspaceDir, `${OTHER_SESSION_ID}.jsonl`),
    transcript({ sessionId: OTHER_SESSION_ID, userId: "other-user" }),
  );
  const registry = new HostSessionRegistry({
    createSession: async () => {
      throw new Error("message verification must not start Pi");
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
    root,
    store,
  };
}

test("proves the selected message from the workspace-scoped transcript", async (t) => {
  const harness = await createHarness(t);
  for (const messageId of ["user-1", "assistant-1"]) {
    assert.deepEqual(
      await resolveNativePluginSessionMessageScope({
        ...harness.ports,
        messageId,
        sessionId: SESSION_ID,
        workspaceKey: WORKSPACE,
      }),
      { messageId, status: "verified" },
    );
  }
  // 别的会话里的消息 id 不属于本会话。
  assert.deepEqual(
    await resolveNativePluginSessionMessageScope({
      ...harness.ports,
      messageId: "other-user",
      sessionId: SESSION_ID,
      workspaceKey: WORKSPACE,
    }),
    { reason: "session_message_not_found", status: "unverified" },
  );
  // 不存在的消息 id 与"读不到"区分开：这里是明确的 not_found。
  assert.deepEqual(
    await resolveNativePluginSessionMessageScope({
      ...harness.ports,
      messageId: "entry-missing",
      sessionId: SESSION_ID,
      workspaceKey: WORKSPACE,
    }),
    { reason: "session_message_not_found", status: "unverified" },
  );
});

test("refuses a message whose session workspace cannot be proven", async (t) => {
  const harness = await createHarness(t);
  const resolve = (input: { sessionId: string; workspaceKey: string; messageId: string }) =>
    resolveNativePluginSessionMessageScope({ ...harness.ports, ...input });

  // 别的工作区（严格相等，不归一化）。
  assert.deepEqual(await resolve({ messageId: "user-1", sessionId: SESSION_ID, workspaceKey: OTHER_WORKSPACE }), {
    reason: "session_message_workspace_mismatch",
    status: "unverified",
  });
  // 未登记的会话。
  assert.deepEqual(await resolve({ messageId: "user-1", sessionId: "unknown-session", workspaceKey: WORKSPACE }), {
    reason: "session_message_metadata_missing",
    status: "unverified",
  });
  // 远端身份与没有可用工作区 key 的会话都在读取之前失败。
  // 三个工作区字段都为空：无法证明归属。
  const unbound = await harness.store.createSession({
    directory: "",
    id: "message-session-unbound" as SessionId,
    projectID: PROJECT_ID,
    slug: "message-session-unbound",
    title: "Unbound",
    version: "1",
  });
  assert.deepEqual(
    await resolve({ messageId: "user-1", sessionId: unbound.id, workspaceKey: WORKSPACE }),
    { reason: "session_message_workspace_unverifiable", status: "unverified" },
  );
  assert.deepEqual(
    await resolve({
      messageId: "user-1",
      sessionId: SESSION_ID,
      workspaceKey: "remote:ssh:example:22:demo:/work/message-actions",
    }),
    { reason: "session_message_scope_unsupported", status: "unverified" },
  );
});

test("keeps the selector bounded and never reads on a malformed message id", async () => {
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
  for (const messageId of ["", "  ", "../escape", "a b", "x".repeat(201)]) {
    assert.deepEqual(
      await resolveNativePluginSessionMessageScope({
        messageId,
        sessionId: SESSION_ID,
        store,
        workspaceKey: WORKSPACE,
      }),
      { reason: "session_message_scope_unsupported", status: "unverified" },
      `messageId ${JSON.stringify(messageId)}`,
    );
  }
  assert.deepEqual(reads, []);
});

test("propagates read failures instead of reporting a missing message", async (t) => {
  const harness = await createHarness(t);
  await assert.rejects(
    resolveNativePluginSessionMessageScope({
      ...harness.ports,
      messageId: "user-1",
      sessionId: SESSION_ID,
      workspaceKey: WORKSPACE,
      store: {
        getSession: async () => {
          throw new Error("store unavailable");
        },
        messages: async () => [],
      },
    }),
    /store unavailable/u,
  );
  // 转录读失败同样不能降级成"没有这条消息"（持久消息为空时读口错误原样上抛）。
  await assert.rejects(
    resolveNativePluginSessionMessageScope({
      messageId: "user-1",
      readPiTranscript: async () => {
        throw new Error("transcript unavailable");
      },
      sessionId: SESSION_ID,
      store: harness.store,
      workspaceKey: WORKSPACE,
    }),
    /transcript unavailable/u,
  );
});