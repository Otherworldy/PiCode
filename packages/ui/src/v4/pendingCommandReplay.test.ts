import assert from "node:assert/strict";
import test from "node:test";
import { parseCommandEnvelope } from "@picode/shared/picode-protocol-v4";
import { pendingCommandReplayFor } from "./pendingCommandReplay.js";

test("pending sendText replay retains the original text, attachments, and context refs", () => {
  const payload = {
    text: "implement the feature\n\n<composer-context>selected text</composer-context>",
    attachments: [
      { ref: "artifact://spec", fileName: "spec.md", mime: "text/markdown", bytes: 18 },
    ],
    context_refs: [{ kind: "shared_context_import", context_id: "shared-context-1" }],
  };
  const parsed = parseCommandEnvelope({
    commandId: "text-command-original",
    clientId: "desktop",
    sessionId: "session-1",
    baseRevision: 8,
    type: "sendText",
    payload,
    issuedAt: 1,
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.deepEqual(pendingCommandReplayFor(parsed.envelope), {
    kind: "input",
    type: "sendText",
    payload,
    baseRevision: 8,
  });
});
