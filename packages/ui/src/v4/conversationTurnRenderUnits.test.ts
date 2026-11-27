import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationRow, TurnHeaderRow } from "@picode/shared/picode-protocol-v4";
import {
  activeWorkingFoldIndex,
  isSeparatelyFoldedFlowItem,
  splitCompactStatusRows,
  type AssistantWorkRow,
} from "./conversationTurnFlowItems.js";
import { buildConversationTurnRenderUnits } from "./conversationTurnRenderUnits.js";

function header(
  state: "running" | "completedSuccess" | "completedInterrupted" | "failed",
): ConversationRow {
  return {
    rowId: 1,
    turnId: "t1",
    createdAt: 1,
    createdAtSeq: 1,
    kind: "turnHeader",
    origin: "userInput",
    executionKind: "agent",
    state,
    startedAt: 1,
    ...(state === "running" ? {} : { endedAt: 10, activeMs: 9 }),
  };
}

function workRows(withText: boolean): ConversationRow[] {
  return [
    {
      rowId: 2,
      turnId: "t1",
      createdAt: 2,
      createdAtSeq: 2,
      kind: "reasoning",
      text: "think",
      state: "complete",
    },
    {
      rowId: 3,
      turnId: "t1",
      createdAt: 3,
      createdAtSeq: 3,
      kind: "toolCall",
      toolCallId: "c1",
      toolName: "Read",
      status: "success",
      inputText: "{}",
    },
    ...(withText
      ? [
          {
            rowId: 4,
            turnId: "t1",
            createdAt: 4,
            createdAtSeq: 4,
            kind: "assistantText" as const,
            text: "done",
            state: "complete" as const,
          },
        ]
      : []),
  ];
}

function historyOpen(rows: ConversationRow[]): boolean {
  const unit = buildConversationTurnRenderUnits(rows)[0];
  return unit?.workSegments?.[0]?.assistantHistoryDefaultOpen === true;
}

test("stopped, failed, and finished turns collapse tools and reasoning", () => {
  assert.equal(historyOpen([header("completedInterrupted"), ...workRows(true)]), false);
  assert.equal(historyOpen([header("completedInterrupted"), ...workRows(false)]), false);
  assert.equal(historyOpen([header("failed"), ...workRows(true)]), false);
  assert.equal(historyOpen([header("completedSuccess"), ...workRows(true)]), false);
  assert.equal(historyOpen([header("completedSuccess"), ...workRows(false)]), false);
});

test("a running turn stays open", () => {
  assert.equal(historyOpen([header("running"), ...workRows(false)]), true);
});

test("trailing compact marker stays outside collapsed work", () => {
  const marker: ConversationRow = {
    rowId: 5,
    turnId: "t1",
    createdAt: 5,
    createdAtSeq: 5,
    kind: "timelineMarker",
    lane: "turnTailBoundary",
    marker: { type: "compact", origin: "manual", status: "running" },
  };
  const unit = buildConversationTurnRenderUnits([
    header("completedSuccess"),
    ...workRows(true),
    marker,
  ])[0];
  assert.equal(
    unit?.assistantTailRows.some((row) => row.rowId === 5),
    true,
  );
  assert.equal(
    unit?.workSegments?.[0]?.assistantFollowingRows.some((row) => row.rowId === 5),
    false,
  );
});

test("blank assistant text does not split consecutive terminal calls", () => {
  const blank = (rowId: number): ConversationRow => ({
    rowId,
    turnId: "t1",
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "assistantText",
    text: "\n\n",
    state: "complete",
  });
  const bash = (rowId: number): ConversationRow => ({
    rowId,
    turnId: "t1",
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "toolCall",
    toolCallId: `c${rowId}`,
    toolName: "bash",
    status: "success",
    inputText: "{}",
  });
  const unit = buildConversationTurnRenderUnits([
    header("running"),
    ...workRows(false),
    blank(4),
    bash(5),
    blank(6),
    bash(7),
  ])[0];
  const folded = unit?.workSegments?.[0]?.flowItems.filter(isSeparatelyFoldedFlowItem) ?? [];
  assert.equal(folded.length, 1);
  const first = folded[0];
  assert.equal(
    first && "rows" in first ? first.rows.filter((row) => row.kind === "toolCall").length : 0,
    3,
  );
});

test("process 通知不当正文：不切块、不抢最终正文", () => {
  const notice = (rowId: number): ConversationRow => ({
    rowId,
    turnId: "t1",
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "assistantText",
    text: '<process_event type="lifecycle" kind="failed">\n  <summary>Process "dev" failed.</summary>\n</process_event>',
    state: "complete",
  });
  const unit = buildConversationTurnRenderUnits([
    header("completedSuccess"),
    bash(2),
    notice(3),
    bash(4),
  ])[0];
  const folded = unit?.workSegments?.[0]?.flowItems.filter(isSeparatelyFoldedFlowItem) ?? [];
  assert.equal(folded.length, 1);
  assert.equal(
    unit?.assistantTextRows.some((row) => row.rowId === 3),
    false,
  );
  assert.equal(unit?.latestAssistantTextRow, undefined);
});

test("real assistant text still splits the surrounding tools", () => {
  const said = (rowId: number): ConversationRow => ({
    rowId,
    turnId: "t1",
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "assistantText",
    text: "先看章节",
    state: "complete",
  });
  const bash = (rowId: number): ConversationRow => ({
    rowId,
    turnId: "t1",
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "toolCall",
    toolCallId: `c${rowId}`,
    toolName: "bash",
    status: "success",
    inputText: "{}",
  });
  const unit = buildConversationTurnRenderUnits([header("running"), bash(2), said(3), bash(4)])[0];
  const folded = unit?.workSegments?.[0]?.flowItems.filter(isSeparatelyFoldedFlowItem) ?? [];
  assert.equal(folded.length, 2);
});

function foldedDefaultsOpen(rows: ConversationRow[]): boolean[] {
  const segment = buildConversationTurnRenderUnits(rows)[0]?.workSegments?.[0];
  const items = segment?.flowItems ?? [];
  const active = activeWorkingFoldIndex(items, segment?.assistantHistoryDefaultOpen === true);
  return items.flatMap((item, index) =>
    isSeparatelyFoldedFlowItem(item) ? [index === active] : [],
  );
}

function bash(rowId: number): ConversationRow {
  return {
    rowId,
    turnId: "t1",
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "toolCall",
    toolCallId: `c${rowId}`,
    toolName: "bash",
    status: "success",
    inputText: "{}",
  };
}

function said(rowId: number, text = "先看章节"): ConversationRow {
  return {
    rowId,
    turnId: "t1",
    createdAt: rowId,
    createdAtSeq: rowId,
    kind: "assistantText",
    text,
    state: "complete",
  };
}

test("only the latest working tool region stays open", () => {
  assert.deepEqual(foldedDefaultsOpen([header("running"), bash(2)]), [true]);
  assert.deepEqual(foldedDefaultsOpen([header("running"), bash(2), said(3), bash(4)]), [
    false,
    true,
  ]);
  assert.deepEqual(
    foldedDefaultsOpen([header("running"), bash(2), said(3), bash(4), said(5), bash(6)]),
    [false, false, true],
  );
  assert.deepEqual(foldedDefaultsOpen([header("running"), bash(2), said(3)]), [false]);
  assert.deepEqual(foldedDefaultsOpen([header("completedSuccess"), bash(2), said(3), bash(4)]), [
    false,
    false,
  ]);
});

test("compact status rows stay pinned when folded with tools", () => {
  const tool: ConversationRow = workRows(false)[1]!;
  const marker: ConversationRow = {
    rowId: 5,
    turnId: "t1",
    createdAt: 5,
    createdAtSeq: 5,
    kind: "timelineMarker",
    lane: "assistantWork",
    marker: { type: "compact", origin: "manual", status: "success" },
  };
  const groups = splitCompactStatusRows([tool, marker] as AssistantWorkRow[]);
  assert.deepEqual(
    groups.map((group) => [group.pinned, group.rows.map((row) => row.rowId)]),
    [
      [false, [3]],
      [true, [5]],
    ],
  );
});

test("窗外 leadingTurnHeader 补回被截断轮次，且不覆盖行内 header", () => {
  // 严格连续尾窗只保留最后 60 行；长轮次的 turnHeader 落在窗口外，
  // 靠 rows.leadingTurnHeader 旁路下发。缺了它这一轮既不算在跑，也没有工时。
  const toolRow: ConversationRow = {
    rowId: 61,
    turnId: "t1",
    createdAt: 61,
    createdAtSeq: 61,
    kind: "toolCall",
    toolCallId: "c61",
    toolName: "Read",
    status: "success",
    inputText: "{}",
  };
  const leadingTurnHeader: TurnHeaderRow = {
    rowId: 1,
    turnId: "t1",
    createdAt: 1,
    createdAtSeq: 1,
    kind: "turnHeader",
    origin: "userInput",
    executionKind: "agent",
    state: "running",
    startedAt: 1,
  };

  const [unit] = buildConversationTurnRenderUnits([toolRow], { leadingTurnHeader });
  assert.equal(unit?.header?.rowId, 1);
  assert.equal(unit?.isRunning, true);

  // 行内已有权威 header 时不得被旁路副本覆盖。
  const inWindowHeader: ConversationRow = {
    ...leadingTurnHeader,
    rowId: 62,
    state: "completedSuccess",
    endedAt: 5,
    activeMs: 4,
  };
  const [withInline] = buildConversationTurnRenderUnits([inWindowHeader, toolRow], {
    leadingTurnHeader,
  });
  assert.equal(withInline?.header?.rowId, 62);
  assert.equal(withInline?.isRunning, false);
});

test("leadingTurnHeader 不影响其他轮次", () => {
  const rows: ConversationRow[] = [
    {
      rowId: 1,
      turnId: "t0",
      createdAt: 1,
      createdAtSeq: 1,
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state: "completedSuccess",
      startedAt: 1,
      endedAt: 2,
      activeMs: 1,
    },
    {
      rowId: 2,
      turnId: "t0",
      createdAt: 2,
      createdAtSeq: 2,
      kind: "assistantText",
      text: "done",
      state: "complete",
    },
    {
      rowId: 3,
      turnId: "t1",
      createdAt: 3,
      createdAtSeq: 3,
      kind: "toolCall",
      toolCallId: "c3",
      toolName: "Read",
      status: "success",
      inputText: "{}",
    },
  ];
  const leadingTurnHeader: TurnHeaderRow = {
    rowId: 0,
    turnId: "t1",
    createdAt: 0,
    createdAtSeq: 0,
    kind: "turnHeader",
    origin: "userInput",
    executionKind: "agent",
    state: "running",
    startedAt: 0,
  };
  const units = buildConversationTurnRenderUnits(rows, { leadingTurnHeader });
  assert.equal(units.length, 2);
  assert.equal(units[0]?.header?.rowId, 1);
  assert.equal(units[1]?.header?.rowId, 0);
});
