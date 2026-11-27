import assert from "node:assert/strict";
import test from "node:test";
import type {
  ConversationRow,
  ConversationSnapshot,
  ConversationTopicFrame,
  TurnHeaderRow,
  V4ConversationRowsRangeResult,
} from "@picode/shared/picode-protocol-v4";
import {
  ConversationProjectionStore,
  hasOlderRows,
  shouldAutoLoadIncompleteLeadingTurn,
} from "./conversationProjectionStore.js";
import type { ConversationTransport } from "./transport.js";

const LEADING_HEADER: TurnHeaderRow = {
  rowId: 1,
  turnId: "turn:1",
  createdAt: 1,
  createdAtSeq: 1,
  kind: "turnHeader",
  origin: "userInput",
  executionKind: "agent",
  state: "running",
  startedAt: 1,
};

function toolRow(rowId: number, turnId = "turn:1"): ConversationRow {
  return {
    rowId,
    turnId,
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "toolCall",
    toolCallId: `call-${rowId}`,
    toolName: "Read",
    status: "success",
    inputText: "{}",
  };
}

function snapshotWithLeadingHeader(): ConversationSnapshot {
  const window = Array.from({ length: 3 }, (_, index) => toolRow(61 + index));
  return {
    protocolVersion: 1,
    sessionId: "sess-window",
    logEpoch: "epoch-1",
    seq: 10,
    revision: 10,
    control: {
      phase: "running",
      sessionEnded: false,
      canStop: true,
      stopState: "stoppable",
      stopTargetKind: "assistant",
      activeWorks: [{ kind: "primaryTurn", startedAt: 1 }],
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
    meta: { title: "window", titleSource: "default" },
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
        steps: 0,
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
    rows: { window, leadingTurnHeader: LEADING_HEADER, totalCount: 63, firstRowId: 1 },
  };
}

function frameOf(snapshot: ConversationSnapshot): ConversationTopicFrame {
  return {
    topic: "conversation/sess-window",
    subscriptionId: "sub-1",
    fromSeq: 0,
    toSeq: snapshot.seq,
    sentAt: 1,
    payload: { kind: "snapshot", snapshot },
  };
}

/** 只实现 connect + loadOlder 用到的面；其余调用直接失败，避免测试替身偷偷兜底。 */
function createTransport(options: { olderRows: ConversationRow[] }) {
  const ranges: Array<{ beforeRowId?: number; limit: number }> = [];
  const transport = {
    subscribe: async () => ({
      ack: {
        subscriptionId: "sub-1",
        mode: "snapshot" as const,
        logEpoch: "epoch-1",
      },
    }),
    activate: () => {},
    unsubscribe: async () => {},
    rowsRange: async (params: { beforeRowId?: number; limit: number }) => {
      ranges.push(params);
      const rows = options.olderRows.slice(-params.limit);
      return {
        rows,
        atSeq: 10,
        atRevision: 10,
        atLogEpoch: "epoch-1",
        hasMore: rows.length < options.olderRows.length,
      } satisfies V4ConversationRowsRangeResult;
    },
    onFrame: () => () => {},
    onAssemblyFault: () => () => {},
    onRuntimeRestart: () => () => {},
  } as unknown as ConversationTransport;
  return { transport, ranges };
}

async function openStore(olderRows: ConversationRow[]) {
  const harness = createTransport({ olderRows });
  const store = new ConversationProjectionStore("conversation/sess-window", harness.transport);
  await store.connect();
  // SessionDataLayer 的帧路由入口；initial 帧才能消费 awaitingInitial 闸门。
  store.handleFrame(frameOf(snapshotWithLeadingHeader()), { deliveryKind: "initial" });
  return { store, harness };
}

test("loadOlder 把窗外 leadingTurnHeader 覆盖后立即清除，避免同轮两份 header", async () => {
  const olderRows = [LEADING_HEADER, ...Array.from({ length: 59 }, (_, i) => toolRow(i + 2))];
  const { store, harness } = await openStore(olderRows);
  try {
    const before = store.getState().snapshot;
    assert.equal(before?.rows.leadingTurnHeader?.rowId, 1);
    assert.equal(hasOlderRows(before), true);

    await store.loadOlder(60);
    const after = store.getState().snapshot;
    assert.equal(harness.ranges.length, 1);
    assert.equal(harness.ranges[0]?.beforeRowId, 61);
    assert.equal(after?.rows.window[0]?.rowId, 1);
    assert.equal(after?.rows.leadingTurnHeader, undefined);
    assert.equal("leadingTurnHeader" in (after?.rows ?? {}), false);
    assert.equal(shouldAutoLoadIncompleteLeadingTurn(after, false), false);
  } finally {
    store.close();
  }
});

test("loadOlder 没有覆盖到 header 时保留领先 header", async () => {
  const olderRows = Array.from({ length: 10 }, (_, i) => toolRow(51 + i));
  const { store } = await openStore(olderRows);
  try {
    await store.loadOlder(60);
    const after = store.getState().snapshot;
    assert.equal(after?.rows.window[0]?.rowId, 51);
    assert.deepEqual(after?.rows.leadingTurnHeader, LEADING_HEADER);
    // 窗外 header 已经在手时不算「首轮不完整」，不再为一个已有 header 多拉一窗。
    assert.equal(shouldAutoLoadIncompleteLeadingTurn(after, false), false);

    // 没有旁路 header 的同窗口仍判为不完整，交给统一补拉预算。
    const withoutHeader = { ...after!, rows: { ...after!.rows } };
    delete withoutHeader.rows.leadingTurnHeader;
    assert.equal(shouldAutoLoadIncompleteLeadingTurn(withoutHeader, false), true);
  } finally {
    store.close();
  }
});
