import assert from "node:assert/strict";
import test from "node:test";
import { parseCommandEnvelope } from "@picode/shared/picode-protocol-v4";
import { pendingCommandReplayFor } from "./pendingCommandReplay.js";

test("pending Goal replay retains the original objective and first-input context", () => {
  const payload = {
    text: "implement the feature",
    initialInputText: "implement the feature\n\n<composer-context>selected text</composer-context>",
    attachments: [
      { ref: "artifact://spec", fileName: "spec.md", mime: "text/markdown", bytes: 18 },
    ],
    context_refs: [{ kind: "shared_context_import", context_id: "shared-context-1" }],
  };
  const parsed = parseCommandEnvelope({
    commandId: "goal-command-original",
    clientId: "desktop",
    sessionId: "session-1",
    baseRevision: 8,
    type: "sendGoalCommand",
    payload,
    issuedAt: 1,
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.deepEqual(pendingCommandReplayFor(parsed.envelope), {
    kind: "input",
    type: "sendGoalCommand",
    payload,
    baseRevision: 8,
  });
});
