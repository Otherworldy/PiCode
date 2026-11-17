import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";
import { createDelegateProvider, type ZCodeModelStreamPort } from "./model-delegate.js";
import { formatSubagentNotification } from "./subagent-background.js";
import { createSubagentResultDelivery } from "./subagent-result-delivery.js";
import { readPiJsonl } from "./jsonl-history.js";
import { PiToV4Projector } from "./projector.js";
import { asPiEvent } from "./types.js";

const notification = (id: string) =>
  formatSubagentNotification({
    agent: "scout",
    childSessionId: id,
    status: "success",
    text: `findings ${id}`,
  });

async function fixture(
  t: TestContext,
  stream: ZCodeModelStreamPort["stream"],
  onSettled?: () => Promise<void>,
) {
  const root = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "picode-subagent-delivery-"));
  const delegate = createDelegateProvider({ stream });
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  runtime.registerNativeProvider(delegate.provider);
  const settings = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
    cacheWarming: "off",
  });
  const loader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: join(dir, "agent"),
    settingsManager: settings,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: onSettled
      ? [
          (pi) => {
            pi.on("agent_settled", onSettled);
          },
        ]
      : [],
  });
  await loader.reload();
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const started = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const { session } = await createAgentSession({
    cwd: dir,
    agentDir: join(dir, "agent"),
    modelRuntime: runtime,
    model: delegate.model,
    sessionManager: SessionManager.create(dir, dir),
    settingsManager: settings,
    resourceLoader: loader,
    tools: ["barrier_0", "barrier_1"],
    customTools: gates.map((gate, index) => ({
      name: `barrier_${index}`,
      label: `barrier_${index}`,
      description: "Wait for the test gate",
      parameters: { type: "object", properties: {} },
      execute: async () => {
        started[index]!.resolve();
        await gate.promise;
        return { content: [{ type: "text" as const, text: `tool ${index} done` }], details: {} };
      },
    })) as never,
  });
  const delivery = createSubagentResultDelivery(session);
  const events: AgentSessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  t.after(async () => {
    gates.forEach((gate) => gate.resolve());
    delivery.dispose();
    await session.abort();
    session.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  return { session, delivery, events, gates, started };
}

for (const profile of ["continuous", "replayable"] as const) {
  test(
    `${profile}: background results join the next request after the whole tool batch`,
    { timeout: 20_000 },
    async (t) => {
      const contexts: unknown[][] = [];
      const f = await fixture(t, async function* ({ messages }) {
        contexts.push(messages);
        if (contexts.length === 1) {
          for (let i = 0; i < 2; i++)
            yield { type: "tool_call", id: `tool-${i}`, name: `barrier_${i}`, arguments: {} };
        } else {
          yield { type: "text", text: "original task complete using child findings" };
        }
        yield { type: "done" };
      });
      const turn = f.session.prompt("finish the original task");
      await Promise.all(f.started.map((gate) => gate.promise));
      await Promise.all([
        f.delivery.notify(notification("one")),
        f.delivery.notify(notification("two")),
      ]);
      assert.equal(contexts.length, 1, "notifications must not start overlapping requests");
      f.gates[0]!.resolve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(contexts.length, 1, "the second tool must finish before delivery");
      f.gates[1]!.resolve();
      await turn;
      assert.equal(contexts.length, 3, "one-at-a-time steering consumes each result once");
      assert.match(JSON.stringify(contexts[1]), /findings one/);
      assert.match(JSON.stringify(contexts[2]), /findings two/);
      const results = f.events.filter((event) => event.type === "tool_execution_end");
      assert.equal(results.length, 2);
      assert.ok(results.every((event) => event.type === "tool_execution_end" && !event.isError));
      assert.equal(f.events.filter((event) => event.type === "agent_start").length, 1);
      const live = new PiToV4Projector("delivery", "live", { profile });
      for (const event of f.events) {
        const mapped = asPiEvent(event);
        if (mapped) live.apply(mapped);
      }
      const replay = new PiToV4Projector("delivery", "replay", { profile });
      const disk = await readFile(f.session.sessionFile!, "utf8");
      replay.replay(readPiJsonl(disk).events);
      for (const projector of [live, replay]) {
        const rows = projector.getSnapshot().rows.window;
        assert.equal(rows.filter((row) => row.kind === "turnHeader").length, 1);
        assert.deepEqual(
          rows.flatMap((row) =>
            row.kind === "assistantText" && row.subagentSettlement
              ? [row.subagentSettlement.childSessionId]
              : [],
          ),
          ["one", "two"],
        );
      }
    },
  );
}

test(
  "idle results wake once; stopped results persist without waking and are visible on next input",
  { timeout: 20_000 },
  async (t) => {
    const contexts: unknown[][] = [];
    const f = await fixture(t, async function* ({ messages }) {
      contexts.push(messages);
      yield { type: "text", text: "done" };
      yield { type: "done" };
    });
    await Promise.all([
      f.delivery.notify(notification("idle-one")),
      f.delivery.notify(notification("idle-two")),
    ]);
    assert.equal(f.events.filter((event) => event.type === "agent_start").length, 1);
    f.delivery.hold();
    const before = contexts.length;
    await f.delivery.notify(notification("stopped"));
    assert.equal(contexts.length, before);
    assert.match(await readFile(f.session.sessionFile!, "utf8"), /findings stopped/);
    f.delivery.resume();
    await f.session.prompt("continue with the available results");
    assert.match(JSON.stringify(contexts.at(-1)), /findings stopped/);
    assert.equal(f.events.filter((event) => event.type === "agent_start").length, 2);
  },
);

test(
  "SDK abort holds late results until explicit resume; disposal ignores late results",
  { timeout: 20_000 },
  async (t) => {
    const entered = Promise.withResolvers<void>();
    let requests = 0;
    const f = await fixture(t, async function* ({ signal }) {
      requests++;
      entered.resolve();
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      yield { type: "done" };
    });
    const turn = f.session.prompt("work");
    await entered.promise;
    await f.session.abort();
    await turn;
    await f.delivery.notify(notification("after-abort"));
    assert.equal(requests, 1);
    assert.match(await readFile(f.session.sessionFile!, "utf8"), /findings after-abort/);
    f.delivery.dispose();
    await f.delivery.notify(notification("after-dispose"));
    assert.doesNotMatch(await readFile(f.session.sessionFile!, "utf8"), /after-dispose/);
  },
);

test("Stop wins over an SDK wake deferred inside agent_settled", { timeout: 20_000 }, async (t) => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let settled = 0;
  let requests = 0;
  const f = await fixture(
    t,
    async function* () {
      requests++;
      yield { type: "text", text: "done" };
      yield { type: "done" };
    },
    async () => {
      if (++settled !== 1) return;
      entered.resolve();
      await release.promise;
    },
  );
  t.after(() => release.resolve());
  const turn = f.session.prompt("work");
  await entered.promise;
  await f.delivery.notify(notification("deferred"));
  f.delivery.hold();
  await f.session.abort();
  release.resolve();
  await turn;
  assert.equal(requests, 1, "Stop must cancel a wake accepted before it but not started yet");
  assert.match(await readFile(f.session.sessionFile!, "utf8"), /findings deferred/);
});
