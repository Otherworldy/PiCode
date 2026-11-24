import assert from "node:assert/strict";
import test from "node:test";
import { formatDeliveredConversationSelectionsBlock } from "@picode/shared";
import { CommandInbox } from "./command-inbox.js";

test("rejects delegated selection deliveries before looking up or admitting a queue command", async () => {
  let reads = 0;
  const inbox = new CommandInbox({
    getRevision: () => 1,
    getLogEpoch: () => "epoch-1",
    lookupTranscriptCommand: () => {
      reads += 1;
      return null;
    },
  });
  const text = formatDeliveredConversationSelectionsBlock([{ text: "Selected text" }]);
  const envelope = {
    type: "sendText",
    commandId: "command-1",
    clientId: "acceptance-client",
    sessionId: "session-1",
    issuedAt: 1,
  } as const;
  const rejected = await inbox.handle({
    ...envelope,
    payload: {
      text,
      requestedDelivery: "queue",
      source: { kind: "pluginPanel", pluginId: "probe", contributionId: "panel" },
    },
  });
  assert.equal(rejected.kind, "ack");
  assert.equal(rejected.ack.status, "rejected");
  assert.equal(rejected.ack.reasonCode, "proto.invalidPayload");
  assert.equal(reads, 0);

  const admitted = await inbox.handle({ ...envelope, payload: { text, requestedDelivery: "queue" } });
  assert.equal(admitted.kind, "execute");
  assert.equal(admitted.ack.status, "accepted");
  admitted.settle({ status: "applied" });
});
