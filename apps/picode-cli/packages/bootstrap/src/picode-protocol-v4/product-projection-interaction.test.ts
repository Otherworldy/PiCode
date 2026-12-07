import assert from "node:assert/strict";
import test from "node:test";
import { CoreErrorType, SessionEventType, type SessionEvent } from "@picode/contracts";
import { ProductProjection } from "./product-projection.js";

for (const terminalType of [SessionEventType.ToolCallResult, SessionEventType.ToolCallError]) {
  test(`${terminalType} settles only its pending request even when the tool row is missing`, () => {
    const projection = new ProductProjection("session", "epoch");
    let sequenceNumber = 0;
    const apply = (type: SessionEvent["type"], payload: unknown) => {
      sequenceNumber += 1;
      return projection.applyEvent({
        id: `event-${sequenceNumber}` as SessionEvent["id"],
        sessionId: "session" as SessionEvent["sessionId"],
        turnId: "turn" as SessionEvent["turnId"],
        traceId: "trace" as SessionEvent["traceId"],
        type,
        sequenceNumber,
        timestamp: new Date(sequenceNumber),
        payload,
      });
    };
    apply(SessionEventType.TurnStarted, { input: "Ask", turnNumber: 1 });
    for (const toolCallId of ["finished", "waiting"]) {
      apply(SessionEventType.PermissionRequested, {
        toolCallId,
        requestId: toolCallId,
        toolName: "AskUserQuestion",
        riskLevel: "low",
        reason: "Choose",
        input: {},
      });
    }
    assert.equal(
      projection.getSnapshot().rows.window.some((row) => row.kind === "toolCall"),
      false,
    );
    assert.equal(projection.getSnapshot().pendingInteractions.length, 2);
    apply(terminalType, {
      toolCallId: "finished",
      result: { success: true, content: "Done" },
      error: { type: CoreErrorType.ToolCancelled, message: "Cancelled" },
    });
    assert.deepEqual(
      projection.getSnapshot().pendingInteractions.map((item) => item.interactionId),
      ["waiting"],
    );
  });
}
