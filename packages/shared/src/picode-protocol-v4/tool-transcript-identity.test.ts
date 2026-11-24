import assert from "node:assert/strict";
import test from "node:test";
import { conversationDeltaSchema } from "./delta.js";
import { conversationRowSchema } from "./rows.js";

const row = {
  kind: "toolCall",
  rowId: 1,
  turnId: "turn:1",
  createdAt: 1000,
  createdAtSeq: 1,
  assistantResponseId: "response:turn:1:2",
  toolCallId: "call-1",
  toolName: "Read",
  status: "running",
  inputText: "{}",
};

test("tool transcript identity is optional, validated and preserved on upsert", () => {
  assert.deepEqual(conversationRowSchema.parse(row), row);
  const owned = { ...row, assistantTranscriptMessageId: "entry-1" };
  assert.deepEqual(conversationRowSchema.parse(owned), owned);
  assert.deepEqual(conversationDeltaSchema.parse({ op: "row.upserted", row: owned }), {
    op: "row.upserted",
    row: owned,
  });
  for (const assistantTranscriptMessageId of [null, 1, "", "entry 1", " entry", "x".repeat(201)]) {
    const invalid = { ...row, assistantTranscriptMessageId };
    assert.equal(conversationRowSchema.safeParse(invalid).success, false);
    assert.equal(conversationDeltaSchema.safeParse({ op: "row.upserted", row: invalid }).success, false);
  }
});
