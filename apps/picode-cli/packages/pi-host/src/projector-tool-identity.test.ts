import assert from "node:assert/strict";
import test from "node:test";
import { applyConversationDeltas } from "@picode/shared/picode-protocol-v4";
import { ExtensionUiHost } from "./extension-ui-host.js";
import { replayPiJsonl } from "./jsonl-history.js";
import { PiToV4Projector } from "./projector.js";

function toolRows(projector: PiToV4Projector) {
  return projector.getSnapshot().rows.window.filter((row) => row.kind === "toolCall");
}

function call(id: string, path: string) {
  return { type: "toolCall", id, name: "read", arguments: { path } };
}

function startTool(projector: PiToV4Projector, id: string, path: string, at: number) {
  return projector.apply({
    type: "tool_execution_start",
    at,
    toolCallId: id,
    toolName: "read",
    args: { path },
  });
}

function endTool(projector: PiToV4Projector, id: string, text: string, at: number) {
  return projector.apply({
    type: "tool_execution_end",
    at,
    toolCallId: id,
    toolName: "read",
    result: { content: [{ type: "text", text }] },
  });
}

for (const profile of ["continuous", "replayable"] as const) {
  test(`${profile}: a correlated ask uses the executing row and preserves its presentation`, () => {
    const projector = new PiToV4Projector("s1", "e1", { profile });
    const ui = new ExtensionUiHost();
    const toolName = "ask_user_question";
    const rawId = "call|shared";
    projector.apply({ type: "agent_start" });
    const startResponse = () => projector.apply({ type: "message_start", message: { role: "assistant" } });
    const streamCall = () => projector.apply({
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: { id: "shared", name: toolName } },
    });
    startResponse();
    streamCall();
    projector.apply({ type: "tool_execution_start", toolCallId: rawId, toolName });
    // 新响应复用了短 ID，但问卷来自前一个仍在执行的工具。
    startResponse();
    streamCall();
    const before = structuredClone(projector.getSnapshot());
    const ask = (id: string, toolCallId: string) => {
      ui.handle({
        type: "extension_ui_request", method: "ask", id, toolCallId,
        questions: [{ question: "Which?", options: [{ label: "One" }] }],
      });
      return projector.replaceInteractions(ui.snapshot().pending);
    };
    const deltas = [
      ...ask("question", "shared"),
      ...ask("other-question", "another|shared"),
    ];
    assert.deepEqual(toolRows(projector).map((row) => [row.toolName, row.status]), [
      ["AskUserQuestion", "running"],
      [toolName, "inputStreaming"],
    ]);
    deltas.push(...projector.apply({
      type: "tool_execution_update", toolCallId: rawId, toolName,
      partialResult: { content: [{ text: "waiting" }] },
    }));
    assert.equal(toolRows(projector)[0]?.toolName, "AskUserQuestion");
    deltas.push(...projector.apply({ type: "tool_execution_end", toolCallId: rawId, toolName }));
    assert.deepEqual(projector.getSnapshot().pendingInteractions.map((item) => item.interactionId), ["other-question"]);
    const nextRawId = "another|shared";
    deltas.push(...projector.apply({ type: "tool_execution_start", toolCallId: nextRawId, toolName }));
    deltas.push(...projector.replaceInteractions(projector.getSnapshot().pendingInteractions));
    deltas.push(...projector.apply({ type: "tool_execution_end", toolCallId: nextRawId, toolName }));
    assert.deepEqual(toolRows(projector).map((row) => [row.toolName, row.status]), [
      ["AskUserQuestion", "success"],
      [toolName, "success"],
    ]);
    assert.deepEqual(
      { ...applyConversationDeltas(before, deltas), seq: projector.getSnapshot().seq },
      projector.getSnapshot(),
    );
  });

  test(`${profile}: live responses can reuse an exact call ID without sharing a row or owner`, () => {
    const projector = new PiToV4Projector("s1", "e1", { profile });
    projector.apply({ type: "agent_start", at: 1_000 });
    const before = structuredClone(projector.getSnapshot());
    const deltas = [];
    const id = "shared";
    for (const [index, mode] of ["streamed", "final-only", "aborted"].entries()) {
      const start = (index + 1) * 1_000;
      const tool = call(id, mode);
      deltas.push(...projector.apply({
        type: "message_start",
        message: { role: "assistant", timestamp: start },
      }));
      if (mode !== "final-only") {
        deltas.push(...projector.apply({
          type: "message_update",
          at: start + 100,
          assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: tool },
        }));
        assert.equal(toolRows(projector).length, index + 1);
        assert.equal(toolRows(projector).at(-1)?.assistantTranscriptMessageId, undefined);
      }
      if (mode === "aborted") projector.markAborted();
      deltas.push(...projector.apply({
        type: "message_end",
        at: start + 200,
        message: { role: "assistant", content: [tool], ...(mode === "aborted" ? { stopReason: "aborted" } : {}) },
      }));
      if (mode !== "aborted") {
        deltas.push(...projector.bindPersistedEntry(`entry-${index}`, [id]));
        assert.deepEqual(projector.bindPersistedEntry(`entry-${index}`, [id]), []);
      }
      deltas.push(...startTool(projector, id, mode, start + 300));
      assert.equal(toolRows(projector).length, index + 1);
      deltas.push(...endTool(projector, id, mode, start + 400));
    }
    const rows = toolRows(projector);
    assert.equal(new Set(rows.map((row) => row.assistantResponseId)).size, 3);
    assert.deepEqual(rows.map((row) => [
      row.toolCallId,
      row.assistantTranscriptMessageId,
      JSON.parse(row.inputText).path,
      row.output?.text,
      row.status,
      row.assistantResponseDurationMs,
      row.assistantResponseTtftMs,
      row.assistantResponseStartedAt,
      row.executionStartedAt,
      row.endedAt,
    ]), [
      [id, "entry-0", "streamed", "streamed", "success", 200, 100, undefined, 1_300, 1_400],
      [id, "entry-1", "final-only", "final-only", "success", 200, 200, undefined, 2_300, 2_400],
      [id, undefined, "aborted", "aborted", "cancelled", 200, 100, undefined, 3_300, 3_400],
    ]);
    assert.deepEqual(
      { ...applyConversationDeltas(before, deltas), seq: projector.getSnapshot().seq },
      projector.getSnapshot(),
    );
  });
}

test("cold JSONL replay keeps same-suffix siblings and reused exact IDs on their own entries", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.replay(replayPiJsonl([
    { type: "session", id: "s1", cwd: "workspace" },
    { type: "message", id: "user", parentId: null, message: { role: "user", content: "Read" } },
    ...[["a|shared"], ["b|shared", "c|shared"], ["a|shared"]].flatMap((ids, index) => [
      { type: "message", id: `entry-${index}`, parentId: index === 0 ? "user" : `result-${index - 1}-0`, message: {
        role: "assistant", content: ids.map((id, i) => call(id, `path-${index}-${i}`)),
      } },
      ...ids.map((id, i) => ({ type: "message", id: `result-${index}-${i}`, parentId: i === 0 ? `entry-${index}` : `result-${index}-${i - 1}`, message: {
        role: "toolResult", toolCallId: id, toolName: "read", content: `output-${index}-${i}`,
      } })),
    ]).map((entry) => entry.id === "entry-2" ? { ...entry, parentId: "result-1-1" } : entry),
  ].map((entry) => JSON.stringify(entry)).join("\n")));
  assert.deepEqual(toolRows(projector).map((row) => [
    row.toolCallId,
    row.assistantTranscriptMessageId,
    JSON.parse(row.inputText).path,
    row.output?.text,
    row.status,
  ]), [
    ["a|shared", "entry-0", "path-0-0", "output-0-0", "success"],
    ["b|shared", "entry-1", "path-1-0", "output-1-0", "success"],
    ["c|shared", "entry-1", "path-1-1", "output-1-1", "success"],
    ["a|shared", "entry-2", "path-2-0", "output-2-0", "success"],
  ]);
});

test("normalizes a unique short streaming ID to the exact persisted ID in the same response", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 1_000 } });
  projector.apply({
    type: "message_update",
    at: 1_100,
    assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: call("fc_1", "long-path") },
  });
  const rowId = toolRows(projector)[0]?.rowId;
  const id = "call_a|fc_1";
  projector.apply({
    type: "message_end", at: 1_200, message: { role: "assistant", content: [call(id, "long-path")] },
  });
  projector.bindPersistedEntry("entry-a", [id]);
  startTool(projector, id, "p", 1_300);
  endTool(projector, id, "done", 1_400);
  assert.deepEqual(toolRows(projector).map((row) => [
    row.rowId, row.toolCallId, row.assistantTranscriptMessageId, JSON.parse(row.inputText).path,
    row.status, row.output?.text,
  ]), [[rowId, id, "entry-a", "long-path", "success", "done"]]);
});

test("does not normalize a streaming suffix shared by multiple finalized calls", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 1_000 } });
  projector.apply({
    type: "message_update",
    at: 1_100,
    assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: call("fc_1", "partial") },
  });
  const ids = ["call_a|fc_1", "call_b|fc_1"];
  projector.apply({
    type: "message_end", at: 1_200, message: { role: "assistant", content: ids.map((id) => call(id, id)) },
  });
  projector.bindPersistedEntry("entry-a", ids);
  for (const id of ids) {
    startTool(projector, id, id, 1_300);
    endTool(projector, id, id, 1_400);
  }
  assert.deepEqual(toolRows(projector).map((row) => [row.toolCallId, row.assistantTranscriptMessageId, row.output?.text]), [
    ["fc_1", undefined, undefined],
    ...ids.map((id) => [id, "entry-a", id]),
  ]);
});

test("a late execution end settles its original row during the next active response", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 1_000 } });
  projector.apply({ type: "message_end", at: 1_200, message: { role: "assistant", content: [call("shared", "old")] } });
  projector.bindPersistedEntry("entry-a", ["shared"]);
  startTool(projector, "shared", "old", 1_300);
  projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 2_000 } });
  endTool(projector, "shared", "old result", 2_100);
  projector.apply({ type: "message_update", at: 2_200, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "next" } });
  assert.deepEqual(toolRows(projector).map((row) => [row.assistantTranscriptMessageId, row.output?.text, row.endedAt]), [
    ["entry-a", "old result", 2_100],
  ]);
  const text = projector.getSnapshot().rows.window.find((row) => row.kind === "assistantText");
  assert.equal(text?.assistantResponseStartedAt, 2_000);
  assert.equal(text?.assistantResponseTtftMs, 200);
});
