import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import type { GoalState } from "@picode/shared/picode-protocol-v4";
import { hostedGoalFixture } from "./hosted-goal.fixture.js";

type Fixture = Awaited<ReturnType<typeof hostedGoalFixture>>;
const pass = '{"passed":true,"reason":"current evidence","nextAction":""}';
const stale = '{"passed":true,"reason":"obsolete evidence","nextAction":""}';
const goalInput = (id: string) => ({
  sourceCommandId: id,
  clientId: "desktop",
  text: id,
  initialInputText: `${id}\n\n<composer-context>original selection</composer-context>`,
});
function command(f: Fixture, commandId: string) {
  return { commandId, clientId: "desktop", sessionId: f.hosted.sessionId, issuedAt: Date.now() };
}
function goalWhen(f: Fixture, predicate: (goal: GoalState | null) => boolean) {
  if (predicate(f.hosted.projector.getSnapshot().goal)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error("Goal projection did not reach expected state"));
    }, 5000);
    const off = f.hosted.onDeltas(() => {
      if (!predicate(f.hosted.projector.getSnapshot().goal)) return;
      clearTimeout(timer);
      off();
      resolve();
    });
  });
}
async function flushLateVerifier() {
  // verifier 故意忽略 abort；跨过其 promise 链与事件循环后再检查持久化事实。
  await setImmediate();
  await setImmediate();
}
async function users(f: Fixture) {
  return (await readFile(f.hosted.sessionFile, "utf8"))
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.type === "message" && entry.message?.role === "user");
}

for (const action of ["stop", "replace", "dispose"] as const) {
  test(`real SDK ${action} invalidates an abort-ignoring late Goal verifier`, { timeout: 15000 }, async () => {
    const f = await hostedGoalFixture();
    const entered = Promise.withResolvers<void>();
    const late = Promise.withResolvers<string>();
    f.pi.goalVerify = () => {
      entered.resolve();
      return late.promise;
    };
    try {
      await f.hosted.goal.submit(goalInput("old-goal"));
      f.release.resolve();
      await entered.promise;
      const original = (await f.hosted.goal.read())!;
      if (action === "dispose") {
        await f.hosted.dispose();
      } else if (action === "replace") {
        // 不先 Stop：直接更换 durable target，独立验证旧 verifier 的 latest-target 边界。
        const target = await f.store.setTarget({
          sessionID: original.sessionID,
          objective: "replacement-goal",
          status: "active",
        });
        assert.notEqual(target.targetID, original.targetID);
      } else {
        const stopped = await f.gateway.handleCommand({
          ...command(f, "invalidate-old-goal"), type: "stop", payload: {},
        });
        assert.equal(stopped.status, "accepted", JSON.stringify(stopped));
        assert.equal((await f.hosted.goal.read())?.status, "paused");
      }
      const before = await f.hosted.goal.read();
      const entriesBefore = await f.store.sessionEntries({ sessionID: original.sessionID });
      late.resolve(stale);
      await flushLateVerifier();
      assert.deepEqual(await f.hosted.goal.read(), before);
      assert.deepEqual(await f.store.sessionEntries({ sessionID: original.sessionID }), entriesBefore);
      assert.equal(f.hosted.projector.getSnapshot().goal?.verifications.some((v) => v.reason === "obsolete evidence"), false);
      assert.equal(f.prompts.length, 1);
    } finally {
      late.resolve(stale);
      await flushLateVerifier();
      await f.close();
    }
  });
}

for (const boundary of ["ensureSession", "saveSessionInput"] as const) {
  for (const action of ["pause", "stop"] as const) {
    test(`idle Goal ${boundary} admission is invalidated by ${action} before release`, { timeout: 15000 }, async () => {
      const f = await hostedGoalFixture();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const persist = f.record.persistSession!.bind(f.record);
      const save = f.store.saveSessionInput!.bind(f.store);
      let blocked = true;
      if (boundary === "ensureSession") {
        f.record.persistSession = async (...args) => {
          if (blocked) { entered.resolve(); await release.promise; }
          return persist(...args);
        };
      } else {
        f.store.saveSessionInput = async (item) => {
          if (blocked && item.kind === "sendGoalCommand") { entered.resolve(); await release.promise; }
          return save(item);
        };
      }
      const runs: unknown[] = [];
      const startRun = f.store.startTargetRun.bind(f.store);
      f.store.startTargetRun = async (input) => { runs.push(input); return startRun(input); };
      let admissionSettled = false;
      const admission = f.hosted.goal.submit(goalInput("cancelled-admission")).finally(() => {
        admissionSettled = true;
      });
      // 立即接住 rejection，测试不会因解除 deferred 的时机产生 unhandled rejection。
      const rejected = assert.rejects(admission, /Goal admission cancelled/u);
      try {
        await entered.promise;
        if (action === "pause") await f.hosted.goal.pause();
        else {
          const ack = await f.gateway.handleCommand({ ...command(f, "stop-admission"), type: "stop", payload: {} });
          assert.equal(ack.status, "accepted", JSON.stringify(ack));
        }
        assert.equal(admissionSettled, false);
        assert.equal(f.prompts.length, 0);
        assert.equal(runs.length, 0);
        blocked = false;
        release.resolve();
        await rejected;
        assert.equal(await f.hosted.goal.read(), null);
        assert.equal(f.prompts.length, 0);
        assert.equal(runs.length, 0);
        f.pi.goalVerify = async () => pass;
        await f.hosted.goal.submit(goalInput("fresh-admission"));
        await f.entered.promise;
        assert.equal(runs.length, 1);
        assert.equal((await f.hosted.goal.read())?.objective, "fresh-admission");
        assert.equal(f.prompts.length, 1);
        assert.match(f.prompts[0]!, /^fresh-admission/u);
        assert.deepEqual((await users(f)).map((entry) => entry.message.picodeInput.sourceCommandId), ["fresh-admission"]);
        const complete = goalWhen(f, (g) => g?.status === "verified");
        f.release.resolve();
        await complete;
      } finally {
        blocked = false;
        release.resolve();
        await rejected;
        await f.close();
      }
    });
  }
}

test("pending model preparation reserves typed Goal consumer and preserves FIFO", { timeout: 15000 }, async () => {
  const f = await hostedGoalFixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.pi.setModel = async () => { entered.resolve(); await release.promise; return true; };
  f.pi.goalVerify = async () => pass;
  const pending = f.hosted.goal.submit({ ...goalInput("model-first"), modelSelection: { providerId: "deferred-provider", modelId: "deferred-model" } });
  try {
    await entered.promise;
    assert.equal(f.prompts.length, 0);
    assert.equal(f.hosted.queue.canAutoDrain, false);
    await f.hosted.goal.submit(goalInput("typed-second"));
    const ordinary = await f.gateway.handleCommand({ ...command(f, "ordinary-third"), type: "sendText", payload: { text: "ordinary third" } });
    assert.equal(ordinary.status, "accepted", JSON.stringify(ordinary));
    const queued = f.hosted.queue.snapshot().items;
    assert.deepEqual(queued.map((item) => item.kind), ["sendGoalCommand", "sendText"]);
    assert.deepEqual(queued.map((item) => item.sourceCommandId), ["typed-second", "ordinary-third"]);
    const typed = structuredClone(queued[0]);
    await f.hosted.bridge.drainNext();
    assert.equal(f.prompts.length, 0);
    assert.deepEqual(f.hosted.queue.snapshot().items[0], typed);
    release.resolve();
    await pending;
    const completed = goalWhen(f, (g) => g?.status === "verified");
    f.release.resolve();
    await completed;
    assert.match(f.prompts[0]!, /^model-first/u);
    assert.match(f.prompts[1]!, /^typed-second/u);
    assert.equal(f.prompts[2], "ordinary third");
    assert.deepEqual((await users(f)).map((entry) => entry.message.picodeInput.sourceCommandId), ["model-first", "typed-second", "ordinary-third"]);
    assert.equal((await f.store.getSessionInputById!(typed!.queueItemId))?.status, "promoted");
    assert.equal(f.hosted.queue.snapshot().items.length, 0);
  } finally {
    release.resolve();
    await pending.catch(() => undefined);
    await f.close();
  }
});

test("failed deferred attachment preparation retains queued Goal identity for retry", { timeout: 15000 }, async () => {
  const f = await hostedGoalFixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const image = { ref: join(f.root, "pending.png"), fileName: "pending.png", mime: "image/png", bytes: 8 };
  f.pi.setModel = async () => { entered.resolve(); await release.promise; return true; };
  f.pi.goalVerify = async () => pass;
  try {
    assert.equal((await f.gateway.handleCommand({ ...command(f, "attachment-first"), type: "sendText", payload: { text: "first ordinary" } })).status, "accepted");
    await f.entered.promise;
    await f.hosted.goal.submit({ ...goalInput("attachment-original"), attachments: [image], modelSelection: { providerId: "deferred-provider", modelId: "deferred-model" } });
    f.hosted.queue.autoDrain = false;
    f.release.resolve();
    await f.hosted.waitTurn();
    const original = structuredClone(f.hosted.queue.snapshot().items[0]!);
    const ledger = await f.store.getSessionInputById!(original.queueItemId);
    const promotion = f.gateway.handleCommand({ ...command(f, "attachment-promote"), ...(await f.cas()), type: "sendQueuedNow", payload: { queueItemId: original.queueItemId } });
    await entered.promise;
    assert.equal(f.prompts.length, 1);
    release.resolve();
    assert.notEqual((await promotion).status, "accepted");
    assert.deepEqual(f.hosted.queue.snapshot().items[0], original);
    assert.deepEqual(await f.store.getSessionInputById!(original.queueItemId), ledger);
    assert.equal(f.prompts.length, 1);
    assert.equal(await f.hosted.goal.read(), null);
    await writeFile(image.ref, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    f.hosted.queue.autoDrain = true;
    const completed = goalWhen(f, (g) => g?.status === "verified");
    const retry = await f.gateway.handleCommand({ ...command(f, "attachment-retry"), ...(await f.cas()), type: "sendQueuedNow", payload: { queueItemId: original.queueItemId } });
    assert.equal(retry.status, "accepted", JSON.stringify(retry));
    await completed;
    assert.equal(f.hosted.queue.snapshot().items.length, 0);
    const promoted = await f.store.getSessionInputById!(original.queueItemId);
    assert.equal(promoted?.status, "promoted");
    assert.deepEqual(promoted?.payload.conversationInputIntent, ledger?.payload.conversationInputIntent);
    assert.equal((await users(f))[1]?.message.picodeInput.sourceCommandId, original.sourceCommandId);
    assert.equal((await users(f))[1]?.message.picodeInput.clientId, original.clientId);
  } finally {
    release.resolve();
    await f.close();
  }
});
