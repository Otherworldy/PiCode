import assert from "node:assert/strict";
import test from "node:test";
import type { GoalState } from "@picode/shared/picode-protocol-v4";
import type { PiHostEvent } from "@picode/pi-host";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

type Fixture = Awaited<ReturnType<typeof hostedGoalFixture>>;
function goalWhen(f: Fixture, predicate: (goal: GoalState | null) => boolean): Promise<void> {
  if (predicate(f.hosted.projector.getSnapshot().goal)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(
        new Error(
          `Goal did not reach expected state: ${JSON.stringify(f.hosted.projector.getSnapshot().goal)}`,
        ),
      );
    }, 5000);
    const off = f.hosted.onDeltas(() => {
      if (!predicate(f.hosted.projector.getSnapshot().goal)) return;
      clearTimeout(timer);
      off();
      resolve();
    });
  });
}
const submit = (f: Fixture, commandId: string) =>
  f.gateway.handleCommand({
    commandId,
    clientId: "desktop",
    sessionId: f.hosted.sessionId,
    type: "sendGoalCommand",
    issuedAt: Date.now(),
    payload: {
      text: commandId,
      initialInputText: `${commandId}\noriginal context`,
      attachments: [f.attachment],
    },
  });
// 测试向同一实际 owner 注入 SDK 的 retry 事件，不另建执行或投影路径。
const ownerEvents = (f: Fixture) =>
  f.hosted.goal as unknown as { onEvent(event: PiHostEvent): void };
const failedMessage = (id: string): PiHostEvent => ({
  type: "message_end",
  message: {
    role: "assistant",
    id,
    stopReason: "error",
    usage: { totalTokens: 2 },
  },
});

test(
  "failed Goal promotion settles its run; explicit resume retries original identity and later Goal promotes independently",
  { timeout: 15000 },
  async () => {
    const f = await hostedGoalFixture();
    const mark = f.store.markSessionInputPromoted!.bind(f.store);
    const finish = f.store.finishTargetRun!.bind(f.store);
    const promotions: Parameters<typeof mark>[0][] = [];
    const runs: Parameters<typeof finish>[0][] = [];
    let checks = 0;
    let failPromotion = true;
    f.store.markSessionInputPromoted = async (input) => {
      promotions.push(input);
      if (failPromotion) throw new Error("transient promotion failure");
      return mark(input);
    };
    f.store.finishTargetRun = async (input) => {
      runs.push(input);
      return finish(input);
    };
    f.pi.goalVerify = async () => {
      checks++;
      return '{"passed":true,"reason":"done","nextAction":""}';
    };
    try {
      assert.equal((await submit(f, "promotion-original")).status, "accepted");
      const paused = goalWhen(f, (goal) => goal?.status === "paused");
      f.release.resolve();
      try {
        await paused;
      } catch (error) {
        throw new Error(
          `promotion calls=${promotions.length}, settlements=${runs.length}, checks=${checks}`,
          { cause: error },
        );
      }
      const firstTarget = (await f.hosted.goal.read())!;
      assert.equal(firstTarget.status, "paused");
      assert.equal(firstTarget.activeInputId, null);
      assert.equal(runs.length, 1);
      assert.equal(checks, 0);
      assert.equal(
        (await f.store.getSessionInputById!("queue_promotion-original"))?.status,
        "admitted",
      );
      assert.ok(promotions.length >= 1);
      const failedAttempts = promotions.length;
      assert.ok(
        promotions.every(
          (input) =>
            input.id === promotions[0].id &&
            input.promotedMessageID === promotions[0].promotedMessageID,
        ),
      );
      failPromotion = false;
      const completed = goalWhen(f, (goal) => goal?.status === "verified");
      await f.hosted.goal.resume();
      await completed;
      assert.equal(promotions.length, failedAttempts + 1);
      assert.deepEqual(promotions.at(-1), promotions[0]);
      assert.equal(
        (await f.store.getSessionInputById!("queue_promotion-original"))?.status,
        "promoted",
      );
      assert.equal(f.prompts.length, 1);
      assert.equal(
        f.hosted.projector.getSnapshot().rows.window.filter((row) => row.kind === "userInput")
          .length,
        1,
      );
      const newer = goalWhen(
        f,
        (goal) => goal?.objective === "promotion-new" && goal.status === "verified",
      );
      assert.equal((await submit(f, "promotion-new")).status, "accepted");
      await newer;
      assert.ok(promotions.length >= failedAttempts + 2);
      assert.ok(
        promotions
          .slice(failedAttempts + 1)
          .every(
            (input) =>
              input.id === "queue_promotion-new" &&
              input.promotedMessageID === promotions.at(-1)!.promotedMessageID,
          ),
      );
      assert.notEqual(promotions.at(-1)!.id, promotions[0].id);
      assert.notEqual((await f.hosted.goal.read())!.targetID, firstTarget.targetID);
      assert.equal(new Set(runs.map((run) => run.inputID)).size, runs.length);
      assert.match(runs.at(-1)!.inputID, /queue_promotion-new/);
      assert.equal(checks, 2);
    } finally {
      await f.close();
    }
  },
);

test(
  "Goal retry succeeds after a transient assistant error and verifies once",
  { timeout: 10000 },
  async () => {
    const f = await hostedGoalFixture();
    let checks = 0;
    f.pi.goalVerify = async () => {
      checks++;
      return '{"passed":true,"reason":"done","nextAction":""}';
    };
    try {
      assert.equal((await submit(f, "retry-success")).status, "accepted");
      await f.entered.promise;
      ownerEvents(f).onEvent(failedMessage("retry-error"));
      ownerEvents(f).onEvent({ type: "agent_end", willRetry: true });
      const completed = goalWhen(f, (goal) => goal?.status === "verified");
      f.release.resolve();
      await completed;
      assert.equal(checks, 1);
      assert.equal((await f.hosted.goal.read())!.tokensUsed, 2);
    } finally {
      await f.close();
    }
  },
);

test(
  "Goal exhausted retry pauses without verification and settles once",
  { timeout: 10000 },
  async () => {
    const f = await hostedGoalFixture();
    let checks = 0;
    let injected = false;
    const off = f.pi.subscribe((event) => {
      if (injected || event.type !== "message_end" || event.message.role !== "assistant") return;
      injected = true;
      ownerEvents(f).onEvent(failedMessage("retry-final-error"));
      ownerEvents(f).onEvent({
        type: "auto_retry_end",
        success: false,
        attempt: 2,
        finalError: "unavailable",
      });
    });
    f.pi.goalVerify = async () => {
      checks++;
      return '{"passed":true,"reason":"wrong","nextAction":""}';
    };
    const finish = f.store.finishTargetRun!.bind(f.store);
    let settlements = 0;
    f.store.finishTargetRun = async (input) => {
      settlements++;
      return finish(input);
    };
    try {
      assert.equal((await submit(f, "retry-failed")).status, "accepted");
      await f.entered.promise;
      ownerEvents(f).onEvent(failedMessage("retry-first-error"));
      ownerEvents(f).onEvent({ type: "agent_end", willRetry: true });
      const paused = goalWhen(f, (goal) => goal?.status === "paused");
      f.release.resolve();
      await paused;
      assert.equal(checks, 0);
      assert.equal(settlements, 1);
      assert.equal((await f.hosted.goal.read())!.activeInputId, null);
    } finally {
      off();
      await f.close();
    }
  },
);

test(
  "Stop during explicit promotion retry keeps Goal paused after persistence recovers",
  { timeout: 12000 },
  async () => {
    const f = await hostedGoalFixture();
    const mark = f.store.markSessionInputPromoted!.bind(f.store);
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    let failing = true;
    f.store.markSessionInputPromoted = async (input) => {
      if (failing) throw new Error("promotion unavailable");
      entered.resolve();
      await release.promise;
      return mark(input);
    };
    f.pi.goalVerify = async () => '{"passed":true,"reason":"done","nextAction":""}';
    try {
      assert.equal((await submit(f, "retry-stop")).status, "accepted");
      const paused = goalWhen(f, (goal) => goal?.status === "paused");
      f.release.resolve();
      await paused;
      failing = false;
      const resuming = f.hosted.goal.resume();
      await entered.promise;
      const stopping = f.hosted.goal.pause();
      release.resolve();
      await Promise.all([resuming, stopping]);
      assert.equal((await f.hosted.goal.read())!.status, "paused");
      assert.equal(f.prompts.length, 1);
      assert.equal(
        f.hosted.projector.getSnapshot().rows.window.filter((row) => row.kind === "turnHeader")
          .length,
        1,
      );
      const completed = goalWhen(f, (goal) => goal?.status === "verified");
      await f.hosted.goal.resume();
      await completed;
      assert.equal(f.prompts.length, 1);
      assert.equal((await f.hosted.goal.read())!.activeInputId, null);
    } finally {
      release.resolve();
      await f.close();
    }
  },
);
