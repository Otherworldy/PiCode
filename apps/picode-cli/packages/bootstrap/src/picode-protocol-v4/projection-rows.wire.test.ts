import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@picode/contracts";
import type {
  ConversationRow,
  DeliveryProfileName,
  TimelineMarkerRow,
  ToolCallRow,
  TurnHeaderRow,
} from "@picode/shared/picode-protocol-v4";
import {
  PROTOCOL_V4_LIMITS,
  applyConversationDeltas,
} from "@picode/shared/picode-protocol-v4";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { capRowForWire, extractLeadingTurnHeader, wireTailRows } from "./projection-rows.js";

test("wire tool rows keep only the head and tail", () => {
  const headBytes = PROTOCOL_V4_LIMITS.toolOutputFinalHeadBytes;
  const tailBytes = PROTOCOL_V4_LIMITS.toolOutputFinalTailBytes;
  const text = `${"a".repeat(headBytes)}MIDDLE${"z".repeat(tailBytes)}`;
  const row = {
    kind: "toolCall",
    toolCallId: "c1",
    inputText: text,
    output: { text },
    error: { code: "tool.error", message: text },
  } as ToolCallRow;
  const capped = capRowForWire(row);
  assert.equal(row.output?.text, text);
  assert.ok(capped.kind === "toolCall");
  if (capped.kind !== "toolCall") return;
  assert.ok(capped.inputText.length < text.length);
  assert.ok(capped.inputText.startsWith("a"));
  assert.ok(capped.inputText.endsWith("z"));
  assert.equal(capped.output?.truncated?.totalBytes, Buffer.byteLength(text));
  assert.ok(!capped.output?.text.includes("MIDDLE"));
  assert.ok(!capped.error?.message.includes("MIDDLE"));
});

function row(
  rowId: number,
  turnId: string,
  kind: "turnHeader" | "userInput" | "toolCall" | "compactMarker",
  options: { guided?: boolean; state?: TurnHeaderRow["state"] } = {},
): ConversationRow {
  const base = { rowId, turnId, createdAt: rowId, createdAtSeq: rowId };
  if (kind === "turnHeader") {
    return {
      ...base,
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state: options.state ?? "running",
      startedAt: rowId,
    };
  }
  if (kind === "userInput") {
    return {
      ...base,
      kind: "userInput",
      text: `q${rowId}`,
      origin: "realUser",
      ...(options.guided ? { guided: true } : {}),
    };
  }
  if (kind === "compactMarker") {
    const marker: TimelineMarkerRow = {
      ...base,
      kind: "timelineMarker",
      lane: "turnTailBoundary",
      payload: { type: "compact", origin: "manual", status: "success" },
    };
    return marker;
  }
  return {
    ...base,
    kind: "toolCall",
    toolCallId: `c${rowId}`,
    toolName: "bash",
    status: "success",
    inputText: "echo hi",
    startedAt: rowId,
    endedAt: rowId,
  };
}

test("wire tail stays strictly contiguous and extracts out-of-window leadingTurnHeader", () => {
  const rows: ConversationRow[] = [row(1, "t1", "turnHeader"), row(2, "t1", "userInput")];
  for (let id = 3; id <= 80; id += 1) rows.push(row(id, "t2", "toolCall"));
  rows[2] = row(3, "t2", "turnHeader");
  rows[3] = row(4, "t2", "userInput");
  rows[49] = row(50, "t2", "userInput", { guided: true });

  const tail = wireTailRows(rows, 10);
  // 严格连续，绝不插入非相邻的 turnHeader / userInput。
  assert.deepEqual(
    tail.map((item) => item.rowId),
    rows.slice(-10).map((item) => item.rowId),
  );
  const leadingHeader = extractLeadingTurnHeader(rows, tail);
  assert.equal(leadingHeader?.rowId, 3);
  assert.equal(leadingHeader?.turnId, "t2");
});

test("extractLeadingTurnHeader returns undefined when leading turn header is inside the window", () => {
  const rows: ConversationRow[] = [row(1, "t1", "turnHeader"), row(2, "t1", "userInput")];
  for (let id = 3; id <= 40; id += 1) rows.push(row(id, "t1", "toolCall"));
  const tail = wireTailRows(rows, 60);
  assert.deepEqual(
    tail.map((item) => item.rowId),
    rows.map((item) => item.rowId),
  );
  assert.equal(extractLeadingTurnHeader(rows, tail), undefined);
});

test("extractLeadingTurnHeader targets window[0].turnId across cross-turn boundaries", () => {
  const rows: ConversationRow[] = [row(1, "t1", "turnHeader", { state: "completedSuccess" })];
  rows.push(row(2, "t1", "userInput"));
  for (let id = 3; id <= 75; id += 1) rows.push(row(id, "t1", "toolCall"));
  rows.push(row(76, "t2", "turnHeader", { state: "running" }));
  rows.push(row(77, "t2", "userInput"));
  rows.push(row(78, "t2", "toolCall"));

  const tail = wireTailRows(rows, 10);
  // tail = [69..78]，首行属于 t1（其 header=1 在窗外），末尾属于 t2（其 header=76 已在窗内）。
  assert.equal(tail[0]?.turnId, "t1");
  const leadingHeader = extractLeadingTurnHeader(rows, tail);
  assert.equal(leadingHeader?.rowId, 1);
  assert.equal(leadingHeader?.turnId, "t1");
});

for (const profile of ["continuous", "replayable"] satisfies DeliveryProfileName[]) {
  test(`publisher (${profile}) keeps long GUIDE turn contiguous, syncs leadingTurnHeader live, and paginates losslessly`, () => {
    const publisher = new ConversationTopicPublisher("sess-guide-long", "epoch-1");
    const rows: ConversationRow[] = [
      row(1, "t1", "turnHeader", { state: "running" }),
      row(2, "t1", "userInput"),
    ];
    for (let id = 3; id <= 50; id += 1) rows.push(row(id, "t1", "toolCall"));
    rows.push(row(51, "t1", "userInput", { guided: true }));
    for (let id = 52; id <= 75; id += 1) rows.push(row(id, "t1", "toolCall"));

    publisher.ingestDeltas(rows.map((item) => ({ op: "row.appended", row: item })));

    const sub = publisher.subscribe({ connectionId: `conn-${profile}`, deliveryProfile: profile });
    assert.equal(sub.ack.mode, "snapshot");
    assert.ok(sub.frame && sub.frame.payload.kind === "snapshot");
    const wireSnap = sub.frame.payload.snapshot;

    // 1. 尾窗严格连续（16..75），无任何内部跳号。
    assert.equal(wireSnap.rows.window.length, PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
    assert.equal(wireSnap.rows.firstRowId, 1);
    assert.equal(wireSnap.rows.window[0]?.rowId, 16);
    for (let index = 1; index < wireSnap.rows.window.length; index += 1) {
      assert.equal(
        wireSnap.rows.window[index]!.rowId,
        wireSnap.rows.window[index - 1]!.rowId + 1,
      );
    }
    // 2. 窗外 turnHeader 通过 leadingTurnHeader 旁路下发。
    assert.equal(wireSnap.rows.leadingTurnHeader?.rowId, 1);
    assert.equal(wireSnap.rows.leadingTurnHeader?.state, "running");

    // 3. rows/range 向上补拉能无空洞恢复 rowId 1..15（含首条 userInput 与中间工作行）。
    const older = publisher.getRowsRange(
      { beforeRowId: wireSnap.rows.window[0]!.rowId, limit: 60 },
      profile,
    );
    assert.equal(older.hasMore, false);
    assert.deepEqual(
      older.rows.map((item) => item.rowId),
      Array.from({ length: 15 }, (_, index) => index + 1),
    );
    const mergedIds = [...older.rows, ...wireSnap.rows.window].map((item) => item.rowId);
    assert.deepEqual(
      mergedIds,
      Array.from({ length: 75 }, (_, index) => index + 1),
    );

    // 4. 轮次收口时 row.upserted(turnHeader) 经实时 delta 同步更新客户端 leadingTurnHeader。
    const settledHeader: TurnHeaderRow = {
      ...(rows[0] as TurnHeaderRow),
      state: "completedSuccess",
      endedAt: 9_000,
      activeMs: 8_000,
    };
    publisher.ingestDeltas([{ op: "row.upserted", row: settledHeader }]);
    const flushFrame = publisher.flush(sub.ack.subscriptionId);
    assert.ok(flushFrame && flushFrame.payload.kind === "deltas");
    const nextClientSnap = applyConversationDeltas(wireSnap, flushFrame.payload.deltas);
    assert.equal(nextClientSnap.rows.leadingTurnHeader?.state, "completedSuccess");
    assert.equal(nextClientSnap.rows.leadingTurnHeader?.activeMs, 8_000);
  });

  test(`publisher (${profile}) keeps long turn followed by compact marker contiguous and recoverable`, () => {
    const publisher = new ConversationTopicPublisher("sess-compact-long", "epoch-1");
    const rows: ConversationRow[] = [
      row(1, "t1", "turnHeader", { state: "completedSuccess" }),
      row(2, "t1", "userInput"),
    ];
    for (let id = 3; id <= 70; id += 1) rows.push(row(id, "t1", "toolCall"));
    rows.push(row(71, "t1", "compactMarker"));
    publisher.ingestDeltas(rows.map((item) => ({ op: "row.appended", row: item })));

    const sub = publisher.subscribe({ connectionId: `conn-c-${profile}`, deliveryProfile: profile });
    assert.ok(sub.frame && sub.frame.payload.kind === "snapshot");
    const wireSnap = sub.frame.payload.snapshot;

    assert.equal(wireSnap.rows.window.length, PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
    assert.equal(wireSnap.rows.window[0]?.rowId, 12);
    assert.equal(wireSnap.rows.window.at(-1)?.kind, "timelineMarker");
    assert.equal(wireSnap.rows.leadingTurnHeader?.rowId, 1);

    const older = publisher.getRowsRange(
      { beforeRowId: wireSnap.rows.window[0]!.rowId, limit: 60 },
      profile,
    );
    assert.deepEqual(
      older.rows.map((item) => item.rowId),
      Array.from({ length: 11 }, (_, index) => index + 1),
    );
  });
}

test("publisher rehydrate batch hydration emits contiguous tail and leadingTurnHeader with accurate logical byte accounting", () => {
  const publisher = new ConversationTopicPublisher("sess-rehydrate-long", "epoch-1");
  const events: SessionEvent[] = [];
  let seq = 1;
  const push = (type: SessionEvent["type"], payload: SessionEvent["payload"]) => {
    events.push({
      sessionId: "sess-rehydrate-long",
      sequenceNumber: seq,
      timestamp: new Date(1_000 + seq * 10),
      type,
      payload,
    } as SessionEvent);
    seq += 1;
  };
  push(SessionEventType.TurnStarted, {
    turnId: "turn-1",
    input: "long work",
    inputSource: "user",
  });
  for (let i = 1; i <= 65; i += 1) {
    const toolCallId = `tc-${i}`;
    push(SessionEventType.ToolCallScheduled, {
      toolCallId,
      toolName: "bash",
      input: { command: `echo ${i}` },
    });
    push(SessionEventType.ToolCallResult, {
      toolCallId,
      toolName: "bash",
      result: { success: true, content: `out-${i}` },
    });
  }
  push(SessionEventType.TurnComplete, {
    turnId: "turn-1",
    resultType: "success",
  });

  publisher.rehydrate(events);
  const sub = publisher.subscribe({ connectionId: "conn-hydr", deliveryProfile: "continuous" });
  assert.ok(sub.frame && sub.frame.payload.kind === "snapshot");
  const wireSnap = sub.frame.payload.snapshot;

  assert.equal(wireSnap.rows.window.length, PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
  assert.equal(wireSnap.rows.firstRowId, 1);
  assert.equal(wireSnap.rows.leadingTurnHeader?.rowId, 1);
  assert.equal(wireSnap.rows.leadingTurnHeader?.state, "completedSuccess");
  assert.ok(publisher.getWireSnapshotLogicalBytes() > 0);
  assert.ok(
    publisher.getWireSnapshotLogicalBytes() <= PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes,
  );
});

// 用户报告的场景：会话压缩后重新进入，压缩前的消息看不到。
// 权威投影已由 pi-host 的 active-branch 重放保住压缩前内容（session-tree.test.ts /
// jsonl-history.test.ts）；这里验证 wire 侧：尾窗严格连续，且上翻能无空洞补回压缩前消息。
for (const profile of ["continuous", "replayable"] satisfies DeliveryProfileName[]) {
  test(`publisher (${profile}) keeps a compacted session's pre-compaction rows recoverable`, () => {
    const publisher = new ConversationTopicPublisher("sess-compacted", "epoch-1");
    const rows: ConversationRow[] = [
      row(1, "turn:1", "turnHeader", { state: "completedSuccess" }),
      row(2, "turn:1", "userInput"),
      row(3, "turn:1", "toolCall"),
      row(4, "turn:1", "compactMarker"),
    ];
    // 压缩后继续跑：45 轮，每轮 header + userInput + toolCall 各一行。
    let rowId = 5;
    for (let turnIndex = 2; turnIndex <= 46; turnIndex += 1) {
      const turnId = `turn:${turnIndex}`;
      rows.push(row(rowId, turnId, "turnHeader", { state: "completedSuccess" }));
      rowId += 1;
      rows.push(row(rowId, turnId, "userInput"));
      rowId += 1;
      rows.push(row(rowId, turnId, "toolCall"));
      rowId += 1;
    }
    publisher.ingestDeltas(rows.map((item) => ({ op: "row.appended", row: item })));

    const sub = publisher.subscribe({
      connectionId: `conn-compacted-${profile}`,
      deliveryProfile: profile,
    });
    assert.ok(sub.frame && sub.frame.payload.kind === "snapshot");
    const snapshot = sub.frame.payload.snapshot;

    // 尾窗严格连续，压缩前内容全部落在窗口之外，但 firstRowId 仍指向全序首行。
    assert.equal(snapshot.rows.window.length, PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
    assert.equal(snapshot.rows.firstRowId, 1);
    assert.equal(snapshot.rows.window[0]!.rowId > 4, true);
    for (let index = 1; index < snapshot.rows.window.length; index += 1) {
      assert.equal(snapshot.rows.window[index]!.rowId, snapshot.rows.window[index - 1]!.rowId + 1);
    }

    // 上翻补拉：逐页衔接、行号全序连续，压缩前的用户消息与压缩标记都能取回。
    const recovered: ConversationRow[] = [...snapshot.rows.window];
    let beforeRowId = snapshot.rows.window[0]!.rowId;
    while (beforeRowId > 1) {
      const page = publisher.getRowsRange(
        { beforeRowId, limit: PROTOCOL_V4_LIMITS.rowsRangeMaxLimit },
        profile,
      );
      assert.ok(page.rows.length > 0);
      assert.equal(page.rows.at(-1)!.rowId, beforeRowId - 1);
      recovered.unshift(...page.rows);
      beforeRowId = page.rows[0]!.rowId;
    }
    assert.deepEqual(
      recovered.map((item) => item.rowId),
      Array.from({ length: rows.length }, (_, index) => index + 1),
    );
    assert.equal(
      recovered.filter((item) => item.kind === "userInput")[0]?.kind === "userInput"
        ? (recovered.filter((item) => item.kind === "userInput")[0] as { text: string }).text
        : "",
      "q2",
    );
    assert.equal(
      recovered.some((item) => item.kind === "timelineMarker"),
      true,
      "压缩标记必须仍在时间线里",
    );
  });
}
