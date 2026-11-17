import assert from "node:assert/strict";
import test from "node:test";
import { applyConversationDeltas, type ConversationRow } from "@picode/shared/picode-protocol-v4";
import { PiToV4Projector } from "./projector.js";
import type { PiHostEvent } from "./types.js";

function steps(projector: PiToV4Projector) {
  return projector
    .getSnapshot()
    .rows.window.filter(
      (
        row,
      ): row is Extract<ConversationRow, { kind: "assistantText" | "reasoning" | "toolCall" }> =>
        row.kind === "assistantText" || row.kind === "reasoning" || row.kind === "toolCall",
    );
}

function start(projector: PiToV4Projector, id = "a1", timestamp = 1_000) {
  projector.apply({ type: "message_start", message: { role: "assistant", id, timestamp } });
}

function update(
  projector: PiToV4Projector,
  assistantMessageEvent: Extract<PiHostEvent, { type: "message_update" }>["assistantMessageEvent"],
) {
  return projector.apply({ type: "message_update", assistantMessageEvent });
}

test("TTFT freezes at thinking and survives body, usage finalization and both delivery profiles", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  for (const profile of ["continuous", "replayable"] as const) {
    const projector = new PiToV4Projector("s1", "e1", { profile });
    projector.apply({ type: "agent_start", at: now });
    start(projector);
    now = 1_250;
    update(projector, { type: "thinking_delta", contentIndex: 0, delta: "thinking" });
    assert.equal(steps(projector)[0]?.assistantResponseTtftMs, 250);
    now = 1_900;
    update(projector, { type: "text_delta", contentIndex: 1, delta: "answer" });
    assert.equal(steps(projector).length, 2);
    assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === 250));
    const before = structuredClone(projector.getSnapshot());
    const deltas = projector.apply({
      type: "message_end",
      at: 2_000,
      message: {
        role: "assistant",
        id: "a1",
        content: [],
        durationMs: 1_000,
        usage: { input: 10, output: 20 },
      },
    });
    assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === 250));
    assert.ok(steps(projector).every((row) => row.assistantResponseDurationMs === 1_000));
    assert.deepEqual(
      { ...applyConversationDeltas(before, deltas), seq: projector.getSnapshot().seq },
      projector.getSnapshot(),
    );
    assert.equal(projector.getSnapshot().usage.cumulative.ttftMs, 250);
  }
});

test("empty deltas create placeholders without freezing TTFT and first content updates all rows", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  for (const profile of ["continuous", "replayable"] as const) {
    const projector = new PiToV4Projector("s1", "e1", { profile });
    projector.apply({ type: "agent_start", at: now });
    start(projector);
    for (const type of ["text_delta", "thinking_delta", "toolcall_delta"] as const) {
      now = 1_100;
      update(projector, { type, contentIndex: 0, delta: "" });
    }
    update(projector, { type: "toolcall_start", contentIndex: 2, id: "", toolName: "" });
    assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === undefined));
    const before = structuredClone(projector.getSnapshot());
    now = 1_600;
    const deltas = update(projector, { type: "text_delta", contentIndex: 0, delta: "first" });
    assert.equal(steps(projector).length, 2);
    assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === 600));
    assert.equal(steps(projector).find((row) => row.kind === "assistantText")?.text, "first");
    assert.deepEqual(
      { ...applyConversationDeltas(before, deltas), seq: projector.getSnapshot().seq },
      projector.getSnapshot(),
    );
  }
});

test("tool-first responses share TTFT across multiple calls and tools created after message_end", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: now });
  start(projector);
  now = 1_200;
  update(projector, { type: "toolcall_start", contentIndex: 0, id: "call-1", toolName: "read" });
  now = 1_500;
  update(projector, {
    type: "toolcall_end",
    contentIndex: 1,
    toolCall: { id: "call-2", name: "read", arguments: {} },
  });
  projector.apply({
    type: "message_end",
    message: {
      role: "assistant",
      id: "a1",
      content: [],
      durationMs: 700,
      usage: { input: 10, output: 20 },
    },
  });
  const before = structuredClone(projector.getSnapshot());
  const deltas = projector.apply({
    type: "tool_execution_start",
    at: 2_000,
    toolCallId: "call-late",
    toolName: "read",
    args: {},
  });
  assert.equal(steps(projector).length, 3);
  assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === 200));
  assert.ok(steps(projector).every((row) => row.assistantResponseDurationMs === 700));
  assert.deepEqual(
    { ...applyConversationDeltas(before, deltas), seq: projector.getSnapshot().seq },
    projector.getSnapshot(),
  );
  const late = steps(projector).find(
    (row) => row.kind === "toolCall" && row.toolCallId === "call-late",
  );
  assert.equal(late?.kind === "toolCall" ? late.executionStartedAt : undefined, 2_000);
});

test("tool name or id and toolcall_end count as first output, empty tool events do not", (t) => {
  t.mock.method(Date, "now", () => 1_300);
  const firstEvents = [
    { type: "toolcall_start", contentIndex: 0, id: "call-1" },
    { type: "toolcall_start", contentIndex: 0, toolName: "read" },
    { type: "toolcall_end", contentIndex: 0, toolCall: { id: "call-1", name: "read" } },
    { type: "toolcall_delta", contentIndex: 0, delta: "{}" },
  ] as const;
  for (const first of firstEvents) {
    const projector = new PiToV4Projector("s1", "e1");
    projector.apply({ type: "agent_start", at: 1_000 });
    start(projector);
    update(projector, { type: "toolcall_start", contentIndex: 0, id: " ", toolName: " " });
    assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === undefined));
    update(projector, first);
    update(projector, { type: "text_delta", contentIndex: 1, delta: "answer" });
    assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === 300));
  }
});

test("retries and interrupted empty responses never reuse the prior response TTFT", (t) => {
  let now = 1_250;
  t.mock.method(Date, "now", () => now);
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  start(projector);
  update(projector, { type: "text_delta", contentIndex: 0, delta: "partial" });
  projector.apply({ type: "agent_end", willRetry: true, at: 1_500 });
  start(projector, "a2", 2_000);
  update(projector, { type: "text_delta", contentIndex: 0, delta: "" });
  projector.apply({
    type: "auto_retry_start",
    attempt: 1,
    maxAttempts: 3,
    delayMs: 100,
    errorMessage: "retry",
  });
  start(projector, "a3", 3_000);
  now = 3_400;
  update(projector, { type: "thinking_delta", contentIndex: 0, delta: "new" });
  projector.markAborted();
  projector.apply({ type: "agent_end", at: 3_500 });
  assert.deepEqual(
    steps(projector).map((row) => row.assistantResponseTtftMs),
    [250, undefined, 400],
  );
  projector.apply({ type: "agent_start", at: 4_000 });
  start(projector, "a4", 4_000);
  update(projector, { type: "text_delta", contentIndex: 0, delta: "" });
  projector.markAborted();
  projector.apply({ type: "agent_end", at: 4_500 });
  assert.equal(steps(projector).at(-1)?.assistantResponseTtftMs, undefined);
});

test("JSONL replay keeps TTFT absent for text, thinking and late tools", () => {
  const projector = new PiToV4Projector("s1", "e1");
  projector.replay([
    { type: "agent_start", at: 1_000 },
    { type: "message_start", message: { role: "assistant", id: "a1", timestamp: 1_000 } },
    {
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "think" },
    },
    {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "answer" },
    },
    {
      type: "message_end",
      message: { role: "assistant", id: "a1", content: [], recordedDurationMs: 500 },
    },
    { type: "tool_execution_start", at: 2_000, toolCallId: "late", toolName: "read", args: {} },
  ]);
  assert.equal(steps(projector).length, 3);
  assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === undefined));
});
