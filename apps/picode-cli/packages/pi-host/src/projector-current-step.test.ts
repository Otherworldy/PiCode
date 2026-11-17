import assert from "node:assert/strict";
import test from "node:test";
import { applyConversationDeltas, type ConversationRow } from "@picode/shared/picode-protocol-v4";
import { PiToV4Projector } from "./projector.js";

function toolRow(projector: PiToV4Projector): Extract<ConversationRow, { kind: "toolCall" }> {
  const row = projector
    .getSnapshot()
    .rows.window.find((candidate) => candidate.kind === "toolCall");
  assert.ok(row && row.kind === "toolCall");
  return row;
}

test("projects the final response duration onto every assistant row", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a1", timestamp: 2_000 },
  });

  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "thinking" },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "answer" },
  });
  const beforeEnd = structuredClone(projector.getSnapshot());
  const activeRows = beforeEnd.rows.window.filter(
    (row) => row.kind === "assistantText" || row.kind === "reasoning",
  );
  assert.equal(activeRows.length, 2);
  for (const row of activeRows) {
    assert.equal(row.assistantResponseStartedAt, 2_000);
  }
  const ended = projector.apply({
    type: "message_end",
    message: { role: "assistant", id: "a1", content: [], durationMs: 2_750 },
  });
  const rows = projector
    .getSnapshot()
    .rows.window.filter((row) => row.kind === "assistantText" || row.kind === "reasoning");
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.assistantResponseId, "a1");
    assert.equal(row.assistantResponseStartedAt, undefined);
    assert.equal(row.assistantResponseDurationMs, 2_750);
  }

  const endedSnapshot = applyConversationDeltas(beforeEnd, ended);
  const replayedRows = endedSnapshot.rows.window.filter(
    (row) => row.kind === "assistantText" || row.kind === "reasoning",
  );
  assert.equal(replayedRows.length, 2);
  for (const row of replayedRows) {
    assert.equal(row.assistantResponseDurationMs, 2_750);
    assert.equal(row.assistantResponseStartedAt, undefined);
  }
});

test("stops an unfinished response at retry and keeps later response timing separate", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a1", timestamp: 2_000 },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "partial" },
  });
  const beforeRetry = structuredClone(projector.getSnapshot());
  const retry = projector.apply({ type: "agent_end", willRetry: true, at: 3_000 });
  const retryRow = projector
    .getSnapshot()
    .rows.window.find((candidate) => candidate.kind === "assistantText");
  assert.ok(retryRow && retryRow.kind === "assistantText");
  assert.equal(retryRow.assistantResponseStartedAt, undefined);
  assert.equal(retryRow.assistantResponseDurationMs, 1_000);
  const resumedRetry = applyConversationDeltas(beforeRetry, retry);
  const replayedRetryRow = resumedRetry.rows.window.find(
    (candidate) => candidate.kind === "assistantText",
  );
  assert.equal(
    replayedRetryRow?.kind === "assistantText"
      ? replayedRetryRow.assistantResponseStartedAt
      : undefined,
    undefined,
  );
  assert.equal(
    replayedRetryRow?.kind === "assistantText"
      ? replayedRetryRow.assistantResponseDurationMs
      : undefined,
    1_000,
  );

  projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a2", timestamp: 5_000 },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "final" },
  });
  projector.apply({
    type: "message_end",
    message: { role: "assistant", id: "a2", content: [], durationMs: 1_200 },
  });
  const responseRows = projector
    .getSnapshot()
    .rows.window.filter((candidate) => candidate.kind === "assistantText");
  const firstResponse = responseRows.find((row) => row.entityId === "a1");
  const secondResponse = responseRows.find((row) => row.entityId === "a2");
  assert.ok(firstResponse && secondResponse);
  assert.equal(firstResponse.assistantResponseDurationMs, 1_000);
  assert.equal(secondResponse.assistantResponseDurationMs, 1_200);
});

test("keeps a response-local legacy row when only message_end supplies its id", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({
    type: "message_start",
    message: { role: "assistant", timestamp: 2_000 },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "legacy" },
  });
  projector.apply({
    type: "message_end",
    message: { role: "assistant", id: "legacy-a1", content: [], durationMs: 900 },
  });

  projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a2", timestamp: 4_000 },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "current" },
  });
  projector.apply({
    type: "message_end",
    message: { role: "assistant", id: "a2", content: [], durationMs: 700 },
  });

  const responseRows = projector
    .getSnapshot()
    .rows.window.filter((candidate) => candidate.kind === "assistantText");
  const legacy = responseRows.find((row) => row.text === "legacy");
  const current = responseRows.find((row) => row.entityId === "a2");
  assert.ok(legacy && current);
  assert.match(legacy.assistantResponseId ?? "", /^response:/u);
  assert.notEqual(legacy.entityId, legacy.assistantResponseId);
  assert.equal(legacy.assistantResponseDurationMs, 900);
  assert.equal(current.assistantResponseDurationMs, 700);
});

test("uses live message_end event time when Pi omits response duration", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a1", timestamp: 2_000 },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "answer" },
  });
  projector.apply({
    type: "message_end",
    at: 5_000,
    message: { role: "assistant", id: "a1", content: [] },
  });

  const row = projector
    .getSnapshot()
    .rows.window.find((candidate) => candidate.kind === "assistantText");
  assert.ok(row && row.kind === "assistantText");
  assert.equal(row.assistantResponseDurationMs, 3_000);
});

test("does not infer a completed response duration when the replay has no measurement", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.replay([
    { type: "agent_start", at: 1_000 },
    { type: "message_start", message: { role: "assistant", id: "a1" } },
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "answer" },
    },
    { type: "message_end", message: { role: "assistant", id: "a1", content: [] } },
  ]);

  const row = projector
    .getSnapshot()
    .rows.window.find((candidate) => candidate.kind === "assistantText");
  assert.ok(row && row.kind === "assistantText");
  assert.equal(row.assistantResponseDurationMs, undefined);
  assert.equal(row.assistantResponseStartedAt, undefined);
});

test("keeps the aggregate tool start while recording a separate execution start", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a1", timestamp: 2_000 },
  });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: {
      type: "toolcall_start",
      contentIndex: 0,
      id: "call-1",
      toolName: "read",
    },
  });
  const streamedCreatedAt = toolRow(projector).createdAt;
  const streamedStartedAt = toolRow(projector).startedAt;
  assert.equal(streamedStartedAt, streamedCreatedAt);
  const beforeExecution = structuredClone(projector.getSnapshot());
  const executionStartedAt = Date.now() + 1_000;

  const deltas = projector.apply({
    type: "tool_execution_start",
    at: executionStartedAt,
    toolCallId: "call-1",
    toolName: "read",
    args: { path: "README.md" },
  });

  assert.equal(toolRow(projector).startedAt, streamedStartedAt);
  assert.equal(toolRow(projector).executionStartedAt, executionStartedAt);
  assert.equal(toolRow(projector).createdAt, streamedCreatedAt);
  const resumed = applyConversationDeltas(beforeExecution, deltas);
  const resumedTool = resumed.rows.window.find((row) => row.kind === "toolCall");
  assert.equal(
    resumedTool?.kind === "toolCall" ? resumedTool.executionStartedAt : undefined,
    executionStartedAt,
  );
  assert.equal(
    resumedTool?.kind === "toolCall" ? resumedTool.startedAt : undefined,
    streamedStartedAt,
  );

  const endedAt = executionStartedAt + 2_000;
  projector.apply({
    type: "tool_execution_end",
    at: endedAt,
    toolCallId: "call-1",
    toolName: "read",
    result: { content: [{ type: "text", text: "done" }] },
    isError: false,
  });
  assert.equal(projector.getSnapshot().usage.cumulative.toolMs, endedAt - streamedStartedAt);
});

test("keeps a tool-only response duration separate from its execution duration", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start" });
  const responseStartedAt = Date.now();
  projector.apply({
    type: "message_start",
    message: { role: "assistant", id: "a1", timestamp: responseStartedAt },
  });
  projector.apply({
    type: "message_end",
    at: responseStartedAt + 1_500,
    message: { role: "assistant", id: "a1", content: [], durationMs: 1_500 },
  });
  const executionStartedAt = responseStartedAt + 1_600;
  projector.apply({
    type: "tool_execution_start",
    at: executionStartedAt,
    toolCallId: "call-1",
    toolName: "read",
    args: { path: "README.md" },
  });
  projector.apply({
    type: "tool_execution_end",
    at: responseStartedAt + 2_800,
    toolCallId: "call-1",
    toolName: "read",
    result: { content: [{ type: "text", text: "ok" }] },
    isError: false,
  });

  const row = toolRow(projector);
  assert.equal(row.assistantResponseId, "a1");
  assert.equal(row.assistantResponseDurationMs, 1_500);
  assert.equal(row.startedAt, executionStartedAt);
  assert.equal(row.executionStartedAt, executionStartedAt);
  assert.equal(row.endedAt, responseStartedAt + 2_800);
});

test("replays a stored response duration without an active start timestamp", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.replay([
    { type: "agent_start", at: 1_000 },
    { type: "message_start", message: { role: "assistant", id: "a1" } },
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "answer" },
    },
    {
      type: "message_end",
      message: {
        role: "assistant",
        id: "a1",
        content: [],
        recordedDurationMs: 2_500,
      },
    },
  ]);

  const row = projector
    .getSnapshot()
    .rows.window.find((candidate) => candidate.kind === "assistantText");
  assert.ok(row && row.kind === "assistantText");
  assert.equal(row.assistantResponseDurationMs, 2_500);
  assert.equal(row.assistantResponseStartedAt, undefined);
});
