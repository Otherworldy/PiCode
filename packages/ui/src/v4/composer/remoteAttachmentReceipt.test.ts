import assert from "node:assert/strict";
import test from "node:test";
import { acceptsRemoteAttachment } from "./remoteAttachmentReceipt.js";

const target = {
  workspaceIdentity: "remote:ssh:fixture:22:user:/project",
  remoteSessionId: "logical-1",
  sessionId: "conversation",
  operationId: "op-1",
};
const ref = "ssh-chat:09876543210987654321098765432109";
for (const fileName of ["diagram.png", "notes.txt"]) {
  test(`SSH picker: ${fileName} needs a prepared session reference, not the desktop path`, () => {
    const local = {
      operationId: target.operationId,
      ref: `C:/fixture/${fileName}`,
      bytes: 16,
      staged: false,
    };
    assert.equal(acceptsRemoteAttachment(local, target), false);
    assert.equal(
      acceptsRemoteAttachment(
        { ...target, kind: "ssh-chat-v1", bytes: 16, ref, staged: false },
        target,
      ),
      true,
    );
  });
}
test("missing, rebound or unknown SSH receipts never unlock send", () => {
  const ready = { ...target, kind: "ssh-chat-v1" as const, ref, staged: false as const, bytes: 3 };
  for (const fields of [
    { sessionId: "other" },
    { remoteSessionId: "other" },
    { operationId: "other" },
    { workspaceIdentity: "remote:ssh:other:22:user:/project" },
    { remoteSessionId: undefined },
  ]) {
    assert.equal(acceptsRemoteAttachment(ready, { ...target, ...fields }), false);
  }
  assert.equal(
    acceptsRemoteAttachment({ ...ready, kind: "future" } as unknown as typeof ready, target),
    false,
  );
});

test("remote Agent never consumes desktop zero-copy or a receipt for a different route", () => {
  const docker = { ...target, workspaceIdentity: "remote:docker:container:/project" };
  assert.equal(
    acceptsRemoteAttachment(
      { operationId: target.operationId, ref: "C:/fixture/notes.txt", bytes: 16, staged: false },
      docker,
    ),
    false,
  );
  assert.equal(
    acceptsRemoteAttachment(
      { ...target, kind: "ssh-chat-v1", bytes: 16, ref, staged: false },
      docker,
    ),
    false,
  );
  assert.equal(
    acceptsRemoteAttachment(
      { operationId: target.operationId, ref: "/remote/staged/notes.txt", bytes: 16, staged: true },
      docker,
    ),
    true,
  );
});
