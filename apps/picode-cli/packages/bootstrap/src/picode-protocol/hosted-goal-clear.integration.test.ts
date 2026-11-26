import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { CommandPayloadMap, GoalState } from "@picode/shared/picode-protocol-v4";
import { goalSession } from "./server-operations.js";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

type Fixture = Awaited<ReturnType<typeof hostedGoalFixture>>;
let sequence = 0;
async function command<T extends keyof CommandPayloadMap>(
  f: Fixture,
  type: T,
  payload: CommandPayloadMap[T],
) {
  return f.gateway.handleCommand({
    commandId: `goal-clear-${++sequence}`,
    clientId: "goal-clear-test",
    sessionId: f.hosted.sessionId,
    type,
    payload,
    ...(await f.cas()),
    issuedAt: Date.now(),
  });
}
function scope(f: Fixture): CommandPayloadMap["clearGoal"] {
  const snapshot = f.hosted.projector.getSnapshot();
  return {
    expectedTargetId: snapshot.goal?.targetId ?? null,
    expectedQueuedGoalItemIds: snapshot.queue.items
      .filter((item) => item.kind === "sendGoalCommand")
      .map((item) => item.queueItemId),
  };
}
function goalWhen(f: Fixture, predicate: (goal: GoalState | null) => boolean) {
  if (predicate(f.hosted.projector.getSnapshot().goal)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error("Goal state did not settle"));
    }, 10000);
    const off = f.hosted.onDeltas(() => {
      if (!predicate(f.hosted.projector.getSnapshot().goal)) return;
      clearTimeout(timer);
      off();
      resolve();
    });
  });
}
async function start(f: Fixture) {
  f.pi.goalVerify = async () => '{"passed":true,"reason":"done","nextAction":""}';
  const ack = await command(f, "sendGoalCommand", { text: "Finish requested objective" });
  assert.equal(ack.status, "accepted", JSON.stringify(ack));
  await f.entered.promise;
}

for (const profile of ["desktop-continuous", "web-remote-replayable"] as const)
  test(
    `Stop preserves Goal; explicit close releases modes and preserves ordinary queue (${profile})`,
    { timeout: 30000 },
    async () => {
      const f = await hostedGoalFixture();
      try {
        await f.gateway.subscribe({
          topic: `conversation/${f.hosted.sessionId}`,
          connectionId: profile,
          clientMode: profile,
        });
        await start(f);
        assert.equal(
          (await command(f, "sendText", { text: "ordinary followup", requestedDelivery: "queue" }))
            .status,
          "accepted",
        );
        assert.equal(
          (await command(f, "sendGoalCommand", { text: "queued Goal to cancel" })).status,
          "accepted",
        );
        assert.equal((await command(f, "stop", {})).status, "accepted");
        assert.equal((await f.hosted.goal.read())?.status, "paused");
        const ordinary = f.hosted.queue.snapshot().items[0]!;
        assert.equal(ordinary.kind, "sendText");
        assert.equal(f.hosted.queue.autoDrain, false);
        let observedGoal: GoalState | null | undefined;
        let observedQueueIds: string[] | undefined;
        f.hosted.onDeltas((deltas) => {
          for (const delta of deltas) {
            if (delta.op !== "state.updated") continue;
            if (delta.patch.goal !== undefined) observedGoal = delta.patch.goal;
            if (delta.patch.queue)
              observedQueueIds = delta.patch.queue.items.map((item) => item.queueItemId);
          }
        });
        const envelope = {
          commandId: `explicit-clear-${profile}`,
          clientId: profile,
          sessionId: f.hosted.sessionId,
          type: "clearGoal",
          payload: scope(f),
          ...(await f.cas()),
          // 普通流式输出改变 revision，稳定目标 scope 仍允许关闭。
          baseRevision: 0,
          issuedAt: Date.now(),
        };
        const cleared = await f.gateway.handleCommand(envelope);
        assert.equal(cleared.status, "accepted", JSON.stringify(cleared));
        assert.equal((await f.gateway.handleCommand(envelope)).status, "duplicate");
        assert.equal(await f.hosted.goal.read(), null);
        assert.equal(f.hosted.projector.getSnapshot().goal, null);
        assert.equal(observedGoal, null, "the client receives the absent Goal projection");
        assert.deepEqual(
          observedQueueIds,
          [ordinary.queueItemId],
          "the client receives removal of the typed Goal queue item",
        );
        assert.deepEqual(
          f.hosted.queue.snapshot().items.map((i) => i.queueItemId),
          [ordinary.queueItemId],
        );
        assert.equal(f.hosted.queue.autoDrain, false);
        assert.equal(
          (
            await command(f, "setPluginSessionMode", {
              mode: { pluginId: "test-mode", modeId: "design" },
            })
          ).status,
          "accepted",
        );
        const entries = (await readFile(f.hosted.sessionFile, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.equal(
          entries.filter((e) => e.type === "message" && e.message.role === "user").length,
          1,
        );
        const hiddenState = entries
          .filter((e) => e.type === "custom" && e.customType === "goal-state")
          .at(-1);
        assert.match(
          hiddenState?.data.content ?? "",
          /no (?:active )?(?:session )?goal|goal.*clear/i,
        );
      } finally {
        await f.close();
      }
    },
  );

test(
  "closing active Goal aborts its run without waiting for independent verification",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    try {
      await start(f);
      const target = (await f.hosted.goal.read())!;
      assert.ok(target.activeInputId);
      const cleared = await command(f, "clearGoal", scope(f));
      assert.equal(cleared.status, "accepted", JSON.stringify(cleared));
      assert.equal(f.pi.isStreaming, false);
      assert.equal(await f.hosted.goal.read(), null);
      assert.equal(f.hosted.projector.getSnapshot().goal, null);
      assert.equal(f.prompts.length, 1);
    } finally {
      await f.close();
    }
  },
);

test(
  "late pass from abort-ignoring verifier cannot restore a closed Goal",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    const verified = Promise.withResolvers<string>();
    f.pi.goalVerify = () => verified.promise;
    try {
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "Verify before completing" })).status,
        "accepted",
      );
      const verifying = goalWhen(f, (g) => g?.status === "verifying");
      f.release.resolve();
      await verifying;
      const cleared = await command(f, "clearGoal", scope(f));
      assert.equal(cleared.status, "accepted", JSON.stringify(cleared));
      verified.resolve('{"passed":true,"reason":"late stale pass","nextAction":""}');
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(await f.hosted.goal.read(), null);
      assert.equal(f.hosted.projector.getSnapshot().goal, null);
      assert.equal(f.prompts.length, 1);
    } finally {
      verified.resolve("{}");
      await f.close();
    }
  },
);

test(
  "closing queued Goals settles their original ledger IDs and preserves ordinary active work",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    try {
      assert.equal(
        (await command(f, "sendText", { text: "ordinary active work" })).status,
        "accepted",
      );
      await f.entered.promise;
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "queued target one" })).status,
        "accepted",
      );
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "queued target two" })).status,
        "accepted",
      );
      assert.equal(
        (await command(f, "sendText", { text: "ordinary queued work", requestedDelivery: "queue" }))
          .status,
        "accepted",
      );
      const originalScope = scope(f);
      assert.equal(originalScope.expectedTargetId, null);
      assert.equal(originalScope.expectedQueuedGoalItemIds.length, 2);
      const cleared = await command(f, "clearGoal", originalScope);
      assert.equal(cleared.status, "accepted", JSON.stringify(cleared));
      assert.equal(f.pi.isStreaming, true);
      assert.equal(await f.hosted.goal.read(), null);
      assert.deepEqual(
        f.hosted.queue.snapshot().items.map((i) => i.kind),
        ["sendText"],
      );
      for (const id of originalScope.expectedQueuedGoalItemIds) {
        const input = await f.store.getSessionInputById!(id);
        assert.equal(input?.status, "cancelled");
        assert.equal(input?.promotedMessageID ?? null, null);
      }
    } finally {
      await f.close();
    }
  },
);

test(
  "closing a paused Goal preserves an ordinary message already running after pause",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    try {
      await start(f);
      assert.equal((await command(f, "pauseGoal", {})).status, "accepted");
      const original = scope(f);
      assert.equal(
        (await command(f, "sendText", { text: "ordinary message after pause" })).status,
        "accepted",
      );
      assert.equal(f.pi.isStreaming, true);
      assert.equal((await command(f, "clearGoal", original)).status, "accepted");
      assert.equal(f.pi.isStreaming, true);
      assert.equal(await f.hosted.goal.read(), null);
      f.release.resolve();
      await f.hosted.waitTurn();
      assert.equal(f.hosted.projector.getSnapshot().goal, null);
    } finally {
      await f.close();
    }
  },
);

test(
  "changed target or queued Goal set rejects a late close without cancelling newer work",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    try {
      await start(f);
      const original = scope(f);
      const wrongTarget = await command(f, "clearGoal", {
        ...original,
        expectedTargetId: "older-target",
      });
      assert.equal(wrongTarget.reasonCode, "guard.goalTargetChanged", JSON.stringify(wrongTarget));
      assert.equal(f.pi.isStreaming, true);
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "newer queued Goal" })).status,
        "accepted",
      );
      const late = await command(f, "clearGoal", original);
      assert.equal(late.reasonCode, "guard.goalTargetChanged", JSON.stringify(late));
      assert.equal((await f.hosted.goal.read())?.status, "active");
      assert.equal(f.hosted.queue.snapshot().items.length, 1);
      assert.equal(f.pi.isStreaming, true);
    } finally {
      await f.close();
    }
  },
);

test(
  "queued Goal ledger cancellation failure retains the queue for explicit close retry",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    const settle = f.store.settleSessionInput.bind(f.store);
    try {
      assert.equal((await command(f, "sendText", { text: "ordinary work" })).status, "accepted");
      await f.entered.promise;
      assert.equal(
        (await command(f, "sendGoalCommand", { text: "queued target" })).status,
        "accepted",
      );
      const original = scope(f);
      f.store.settleSessionInput = async () => {
        throw new Error("injected cancellation failure");
      };
      const failed = await command(f, "clearGoal", original);
      assert.notEqual(failed.status, "accepted");
      assert.equal(
        f.hosted.queue.snapshot().items[0]?.queueItemId,
        original.expectedQueuedGoalItemIds[0],
      );
      assert.equal(f.pi.isStreaming, true);
      f.store.settleSessionInput = settle;
      const retried = await command(f, "clearGoal", scope(f));
      assert.equal(retried.status, "accepted", JSON.stringify(retried));
      assert.equal(f.hosted.queue.snapshot().items.length, 0);
      assert.equal(
        (await f.store.getSessionInputById!(original.expectedQueuedGoalItemIds[0]!))?.status,
        "cancelled",
      );
    } finally {
      f.store.settleSessionInput = settle;
      await f.close();
    }
  },
);

test(
  "clearTarget failure leaves a paused Goal that can be explicitly closed again",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    const clear = f.store.clearTarget.bind(f.store);
    try {
      await start(f);
      f.store.clearTarget = async () => {
        throw new Error("injected clear failure");
      };
      assert.notEqual((await command(f, "clearGoal", scope(f))).status, "accepted");
      assert.equal((await f.hosted.goal.read())?.status, "paused");
      assert.equal(f.hosted.projector.getSnapshot().goal?.status, "paused");
      f.store.clearTarget = clear;
      assert.equal((await command(f, "clearGoal", scope(f))).status, "accepted");
      assert.equal(await f.hosted.goal.read(), null);
    } finally {
      f.store.clearTarget = clear;
      await f.close();
    }
  },
);

test("cleared Goal remains absent after cold restore", { timeout: 30000 }, async () => {
  const f = await hostedGoalFixture();
  try {
    await start(f);
    assert.equal((await command(f, "clearGoal", scope(f))).status, "accepted");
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
    assert.equal(reopened.projector.getSnapshot().availability.resumeGoal.allowed, false);
  } finally {
    await f.close();
  }
});

test(
  "legacy clear action uses the same HostedSession owner and validates its close scope",
  { timeout: 30000 },
  async () => {
    const f = await hostedGoalFixture();
    try {
      await start(f);
      await assert.rejects(
        goalSession(f.context, { sessionId: f.hosted.sessionId, action: "clear" }),
        /clearScope/,
      );
      const result = await goalSession(f.context, {
        sessionId: f.hosted.sessionId,
        action: "clear",
        clearScope: scope(f),
      });
      assert.equal(result.startedTurn, false);
      assert.equal(await f.hosted.goal.read(), null);
      assert.equal(f.hosted.projector.getSnapshot().goal, null);
    } finally {
      await f.close();
    }
  },
);

test(
  "resume after target-clear failure restores active Goal context before hidden continuation",
  { timeout: 20_000 },
  async () => {
    const f = await hostedGoalFixture();
    const clear = f.store.clearTarget.bind(f.store);
    const context = f.pi.goalContext!.bind(f.pi);
    const continuation = f.pi.goalContinue!.bind(f.pi);
    const contexts: string[] = [];
    const resumed = Promise.withResolvers<void>();
    f.pi.goalContext = async (text) => {
      contexts.push(text);
      await context(text);
    };
    f.pi.goalContinue = async (...args) => {
      await continuation(...args);
      resumed.resolve();
    };
    try {
      await start(f);
      f.store.clearTarget = async () => {
        throw new Error("injected target clear failure");
      };
      assert.notEqual((await command(f, "clearGoal", scope(f))).status, "accepted");
      assert.match(contexts.at(-1)!, /No active session goal/);
      assert.equal((await f.hosted.goal.read())?.status, "paused");
      assert.equal((await command(f, "resumeGoal", {})).status, "accepted");
      await resumed.promise;
      assert.match(contexts.at(-1)!, /Finish requested objective/);
      assert.doesNotMatch(contexts.at(-1)!, /No active session goal/);
      assert.equal((await f.hosted.goal.read())?.status, "active");
    } finally {
      f.store.clearTarget = clear;
      await f.close();
    }
  },
);
