import assert from "node:assert/strict";
import test from "node:test";
import { PiToV4Projector } from "./projector.js";
import {
  contextEventsOf,
  deleteSessionBranch,
  readSessionTree,
  resolveSessionEntry,
  trimAssistantContentAtToolCall,
  withoutBranch,
  type SessionTreeSource,
} from "./session-tree.js";

const entries = [
  {
    id: "u1",
    parentId: null,
    type: "message",
    message: { role: "user", content: "hi", id: "msg-u" },
  },
  {
    id: "a1",
    parentId: "u1",
    type: "message",
    message: { role: "assistant", content: [{ type: "text", text: "yo" }] },
  },
  {
    id: "a2",
    parentId: "u1",
    type: "message",
    message: { role: "assistant", content: "side" },
  },
];

function source(leafId: string): SessionTreeSource {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return {
    getLeafId: () => leafId,
    getBranch: () =>
      leafId === "a1"
        ? [
            entries[0]!,
            entries[1]!,
            {
              type: "branch_summary",
              id: "b1",
              parentId: "a1",
              summary: "dropped the rest",
            },
          ]
        : [entries[0]!, entries[2]!],
    getTree: () => [
      {
        entry: entries[0]!,
        label: "start",
        children: [
          { entry: entries[1]!, children: [] },
          { entry: entries[2]!, children: [] },
        ],
      },
    ],
    getEntry: (id) => byId.get(id),
    getEntries: () => entries,
    appendLabelChange: () => "label",
  };
}

test("withoutBranch drops the side path and keeps the active one", () => {
  const kept = withoutBranch(
    [
      { id: "header", type: "session" },
      { id: "u", type: "message", parentId: null },
      { id: "main", type: "message", parentId: "u" },
      { id: "side", type: "message", parentId: "u" },
      { id: "side-leaf", type: "message", parentId: "side" },
      { id: "mark", type: "label", parentId: "main", targetId: "side" },
    ],
    "side-leaf",
    "main",
  );
  assert.deepEqual(
    kept.map((entry) => entry.id),
    ["header", "u", "main"],
  );
});

test("withoutBranch refuses the current branch", () => {
  assert.throws(
    () =>
      withoutBranch(
        [
          { id: "u", type: "message", parentId: null },
          { id: "main", type: "message", parentId: "u" },
        ],
        "main",
        "main",
      ),
    /current branch/u,
  );
});

test("deleteSessionBranch rewrites the file and does not rebuild context", () => {
  const file = [
    { id: "header", type: "session" },
    { id: "u", type: "message", parentId: null },
    { id: "main", type: "message", parentId: "u" },
    { id: "side", type: "message", parentId: "u" },
  ];
  let rewritten = false;
  const manager = {
    fileEntries: file,
    leafId: "main" as string | null,
    byId: new Map(file.map((entry) => [entry.id, entry])),
    _buildIndex(this: { fileEntries: typeof file; byId: Map<string, (typeof file)[number]> }) {
      this.byId = new Map(this.fileEntries.map((entry) => [entry.id, entry]));
    },
    _rewriteFile() {
      rewritten = true;
    },
    buildSessionContext() {
      throw new Error("should not rebuild context");
    },
  };
  deleteSessionBranch({ sessionManager: manager }, "side");
  assert.equal(rewritten, true);
  assert.equal(manager.leafId, "main");
  assert.deepEqual(
    manager.fileEntries.map((entry) => entry.id),
    ["header", "u", "main"],
  );
});

test("readSessionTree walks a chain deeper than the call stack", () => {
  const depth = 12_000;
  let root: { entry: (typeof entries)[number]; children: unknown[]; label?: string } | undefined;
  let parent: { children: unknown[] } | undefined;
  const chain = [];
  for (let index = 0; index < depth; index += 1) {
    const entry = {
      id: `n${index}`,
      parentId: index === 0 ? null : `n${index - 1}`,
      type: "message",
      message: { role: "user" as const, content: "x" },
    };
    chain.push(entry);
    const node = { entry, children: [] as unknown[] };
    if (!root) root = node;
    else parent?.children.push(node);
    parent = node;
  }
  const nodes = readSessionTree({
    getLeafId: () => `n${depth - 1}`,
    getBranch: () => chain.map((entry) => ({ id: entry.id })),
    getTree: () => [root!],
    getEntry: () => undefined,
    getEntries: () => chain,
    appendLabelChange: () => "",
  });
  assert.equal(nodes.length, depth);
  assert.equal(nodes[0]?.depth, 0);
  assert.equal(nodes[1]?.id, "n1");
  assert.equal(nodes.at(-1)?.id, `n${depth - 1}`);
  assert.equal(nodes.at(-1)?.depth, depth - 1);
  assert.equal(nodes.at(-1)?.leaf, true);
  assert.equal(nodes.at(-1)?.active, true);
});

test("readSessionTree marks the active path and leaf", () => {
  const nodes = readSessionTree(source("a1"));
  assert.deepEqual(
    nodes.map((node) => [node.id, node.active, node.leaf, node.role, node.label ?? ""]),
    [
      ["u1", true, false, "user", "start"],
      ["a1", true, true, "assistant", ""],
      ["a2", false, false, "assistant", ""],
    ],
  );
  assert.equal(nodes[1]?.preview, "yo");
});

test("resolveSessionEntry matches entry id, message id, then text", () => {
  const tree = source("a1");
  assert.equal(resolveSessionEntry(tree, "a2"), "a2");
  assert.equal(resolveSessionEntry(tree, "msg-u"), "u1");
  assert.equal(resolveSessionEntry(tree, "row:1", { text: "side", role: "assistant" }), "a2");
  assert.equal(resolveSessionEntry(tree, "missing", { text: "nope" }), undefined);
  assert.equal(
    resolveSessionEntry(tree, "row:9", {
      text: "hi",
      role: "user",
    }),
    "u1",
  );
});

test("resolveSessionEntry ignores Pi image notes when matching user text", () => {
  const note =
    "[Image: original 2560x1392, displayed at 2000x1088. Multiply coordinates by 1.28 to map to original image.]";
  const tree = source("u1");
  const entriesWithNote = tree.getEntries().map((entry) =>
    entry.id === "u1"
      ? { ...entry, message: { ...entry.message, content: `hi\n\n${note}` } }
      : entry,
  );
  const noted = {
    ...tree,
    getEntries: () => entriesWithNote,
  };
  assert.equal(resolveSessionEntry(noted, "row:9", { text: "hi", role: "user" }), "u1");
  assert.equal(
    resolveSessionEntry(noted, "row:9", { text: note, role: "user" }),
    undefined,
  );
});

test("resolveSessionEntry maps a tool call id to the result, else the call", () => {
  const entries = [
    {
      id: "a",
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "call-1", name: "read" }],
      },
    },
    {
      id: "t",
      type: "message",
      message: { role: "toolResult", toolCallId: "call-1", toolName: "read" },
    },
    {
      id: "b",
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "call-2", name: "bash" }],
      },
    },
  ];
  const tree: SessionTreeSource = {
    ...source("a"),
    getEntry: (id) => entries.find((entry) => entry.id === id),
    getEntries: () => entries,
  };
  assert.equal(resolveSessionEntry(tree, "call-1", { role: "tool" }), "t");
  assert.equal(resolveSessionEntry(tree, "call-2", { role: "tool" }), "b");
  assert.equal(resolveSessionEntry(tree, "missing", { role: "tool" }), undefined);
});

test("forking at a tool call drops later calls and the reply in that assistant message", () => {
  const content = [
    { type: "toolCall", id: "a1", name: "read" },
    { type: "toolCall", id: "a2", name: "read" },
    { type: "toolCall", id: "a3", name: "read" },
    { type: "text", text: "回复B" },
  ];
  const trimmed = trimAssistantContentAtToolCall(content, "call|a2");
  assert.deepEqual(
    trimmed?.map((part) => (part as { id?: string; text?: string }).id ?? (part as { text?: string }).text),
    ["a1", "a2"],
  );
  const events = contextEventsOf({
    getBranch: () => [
      {
        id: "user",
        parentId: null,
        type: "message",
        message: { role: "user", content: "hi" },
      },
      {
        id: "asst",
        parentId: "user",
        type: "message",
        message: { role: "assistant", content },
      },
      {
        id: "edit",
        parentId: "asst",
        type: "context_edit",
        targetId: "asst",
        replacement: { content: trimmed },
      },
    ],
  });
  assert.deepEqual(
    events.flatMap((event) => (event.type === "tool_execution_start" ? [event.toolCallId] : [])),
    ["a1", "a2"],
  );
  assert.equal(
    events.some((event) => JSON.stringify(event).includes("回复B")),
    false,
  );
});

test("context events keep a branch summary on the active path", () => {
  const events = contextEventsOf(source("a1"));
  assert.ok(events.some((event) => event.type === "branch_summary"));
  const projector = new PiToV4Projector("s1", "e1");
  for (const event of events) projector.apply(event);
  const marker = projector.getSnapshot().rows.window.find((row) => row.kind === "timelineMarker");
  assert.equal(
    marker && marker.kind === "timelineMarker" && marker.marker.type === "branchSummary"
      ? marker.marker.summary
      : "",
    "dropped the rest",
  );
});

test("contextEventsOf preserves pre-compaction messages and multiple compactions in chronological order", () => {
  const branch = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      timestamp: "2026-01-02T03:00:00.000Z",
      message: { role: "user", content: "before compact 1" },
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      timestamp: "2026-01-02T03:00:01.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "reply 1" }] },
    },
    {
      id: "k1",
      parentId: "a1",
      type: "compaction",
      timestamp: "2026-01-02T03:00:02.000Z",
      summary: "summary 1",
      firstKeptEntryId: "a1",
      tokensBefore: 1_000,
    },
    {
      id: "u2",
      parentId: "k1",
      type: "message",
      timestamp: "2026-01-02T03:00:03.000Z",
      message: { role: "user", content: "between compactions" },
    },
    {
      id: "a2",
      parentId: "u2",
      type: "message",
      timestamp: "2026-01-02T03:00:04.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "reply 2" }] },
    },
    {
      id: "k2",
      parentId: "a2",
      type: "compaction",
      timestamp: "2026-01-02T03:00:05.000Z",
      summary: "summary 2",
      firstKeptEntryId: "a2",
      tokensBefore: 2_000,
    },
    {
      id: "u3",
      parentId: "k2",
      type: "message",
      timestamp: "2026-01-02T03:00:06.000Z",
      message: { role: "user", content: "after compact 2" },
    },
    {
      id: "a3",
      parentId: "u3",
      type: "message",
      timestamp: "2026-01-02T03:00:07.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "reply 3" }] },
    },
  ];
  const events = contextEventsOf({ getBranch: () => branch });
  const projector = new PiToV4Projector("s-compact", "e1");
  projector.reload(events);
  const timeline = projector.getSnapshot().rows.window.flatMap((row) => {
    if (row.kind === "userInput") return [`U:${row.text}`];
    if (row.kind === "assistantText") return [`A:${row.text}`];
    if (row.kind === "timelineMarker" && row.marker.type === "compact") {
      return [`K:${row.marker.summary ?? ""}`];
    }
    return [];
  });
  assert.deepEqual(timeline, [
    "U:before compact 1",
    "A:reply 1",
    "K:summary 1",
    "U:between compactions",
    "A:reply 2",
    "K:summary 2",
    "U:after compact 2",
    "A:reply 3",
  ]);
});

test("contextEventsOf keeps ancestors across non-null and null context_edit entries without breaking parentId chain", () => {
  const fullContent = [
    { type: "toolCall", id: "c1", name: "read" },
    { type: "toolCall", id: "c2", name: "read" },
    { type: "text", text: "trimmed-away tail" },
  ];
  const trimmed = trimAssistantContentAtToolCall(fullContent, "c1");
  const branch = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      timestamp: "2026-01-02T03:00:00.000Z",
      message: { role: "user", content: "pre-compact question" },
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      timestamp: "2026-01-02T03:00:01.000Z",
      message: { role: "assistant", content: fullContent },
    },
    {
      id: "e1",
      parentId: "a1",
      type: "context_edit",
      targetId: "a1",
      replacement: { content: trimmed },
    },
    {
      id: "k1",
      parentId: "e1",
      type: "compaction",
      timestamp: "2026-01-02T03:00:02.000Z",
      summary: "compacted",
    },
    {
      id: "a-failed",
      parentId: "k1",
      type: "message",
      timestamp: "2026-01-02T03:00:03.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "failed assistant stays visible" }] },
    },
    {
      id: "e2",
      parentId: "a-failed",
      type: "context_edit",
      targetId: "a-failed",
      replacement: null,
    },
    {
      id: "u2",
      parentId: "e2",
      type: "message",
      timestamp: "2026-01-02T03:00:04.000Z",
      message: { role: "user", content: "follow-up after context_edit" },
    },
  ];
  const events = contextEventsOf({ getBranch: () => branch });
  const projector = new PiToV4Projector("s-edit-chain", "e1");
  projector.reload(events);
  const rows = projector.getSnapshot().rows.window;
  const users = rows.filter((row) => row.kind === "userInput").map((row) => row.text);
  const assistants = rows.filter((row) => row.kind === "assistantText").map((row) => row.text);
  const toolIds = rows.filter((row) => row.kind === "toolCall").map((row) => row.toolCallId);

  // pre-compact 祖先 u1 未因 e1/e2 断链而被截断。
  assert.deepEqual(users, ["pre-compact question", "follow-up after context_edit"]);
  // 非空 context_edit 生效（只留 c1、裁掉 c2 与尾段正文）；null context_edit 仅对 LLM 隐藏、画面仍可见。
  assert.deepEqual(toolIds, ["c1"]);
  assert.deepEqual(assistants, ["failed assistant stays visible"]);
});
