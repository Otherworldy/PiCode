import assert from "node:assert/strict";
import test from "node:test";
import { buildPersistedConversationInputIntent } from "./input-intent-persistence.js";

const objective = "implement the requested feature";
const initialInputText = `${objective}\n\n<composer-context>selected code</composer-context>`;
const attachmentRefs = [
  { ref: "artifact://design", fileName: "design.md", mime: "text/markdown", bytes: 23 },
];
const sharedContextRefs = [{ kind: "shared_context_import" as const, context_id: "shared-1" }];

test("Goal transcript intent preserves objective separately from the first input", () => {
  const persisted = buildPersistedConversationInputIntent(
    initialInputText,
    {
      sourceCommandId: "goal-command",
      queueItemId: "queue_goal-command",
      clientId: "desktop",
      kind: "sendGoalCommand",
      text: objective,
      initialInputText,
      attachmentRefs,
      sharedContextRefs,
      requestedDelivery: "startNow",
      admittedDelivery: "startNow",
      admittedAt: 1,
    },
    "drained",
  );

  assert.equal(persisted?.sourceCommandId, "goal-command");
  assert.equal(persisted?.queueItemId, "queue_goal-command");
  assert.equal(persisted?.text, objective);
  assert.equal(persisted?.initialInputText, initialInputText);
  assert.deepEqual(persisted?.attachments, attachmentRefs);
  assert.deepEqual(persisted?.sharedContextRefs, sharedContextRefs);
  assert.deepEqual(persisted?.dispatch, { state: "drained" });
});
