// OpenSpec 3.3 用户选区（`session.selection.read`）的验收场景。
//
// 用真实 `NativePluginAuthority`（可控授权库存）签发绑定，证明：
// - 目标只来自绑定：载荷必须是严格空对象，带会话/消息/工作区/行号字段一律拒绝且不读会话；
// - 交付事实来自权威转录里的 `# userselect:` 块，逐条选段都要用更早的可见正文重新证明；
// - 思考、工具与交付行自身都不作证据；文件选段与超限条目只计数，不发布；
// - 工作区核对、读取前后复核与冷读边界与 3.3 历史同一套。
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
  SessionInputRecord,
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
  formatDeliveredConversationSelectionsBlock,
  zcodeNativePluginSessionSelectionResultSchema,
  type ZCodeNativePluginSessionSelectionResult,
} from "@picode/shared";
import { conversationRowSchema } from "@picode/shared/picode-protocol-v4";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import {
  dispatchNativePluginSessionSelection,
  NativePluginSessionSelectionDispatchError,
  type NativePluginSessionSelectionAuthority,
  type NativePluginSessionSelectionDispatchErrorCode,
  type NativePluginSessionSelectionResult,
} from "./native-plugin-session-selection.js";
import type { PersistedSessionHistorySource } from "./plugin-session-history.js";

const WORKSPACE = "D:/work/app";
const SESSION_ID = "session-1" as SessionId;
const OTHER_SESSION_ID = "session-2" as SessionId;
const PLUGIN_ID = "sample@fixture-market";
const DIGEST = "d".repeat(64);

const SELECTION_READ: NativePluginGrantTarget = {
  family: "capability",
  id: "session.selection.read",
  version: 1,
};
const SESSION_READ: NativePluginGrantTarget = {
  family: "capability",
  id: "session.read",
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
const RESOURCE_SCOPE: NativePluginScope = {
  kind: "resource",
  workspaceKey: WORKSPACE,
  resource: { kind: "file", id: "file-1" },
};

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
      { id: "session.selection.read", version: 1, workspaceKey: WORKSPACE },
      // 仅用于「拿别的能力绑定来读选区」这条门禁用例：授权本身仍按逐能力目标判定。
      { id: "session.read", version: 1, workspaceKey: WORKSPACE },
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
  if (!host.authority.readLease(scope)) {
    host.authority.acquireLease({ ownerId: "session-host", scope });
  }
  return host.authority.issueBinding({
    attachmentId: attachment.attachmentId,
    pluginId: PLUGIN_ID,
    scope,
    target: input.target ?? SELECTION_READ,
  });
}

function recordingAuthority(authority: NativePluginAuthority): {
  calls: string[];
  port: NativePluginSessionSelectionAuthority;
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

function reasoningPart(messageID: string, text: string): MessagePart {
  return {
    id: `${messageID}-reasoning` as PartId,
    messageID: messageID as MessageId,
    sessionID: SESSION_ID,
    text,
    time: { start: 1 },
    type: "reasoning",
  };
}

function toolPart(messageID: string, output: string): MessagePart {
  return {
    id: `${messageID}-tool` as PartId,
    callID: "call-1",
    messageID: messageID as MessageId,
    sessionID: SESSION_ID,
    state: {
      input: { command: "ls" },
      metadata: {},
      output,
      status: "completed",
      time: { start: 1, end: 2 },
      title: "bash",
    },
    tool: "bash",
    type: "tool",
  };
}

function userMessage(id: string, text: string, createdAt = 1_000): MessageWithParts {
  return {
    info: {
      agent: "picode",
      id: id as MessageId,
      role: "user",
      sessionID: SESSION_ID,
      time: { created: createdAt },
    },
    parts: [textPart(id, text)],
  } as MessageWithParts;
}

function assistantMessage(
  id: string,
  parts: MessagePart[],
  createdAt = 2_000,
): MessageWithParts {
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
      time: { created: createdAt },
      tokens: { cache: { read: 0, write: 0 }, input: 0, output: 0, reasoning: 0 },
    },
    parts,
  } as MessageWithParts;
}

interface FakeSource extends PersistedSessionHistorySource {
  calls: string[];
}

function fakeSource(input: {
  messages: MessageWithParts[];
  sessions?: Record<string, SessionInfo>;
  sessionInputs?: SessionInputRecord[];
  beforeMessages?: () => void;
}): FakeSource {
  const sessions: Record<string, SessionInfo> = input.sessions ?? { [SESSION_ID]: sessionInfo() };
  const calls: string[] = [];
  const sessionInputs =
    input.sessionInputs ??
    input.messages
      .filter((message) => message.info.role === "user")
      .map((message, index) => ({
        id: `input-${index + 1}`,
        sessionID: SESSION_ID,
        kind: "sendText",
        delivery: "startNow" as const,
        payload: { text: message.parts.filter((part) => part.type === "text").map((part) => part.text).join("") },
        admittedSequence: index + 1,
        promotedSequence: index + 1,
        promotedMessageID: message.info.id,
        status: "promoted" as const,
        time: { created: 1_000 + index, updated: 1_000 + index },
      } satisfies SessionInputRecord));
  const source = {
    calls,
    async listSessionInputs(request: { sessionID: SessionId; status?: "admitted" | "promoted" | "cancelled" | "discarded" | "failed" }) {
      calls.push("listSessionInputs");
      return sessionInputs.filter(
        (record) =>
          record.sessionID === request.sessionID &&
          (!request.status || record.status === request.status),
      );
    },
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
      throw new Error("selection delivery must not resume the session runtime");
    },
  };
  return source as unknown as FakeSource;
}

// ---- 交付块与活跃行 ----

function promotedInput(text: string, messageID = "promoted-message"): SessionInputRecord {
  return {
    id: `input-${messageID}`,
    sessionID: SESSION_ID,
    kind: "sendText",
    delivery: "startNow",
    payload: { text },
    admittedSequence: 1,
    promotedSequence: 1,
    promotedMessageID: messageID as MessageId,
    status: "promoted",
    time: { created: 1_000, updated: 1_000 },
  };
}

function deliveredPrompt(question: string, selections: Array<{ text: string; path?: string }>): string {
  return `${question}\n\n${formatDeliveredConversationSelectionsBlock(selections)}`;
}

function liveRow(row: ConversationRow): ConversationRow {
  return conversationRowSchema.parse(row) as ConversationRow;
}

function liveUserRow(input: {
  rowId: number;
  text: string;
  messageId?: string;
  origin?: "realUser" | "backgroundResult" | "synthetic";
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
  });
}

function liveAssistantRow(input: {
  rowId: number;
  text: string;
  messageId?: string;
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
    state: "complete",
    ...(input.settlement ? { subagentSettlement: true as const } : {}),
  });
}

// ---- 断言辅助 ----

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

function expectDispatchError(code: NativePluginSessionSelectionDispatchErrorCode) {
  return (error: unknown): boolean => {
    assert.ok(
      error instanceof NativePluginSessionSelectionDispatchError,
      `expected dispatch error, got ${String(error)}`,
    );
    assert.equal(error.code, code);
    return true;
  };
}

function selectionOf(result: NativePluginSessionSelectionResult) {
  assert.equal(result.kind, "selection");
  if (result.kind !== "selection") throw new Error("expected a selection result");
  // 每条读取都要通过公开 DTO 校验：不发布路径、行号或其它字段。
  assert.deepEqual(zcodeNativePluginSessionSelectionResultSchema.parse(result), result);
  return result;
}

function textsOf(result: NativePluginSessionSelectionResult): string[] {
  return selectionOf(result).selections.map((entry) => entry.text);
}

// ---- 成功交付 ----

test("a delivered assistant paragraph is published with its evidence row", async () => {
  const host = createHost();
  const binding = issue(host);
  const { calls, port } = recordingAuthority(host.authority);
  const source = fakeSource({
    messages: [
      userMessage("msg-user-1", "how do I deploy?"),
      assistantMessage("msg-assistant-1", [
        textPart("msg-assistant-1", "Run ./deploy.sh after the tests pass."),
      ]),
      userMessage("msg-user-2", deliveredPrompt("explain this", [{ text: "Run ./deploy.sh" }]), 3_000),
    ],
  });

  const result = selectionOf(
    await dispatchNativePluginSessionSelection({ authority: port, binding, source }, {}),
  );

  assert.equal(result.sessionId, SESSION_ID);
  // 交付行 = 带块的那条真实用户消息；证据行 = 更早的助手正文。
  assert.deepEqual(result.delivery, { createdAt: 3_000, messageId: "msg-user-2" });
  assert.deepEqual(result.selections, [
    {
      messageId: "msg-assistant-1",
      role: "assistant",
      text: "Run ./deploy.sh",
      truncated: false,
    },
  ]);
  assert.equal(result.excludedCount, 0);
  // provenance 查询也是冷读的权威账本读口。
  assert.deepEqual(source.calls, ["getSession", "messages", "listSessionInputs"]);
  // 读取前复核一次，`deliver` 再包住读取前后两次。
  assert.deepEqual(calls, ["verify", "deliver"]);
});

test("a delivered user paragraph stays proven and only visible text is published", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [
      userMessage("msg-user-1", "the answer is 42 because of the fixture"),
      userMessage("msg-user-2", deliveredPrompt("keep this", [{ text: "the answer is 42" }]), 2_000),
    ],
  });

  const result = selectionOf(
    await dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
  );
  assert.deepEqual(result.selections, [
    { messageId: "msg-user-1", role: "user", text: "the answer is 42", truncated: false },
  ]);
});

test("reasoning, tool payloads and self-referential blocks are never published", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [
      userMessage("msg-user-1", "run the command"),
      assistantMessage("msg-assistant-1", [
        textPart("msg-assistant-1", "The deploy finished."),
        reasoningPart("msg-assistant-1", "REASONING-SECRET plan"),
        toolPart("msg-assistant-1", "TOOL-SECRET output"),
      ]),
      userMessage(
        "msg-user-2",
        deliveredPrompt("why?", [
          { text: "The deploy finished." },
          { text: "REASONING-SECRET" },
          { text: "TOOL-SECRET" },
          // 只在交付行自身出现的文本：块里写着也不算证明。
          { text: "this sentence only exists in the delivery block" },
        ]),
        3_000,
      ),
    ],
  });

  const result = selectionOf(
    await dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
  );

  assert.deepEqual(result.selections, [
    { messageId: "msg-assistant-1", role: "assistant", text: "The deploy finished.", truncated: false },
  ]);
  assert.equal(result.excludedCount, 3);
  const serialized = JSON.stringify(result);
  for (const hidden of ["REASONING-SECRET", "TOOL-SECRET", "delivery block"]) {
    assert.ok(!serialized.includes(hidden), `result leaked ${hidden}`);
  }
});

test("file selections, blanks, duplicates and overflow are counted, not published", async () => {
  const host = createHost();
  const binding = issue(host);
  const assistantText = "alpha beta gamma delta";
  const overflow = Array.from({ length: 8 }, (_, index) => ({ text: `filler-${index}` }));
  const source = fakeSource({
    messages: [
      assistantMessage("msg-assistant-1", [
        textPart("msg-assistant-1", `${assistantText} ${overflow.map(({ text }) => text).join(" ")}`),
      ]),
      userMessage(
        "msg-user-2",
        deliveredPrompt("take these", [
          { path: "src/index.ts", text: "alpha" },
          { text: "   " },
          { text: "alpha" },
          { text: "alpha" },
          ...overflow,
          { text: "not in any earlier row" },
        ]),
        3_000,
      ),
    ],
  });

  const result = selectionOf(
    await dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
  );

  // 发布顺序与块内顺序一致：`alpha` 占第一格，其后 7 条 filler 填满 8 格。
  assert.deepEqual(textsOf(result), ["alpha", ...overflow.slice(0, 7).map(({ text }) => text)]);
  assert.equal(result.selections.length, 8);
  // 路径选段、空文本、重复（第 2 次）、超限的第 8 条 filler、未证明条目 = 5 条。
  assert.equal(result.excludedCount, 5);
  assert.ok(!JSON.stringify(result).includes("src/index.ts"));
});

test("a long selection is truncated and flagged, never silently shortened", async () => {
  const host = createHost();
  const binding = issue(host);
  const long = "x".repeat(4_500);
  const source = fakeSource({
    messages: [
      userMessage("msg-user-1", `long body ${long}`),
      userMessage("msg-user-2", deliveredPrompt("keep it", [{ text: long }]), 2_000),
    ],
  });

  const result = selectionOf(
    await dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
  );
  assert.equal(result.selections.length, 1);
  assert.equal(result.selections[0]?.truncated, true);
  assert.equal(result.selections[0]?.text.length, 4_000);
});

test("an active session serves the delivery from projection rows only", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [],
    sessionInputs: [
      promotedInput(
        deliveredPrompt("why is it green?", [{ text: "The build is green." }]),
        "row-entity-2",
      ),
    ],
  });
  const rows = [
    liveAssistantRow({ messageId: "row-entity-1", rowId: 1, text: "The build is green." }),
    liveUserRow({
      messageId: "row-entity-2",
      rowId: 2,
      text: deliveredPrompt("why is it green?", [{ text: "The build is green." }]),
    }),
  ];

  const result = selectionOf(
    await dispatchNativePluginSessionSelection(
      { activeRows: () => rows, authority: host.authority, binding, source },
      {},
    ),
  );
  assert.deepEqual(result.delivery, { createdAt: 1_002, messageId: "row-entity-2" });
  assert.deepEqual(result.selections, [
    { messageId: "row-entity-1", role: "assistant", text: "The build is green.", truncated: false },
  ]);
  // 已加载会话仍只读投影与 provenance 账本，不读持久消息。
  assert.deepEqual(source.calls, ["getSession", "listSessionInputs"]);
});

test("a rewound branch no longer publishes the abandoned delivery", async () => {
  const host = createHost();
  const binding = issue(host);
  const abandoned = userMessage(
    "msg-user-2",
    deliveredPrompt("old branch", [{ text: "first answer" }]),
    2_000,
  );
  const kept = [
    userMessage("msg-user-1", "first question", 1_000),
    assistantMessage("msg-assistant-1", [textPart("msg-assistant-1", "first answer")], 1_500),
  ];
  const source = fakeSource({
    messages: [...kept, abandoned, userMessage("msg-user-3", "new question", 4_000)],
    sessions: {
      [SESSION_ID]: sessionInfo({
        revert: {
          messageID: "msg-assistant-1" as MessageId,
          // cut = 提交时 transcript 尾部（被放弃的那条交付）；其后的消息属于新分支。
          branchCutAfterMessageID: "msg-user-2" as MessageId,
          branchGeneration: 1,
          createdMessageID: "msg-user-3" as MessageId,
          keptMessageIDs: ["msg-user-1", "msg-assistant-1"] as MessageId[],
          targetMessageID: "msg-assistant-1" as MessageId,
        },
      }),
    },
  });

  const result = await dispatchNativePluginSessionSelection(
    { authority: host.authority, binding, source },
    {},
  );
  assert.deepEqual(result, { kind: "empty" });
});

test("the newest delivery wins and is not self-proven by itself", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [
      userMessage("msg-user-1", "earlier visible body"),
      userMessage("msg-user-2", deliveredPrompt("first", [{ text: "earlier visible" }]), 2_000),
      userMessage("msg-user-3", deliveredPrompt("second", [{ text: "earlier visible body" }]), 3_000),
    ],
  });

  const result = selectionOf(
    await dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
  );
  assert.equal(result.delivery.messageId, "msg-user-3");
  // 更早的 msg-user-2 只发布了「first」正文：它自己的交付块（旧选段 JSON）不算可见正文，
  // 因此证据只能是 msg-user-1。
  assert.deepEqual(result.selections, [
    { messageId: "msg-user-1", role: "user", text: "earlier visible body", truncated: false },
  ]);
});

test("without a delivered block the result stays empty", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [userMessage("msg-user-1", "no selections here")],
  });
  assert.deepEqual(
    await dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
    { kind: "empty" },
  );
});

test("a cold Pi transcript serves the delivery without starting the runtime", async (t) => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [],
    sessionInputs: [
      promotedInput(
        deliveredPrompt("explain this", [{ text: "Run ./deploy.sh" }]),
        "msg-user-2",
      ),
    ],
  });
  const storageRoot = await mkdtemp(
    join(process.platform === "win32" ? "D:/tmp" : tmpdir(), "picode-selection-cold-"),
  );
  t.after(() => rm(storageRoot, { force: true, recursive: true }));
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
      throw new Error("cold selection must not start Pi");
    },
  });
  const header = { type: "session", id: SESSION_ID, cwd: WORKSPACE };
  const entry = (id: string, parentId: string | null, role: "user" | "assistant", text: string) => ({
    id,
    parentId,
    type: "message",
    timestamp: "2026-03-01T00:00:00Z",
    message: { role, content: [{ type: "text", text }] },
  });
  await writeFile(
    file,
    [
      header,
      entry("msg-user-1", null, "user", "how do I deploy?"),
      entry("msg-assistant-1", "msg-user-1", "assistant", "Run ./deploy.sh after the tests pass."),
      entry(
        "msg-user-2",
        "msg-assistant-1",
        "user",
        deliveredPrompt("explain this", [{ text: "Run ./deploy.sh" }]),
      ),
    ]
      .map((item) => JSON.stringify(item))
      .join("\n"),
  );

  const result = selectionOf(
    await dispatchNativePluginSessionSelection(
      {
        authority: host.authority,
        binding,
        source,
        async readPiHistory(target: { sessionId: string; identity: string }) {
          assert.deepEqual(target, { sessionId: SESSION_ID, identity: WORKSPACE });
          return registry.readScopedSessionHistory(target);
        },
      },
      {},
    ),
  );

  assert.deepEqual(result.delivery, {
    createdAt: result.delivery.createdAt,
    messageId: "msg-user-2",
  });
  assert.deepEqual(result.selections, [
    { messageId: "msg-assistant-1", role: "assistant", text: "Run ./deploy.sh", truncated: false },
  ]);
  // provenance 查询追加在持久消息与限定 JSONL 读口之后。
  assert.deepEqual(source.calls, ["getSession", "messages", "listSessionInputs"]);
  assert.equal(registry.get(SESSION_ID), undefined);
});

// ---- 载荷与绑定门禁 ----

test("a payload can never rewrite the target", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({ messages: [] });

  for (const payload of [
    { sessionId: OTHER_SESSION_ID },
    { messageId: "msg-user-1" },
    { workspacePath: "D:/work/other" },
    { rowId: 3 },
    { input: {} },
  ]) {
    await assert.rejects(
      dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, payload),
      expectDispatchError("selection_request_invalid"),
    );
  }
  await assert.rejects(
    dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, undefined),
    expectDispatchError("selection_request_invalid"),
  );
  // 无效载荷连会话读口都不碰。
  assert.deepEqual(source.calls, []);
});

test("only the published session.selection.read contract and session scope are accepted", async () => {
  const host = createHost();
  const source = fakeSource({ messages: [] });

  await assert.rejects(
    dispatchNativePluginSessionSelection(
      { authority: host.authority, binding: issue(host, { target: SESSION_READ }), source },
      {},
    ),
    expectDispatchError("selection_capability_invalid"),
  );
  await assert.rejects(
    dispatchNativePluginSessionSelection(
      { authority: host.authority, binding: issue(host, { target: LEGACY_ASK }), source },
      {},
    ),
    expectDispatchError("selection_capability_invalid"),
  );
  // 授权端口不会为会话能力签发工作区/资源级作用域，所以这里直接构造这种绑定：
  // 派发边界仍必须按作用域拒绝，不能因为「签发不出来」就省掉判断。
  for (const scope of [WORKSPACE_SCOPE, RESOURCE_SCOPE]) {
    await assert.rejects(
      dispatchNativePluginSessionSelection(
        { authority: host.authority, binding: { ...issue(host), scope }, source },
        {},
      ),
      expectDispatchError("selection_scope_invalid"),
    );
  }
  assert.deepEqual(source.calls, []);
});

test("a revoked capability is rejected before any read", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({ messages: [] });
  host.state.current = grants({ ui: [] });

  await assert.rejects(
    dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
    { code: "plugin_authority_revoked" },
  );
  assert.deepEqual(source.calls, []);
});

test("a scope without a workspace key is refused", async () => {
  const host = createHost();
  const binding: NativePluginBinding = {
    ...issue(host),
    scope: { kind: "session", sessionId: SESSION_ID, workspaceKey: "   " },
  };
  const source = fakeSource({ messages: [] });
  await assert.rejects(
    dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
    expectDispatchError("selection_scope_invalid"),
  );
  assert.deepEqual(source.calls, []);
});

// ---- 工作区绑定 ----

test("a session of another workspace is refused before reading any body", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [userMessage("msg-user-1", "secret body")],
    sessions: { [SESSION_ID]: sessionInfo({ directory: "D:/work/other" }) },
  });

  await assert.rejects(
    dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
    expectDispatchError("selection_workspace_mismatch"),
  );
  assert.deepEqual(source.calls, ["getSession"]);
});

test("a session without an authoritative workspace key cannot be verified", async () => {
  const host = createHost();
  const binding = issue(host);
  const session = sessionInfo();
  delete (session as { directory?: string }).directory;
  const source = fakeSource({ messages: [], sessions: { [SESSION_ID]: session } });

  await assert.rejects(
    dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
    expectDispatchError("selection_workspace_unverifiable"),
  );
  assert.deepEqual(source.calls, ["getSession"]);
});

test("a missing session is reported with the history session code", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({ messages: [], sessions: {} });
  await assert.rejects(
    dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
    (error: unknown) => codeOf(error) === "history_session_not_found",
  );
});

// ---- 交付前复核 ----

test("a revocation during the read withholds the delivery", async () => {
  const host = createHost();
  const binding = issue(host);
  const source = fakeSource({
    messages: [userMessage("msg-user-1", "body")],
    // 读取期间撤权：`deliver` 在交付前复核失败，内容不交给插件。
    beforeMessages: () => {
      host.state.current = grants({ ui: [] });
    },
  });

  await assert.rejects(
    dispatchNativePluginSessionSelection({ authority: host.authority, binding, source }, {}),
    { code: "plugin_authority_revoked" },
  );
  assert.deepEqual(source.calls, ["getSession", "messages"]);
});