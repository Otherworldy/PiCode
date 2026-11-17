import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSdkSessionFactory } from "./session-factory.js";
import { piCoding } from "./pi-sdk.js";

async function fixture(delayedInput: false | "input" | "before_agent_start" = false) {
  const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "pi-goal-close-sdk-"));
  const inputEntered = Promise.withResolvers<void>();
  const inputRelease = Promise.withResolvers<void>();
  const streamEntered = Promise.withResolvers<void>();
  const streamRelease = Promise.withResolvers<void>();
  const key = `goal-close-${dir}`;
  Reflect.set(globalThis, key, { inputEntered, inputRelease });
  if (delayedInput) {
    await mkdir(join(dir, ".pi", "extensions"), { recursive: true });
    await writeFile(
      join(dir, ".pi", "extensions", "delay.js"),
      `export default function(pi) {
        pi.on(${JSON.stringify(delayedInput)}, async () => {
          const state = globalThis[${JSON.stringify(key)}];
          state.inputEntered.resolve();
          await state.inputRelease.promise;
          return { action: "transform", text: "prepared Goal input" };
        });
      }`,
    );
  }
  let requests = 0;
  const contexts: unknown[][] = [];
  const factory = createSdkSessionFactory({
    agentDir: join(dir, "agent"),
    stream: async function* (input) {
      requests++;
      contexts.push(input.messages);
      streamEntered.resolve();
      await streamRelease.promise;
      yield { type: "text", text: "ordinary completed" };
      yield { type: "done" };
    },
  });
  const session = await factory({
    sessionId: "goal-close-sdk",
    cwd: dir,
    sessionFile: join(dir, "session.jsonl"),
    loadExtensions: delayedInput,
  });
  return {
    session,
    dir,
    inputEntered,
    inputRelease,
    streamEntered,
    streamRelease,
    requests: () => requests,
    contexts,
    reopen: () =>
      factory({
        sessionId: "goal-close-sdk",
        cwd: dir,
        sessionFile: session.sessionFile!,
        loadExtensions: false,
      }),
    entries: async () => {
      const text = await readFile(session.sessionFile!, "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return "";
          throw error;
        },
      );
      return text
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    dispose: async () => {
      inputRelease.resolve();
      streamRelease.resolve();
      await session.waitTurn?.();
      await session.dispose();
      Reflect.deleteProperty(globalThis, key);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

// SDK input handler 尚未启动 agent；关闭时的 abort 不能被之后的 _startRun 重置而失效。
test(
  "real SDK Goal close: abort during input preparation prevents execution and user persistence",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture("input");
    t.after(f.dispose);
    const pending = f.session.prompt("Goal input").then(
      () => undefined,
      () => undefined,
    );
    await f.inputEntered.promise;
    await f.session.abort();
    f.streamRelease.resolve();
    f.inputRelease.resolve();
    await pending;
    await f.session.waitTurn!();
    assert.deepEqual(
      {
        requests: f.requests(),
        users: (await f.entries()).filter(
          (entry) => entry.type === "message" && entry.message.role === "user",
        ).length,
      },
      { requests: 0, users: 0 },
      "closed preparation must neither request a model nor persist user input",
    );
  },
);

// 普通流式执行不能成为隐藏关闭上下文的持久化屏障。
test(
  "real SDK Goal close: context is durable before ordinary stream settles",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture();
    t.after(f.dispose);
    await f.session.prompt("ordinary input");
    await f.streamEntered.promise;
    await f.session.goalContext!("No active Goal");
    assert.equal(f.session.isStreaming, true);
    assert.ok(
      (await f.entries()).some(
        (entry) =>
          entry.type === "custom" &&
          entry.customType === "goal-state" &&
          entry.data.content === "No active Goal",
      ),
    );
    f.streamRelease.resolve();
    await f.session.waitTurn!();
    assert.equal(f.requests(), 1);
    assert.ok(
      (await f.entries()).some(
        (entry) => entry.type === "message" && entry.message.role === "assistant",
      ),
    );
  },
);

// 用真实文件写入失败验证关闭必须报错，并允许显式重试，不使用 SDK 私有字段注入。
test(
  "real SDK Goal close: durable context write failure propagates and retry succeeds during stream",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture();
    t.after(f.dispose);
    await f.session.prompt("ordinary input");
    await f.streamEntered.promise;
    const file = f.session.sessionFile!;
    const backup = join(f.dir, "session-backup.jsonl");
    await rename(file, backup);
    await mkdir(file);
    try {
      await assert.rejects(f.session.goalContext!("No active Goal"));
    } finally {
      await rm(file, { recursive: true });
      await rename(backup, file);
    }
    assert.equal(f.session.isStreaming, true);
    await f.session.goalContext!("No active Goal");
    assert.ok(
      (await f.entries()).some(
        (entry) =>
          entry.type === "custom" &&
          entry.customType === "goal-state" &&
          entry.data.content === "No active Goal",
      ),
    );
    f.streamRelease.resolve();
    await f.session.waitTurn!();
    assert.equal(f.requests(), 1);
  },
);

for (const boundary of ["input", "before_agent_start"] as const) {
  test(
    `real SDK Goal admission rechecks validity after ${boundary} and releases run state`,
    { timeout: 20_000 },
    async (t) => {
      const f = await fixture(boundary);
      t.after(f.dispose);
      let current = true;
      const pending = f.session.prompt("stale Goal input", { isCurrent: () => current });
      const rejected = assert.rejects(pending, /preparation cancelled/);
      await f.inputEntered.promise;
      current = false;
      f.inputRelease.resolve();
      await rejected;
      await f.session.waitTurn!();
      assert.equal(f.requests(), 0);
      assert.equal(f.session.isIdle, true);
      assert.equal(
        (await f.entries()).filter((e) => e.type === "message" && e.message.role === "user").length,
        0,
      );
      f.streamRelease.resolve();
      await f.session.prompt("fresh ordinary input");
      await f.session.waitTurn!();
      assert.equal(f.requests(), 1);
    },
  );
}

test(
  "real SDK empty session Goal context survives reopen without a fabricated user",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture();
    t.after(f.dispose);
    await f.session.goalContext!("Old active Goal");
    await f.session.goalContext!("No active Goal");
    const entries = await f.entries();
    assert.equal(entries.filter((e) => e.type === "message").length, 0);
    assert.equal(
      entries.filter((e) => e.type === "custom" && e.customType === "goal-state").length,
      2,
    );
    const reopened = await f.reopen();
    try {
      f.streamRelease.resolve();
      await reopened.prompt("ordinary input after restart");
      await reopened.waitTurn!();
      const context = JSON.stringify(f.contexts.at(-1));
      assert.match(context, /No active Goal/);
      assert.doesNotMatch(context, /Old active Goal/);
    } finally {
      await reopened.dispose();
    }
  },
);

test(
  "real SDK hidden continuation rechecks validity before starting after preparation",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture("before_agent_start");
    t.after(f.dispose);
    let current = true;
    const pending = f.session.goalContinue!("stale hidden continuation", () => current);
    const rejected = assert.rejects(pending, /preparation cancelled/);
    await f.inputEntered.promise;
    current = false;
    f.inputRelease.resolve();
    await rejected;
    await f.session.waitTurn!().catch(() => undefined);
    assert.equal(f.requests(), 0);
    assert.equal(f.session.isIdle, true);
    assert.equal(
      (await f.entries()).some(
        (e) => e.type === "custom_message" && e.customType === "goal-continuation",
      ),
      false,
    );
    f.streamRelease.resolve();
    await f.session.prompt("fresh ordinary after invalidated continuation");
    await f.session.waitTurn!();
    assert.equal(f.requests(), 1);
  },
);

test(
  "legacy hidden Goal messages are superseded by durable Goal control on reopen",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture();
    t.after(f.dispose);
    await f.session.goalContext!("bootstrap Goal context");
    await f.session.dispose();
    const manager = piCoding().SessionManager.open(f.session.sessionFile!);
    manager.appendCustomMessageEntry("goal-state", "Legacy active Goal", false);
    const reopened = await f.reopen();
    try {
      await reopened.goalContext!("No active Goal");
      f.streamRelease.resolve();
      await reopened.prompt("ordinary from legacy session");
      await reopened.waitTurn!();
      const context = JSON.stringify(f.contexts.at(-1));
      assert.match(context, /No active Goal/);
      assert.doesNotMatch(context, /Legacy active Goal|bootstrap Goal context/);
      assert.equal(
        (await f.entries()).filter((e) => e.type === "message" && e.message.role === "user").length,
        1,
      );
    } finally {
      await reopened.dispose();
    }
  },
);
