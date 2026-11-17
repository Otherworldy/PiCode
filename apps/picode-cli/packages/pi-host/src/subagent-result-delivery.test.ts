import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createSubagentResultDelivery } from "./subagent-result-delivery.js";
import { formatSubagentNotification } from "./subagent-background.js";

for (const closeDuringCompaction of [false, true]) {
  test(`manual compaction defers result delivery; closed=${closeDuringCompaction}`, async () => {
    const idle = Promise.withResolvers<void>();
    let compacting = true;
    let listener!: (event: AgentSessionEvent) => void;
    const sent: Array<{
      message: Parameters<AgentSession["sendCustomMessage"]>[0];
      options: Parameters<AgentSession["sendCustomMessage"]>[1];
    }> = [];
    const delivery = createSubagentResultDelivery({
      isStreaming: false,
      get isCompacting() {
        return compacting;
      },
      waitForIdle: () => idle.promise,
      subscribe: (callback) => {
        listener = callback;
        return () => undefined;
      },
      sendCustomMessage: async (message, options) => {
        sent.push({ message, options });
      },
    });
    listener({ type: "compaction_start", reason: "manual" });
    const pending = delivery.notify(
      formatSubagentNotification({
        agent: "scout",
        childSessionId: "child",
        status: "success",
        text: "findings",
      }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(sent.length, 0, "compaction owns the transcript until idle");
    if (closeDuringCompaction) delivery.dispose();
    compacting = false;
    idle.resolve();
    await pending;
    assert.equal(sent.length, closeDuringCompaction ? 0 : 1);
    if (!closeDuringCompaction) {
      assert.equal(
        sent[0]?.options?.triggerTurn,
        false,
        "manual compaction must not resume the parent",
      );
      assert.match(String(sent[0]?.message.content), /only when asked/);
    }
    delivery.dispose();
  });
}
