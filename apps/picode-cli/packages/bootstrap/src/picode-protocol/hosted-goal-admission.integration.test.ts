import assert from "node:assert/strict";
import test from "node:test";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

type Fixture = Awaited<ReturnType<typeof hostedGoalFixture>>;
function completed(f: Fixture): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error("Goal queue was not re-evaluated"));
    }, 10000);
    const off = f.hosted.onDeltas(() => {
      if (f.hosted.projector.getSnapshot().goal?.status === "verified") {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  });
}
const input = (f: Fixture, commandId: string, text: string) => ({
  commandId,
  clientId: "desktop",
  sessionId: f.hosted.sessionId,
  issuedAt: Date.now(),
  type: "sendText" as const,
  payload: { text },
});

test(
  "Goal admission rechecks queue after an automatically drained ordinary turn settles during ledger wait",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    const queuedEntered = Promise.withResolvers<void>();
    const allowOrdinary = Promise.withResolvers<void>();
    const ledgerEntered = Promise.withResolvers<void>();
    const allowLedger = Promise.withResolvers<void>();
    f.pi.goalVerify = async () => '{"passed":true,"reason":"finished","nextAction":""}';
    const original = f.pi.prompt.bind(f.pi);
    f.pi.prompt = async (text, options) => {
      if (text === "automatically drained ordinary") {
        queuedEntered.resolve();
        await allowOrdinary.promise;
      }
      return original(text, options);
    };
    const save = f.store.saveSessionInput!.bind(f.store);
    f.store.saveSessionInput = async (item) => {
      if (item.kind === "sendGoalCommand") {
        ledgerEntered.resolve();
        await allowLedger.promise;
      }
      return save(item);
    };
    try {
      assert.equal(
        (await f.gateway.handleCommand(input(f, "first-ordinary", "first ordinary"))).status,
        "accepted",
      );
      await f.entered.promise;
      assert.equal(
        (
          await f.gateway.handleCommand(
            input(f, "queued-ordinary", "automatically drained ordinary"),
          )
        ).status,
        "accepted",
      );
      f.release.resolve();
      await queuedEntered.promise;
      const admission = f.hosted.goal.submit({
        sourceCommandId: "late-ledger-goal",
        clientId: "desktop",
        text: "Late ledger Goal",
        initialInputText: "Late ledger Goal",
      });
      await ledgerEntered.promise;
      const settled = new Promise<void>((resolve) => {
        const off = f.pi.subscribe((event) => {
          if (event.type === "agent_settled") {
            off();
            resolve();
          }
        });
      });
      allowOrdinary.resolve();
      await settled;
      const done = completed(f);
      allowLedger.resolve();
      await admission;
      await done;
      assert.equal(f.prompts.filter((text) => text === "Late ledger Goal").length, 1);
      const entries = await f.store.listSessionInputs!({ sessionID: f.hosted.sessionId as never });
      assert.equal(
        entries.find((entry) => entry.id === "queue_late-ledger-goal")?.status,
        "promoted",
      );
    } finally {
      allowOrdinary.resolve();
      allowLedger.resolve();
      await f.close();
    }
  },
);

test(
  "queued Goal rejects direct text edit without changing durable facts and does not block following ordinary input",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    f.pi.goalVerify = async () => '{"passed":true,"reason":"finished","nextAction":""}';
    try {
      assert.equal(
        (await f.gateway.handleCommand(input(f, "edit-first", "first ordinary"))).status,
        "accepted",
      );
      await f.entered.promise;
      const goal = await f.gateway.handleCommand({
        ...input(f, "immutable-queued-goal", "Immutable objective"),
        type: "sendGoalCommand" as const,
      });
      assert.equal(goal.status, "accepted");
      assert.equal(
        (await f.gateway.handleCommand(input(f, "edit-after", "ordinary after Goal"))).status,
        "accepted",
      );
      const item = f.hosted.queue.snapshot().items[0]!;
      const rejected = await f.gateway.handleCommand({
        commandId: "edit-goal-text",
        clientId: "desktop",
        sessionId: f.hosted.sessionId,
        type: "editQueueItem",
        payload: { queueItemId: item.queueItemId, newText: "Changed objective" },
        issuedAt: Date.now(),
        ...(await f.cas()),
      });
      assert.equal(rejected.reasonCode, "guard.queueItemNotEditable", JSON.stringify(rejected));
      assert.notEqual(rejected.status, "accepted");
      assert.equal(f.hosted.queue.snapshot().items[0]?.text, "Immutable objective");
      assert.equal(f.hosted.queue.edit(item.queueItemId, "Changed objective"), null);
      assert.equal(
        (await f.store.getSessionInputById!(item.queueItemId))?.payload.text,
        "Immutable objective",
      );
      const done = completed(f);
      f.release.resolve();
      await done;
      assert.equal(f.prompts[1], "Immutable objective");
      assert.equal(f.prompts[2], "ordinary after Goal");
      assert.equal(f.hosted.queue.snapshot().items.length, 0);
    } finally {
      await f.close();
    }
  },
);

test(
  "queued Goal withdrawal noop replay retains the reason needed to prevent duplicate restoration",
  { timeout: 15000 },
  async () => {
    const f = await hostedGoalFixture();
    try {
      assert.equal(
        (await f.gateway.handleCommand(input(f, "withdraw-first", "ordinary"))).status,
        "accepted",
      );
      await f.entered.promise;
      assert.equal(
        (
          await f.gateway.handleCommand({
            ...input(f, "withdraw-goal", "Goal"),
            type: "sendGoalCommand",
          })
        ).status,
        "accepted",
      );
      const item = f.hosted.queue.snapshot().items.find((item) => item.kind === "sendGoalCommand")!;
      assert.ok(item);
      const remove = f.hosted.queue.remove.bind(f.hosted.queue);
      // 模拟预检后普通消费者先移走该项；真正的删除返回 noop，重放仍必须保留未删除的原因。
      f.hosted.queue.remove = (id) => {
        remove(id);
        return remove(id);
      };
      const command = {
        ...input(f, "withdraw-raced", ""),
        type: "deleteQueueItem" as const,
        payload: { queueItemId: item.queueItemId },
        ...(await f.cas()),
      };
      const first = await f.gateway.handleCommand(command);
      assert.equal(first.status, "noop", JSON.stringify(first));
      assert.equal(first.reasonCode, "queue.itemMissing");
      const replay = await f.gateway.handleCommand(command);
      assert.equal(replay.status, "duplicate", JSON.stringify(replay));
      assert.equal(replay.reasonCode, first.reasonCode);
    } finally {
      await f.close();
    }
  },
);
