import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { FakePiSession } from "./fake-session.js";
import { HostSessionRegistry } from "./session-registry.js";

const model = { providerId: "p", modelId: "one" };

class FastSession extends FakePiSession {
  currentModel = model;
  fast = false;
  rejected = new Set<string>();
  listener?: () => void;
  setFastMode(enabled: boolean) {
    this.fast = enabled;
  }
  isFastModeRejected(provider: string, id: string) {
    return this.rejected.has(`${provider}/${id}`);
  }
  onFastModeRejected(listener: () => void) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
}

async function fixture(t: TestContext, profile: "continuous" | "replayable" = "continuous") {
  const workspacePath = await mkdtemp(join(tmpdir(), "pi-fast-selection-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  return async (sessionId?: string) => {
    let pi!: FastSession;
    const registry = new HostSessionRegistry({
      storageRoot: workspacePath,
      nativeSessionsRoot: join(workspacePath, "sessions"),
      profile,
      createSession: async (input) => {
        pi = new FastSession(input.sessionId, input.sessionFile);
        return pi;
      },
    });
    const hosted = await registry.create({ workspacePath, sessionId });
    t.after(() => hosted.dispose());
    return { hosted, pi, registry, config: () => hosted.projector.getSnapshot().config };
  };
}

test("Fast follows the session through thought changes and cold restore, never a new session or child", async (t) => {
  const open = await fixture(t);
  const { hosted, pi, registry, config } = await open();
  const id = hosted.sessionId;
  await writeFile(
    hosted.sessionFile,
    [
      { type: "session", id, cwd: hosted.workspacePath },
      { type: "message", id: "u1", parentId: null, message: { role: "user", content: "hello" } },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  await hosted.setFastMode(true);
  hosted.setThinkingLevel("high");
  assert.equal(pi.fast, true);
  assert.deepEqual(config().modelSelection?.options, { reasoningLevel: "high", fastMode: true });
  const child = await registry.spawn(id);
  t.after(() => child.dispose());
  assert.ok(!child.getCurrentModelSelection()?.options?.fastMode);
  assert.ok(!(await open()).pi.fast);
  await hosted.dispose();
  const restored = await open(id);
  assert.equal(restored.pi.fast, true);
  assert.equal(restored.config().modelSelection?.options?.fastMode, true);
  await restored.hosted.setFastMode(false);
  assert.equal(restored.pi.fast, false);
  await restored.hosted.dispose();
  assert.equal((await open(id)).pi.fast, false);
});

test("Fast is captured at admission, including explicit off, and applied only at delivery", async (t) => {
  const open = await fixture(t);
  const { hosted, pi, config } = await open();
  const send = (commandId: string, fastMode?: boolean) =>
    hosted.bridge.admitSend({
      commandId,
      clientId: "test",
      text: commandId,
      delivery: "startNow",
      streaming: pi.isStreaming,
      modelSelection: { ...model, fastMode },
    });
  await send("first", true);
  assert.equal(pi.fast, true);
  pi.isStreaming = true;
  await send("preserve");
  await send("disable", false);
  assert.equal(pi.fast, true);
  assert.deepEqual(
    hosted.queue.snapshot().items.map((item) => item.modelSelection?.options?.fastMode),
    [true, false],
  );
  await hosted.setFastMode(false);
  pi.isStreaming = false;
  assert.equal(await hosted.bridge.drainNext(), true);
  assert.equal(pi.fast, true);
  assert.equal(await hosted.bridge.drainNext(), true);
  assert.equal(pi.fast, false);
  assert.equal(config().modelSelection?.options?.fastMode, false);
  assert.deepEqual(pi.modelSwitchCalls, []);
});

test("a submission switching both model and Fast publishes one consistent config", async (t) => {
  const open = await fixture(t);
  const { hosted } = await open();
  const updates: unknown[] = [];
  hosted.onDeltas((deltas) => {
    for (const delta of deltas) {
      if (delta.op !== "state.updated" || !delta.patch.config) continue;
      const { model, modelSelection } = delta.patch.config;
      updates.push([model, modelSelection?.modelId, modelSelection?.options?.fastMode]);
    }
  });
  updates.length = 0;
  await hosted.bridge.admitSend({
    commandId: "switch",
    clientId: "test",
    text: "switch",
    delivery: "startNow",
    streaming: false,
    modelSelection: { providerId: "p", modelId: "two", fastMode: true },
  });
  assert.deepEqual(updates, [["two", "two", true]]);
});

for (const profile of ["continuous", "replayable"] as const) {
  test(`${profile} publishes rejection for the current pair only and detaches on dispose`, async (t) => {
    const open = await fixture(t, profile);
    const { hosted, pi, config } = await open();
    await hosted.setFastMode(true);
    const updates: boolean[] = [];
    hosted.onDeltas((deltas) => {
      for (const delta of deltas) {
        if (delta.op === "state.updated" && delta.patch.config)
          updates.push(Boolean(delta.patch.config.fastModeRejected));
      }
    });
    updates.length = 0;
    pi.rejected.add("other/one");
    pi.listener?.();
    assert.deepEqual(updates, []);
    pi.rejected.add("p/one");
    pi.listener?.();
    pi.listener?.();
    assert.deepEqual(updates, [true]);
    assert.equal(config().fastModeRejected, true);
    await hosted.setModel("p", "two");
    assert.ok(!config().fastModeRejected);
    await hosted.setModel("p", "one");
    assert.equal(config().fastModeRejected, true);
    assert.equal(config().modelSelection?.options?.fastMode, true);
    await hosted.dispose();
    assert.equal(pi.listener, undefined);
  });
}

test("an unavailable model cannot leave a paid request enabled after explicit off", async (t) => {
  const open = await fixture(t);
  const { hosted, pi } = await open();
  await hosted.setFastMode(true);
  pi.setModel = async () => false;
  await hosted.bridge.admitSend({
    commandId: "unavailable", clientId: "test", text: "send", delivery: "startNow",
    streaming: false, modelSelection: { ...model, modelId: "missing", fastMode: false },
  });
  assert.equal(pi.fast, false);
});
