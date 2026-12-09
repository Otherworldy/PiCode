import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PluginContextReceipts } from "./native-plugin-context-receipts.js";

test("preview handoff is tied to one authenticated attachment and immutable command", async () => {
  const receipts = new PluginContextReceipts(),
    receipt = randomUUID();
  const ref = {
    format: 1,
    pluginId: "p",
    contributionId: "tickets",
    viewId: "v",
    target: { scope: "workspace", workspaceKey: "w" },
    preview: { id: "t", version: "1", label: "Ticket", content: "approved" },
  } as const;
  let live = true,
    body = "approved",
    reads = 0;
  const preview = { kind: "preview" as const, receipt, reference: ref };
  const attachment = { attachmentId: "desktop#w", generation: 1 };
  receipts.remember(
    preview,
    undefined,
    attachment,
    () => live,
    async () => {
      reads++;
      return { ...preview, reference: { ...ref, preview: { ...ref.preview, content: body } } };
    },
  );
  const target = {
    workspaceKey: "w",
    type: "createSession" as const,
    sessionId: null,
    text: "question",
    commandId: "cmd",
    clientId: "client",
    first: true,
  };
  const tickets = [receipt];
  const denied = async (t = target) =>
    assert.rejects(receipts.resolve(tickets, t), { reasonCode: "guard.pluginContextReselect" });
  await denied();
  assert.equal(
    receipts.authorize(tickets, target, { attachmentId: "other", generation: 1 }),
    false,
  );
  assert.equal(receipts.authorize(tickets, target, { ...attachment, generation: 2 }), false);
  assert.equal(receipts.authorize(tickets, target, attachment), true);
  for (const t of [
    { ...target, text: "other" },
    { ...target, clientId: "b" },
    { ...target, commandId: "other" },
    { ...target, workspaceKey: "elsewhere" },
  ])
    await denied(t);
  assert.equal(reads, 0);
  assert.deepEqual(await receipts.resolve(tickets, target), [ref]);
  assert.equal(reads, 1);
  body = "changed without incrementing version";
  await denied();
  live = false;
  await denied();
  assert.equal(reads, 2);
});
