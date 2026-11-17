import assert from "node:assert/strict";
import test from "node:test";
import { applyConversationDeltas, type ConversationRow } from "@picode/shared/picode-protocol-v4";
import { PiToV4Projector } from "./projector.js";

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

test("SDK responses without an id retain one response key and TTFT for late tools", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  for (const profile of ["continuous", "replayable"] as const) {
    for (const endId of [undefined, "end-only-id"]) {
      const projector = new PiToV4Projector("s1", "e1", { profile });
      projector.apply({ type: "agent_start", at: 1_000 });
      projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 1_000 } });
      now = 1_250;
      projector.apply({
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "think" },
      });
      projector.apply({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "answer" },
      });
      const responseId = steps(projector)[0]?.assistantResponseId;
      assert.ok(responseId);
      const before = structuredClone(projector.getSnapshot());
      const deltas = projector.apply({
        type: "message_end",
        at: 2_000,
        message: {
          role: "assistant",
          id: endId,
          content: [],
          durationMs: 1_000,
          usage: { input: 10, output: 20 },
        },
      });
      for (const toolCallId of ["late-1", "late-2"]) {
        deltas.push(
          ...projector.apply({
            type: "tool_execution_start",
            at: 2_100,
            toolCallId,
            toolName: "read",
            args: {},
          }),
        );
      }
      assert.equal(steps(projector).length, 4);
      assert.ok(steps(projector).every((row) => row.assistantResponseId === responseId));
      assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === 250));
      assert.ok(steps(projector).every((row) => row.assistantResponseDurationMs === 1_000));
      assert.notEqual(
        steps(projector).find((row) => row.kind === "assistantText")?.entityId,
        responseId,
      );
      assert.deepEqual(
        { ...applyConversationDeltas(before, deltas), seq: projector.getSnapshot().seq },
        projector.getSnapshot(),
      );
      now = 3_000;
      projector.apply({ type: "message_start", message: { role: "assistant", timestamp: now } });
      // B 尚未出首字时先收到 A 的工具执行事件，也不能清掉 B 起点或加入 B 的广播。
      projector.apply({
        type: "tool_execution_start",
        at: 3_100,
        toolCallId: "late-2",
        toolName: "read",
        args: {},
      });
      now = 3_500;
      projector.apply({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "next" },
      });
      assert.notEqual(steps(projector).at(-1)?.assistantResponseId, responseId);
      assert.equal(steps(projector).at(-1)?.assistantResponseTtftMs, 500);
      assert.ok(
        steps(projector)
          .filter((row) => row.assistantResponseId === responseId)
          .every((row) => row.assistantResponseTtftMs === 250),
      );
      // 旧工具晚开始执行时，不能被当前响应的时间事实覆盖。
      projector.apply({
        type: "tool_execution_start",
        at: 3_600,
        toolCallId: "late-1",
        toolName: "read",
        args: {},
      });
      const tool = steps(projector).find(
        (row) => row.kind === "toolCall" && row.toolCallId === "late-1",
      );
      assert.equal(tool?.assistantResponseId, responseId);
      assert.equal(tool?.assistantResponseTtftMs, 250);
      assert.equal(tool?.assistantResponseDurationMs, 1_000);
      assert.equal(steps(projector).at(-1)?.assistantResponseStartedAt, 3_000);
    }
  }
});

test("final-only live output freezes step TTFT without changing legacy aggregate TTFT", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  for (const content of [
    "answer",
    [{ type: "text", text: "answer" }],
    [{ type: "thinking", thinking: "think" }],
    [{ type: "toolCall", id: "late", name: "read", arguments: {} }],
  ]) {
    for (const usage of [undefined, { input: 0, output: 0 }, { input: 10, output: 20 }]) {
      const projector = new PiToV4Projector("s1", "e1");
      projector.apply({ type: "agent_start", at: 1_000 });
      projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 1_000 } });
      now = 9_000;
      projector.apply({
        type: "message_end",
        at: 1_700,
        message: { role: "assistant", content, durationMs: 700, usage },
      });
      assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === 700));
      assert.equal(projector.getSnapshot().usage.cumulative.ttftSteps, 0);
      projector.apply({
        type: "tool_execution_start",
        at: 2_000,
        toolCallId: "late",
        toolName: "read",
        args: {},
      });
      assert.ok(steps(projector).length > 0);
      projector.apply({ type: "agent_settled", at: 2_100 });
      projector.apply({ type: "agent_settled", at: 2_200 });
      assert.ok(steps(projector).every((row) => row.assistantResponseTtftMs === 700));
    }
  }
});

test("empty first delta keeps legacy aggregates while step TTFT waits for actual content", (t) => {
  let now = 1_100;
  t.mock.method(Date, "now", () => now);
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 1_000 } });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "" },
  });
  now = 1_600;
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "first" },
  });
  projector.apply({
    type: "message_end",
    at: 2_000,
    message: {
      role: "assistant",
      content: [],
      durationMs: 1_000,
      usage: { input: 10, output: 20 },
    },
  });
  assert.equal(steps(projector)[0]?.assistantResponseTtftMs, 600);
  assert.equal(projector.getSnapshot().usage.cumulative.ttftMs, 100);
  assert.equal(projector.getSnapshot().usage.cumulative.decodeMs, 900);
});

test("zero step TTFT remains measured across repeated terminal boundaries", (t) => {
  t.mock.method(Date, "now", () => 1_000);
  const projector = new PiToV4Projector("s1", "e1");
  projector.apply({ type: "agent_start", at: 1_000 });
  projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 1_000 } });
  projector.apply({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "first" },
  });
  projector.apply({ type: "agent_end", at: 2_000 });
  projector.apply({ type: "agent_settled", at: 2_100 });
  assert.equal(steps(projector)[0]?.assistantResponseTtftMs, 0);
});

test("replayed idless tools cannot stop or join the next live response", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  for (const profile of ["continuous", "replayable"] as const) {
    for (const executionId of ["old", "call|old"]) {
      const projector = new PiToV4Projector("s1", "e1", { profile });
      projector.replay([
        { type: "agent_start", at: 1_000 },
        { type: "message_start", message: { role: "assistant", timestamp: 1_000 } },
        {
          type: "message_update",
          assistantMessageEvent: {
            type: "toolcall_start",
            contentIndex: 0,
            id: "old",
            toolName: "read",
          },
        },
        {
          type: "message_end",
          at: 1_500,
          message: { role: "assistant", content: [], recordedDurationMs: 500 },
        },
      ]);
      assert.equal(steps(projector)[0]?.assistantResponseId, undefined);
      projector.apply({ type: "message_start", message: { role: "assistant", timestamp: 2_000 } });
      now = 2_200;
      projector.apply({
        type: "tool_execution_start",
        at: now,
        toolCallId: executionId,
        toolName: "read",
        args: {},
      });
      now = 2_500;
      projector.apply({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "new" },
      });
      const active = steps(projector).at(-1);
      assert.equal(active?.assistantResponseTtftMs, 500);
      assert.equal(active?.assistantResponseStartedAt, 2_000);
      assert.equal(steps(projector)[0]?.assistantResponseTtftMs, undefined);
      assert.equal(steps(projector)[0]?.assistantResponseDurationMs, 500);
      assert.equal(steps(projector)[0]?.assistantResponseId, undefined);
    }
  }
});

test("terminal settlement keeps frozen response timing in final row versions and emitted deltas", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  for (const profile of ["continuous", "replayable"] as const) {
    for (const boundary of ["agent_end", "agent_settled"] as const) {
      for (const aborted of [false, true]) {
        const projector = new PiToV4Projector("s1", "e1", { profile });
        projector.apply({ type: "agent_start", at: 1_000 });
        projector.apply({
          type: "message_start",
          message: { role: "assistant", timestamp: 1_000 },
        });
        now = 1_250;
        projector.apply({
          type: "message_update",
          assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "think" },
        });
        projector.apply({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "answer" },
        });
        projector.apply({
          type: "message_update",
          assistantMessageEvent: {
            type: "toolcall_start",
            contentIndex: 2,
            id: "pending",
            toolName: "read",
          },
        });
        if (aborted) projector.markAborted();
        const before = structuredClone(projector.getSnapshot());
        now = 2_000;
        const deltas = projector.apply({ type: boundary, at: now });
        const finalRows = structuredClone(steps(projector));
        assert.equal(finalRows.length, 3);
        for (const row of finalRows) {
          assert.equal(row.assistantResponseTtftMs, 250);
          assert.equal(row.assistantResponseDurationMs, 1_000);
          assert.equal(row.assistantResponseStartedAt, undefined);
          if (row.kind === "toolCall") assert.equal(row.status, aborted ? "cancelled" : "error");
          else assert.equal(row.state, aborted ? "interrupted" : "complete");
        }
        assert.deepEqual(
          { ...applyConversationDeltas(before, deltas), seq: projector.getSnapshot().seq },
          projector.getSnapshot(),
        );
        now = 2_100;
        projector.apply({ type: "agent_settled", at: now });
        now = 2_200;
        projector.apply({ type: "agent_end", at: now });
        assert.deepEqual(steps(projector), finalRows);
      }
    }
  }
});
