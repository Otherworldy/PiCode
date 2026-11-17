import { describe, expect, it } from "vitest";
import { conversationRowSchema, type ConversationRow } from "@picode/shared/picode-protocol-v4";
import { buildConversationSharePublicProjection } from "./conversationSharePublicProjection.js";

function rowBase(rowId: number) {
  return {
    rowId,
    turnId: "local-turn",
    productTurnId: "local-product-turn",
    createdAt: 1_000,
    createdAtSeq: rowId,
  };
}

describe("buildConversationSharePublicProjection", () => {
  it("retains completed row durations without exposing response ids or live start times", () => {
    const rows: ConversationRow[] = [
      {
        ...rowBase(1),
        kind: "turnHeader",
        origin: "userInput",
        state: "completedSuccess",
        startedAt: 1_000,
        endedAt: 4_000,
      },
      {
        ...rowBase(2),
        kind: "assistantText",
        text: "answer",
        state: "complete",
        assistantResponseId: "private-response-id",
        assistantResponseStartedAt: 1_100,
        assistantResponseTtftMs: 350,
        assistantResponseDurationMs: 1_250,
      },
      {
        ...rowBase(3),
        kind: "reasoning",
        text: "thinking",
        state: "complete",
        assistantResponseId: "private-response-id",
        assistantResponseStartedAt: 1_100,
        assistantResponseTtftMs: 350,
        assistantResponseDurationMs: 1_250,
      },
      {
        ...rowBase(4),
        kind: "toolCall",
        toolCallId: "private-tool-id",
        toolName: "Read",
        status: "success",
        inputText: "{}",
        assistantResponseId: "private-response-id",
        assistantResponseStartedAt: 1_100,
        assistantResponseTtftMs: 350,
        assistantResponseDurationMs: 1_250,
        startedAt: 1_500,
        executionStartedAt: 2_000,
        endedAt: 3_000,
      },
      {
        ...rowBase(5),
        kind: "toolCall",
        toolCallId: "legacy-tool-id",
        toolName: "Read",
        status: "success",
        inputText: "{}",
        assistantResponseDurationMs: 1_250,
        startedAt: 2_500,
        endedAt: 3_000,
      },
    ];

    const projection = buildConversationSharePublicProjection({
      rows,
      selectedProductTurnIds: ["local-product-turn"],
    });

    for (const row of projection.rows) {
      if (row.kind !== "assistantText" && row.kind !== "reasoning" && row.kind !== "toolCall") {
        continue;
      }
      expect(row.assistantResponseDurationMs).toBe(1_250);
      expect(row.assistantResponseTtftMs).toBe(row.rowId === 5 ? undefined : 350);
      const parsed = conversationRowSchema.parse(row);
      expect("assistantResponseTtftMs" in parsed ? parsed.assistantResponseTtftMs : undefined).toBe(
        row.rowId === 5 ? undefined : 350,
      );
      expect(row).not.toHaveProperty("assistantResponseId");
      expect(row).not.toHaveProperty("assistantResponseStartedAt");
    }

    const tools = projection.rows.filter((row) => row.kind === "toolCall");
    const tool = tools[0];
    expect(
      tool?.kind === "toolCall"
        ? [tool.startedAt, tool.executionStartedAt, tool.endedAt]
        : undefined,
    ).toEqual([undefined, 2_000, 3_000]);
    const legacyTool = tools[1];
    expect(legacyTool?.kind === "toolCall" ? legacyTool.endedAt : undefined).toBeUndefined();
    expect(
      legacyTool?.kind === "toolCall" ? legacyTool.executionStartedAt : undefined,
    ).toBeUndefined();
  });
});
