import assert from "node:assert/strict";
import test from "node:test";
import type { SessionGoal, SessionId } from "@picode/contracts";
import {
  conversationInputIntentSchema,
  type GoalState,
  type QueueItem,
} from "@picode/shared/picode-protocol-v4";
import { CommandBridge } from "./command-bridge.js";
import { HostedGoalController } from "./goal-controller.js";
import type { GoalSessionStorePort } from "./goal-capability.js";
import { goalQueueInput } from "./goal-input-ledger.js";
import { HostQueue } from "./host-queue.js";
import type { PiSessionPort } from "./types.js";

function fixture(initialTarget = true) {
  let target: SessionGoal | null = initialTarget
    ? {
        sessionID: "clear-session" as SessionId,
        targetID: "goal",
        objective: "objective",
        summaryTitle: null,
        status: "paused",
        tokenBudget: null,
        tokensUsed: 0,
        timeUsedSeconds: 0,
        time: { created: 1, updated: 1 },
      }
    : null;
  const queue = new HostQueue();
  const records = new Map<
    string,
    { sessionID: SessionId; kind: string; status: string; payload: unknown; reason?: string }
  >();
  const contexts: string[] = [],
    facts: Array<{ status: string }> = [],
    published: Array<GoalState | null> = [];
  let aborts = 0,
    prompts = 0,
    continuations = 0,
    fail = "",
    background = true;
  let beforeSave = async () => {};
  let beforeModel = async () => {};
  let verify = async (_signal: AbortSignal) => '{"passed":true,"reason":"done"}';
  const store = {
    async readTarget() {
      return target;
    },
    async updateTargetStatus(input: { status: SessionGoal["status"] }) {
      if (target) target = { ...target, status: input.status };
      return target;
    },
    async startTargetRun() {
      return target;
    },
    async finishTargetRun() {
      if (fail === "run") throw new Error("run write failed");
      return target;
    },
    async clearTarget() {
      if (fail === "target") throw new Error("target write failed");
      const existed = Boolean(target);
      target = null;
      return existed;
    },
    async getSessionInputById(id: string) {
      return records.get(id) ?? null;
    },
    async saveSessionInput(input: {
      id: string;
      sessionID: SessionId;
      kind: string;
      payload: unknown;
    }) {
      await beforeSave();
      records.set(input.id, { ...input, status: "admitted" });
    },
    async settleSessionInput(input: { id: string; status: string; reason: string }) {
      if (fail === "ledger") throw new Error("ledger write failed");
      Object.assign(records.get(input.id)!, { status: input.status, reason: input.reason });
    },
    async sessionEntries() {
      return [];
    },
    async saveSessionEntry(input: { data: { payload: { status: string } } }) {
      facts.push(input.data.payload);
    },
  } as unknown as GoalSessionStorePort;
  const pi = {
    isStreaming: false,
    async abort() {
      aborts++;
      pi.isStreaming = false;
    },
    async waitTurn() {},
    async goalContext(text: string) {
      if (fail === "context") throw new Error("context write failed");
      contexts.push(text);
    },
    async goalContinue() {
      continuations++;
    },
    goalVerify: ({ signal }: { signal: AbortSignal }) => verify(signal),
    async prompt() {
      prompts++;
      return true;
    },
  } as unknown as PiSessionPort;
  const bridge = new CommandBridge(pi, queue, () => beforeModel());
  const goal = new HostedGoalController({
    sessionId: "clear-session",
    pi,
    queue,
    bridge,
    publish: (value) => published.push(value),
    hasBackgroundWork: () => background,
    error: () => {},
    modeBlocked: () => false,
  });
  bridge.goal = {
    get busy() {
      return goal.busy;
    },
    submitQueued: (item, consumer) => goal.submit(goalQueueInput(item, consumer)),
    wake: () => goal.wake(),
  };
  goal.configure({ store, ensureSession: async () => {} });
  function add(id: string, kind: QueueItem["kind"] = "sendGoalCommand") {
    const item = conversationInputIntentSchema.parse({
      sourceCommandId: id,
      clientId: "desktop",
      queueItemId: `queue_${id}`,
      kind,
      text: id,
      ...(kind === "sendGoalCommand" ? { initialInputText: id } : {}),
      attachments: [{ ref: "/attachment", fileName: "evidence.txt", mime: "text/plain", bytes: 1 }],
      delivery: { requested: "queue", admitted: "queue" },
      order: { admissionSeq: 1 },
      steer: { state: "notRequested" },
      dispatch: { state: "queued" },
      admittedAt: 1,
    }) as QueueItem;
    records.set(item.queueItemId, {
      sessionID: "clear-session" as SessionId,
      kind,
      status: "admitted",
      payload: { conversationInputIntent: item },
    });
    queue.enqueue(item);
    return item;
  }
  return {
    goal,
    queue,
    store,
    pi,
    bridge,
    records,
    contexts,
    facts,
    published,
    add,
    get target() {
      return target;
    },
    get aborts() {
      return aborts;
    },
    get prompts() {
      return prompts;
    },
    get continuations() {
      return continuations;
    },
    scope: () => ({
      expectedTargetId: target?.targetID ?? null,
      expectedQueuedGoalItemIds: queue
        .snapshot()
        .items.filter((i) => i.kind === "sendGoalCommand")
        .map((i) => i.queueItemId),
    }),
    fail: (value: string) => {
      fail = value;
    },
    save: (value: () => Promise<void>) => {
      beforeSave = value;
    },
    model: (value: () => Promise<void>) => {
      beforeModel = value;
    },
    verify: (value: typeof verify) => {
      verify = value;
    },
    background: (value: boolean) => {
      background = value;
    },
    replaceTarget: () => {
      target = { ...target!, targetID: "newer" };
    },
    async active() {
      await goal.resume();
      pi.isStreaming = true;
      goal.onEvent({ type: "agent_start" });
      await goal.read();
    },
  };
}

test("paused and queued-only clear preserves ordinary work, inputs, attachments and hold", async (t) => {
  for (const hasTarget of [true, false])
    await t.test(String(hasTarget), async () => {
      const f = fixture(hasTarget);
      t.after(() => f.goal.dispose());
      await f.goal.restore();
      const ordinary = f.add("ordinary", "sendText"),
        compact = f.add("compact", "compact");
      f.add("queued");
      f.pi.isStreaming = true;
      f.queue.autoDrain = false;
      await f.goal.clear(f.scope());
      assert.equal(f.aborts, 0);
      assert.equal(f.pi.isStreaming, true);
      assert.equal(f.target, null);
      assert.equal(f.goal.blocksModes, false);
      assert.deepEqual(f.queue.snapshot(), { items: [ordinary, compact], autoDrain: false });
      assert.equal(f.records.get("queue_queued")!.status, "cancelled");
      assert.equal(f.records.get("queue_queued")!.reason, "user_removed");
      assert.equal(f.records.get("queue_ordinary")!.status, "admitted");
      assert.match(f.contexts.at(-1) ?? "", /No active session goal/);
      assert.equal(f.published.at(-1), null);
      await f.goal.restore();
      assert.equal(await f.goal.read(), null);
    });
});

test("active clear aborts only its owned run and never publishes verified", async (t) => {
  const f = fixture();
  t.after(() => f.goal.dispose());
  await f.goal.restore();
  await f.active();
  f.add("ordinary", "sendText").attachments = [];
  await f.goal.clear(f.scope());
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(f.prompts, 1);
  assert.equal(f.aborts, 1);
  assert.equal(f.target, null);
  assert.ok(!f.published.some((value) => value?.status === "verified"));
});

test("stale target or changed exact Goal queue set rejects with the scope guard", async (t) => {
  const f = fixture();
  t.after(() => f.goal.dispose());
  await f.goal.restore();
  const stale = f.scope();
  f.add("newer");
  await assert.rejects(f.goal.clear(stale), { reasonCode: "guard.goalTargetChanged" });
  const scope = f.scope();
  f.replaceTarget();
  await assert.rejects(f.goal.clear(scope), { reasonCode: "guard.goalTargetChanged" });
  assert.equal(f.target!.targetID, "newer");
  assert.equal(f.aborts, 0);
  assert.equal(f.records.get("queue_newer")!.status, "admitted");
});

test("ledger, hidden context, target and run failures retain the original retry scope", async (t) => {
  for (const failure of ["ledger", "context", "target", "run"])
    await t.test(failure, async () => {
      const f = fixture();
      t.after(() => f.goal.dispose());
      await f.goal.restore();
      if (failure === "run") await f.active();
      f.add("queued");
      const scope = f.scope();
      f.fail(failure);
      await assert.rejects(f.goal.clear(scope), /write failed/);
      assert.notEqual(f.target, null);
      assert.notEqual(f.published.at(-1), null);
      assert.deepEqual(f.scope(), scope);
      f.fail("");
      await f.goal.clear(scope);
      assert.equal(f.target, null);
      assert.equal(f.queue.snapshot().items.length, 0);
    });
});

test("clear invalidates queued admission across persistence and waits for cancellation", async (t) => {
  const f = fixture(false);
  t.after(() => f.goal.dispose());
  await f.goal.restore();
  f.pi.isStreaming = true;
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  f.save(async () => {
    entered.resolve();
    await release.promise;
  });
  const pending = assert.rejects(
    f.goal.submit({
      sourceCommandId: "late",
      clientId: "desktop",
      text: "goal",
      initialInputText: "goal",
    }),
    /cancelled/,
  );
  await entered.promise;
  const clearing = f.goal.clear(f.scope());
  release.resolve();
  await pending;
  await clearing;
  assert.equal(f.records.get("queue_late")!.status, "cancelled");
  assert.equal(f.queue.snapshot().items.length, 0);
  assert.equal(f.aborts, 0);
});

test("clear retries cancellation of an admission that never reached the volatile queue", async (t) => {
  const f = fixture(false);
  t.after(() => f.goal.dispose());
  await f.goal.restore();
  f.pi.isStreaming = true;
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  f.save(async () => {
    entered.resolve();
    await release.promise;
  });
  const admission = assert.rejects(
    f.goal.submit({
      sourceCommandId: "late",
      clientId: "desktop",
      text: "goal",
      initialInputText: "goal",
    }),
    /ledger write failed/,
  );
  await entered.promise;
  f.fail("ledger");
  const clearing = assert.rejects(
    f.goal.clear(f.scope()),
    /cancellation did not commit|ledger write failed/,
  );
  release.resolve();
  await admission;
  await clearing;
  f.fail("");
  await f.goal.clear(f.scope());
  assert.equal(f.records.get("queue_late")!.status, "cancelled");
});

test("clear waits for in-flight queue preparation and its failure reinsertion", async (t) => {
  const f = fixture(false);
  t.after(() => f.goal.dispose());
  await f.goal.restore();
  const reserved = f.add("reserved");
  reserved.attachments = [];
  reserved.modelSelection = { providerId: "isolated", modelId: "test" };
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  f.model(async () => {
    entered.resolve();
    await release.promise;
  });
  const draining = assert.rejects(f.bridge.drainNext(), /cancelled/);
  await entered.promise;
  const clearing = f.goal.clear(f.scope());
  release.resolve();
  await draining;
  await clearing;
  assert.equal(f.prompts, 0);
  assert.equal(f.queue.snapshot().items.length, 0);
  assert.equal(f.records.get("queue_reserved")!.status, "cancelled");
  assert.equal(f.queue.consumerReleased, undefined);
});

test("verifier ignoring abort cannot resurrect a cleared Goal", async (t) => {
  const f = fixture();
  t.after(() => f.goal.dispose());
  await f.goal.restore();
  await f.active();
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<string>();
  let signal: AbortSignal | undefined;
  f.verify(async (value) => {
    signal = value;
    entered.resolve();
    return release.promise;
  });
  f.pi.isStreaming = false;
  f.background(false);
  f.goal.onEvent({ type: "agent_settled" });
  await entered.promise;
  await f.goal.clear(f.scope());
  assert.equal(signal!.aborted, true);
  release.resolve('{"passed":true,"reason":"done"}');
  await new Promise<void>((resolve) => setImmediate(resolve));
  await f.goal.read();
  assert.equal(f.target, null);
  assert.equal(f.published.at(-1), null);
  assert.equal(f.continuations, 0);
  assert.ok(f.facts.some((fact) => fact.status === "cancelled"));
  assert.ok(!f.published.some((value) => value?.status === "verified"));
});
