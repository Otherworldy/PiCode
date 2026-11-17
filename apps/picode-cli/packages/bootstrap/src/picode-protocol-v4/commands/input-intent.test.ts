import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { queueItemSchema } from "@picode/shared/picode-protocol-v4";
import { inputIntentMetadataFromQueueItem } from "./input-intent.js";

describe("Goal queue input intent", () => {
  it("preserves the first prompt, attachment refs, and shared context through promotion", () => {
    const initialInputText = "ship the feature\n\n<composer-context>selection</composer-context>";
    const item = queueItemSchema.parse({
      sourceCommandId: "goal-command",
      queueItemId: "queue_goal-command",
      clientId: "desktop",
      kind: "sendGoalCommand",
      text: "/goal ship the feature",
      initialInputText,
      attachments: [
        { ref: "artifact://first", fileName: "brief.md", mime: "text/markdown", bytes: 32 },
      ],
      sharedContextRefs: [{ kind: "shared_context_import", context_id: "share-1" }],
      delivery: { requested: "queue", admitted: "queue" },
      order: { admissionSeq: 4, queuePosition: 0 },
      steer: { state: "notRequested" },
      dispatch: { state: "queued" },
      admittedAt: 123,
    });

    const promoted = inputIntentMetadataFromQueueItem(item, "ship the feature");
    assert.equal(promoted.sourceCommandId, "goal-command");
    assert.equal(promoted.queueItemId, "queue_goal-command");
    assert.equal(promoted.text, "ship the feature");
    assert.equal(promoted.initialInputText, initialInputText);
    assert.deepEqual(promoted.attachmentRefs, item.attachments);
    assert.deepEqual(promoted.sharedContextRefs, item.sharedContextRefs);
  });
});
