import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { queueItemSchema } from "@picode/shared/picode-protocol-v4";
import { inputIntentMetadataFromQueueItem } from "./input-intent.js";

describe("Queue input intent", () => {
  it("preserves prompt text, attachment refs, and shared context through promotion", () => {
    const item = queueItemSchema.parse({
      sourceCommandId: "send-command",
      queueItemId: "queue_send-command",
      clientId: "desktop",
      kind: "sendText",
      text: "ship the feature",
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
    assert.equal(promoted.sourceCommandId, "send-command");
    assert.equal(promoted.queueItemId, "queue_send-command");
    assert.equal(promoted.text, "ship the feature");
    assert.deepEqual(promoted.attachmentRefs, item.attachments);
    assert.deepEqual(promoted.sharedContextRefs, item.sharedContextRefs);
  });
});
