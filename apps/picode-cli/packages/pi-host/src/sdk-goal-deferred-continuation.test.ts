import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createSdkSessionFactory } from "./session-factory.js";
import type { PiHostEvent, PiSessionPort } from "./types.js";

function observe(pending: Promise<void>) {
  const state = { settled: false, rejected: false, error: undefined as unknown };
  const completion = pending.then(
    () => {
      state.settled = true;
    },
    (error: unknown) => {
      state.settled = true;
      state.rejected = true;
      state.error = error;
    },
  );
  return { state, completion };
}

async function deferredGoalFixture(t: TestContext) {
  const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "picode-goal-deferred-"));
  const key = `goal-deferred:${dir}`;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const initialModelRelease = Promise.withResolvers<void>();
  const continuationModelEntered = Promise.withResolvers<void>();
  const continuationModelRelease = Promise.withResolvers<void>();
  const hiddenText = "hidden deferred Goal continuation";
  let current = true;
  let requests = 0;
  let initialTurn: Promise<void> | undefined;
  let liveSession: PiSessionPort | undefined;
  let admission: ReturnType<typeof observe> | undefined;
  let continuationTurn: ReturnType<typeof observe> | undefined;
  const events: PiHostEvent[] = [];
  const contexts: string[] = [];

  t.after(async () => {
    release.resolve();
    initialModelRelease.resolve();
    continuationModelRelease.resolve();
    try {
      // 原始回合可收口；回归发生时新的 waitTurn 永不结算，清理不能再读取它。
      await initialTurn;
      await liveSession?.dispose();
    } finally {
      Reflect.deleteProperty(globalThis, key);
      await rm(dir, { recursive: true, force: true });
    }
  });

  Reflect.set(globalThis, key, {
    entered,
    release,
    submit() {
      assert.ok(liveSession);
      // 立即接住两个原始 promise 的拒绝，避免取消产生 unhandled rejection。
      admission = observe(liveSession.goalContinue!(hiddenText, () => current));
      continuationTurn = observe(liveSession.waitTurn!());
    },
  });
  await mkdir(join(dir, ".pi", "extensions"), { recursive: true });
  await writeFile(
    join(dir, ".pi", "extensions", "deferred-goal.js"),
    `export default function(pi) {
      let first = true;
      pi.on("agent_settled", async () => {
        if (!first) return;
        first = false;
        const state = globalThis[${JSON.stringify(key)}];
        state.submit();
        state.entered.resolve();
        await state.release.promise;
      });
    }`,
  );
  const session = await createSdkSessionFactory({
    agentDir: join(dir, "agent"),
    stream: async function* (input) {
      const request = ++requests;
      contexts.push(JSON.stringify(input.messages));
      if (request === 1) await initialModelRelease.promise;
      else if (request === 2) {
        continuationModelEntered.resolve();
        await continuationModelRelease.promise;
      }
      yield { type: "text", text: `response ${request}` };
      yield { type: "done" };
    },
  })({
    sessionId: "goal-deferred-continuation",
    cwd: dir,
    sessionFile: join(dir, "session.jsonl"),
    loadExtensions: true,
  });
  liveSession = session;
  session.subscribe((event) => events.push(event));

  return {
    session,
    hiddenText,
    events,
    contexts,
    release,
    continuationModelEntered,
    continuationModelRelease,
    requests: () => requests,
    invalidate: () => {
      current = false;
    },
    async start() {
      await session.prompt("initial ordinary input");
      // 首次模型受 gate 保护，确保在 settled 插件覆盖 lastTurn 之前捕获原始回合。
      initialTurn = session.waitTurn!().catch(() => undefined);
      initialModelRelease.resolve();
      await entered.promise;
    },
    get admission() {
      assert.ok(admission, "settled extension must submit the Goal continuation");
      return admission;
    },
    get continuationTurn() {
      assert.ok(continuationTurn, "settled extension must capture continuation completion");
      return continuationTurn;
    },
    initialTurn: () => initialTurn,
    entries: async () =>
      (await readFile(session.sessionFile!, "utf8"))
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

test(
  "real SDK deferred Goal continuation waits for actual agent_start and actual completion",
  { timeout: 20_000 },
  async (t) => {
    const f = await deferredGoalFixture(t);
    await f.start();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(f.requests(), 1);
    assert.equal(f.events.filter((event) => event.type === "agent_start").length, 1);
    assert.equal(f.admission.state.settled, false, "deferred sendCustomMessage is not admission");
    assert.equal(f.continuationTurn.state.settled, false);

    f.release.resolve();
    await f.continuationModelEntered.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(f.events.filter((event) => event.type === "agent_start").length, 2);
    assert.equal(f.admission.state.settled, true, "actual agent_start must acknowledge admission");
    assert.equal(f.admission.state.rejected, false);
    assert.equal(
      f.continuationTurn.state.settled,
      false,
      "waitTurn must still wait while the continuation model is gated",
    );
    assert.match(f.contexts[1]!, /hidden deferred Goal continuation/);

    f.continuationModelRelease.resolve();
    await f.continuationTurn.completion;
    await f.initialTurn();
    assert.equal(f.continuationTurn.state.rejected, false);
    assert.equal(f.events.filter((event) => event.type === "agent_settled").length, 2);
    assert.equal(f.requests(), 2);
    assert.equal(f.session.isIdle, true);
    const entries = await f.entries();
    assert.equal(
      entries.filter((entry) => entry.type === "message" && entry.message.role === "user").length,
      1,
      "hidden continuation must not fabricate another user message",
    );
    const continuations = entries.filter(
      (entry) => entry.type === "custom_message" && entry.customType === "goal-continuation",
    );
    assert.equal(continuations.length, 1);
    assert.equal(continuations[0].content, f.hiddenText);
    assert.equal(continuations[0].display, false);
  },
);

test(
  "real SDK cancelling a settled-deferred Goal rejects original promises and permits fresh input",
  { timeout: 20_000 },
  async (t) => {
    const f = await deferredGoalFixture(t);
    await f.start();
    assert.equal(f.admission.state.settled, false);
    assert.equal(f.continuationTurn.state.settled, false);
    f.invalidate();
    await f.session.abort();
    f.release.resolve();
    await f.initialTurn();
    await new Promise<void>((resolve) => setImmediate(resolve));

    // SDK 的执行 guard 会拦住模型，却曾漏掉已提前返回的续跑 promise；直接观察，不能等超时。
    assert.equal(
      f.admission.state.settled,
      true,
      "invalidated deferred Goal continuation must settle its original admission promise",
    );
    assert.equal(f.admission.state.rejected, true);
    assert.match(String(f.admission.state.error), /cancel|abort/i);
    assert.equal(
      f.continuationTurn.state.settled,
      true,
      "cancelled continuation must settle the waitTurn captured before abort",
    );
    assert.equal(f.continuationTurn.state.rejected, true);
    assert.equal(f.requests(), 1, "cancelled continuation must not request a model");
    assert.equal(f.events.filter((event) => event.type === "agent_start").length, 1);
    assert.equal(f.session.isIdle, true);
    const cancelledEntries = await f.entries();
    assert.equal(
      cancelledEntries.filter((entry) => entry.type === "custom_message").length,
      0,
      "cancelled continuation must not be persisted",
    );
    assert.equal(
      cancelledEntries.filter((entry) => entry.type === "message" && entry.message.role === "user")
        .length,
      1,
    );

    f.continuationModelRelease.resolve();
    await f.session.prompt("fresh ordinary input after cancellation");
    await f.session.waitTurn!();
    assert.equal(f.requests(), 2);
    assert.equal(f.session.isIdle, true);
    assert.ok(f.contexts.every((context) => !context.includes(f.hiddenText)));
    const entries = await f.entries();
    assert.equal(
      entries.filter((entry) => entry.type === "message" && entry.message.role === "user").length,
      2,
    );
    assert.equal(entries.filter((entry) => entry.type === "custom_message").length, 0);
    assert.doesNotMatch(JSON.stringify(entries), /hidden deferred Goal continuation/);
  },
);
