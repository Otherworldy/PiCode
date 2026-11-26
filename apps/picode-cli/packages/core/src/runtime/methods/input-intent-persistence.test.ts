import assert from "node:assert/strict";
import test from "node:test";
import { buildPersistedConversationInputIntent } from "./input-intent-persistence.js";

const promptText = "implement the requested feature";
const attachmentRefs = [
  { ref: "artifact://design", fileName: "design.md", mime: "text/markdown", bytes: 23 },
];
const sharedContextRefs = [{ kind: "shared_context_import" as const, context_id: "shared-1" }];

test("Transcript intent preserves canonical text, attachments, and sharedContextRefs", () => {
  const persisted = buildPersistedConversationInputIntent(
    promptText,
    {
      sourceCommandId: "text-command",
      queueItemId: "queue_text-command",
      clientId: "desktop",
      kind: "sendText",
      text: promptText,
      attachmentRefs,
      sharedContextRefs,
      requestedDelivery: "startNow",
      admittedDelivery: "startNow",
      admittedAt: 1,
    },
    "drained",
  );

  assert.equal(persisted?.sourceCommandId, "text-command");
  assert.equal(persisted?.queueItemId, "queue_text-command");
  assert.equal(persisted?.text, promptText);
  assert.deepEqual(persisted?.attachments, attachmentRefs);
  assert.deepEqual(persisted?.sharedContextRefs, sharedContextRefs);
  assert.deepEqual(persisted?.dispatch, { state: "drained" });
});
