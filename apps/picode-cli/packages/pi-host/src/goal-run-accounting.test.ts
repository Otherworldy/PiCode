import assert from "node:assert/strict";
import test from "node:test";
import type { SessionGoal, SessionId } from "@picode/contracts";
import type { GoalSessionStorePort } from "./goal-capability.js";
import { GoalRunAccounting } from "./goal-run-accounting.js";
import type { PiHostEvent } from "./types.js";

function fixture() {
  let target: SessionGoal = {
    sessionID: "run-session" as SessionId,
    targetID: "target",
    objective: "objective",
    summaryTitle: null,
    status: "active",
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    time: { created: 1, updated: 1 },
  };
  let commits = 0;
  let fail = false;
  const store = {
    async startTargetRun(input: { inputID: string; startedAtMs: number }) {
      target = { ...target, activeInputId: input.inputID, activeRunStartedAtMs: input.startedAtMs };
      return target;
    },
    async finishTargetRun(input: { inputID: string; tokensUsedDelta: number }) {
      if (fail) throw new Error("storage unavailable");
      if (target.activeInputId !== input.inputID) return target;
      commits++;
      target = {
        ...target,
        activeInputId: null,
        activeRunStartedAtMs: null,
        tokensUsed: target.tokensUsed + input.tokensUsedDelta,
      };
      return target;
    },
  } as unknown as GoalSessionStorePort;
  let tail: Promise<unknown> = Promise.resolve();
  const runs = new GoalRunAccounting({
    sessionID: target.sessionID,
    store,
    target: () => target,
    update: (next) => {
      target = next!;
    },
    mutate<T>(action: () => Promise<T>) {
      const next = tail.then(action);
      tail = next.catch(() => undefined);
      return next;
    },
    error: (error) => {
      throw error;
    },
  });
  return {
    runs,
    get target() {
      return target;
    },
    get commits() {
      return commits;
    },
    fail(value: boolean) {
      fail = value;
    },
  };
}
const usage = (id: string, tokens: number, stopReason = "stop"): PiHostEvent => ({
  type: "message_end",
  message: { role: "assistant", id, usage: { totalTokens: tokens }, stopReason },
});

test("Goal run accounting keeps original input link, rejects duplicated old usage and settles each distinct execution once", async () => {
  const f = fixture();
  try {
    await f.runs.start(1, () => true, "queue_original-command");
    const first = f.runs.current!.id;
    assert.match(first, /queue_original-command/);
    f.runs.observe(usage("assistant-one", 17));
    f.runs.observe(usage("assistant-one", 17));
    await f.runs.finish();
    await f.runs.finish();
    assert.equal(f.target.tokensUsed, 17);
    assert.equal(f.commits, 1);
    await f.runs.start(1, () => true);
    assert.notEqual(f.runs.current!.id, first);
    assert.match(f.runs.current!.id, /queue_original-command/);
    f.runs.observe(usage("assistant-one", 17, "aborted"));
    assert.equal(f.runs.current!.failed, false);
    f.runs.observe(usage("assistant-two", 11));
    await f.runs.finish();
    assert.equal(f.target.tokensUsed, 28);
    assert.equal(f.commits, 2);
  } finally {
    f.runs.dispose();
  }
});

test("Goal usage survives failed settlement and retries using the same execution identity", async () => {
  const f = fixture();
  try {
    await f.runs.start(1, () => true);
    const id = f.runs.current!.id;
    f.runs.observe(usage("assistant", 23));
    f.fail(true);
    await assert.rejects(f.runs.finish("paused"), /storage unavailable/);
    assert.equal(f.runs.current!.id, id);
    assert.equal(f.runs.current!.tokens, 23);
    assert.equal(f.commits, 0);
    f.fail(false);
    await f.runs.finish("paused");
    assert.equal(f.commits, 1);
    assert.equal(f.target.tokensUsed, 23);
  } finally {
    f.runs.dispose();
  }
});
