import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { CommandPayloadMap } from "@picode/shared/picode-protocol-v4";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

type Fixture = Awaited<ReturnType<typeof hostedGoalFixture>>;
let sequence = 0;
async function command<T extends keyof CommandPayloadMap>(
  f: Fixture,
  type: T,
  payload: CommandPayloadMap[T],
) {
  return f.gateway.handleCommand({
    commandId: `goal-preparation-${++sequence}`,
    clientId: "goal-preparation-test",
    sessionId: f.hosted.sessionId,
    type,
    payload,
    ...(await f.cas()),
    issuedAt: Date.now(),
  });
}

for (const delivery of ["auto-promoted", "direct"] as const) {
  // SDK input 的 await 之后仍须核对关闭代次，不能重新启动 run 或写入 Goal 用户消息。
  test(
    `explicit Goal close invalidates ${delivery} real SDK async input preparation`,
    { timeout: 30000 },
    async (t) => {
      const goalText = `Goal held in real SDK input (${delivery})`;
      const f = await hostedGoalFixture({ delayInputText: goalText });
      t.after(() => f.close());
      let verifications = 0;
      f.pi.goalVerify = async () => {
        verifications += 1;
        return '{"passed":true,"reason":"done","nextAction":""}';
      };
      assert.equal(
        (await command(f, "sendText", { text: "ordinary work before Goal" })).status,
        "accepted",
      );
      await f.entered.promise;
      assert.equal(f.modelRequests, 1);
      assert.equal(await f.hosted.goal.read(), null);

      let direct: Promise<unknown> | undefined;
      let inputId: string;
      if (delivery === "auto-promoted") {
        const queued = await command(f, "sendGoalCommand", { text: goalText });
        assert.equal(queued.status, "accepted", JSON.stringify(queued));
        const item = f.hosted.queue.snapshot().items[0]!;
        assert.equal(item.kind, "sendGoalCommand");
        assert.equal(item.dispatch.state, "queued");
        inputId = item.queueItemId;
        assert.equal(await f.hosted.goal.read(), null);
        f.release.resolve();
      } else {
        f.release.resolve();
        await f.hosted.waitTurn();
        inputId = "queue_direct-goal-preparation";
        direct = f.hosted.goal
          .submit({
            sourceCommandId: "direct-goal-preparation",
            clientId: "goal-preparation-test",
            text: goalText,
            initialInputText: goalText,
          })
          .catch((error: unknown) => error);
      }
      await f.inputEntered.promise;
      const target = await f.hosted.goal.read();
      assert.ok(target?.targetID, "real admission creates the durable target before SDK input");
      assert.ok(target.activeInputId, "real admission creates a run before SDK input");
      assert.equal(target.status, "active");
      assert.equal(f.modelRequests, 1, "Goal has not reached the model delegate");
      assert.equal((await f.store.getSessionInputById!(inputId))?.status, "admitted");
      const snapshot = f.hosted.projector.getSnapshot();
      assert.equal(snapshot.goal?.targetId, target.targetID);
      const queuedGoalIds = snapshot.queue.items
        .filter((item) => item.kind === "sendGoalCommand")
        .map((item) => item.queueItemId);
      assert.deepEqual(queuedGoalIds, delivery === "auto-promoted" ? [inputId] : []);
      if (delivery === "auto-promoted") {
        assert.equal(snapshot.queue.items[0]?.dispatch.state, "promoting");
      }
      const visibleHistory = snapshot.rows.window.filter(
        (row) => row.kind === "userInput" || row.kind === "assistantText",
      );
      assert.ok(
        visibleHistory.some(
          (row) => row.kind === "userInput" && row.text === "ordinary work before Goal",
        ),
      );
      assert.ok(
        visibleHistory.some(
          (row) => row.kind === "assistantText" && row.text === "The requested work is complete.",
        ),
      );

      const consumerReleased = f.hosted.queue.consumerReleased;
      const abortEntered = Promise.withResolvers<void>();
      const abort = f.pi.abort.bind(f.pi);
      f.pi.abort = () => {
        const pending = abort();
        abortEntered.resolve();
        return pending;
      };
      const closing = command(f, "clearGoal", {
        expectedTargetId: target.targetID,
        expectedQueuedGoalItemIds: queuedGoalIds,
      });
      // 关闭需要等待 admission 收尾；先确认真实 abort 已开始，再释放真实 SDK handler。
      await abortEntered.promise;
      f.inputRelease.resolve();
      const closed = await closing;
      assert.equal(closed.status, "accepted", JSON.stringify(closed));
      if (direct) assert.match(String(await direct), /cancelled/i);
      await consumerReleased;
      await f.hosted.waitTurn();

      assert.equal(f.modelRequests, 1, "only the ordinary turn requested a model");
      assert.equal(verifications, 0);
      assert.equal(await f.hosted.goal.read(), null);
      assert.equal(f.hosted.projector.getSnapshot().goal, null);
      assert.deepEqual(f.hosted.queue.snapshot().items, []);
      assert.deepEqual(
        f.hosted.projector
          .getSnapshot()
          .rows.window.filter((row) => row.kind === "userInput" || row.kind === "assistantText"),
        visibleHistory,
        "ordinary visible history survives Goal close unchanged",
      );
      const ledger = await f.store.getSessionInputById!(inputId);
      assert.equal(ledger?.status, "cancelled");
      assert.equal(ledger.statusReason, "user_removed");
      assert.equal(ledger.promotedMessageID ?? null, null);
      const entries = (await readFile(f.hosted.sessionFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const users = entries.filter(
        (entry) => entry.type === "message" && entry.message.role === "user",
      );
      assert.equal(users.length, 1, "the Goal input must never enter native JSONL");
      assert.match(JSON.stringify(users[0].message.content), /ordinary work before Goal/);
      assert.equal(
        entries.filter((entry) => entry.type === "message" && entry.message.role === "assistant")
          .length,
        1,
      );
      const state = entries
        .filter((entry) => entry.type === "custom" && entry.customType === "goal-state")
        .at(-1);
      assert.match(state?.data.content ?? "", /No active session goal/);

      await f.hosted.dispose();
      f.context.sessions.delete(f.hosted.sessionId);
      const reopened = await f.registry.create({
        workspacePath: f.root,
        sessionId: f.hosted.sessionId,
      });
      reopened.goal.configure({ store: f.store, ensureSession: async () => {} });
      await reopened.goal.restore();
      assert.equal(await reopened.goal.read(), null);
      assert.equal(reopened.projector.getSnapshot().goal, null);
      assert.equal(reopened.goal.blocksModes, false);
      assert.deepEqual(reopened.queue.snapshot().items, []);
      assert.equal(f.modelRequests, 1, "cold restore cannot resurrect Goal execution");
      assert.equal((await f.store.getSessionInputById!(inputId))?.status, "cancelled");
    },
  );
}
