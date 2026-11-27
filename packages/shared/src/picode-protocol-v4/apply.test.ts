import assert from "node:assert/strict";
import test from "node:test";
import {
  applyConversationDeltas,
  applyConversationDeltasMutable,
  createMutableConversationSnapshotAccumulator,
} from "./apply.js";
import type { ConversationDelta } from "./delta.js";
import type { AssistantTextRow, TurnHeaderRow } from "./rows.js";
import { conversationSnapshotSchema, type ConversationSnapshot } from "./snapshot.js";

function makeTurnHeader(
  rowId: number,
  turnId: string,
  state: TurnHeaderRow["state"] = "running",
): TurnHeaderRow {
  return {
    rowId,
    turnId,
    kind: "turnHeader",
    origin: "userInput",
    executionKind: "agent",
    state,
    startedAt: 1_000,
    createdAt: 1_000,
    createdAtSeq: rowId,
  };
}

function makeAssistantRow(rowId: number, turnId: string, text: string): AssistantTextRow {
  return {
    rowId,
    turnId,
    kind: "assistantText",
    text,
    state: "complete",
    createdAt: 1_000 + rowId,
    createdAtSeq: rowId,
  };
}

function makeSnapshot(leadingTurnHeader?: TurnHeaderRow): ConversationSnapshot {
  const base: ConversationSnapshot = {
    protocolVersion: 1,
    sessionId: "sess-leading",
    logEpoch: "epoch-1",
    seq: 80,
    revision: 80,
    control: {
      phase: "running",
      sessionEnded: false,
      canStop: true,
      stopState: "stoppable",
      stopTargetKind: "assistant",
      activeWorks: [{ kind: "primaryTurn", startedAt: 1_000 }],
      lastError: null,
      apiRetry: null,
    },
    availability: {
      fork: { allowed: true },
      compact: { allowed: true },
      switchModelConfig: { allowed: true },
      setFollowupMode: { allowed: true },
      queueEdit: { allowed: true },
      sendQueuedNow: { allowed: true },
    },
    inputRouting: { mode: "guide" },
    meta: { title: "test", titleSource: "default" },
    config: {
      provider: "p",
      model: "m",
      thought: "off",
      thoughtLevels: [],
      followupMode: "guide",
      mode: "build",
    },
    modelTransition: null,
    usage: {
      contextWindow: null,
      cumulative: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        turns: 1,
        steps: 1,
        llmMs: 0,
        toolMs: 0,
        ttftMs: 0,
        ttftSteps: 0,
        decodeMs: 0,
        decodeTokens: 0,
      },
    },
    queue: { items: [], autoDrain: true },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    plan: null,
    workspaceHookAdmission: null,
    rows: {
      window: [makeAssistantRow(61, "turn:1", "tail-1"), makeAssistantRow(62, "turn:1", "tail-2")],
      ...(leadingTurnHeader ? { leadingTurnHeader } : {}),
      totalCount: 62,
      firstRowId: 1,
    },
  };
  return base;
}

test("rowsWindowSchema round-trips optional leadingTurnHeader and preserves backward compatibility", () => {
  const withoutHeader = conversationSnapshotSchema.parse(makeSnapshot());
  assert.equal(withoutHeader.rows.leadingTurnHeader, undefined);

  const header = makeTurnHeader(1, "turn:1", "running");
  const withHeader = conversationSnapshotSchema.parse(makeSnapshot(header));
  assert.deepEqual(withHeader.rows.leadingTurnHeader, header);
});

test("row.upserted updates out-of-window leadingTurnHeader consistently in immutable and mutable reducers", () => {
  const initialHeader = makeTurnHeader(1, "turn:1", "running");
  const settledHeader: TurnHeaderRow = {
    ...initialHeader,
    state: "completedSuccess",
    endedAt: 5_000,
    activeMs: 4_000,
    usage: {
      inputTokens: 120,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 45,
    },
    fileChanges: { additions: 10, deletions: 2, files: 1 },
  };
  const unrelatedHeader = makeTurnHeader(999, "turn:999", "failed");
  const snapshot = makeSnapshot(initialHeader);
  const deltas: ConversationDelta[] = [
    { op: "row.upserted", row: unrelatedHeader },
    { op: "row.upserted", row: settledHeader },
    { op: "row.appended", row: makeAssistantRow(63, "turn:1", "tail-3") },
  ];

  const immutableResult = applyConversationDeltas(snapshot, deltas);
  const acc = createMutableConversationSnapshotAccumulator(snapshot);
  applyConversationDeltasMutable(acc, deltas);

  assert.deepEqual(immutableResult, acc.snapshot);
  assert.deepEqual(immutableResult.rows.leadingTurnHeader, settledHeader);
  assert.equal(immutableResult.rows.window.length, 3);
  assert.equal(snapshot.rows.leadingTurnHeader?.state, "running");
});

test("row.removed clears leadingTurnHeader when truncation reaches or precedes it", () => {
  const header = makeTurnHeader(10, "turn:10", "completedSuccess");
  const snapshot = makeSnapshot(header);

  const partialKeepDeltas: ConversationDelta[] = [{ op: "row.removed", fromRowId: 62 }];
  const keptImmutable = applyConversationDeltas(snapshot, partialKeepDeltas);
  const keptAcc = createMutableConversationSnapshotAccumulator(snapshot);
  applyConversationDeltasMutable(keptAcc, partialKeepDeltas);
  assert.deepEqual(keptImmutable, keptAcc.snapshot);
  assert.deepEqual(keptImmutable.rows.leadingTurnHeader, header);

  const truncateHeaderDeltas: ConversationDelta[] = [{ op: "row.removed", fromRowId: 10 }];
  const clearedImmutable = applyConversationDeltas(snapshot, truncateHeaderDeltas);
  const clearedAcc = createMutableConversationSnapshotAccumulator(snapshot);
  applyConversationDeltasMutable(clearedAcc, truncateHeaderDeltas);
  assert.deepEqual(clearedImmutable, clearedAcc.snapshot);
  assert.equal(clearedImmutable.rows.leadingTurnHeader, undefined);
  assert.equal("leadingTurnHeader" in clearedImmutable.rows, false);
  assert.equal("leadingTurnHeader" in clearedAcc.snapshot.rows, false);
});
