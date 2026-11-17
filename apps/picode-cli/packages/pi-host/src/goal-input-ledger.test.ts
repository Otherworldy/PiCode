import assert from "node:assert/strict";
import test from "node:test";
import type { SessionId } from "@picode/contracts";
import { conversationInputIntentSchema } from "@picode/shared/picode-protocol-v4";
import { GoalInputLedger } from "./goal-input-ledger.js";
import type { GoalSessionStorePort } from "./goal-capability.js";
import type { PiInputIdentity } from "./types.js";

const sessionID = "ledger-session" as SessionId;
function input(id: string): PiInputIdentity {
  return {
    sourceCommandId: id,
    clientId: "desktop",
    conversationInputIntent: conversationInputIntentSchema.parse({
      sourceCommandId: id,
      clientId: "desktop",
      queueItemId: `queue_${id}`,
      kind: "sendGoalCommand",
      text: id,
      initialInputText: `${id}\ncontext`,
      attachments: [],
      delivery: { requested: "startNow", admitted: "startNow" },
      order: { admissionSeq: 1 },
      steer: { state: "notRequested" },
      dispatch: { state: "admitted" },
      admittedAt: 1,
    }),
  };
}
function setup(mark: (id: string) => Promise<void>) {
  const entries = new Map<
    string,
    {
      sessionID: SessionId;
      payload: { conversationInputIntent: NonNullable<PiInputIdentity["conversationInputIntent"]> };
      status: string;
      promotedMessageID?: string;
    }
  >();
  const committed = Promise.withResolvers<void>();
  const store = {
    async getSessionInputById(id: string) {
      return entries.get(id);
    },
    async markSessionInputPromoted(value: { id: string; promotedMessageID: string }) {
      await mark(value.id);
      const entry = entries.get(value.id)!;
      entry.status = "promoted";
      entry.promotedMessageID = value.promotedMessageID;
      committed.resolve();
    },
  } as unknown as GoalSessionStorePort;
  const a = input("a"),
    b = input("b");
  for (const value of [a, b])
    entries.set(value.conversationInputIntent!.queueItemId, {
      sessionID,
      payload: { conversationInputIntent: value.conversationInputIntent! },
      status: "admitted",
    });
  return { ledger: new GoalInputLedger(sessionID, store), entries, a, b, committed };
}

test("one promotion failure remains visible across duplicate notices until explicit confirmation retry", async () => {
  let calls = 0;
  const f = setup(async () => {
    if (++calls === 1) throw new Error("storage failed once");
  });
  const original = JSON.stringify(f.a);
  await assert.rejects(f.ledger.notePersisted(f.a, "message-a"), /storage failed once/);
  await assert.rejects(f.ledger.notePersisted(f.a, "message-a"), /storage failed once/);
  await assert.rejects(f.ledger.waitForPromotion(), /storage failed once/);
  await f.committed.promise;
  // 调度链确实重试过持久化，确认失败仍不能被重复通知静默掩盖。
  assert.equal(calls, 2);
  assert.equal(f.entries.get("queue_a")!.status, "promoted");
  await f.ledger.retryPromotion();
  await f.ledger.waitForPromotion();
  assert.equal(calls, 2);
  assert.equal(JSON.stringify(f.a), original);
  await f.ledger.notePersisted(f.b, "message-b");
  await f.ledger.waitForPromotion();
  assert.equal(f.entries.get("queue_b")!.promotedMessageID, "message-b");
});

test("promotion tail serializes pending writes and a rejected input never poisons a later input", async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const calls: string[] = [];
  const f = setup(async (id) => {
    calls.push(id);
    if (id === "queue_a") {
      entered.resolve();
      await release.promise;
      throw new Error("a rejected");
    }
  });
  const first = f.ledger.notePersisted(f.a, "message-a");
  await entered.promise;
  const second = f.ledger.notePersisted(f.b, "message-b");
  await Promise.resolve();
  assert.deepEqual(calls, ["queue_a"]);
  const rejected = assert.rejects(first, /a rejected/);
  release.resolve();
  await rejected;
  await second;
  await f.ledger.waitForPromotion();
  assert.deepEqual(calls, ["queue_a", "queue_b"]);
  assert.equal(f.entries.get("queue_a")!.status, "admitted");
  assert.equal(f.entries.get("queue_b")!.promotedMessageID, "message-b");
});
