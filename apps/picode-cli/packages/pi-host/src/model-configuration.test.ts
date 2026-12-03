import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { CommandBridge } from "./command-bridge.js";
import { FakePiSession } from "./fake-session.js";
import { HostQueue } from "./host-queue.js";
import { createDelegateProvider } from "./model-delegate.js";
import { PluginGuiHub } from "./plugin-gui-hub.js";
import { createSdkSessionFactory } from "./session-factory.js";
import { HostSessionRegistry } from "./session-registry.js";

const selected = { providerId: "fixture", modelId: "router", pluginConfiguration: '{"target":"second"}' };
const input = (commandId: string) => ({
  text: commandId,
  clientId: "offline",
  commandId,
  delivery: "startNow" as const,
  streaming: false,
});

test("configured admission preserves same-pair guide options and defers changed guide options to the next run", async () => {
  const session = new FakePiSession("fixture");
  const queue = new HostQueue();
  const applied: string[] = [];
  const bridge = new CommandBridge(session, queue, async (selection) => {
    assert.ok(selection.pluginConfiguration);
    applied.push(selection.pluginConfiguration);
  }, undefined, undefined, undefined, () => ({
    providerId: selected.providerId,
    modelId: selected.modelId,
    options: { pluginConfiguration: selected.pluginConfiguration },
  }));
  session.isStreaming = true;
  const same = { ...input("same"), delivery: "guide" as const, streaming: true };
  assert.deepEqual(await bridge.admitSend(same), { kind: "steer" });
  assert.equal(queue.snapshot().items[0]?.modelSelection?.options?.pluginConfiguration, selected.pluginConfiguration);
  queue.consume("same");
  const newConfiguration = '{"target":"first"}';
  assert.equal((await bridge.admitSend({
    ...same,
    text: "changed",
    commandId: "changed",
    modelSelection: { ...selected, pluginConfiguration: newConfiguration },
  })).kind, "queued");
  assert.deepEqual(applied, [selected.pluginConfiguration]);
  session.isStreaming = false;
  assert.equal(await bridge.drainNext(), true);
  assert.deepEqual(applied, [selected.pluginConfiguration, newConfiguration]);
  assert.deepEqual(session.prompts, ["changed"]);
});

test("native extension observes persisted configuration on the first request and after cold restore", { timeout: 15_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-model-configuration-"));
  const workspacePath = join(root, "workspace");
  const rejectedWorkspace = join(root, "other");
  const agentDir = join(root, "agent");
  await Promise.all([mkdir(workspacePath), mkdir(rejectedWorkspace), mkdir(agentDir)]);
  const entryPath = join(root, "fixture.mjs");
  await writeFile(entryPath, `
    const key = Symbol.for("picode-model-configuration-test");
    const bindings = globalThis[key] ??= new WeakMap();
    function route(request) {
      const binding = bindings.get(request.signal);
      if (!binding) throw new Error("missing session binding");
      return { model: binding.model, thinkingLevel: binding.model.id === "second" ? "high" : "off" };
    }
    export default function(pi) {
      let target;
      pi.registerVirtualModel({ provider: "fixture", id: "router", name: "Router", route });
      pi.registerVirtualModel({ provider: "fixture", id: "plain-router", name: "Plain Router", route });
      pi.on("before_agent_start", (_, ctx) => {
        if (ctx.model?.id === "plain-router") { target = "first"; return; }
        const entry = ctx.sessionManager.getBranch().findLast((item) =>
          item.type === "custom" && item.customType === "picode.model-configuration" &&
          item.data.providerId === "fixture" && item.data.modelId === "router");
        target = entry && JSON.parse(entry.data.configuration).target;
      });
      pi.on("agent_start", (_, ctx) => {
        const model = ctx.modelRegistry.find("offline-" + target, target);
        if (model && ctx.signal) bindings.set(ctx.signal, { model });
      });
    }
  `);
  const hub = new PluginGuiHub();
  t.after(async () => {
    hub.dispose();
    await rm(root, { recursive: true, force: true });
  });
  let granted = true;
  const capabilities = {
    listSubagents: async () => [],
    nativePluginPiExtensions: async ({ cwd, sessionId }: { cwd: string; sessionId: string }) => {
      if (!granted || cwd !== workspacePath) return { entries: [], dispose: () => undefined };
      const pluginId = "fixture@local";
      const minted = hub.mintSessionHandle({ pluginId, workspaceKey: cwd, sessionId });
      return {
        entries: [{ pluginId, entryPath, gui: minted.handle, isModelRegistrationCurrent: () => granted }],
        dispose: minted.dispose,
      };
    },
  };
  const requests: string[] = [];
  const readRequestModel = (session: Awaited<ReturnType<HostSessionRegistry["create"]>>) =>
    session.projector.getSnapshot().rows.window.findLast((row) => row.kind === "turnHeader")?.lastRequestModel;
  let inspectRequest: (() => void) | undefined;
  async function createRegistry() {
    const credentials = new InMemoryCredentialStore();

    const modelRuntime = await ModelRuntime.create({ credentials, modelsPath: null, allowModelNetwork: false });
    for (const target of ["first", "second"]) {
      const provider = `offline-${target}`;
      await credentials.modify(provider, async () => ({ type: "api_key", key: "offline" }));
      const delegate = createDelegateProvider({
        provider,
        modelId: target,
        stream: async function* ({ modelId }) {
          requests.push(modelId);
          inspectRequest?.();
          yield { type: "text", text: "offline reply" };
          yield { type: "done" };
        },
      });
      modelRuntime.registerNativeProvider(delegate.provider);
    }
    await modelRuntime.refresh({ allowNetwork: false });
    return new HostSessionRegistry({
      storageRoot: root,
      nativeSessionsRoot: join(root, "sessions"),
      createSession: createSdkSessionFactory({ agentDir, modelRuntime, capabilities }),
      capabilities,
      profile: "continuous",
      readTitleSummarySettings: async () => ({ enabled: false }),
    });
  }
  const registry = await createRegistry();
  const hosted = await registry.create({ workspacePath });
  const rejected = await registry.create({ workspacePath: rejectedWorkspace });
  try {
    await assert.rejects(hosted.bridge.admitSend({
      ...input("invalid"), modelSelection: { ...selected, pluginConfiguration: "{" },
    }), /Configured model unavailable/);
    await assert.rejects(rejected.bridge.admitSend({ ...input("unavailable"), modelSelection: selected }), /Configured model unavailable/);
    assert.deepEqual(requests, []);
    let requestModel: ReturnType<typeof readRequestModel>;
    inspectRequest = () => { requestModel = readRequestModel(hosted); };
    assert.equal((await hosted.bridge.admitSend({ ...input("first"), modelSelection: selected })).kind, "prompt");
    await hosted.waitTurn();
    inspectRequest = undefined;
    assert.deepEqual(requests, ["second"]);
    assert.deepEqual(requestModel, { providerId: "offline-second", modelId: "second", thinkingLevel: "high" });
    await hosted.setModel(selected.providerId, selected.modelId, undefined, selected.pluginConfiguration);
    const entries = (await readFile(hosted.sessionFile, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    const configIndex = entries.findIndex((entry) => entry.customType === "picode.model-configuration");
    assert.ok(configIndex >= 0 && configIndex < entries.findIndex((entry) => entry.message?.role === "user"));
    assert.deepEqual(entries[configIndex].data, {
      providerId: selected.providerId, modelId: selected.modelId, configuration: selected.pluginConfiguration,
    });
    assert.equal(entries.filter((entry) => entry.customType === "picode.model-configuration").length, 1);
  } finally {
    await Promise.all([hosted.dispose(), rejected.dispose()]);
  }
  const coldRegistry = await createRegistry();
  const restored = await coldRegistry.create({ workspacePath, sessionId: hosted.sessionId });
  try {
    assert.equal(restored.getCurrentModelSelection()?.options?.pluginConfiguration, selected.pluginConfiguration);
    assert.deepEqual(readRequestModel(restored), { providerId: "offline-second", modelId: "second", thinkingLevel: "high" });
    await restored.bridge.admitSend(input("restored"));
    await restored.waitTurn();
    assert.deepEqual(requests, ["second", "second"]);

    const otherConfiguration = '{"target":"first"}';
    await restored.bridge.admitSend({ ...input("changed"), modelSelection: { ...selected, pluginConfiguration: otherConfiguration } });
    await restored.waitTurn();
    assert.equal(restored.getCurrentModelSelection()?.options?.pluginConfiguration, otherConfiguration);
    const first = restored.readSessionTree().find((entry) => entry.role === "user");
    assert.ok(first);
    await restored.navigateTree(first.id);
    assert.equal(restored.getCurrentModelSelection()?.options?.pluginConfiguration, selected.pluginConfiguration);
    assert.equal(restored.projector.getSnapshot().config.modelSelection?.options?.pluginConfiguration, selected.pluginConfiguration);
    await restored.bridge.admitSend(input("after-rewind"));
    await restored.waitTurn();
    assert.deepEqual(requests, ["second", "second", "first", "second"]);
    granted = false;
    await assert.rejects(restored.bridge.admitSend(input("revoked")), /Configured model unavailable/);
    assert.deepEqual(requests, ["second", "second", "first", "second"]);
  } finally {
    await restored.dispose();
  }
  const disabledRegistry = await createRegistry();
  const disabled = await disabledRegistry.create({ workspacePath, sessionId: hosted.sessionId });
  try {
    await assert.rejects(disabled.bridge.admitSend(input("disabled")), /Configured model unavailable/);
    assert.deepEqual(requests, ["second", "second", "first", "second"]);
  } finally {
    await disabled.dispose();
  }

  granted = true;
  const unconfigured = await coldRegistry.create({ workspacePath });
  try {
    const plain = { providerId: "fixture", modelId: "plain-router" };
    await unconfigured.bridge.admitSend({ ...input("plain-start"), modelSelection: plain });
    await unconfigured.waitTurn();
    const first = unconfigured.readSessionTree().find((entry) => entry.role === "user");
    assert.ok(first);
    await unconfigured.setModel("offline-second", "second");
    const physicalRequests: ReturnType<typeof readRequestModel>[] = [];
    inspectRequest = () => { physicalRequests.push(readRequestModel(unconfigured)); };
    for (const thinkingLevel of ["low", "high"]) {
      unconfigured.setThinkingLevel(thinkingLevel);
      assert.equal((await unconfigured.bridge.admitSend(input(`plain-physical-${thinkingLevel}`))).kind, "prompt");
      await unconfigured.waitTurn();
    }
    inspectRequest = undefined;
    assert.deepEqual(physicalRequests, [
      { providerId: "offline-second", modelId: "second", thinkingLevel: "low" },
      { providerId: "offline-second", modelId: "second", thinkingLevel: "high" },
    ]);
    await unconfigured.navigateTree(first.id);
    assert.equal(unconfigured.getCurrentModelSelection()?.modelId, plain.modelId);
    assert.equal(unconfigured.projector.getSnapshot().config.modelSelection?.modelId, plain.modelId);
    await unconfigured.bridge.admitSend(input("plain-after-rewind"));
    await unconfigured.waitTurn();
    assert.deepEqual(requests.slice(-4), ["first", "second", "second", "first"]);
  } finally {
    await unconfigured.dispose();
  }
});
