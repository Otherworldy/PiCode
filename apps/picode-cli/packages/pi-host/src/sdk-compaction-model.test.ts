import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
} from "@earendil-works/pi-coding-agent";
import { bindCompactionModel } from "./compaction-model.js";
import { createSdkSessionFactory } from "./session-factory.js";
import {
  COMPACTION_MODEL_FILE,
  notifyCompactionModelCatalogChanged,
  readCompactionModelSettings,
  writeCompactionModelSettings,
} from "./compaction-model-settings.js";

type Reason = "manual" | "threshold" | "overflow";
// 仅访问 SDK 1.5.0 的真实自动入口，不复制其压缩逻辑或替换默认摘要器。
type AutoSession = AgentSession & {
  _runAutoCompaction(reason: "threshold" | "overflow", willRetry: boolean): Promise<boolean>;
};

async function fixture(t: test.TestContext) {
  const tempRoot = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(tempRoot, { recursive: true });
  const dir = await mkdtemp(join(tempRoot, "sdk-compaction-model-"));
  const agentDir = join(dir, "agent");
  await mkdir(agentDir);
  const requests: Array<{ model: string; messages: unknown[] }> = [];
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let mode: "ok" | "error" | "hold" | "overflow" = "ok";
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    entered.resolve();
    if (mode === "hold") await release.promise;
    if (res.destroyed) return;
    if (mode === "error" || (mode === "overflow" && requests.length === 1)) {
      const message = mode === "overflow" ? "Your input exceeds the context window of this model" : "compact fixture rejected";
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message, type: "invalid_request_error" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `data: ${JSON.stringify({
        id: "compact-local",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { content: "Local summary" }, finish_reason: "stop" }],
      })}\n\ndata: [DONE]\n\n`,
    );
  });
  server.requestTimeout = 10_000;
  const sessions: AgentSession[] = [];
  const bindings: Awaited<ReturnType<typeof bindCompactionModel>>[] = [];
  t.after(async () => {
    release.resolve();
    for (const session of sessions) await session.abort();
    for (const binding of bindings) binding.dispose();
    for (const session of sessions) session.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const modelsPath = join(dir, "models.json");
  await writeFile(
    modelsPath,
    JSON.stringify({
      providers: {
        local: {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          api: "openai-completions",
          apiKey: "local-fixture-key",
          models: ["session", "org/compact"].map((id) => ({
            id,
            name: id,
            reasoning: true,
            input: ["text"],
            contextWindow: 32_000,
            maxTokens: 512,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          })),
        },
      },
    }),
  );
  const runtime = await ModelRuntime.create({
    modelsPath,
    credentials: new InMemoryCredentialStore(),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const save = (provider = "local", model = "org/compact") =>
    writeCompactionModelSettings(agentDir, { provider, model }, (p, m) =>
      Boolean(runtime.getModel(p, m)),
    );
  async function open(model = runtime.getModel("local", "session"), compactionEnabled = false) {
    const manager = SessionManager.inMemory(dir);
    const settings = SettingsManager.inMemory({
      compaction: { enabled: compactionEnabled, reserveTokens: 1024, keepRecentTokens: 600 },
      retry: { enabled: false },
      cacheWarming: "off",
    });
    const loader = new DefaultResourceLoader({
      cwd: dir,
      agentDir,
      settingsManager: settings,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    });
    await loader.reload();
    const { session } = await createAgentSession({
      cwd: dir,
      agentDir,
      modelRuntime: runtime,
      model,
      thinkingLevel: "low",
      tools: [],
      sessionManager: manager,
      settingsManager: settings,
      resourceLoader: loader,
    });
    sessions.push(session);
    const binding = await bindCompactionModel(session, runtime, agentDir);
    bindings.push(binding);
    const events: AgentSessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    const seed = () => {
      for (let i = 0; i < 4; i++) {
        manager.appendMessage({
          role: "user",
          content: [{ type: "text", text: `History ${i}: ${"detail ".repeat(300)}` }],
          timestamp: Date.now(),
        });
        manager.appendMessage({
          role: "assistant",
          content: [{ type: "text", text: "Recorded response ".repeat(100) }],
          api: "openai-completions",
          provider: "local",
          model: "session",
          stopReason: "stop",
          timestamp: Date.now(),
          usage: {
            input: 1000,
            output: 200,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 1200,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        });
      }
    };
    seed();
    return { session, binding, events, manager, seed };
  }
  return {
    dir,
    agentDir,
    runtime,
    requests,
    save,
    open,
    entered,
    release,
    setMode: (value: typeof mode) => {
      mode = value;
    },
  };
}

for (const contextWindow of [0, 2048]) {
  test(`real SDK: routing error does not compact with virtual window ${contextWindow}`, { timeout: 20_000 }, async (t) => {
    const f = await fixture(t);
    f.runtime.registerVirtualModel({
      provider: "virtual-fixture",
      id: "router",
      name: "Router",
      contextWindow,
      route(request) {
        if (request.reason === "direct") return { model: { provider: "local", id: "session" }, thinkingLevel: "low" };
        throw new Error("fixture routing failure");
      },
    });
    const model = f.runtime.getModel("virtual-fixture", "router");
    assert.ok(model);
    const { session, events, manager } = await f.open(model, true);
    await session.prompt("Make a routed request");
    assert.ok(manager.getEntries().some((entry) => entry.type === "message" &&
      entry.message.role === "assistant" && entry.message.stopReason === "error" &&
      entry.message.errorMessage?.includes("fixture routing failure")));
    assert.ok(!events.some((event) => event.type === "compaction_start"));
    assert.equal(f.requests.length, 0);
  });
}

test("real SDK: provider overflow still compacts and retries", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  f.setMode("overflow");
  await f.save();
  const { session, events, manager } = await f.open(undefined, true);
  await session.prompt("Exercise overflow recovery");
  const models = f.requests.map(({ model }) => model);
  assert.equal(models[0], "session");
  assert.equal(models.at(-1), "session");
  assert.equal(models.filter((model) => model === "session").length, 2);
  assert.ok(models.slice(1, -1).includes("org/compact"));
  assert.deepEqual(events.flatMap((event) => event.type === "compaction_start" ? [event.reason] : []), ["overflow"]);
  assert.equal(manager.getEntries().filter((entry) => entry.type === "compaction").length, 1);
});

async function compact(session: AgentSession, reason: Reason) {
  if (reason === "manual") await session.compact("Keep the decisions");
  else await (session as AutoSession)._runAutoCompaction(reason, false);
}

for (const reason of ["manual", "threshold", "overflow"] as const) {
  test(
    `real SDK compact model: ${reason} requests configured model and preserves session settings`,
    { timeout: 20_000 },
    async (t) => {
      const f = await fixture(t);
      await f.save();
      const { session, binding, events, manager } = await f.open();
      const model = session.model;
      const thought = session.thinkingLevel;
      await compact(session, reason);
      assert.deepEqual(
        f.requests.map((r) => r.model),
        ["org/compact"],
      );
      assert.strictEqual(session.model, model);
      assert.equal(session.thinkingLevel, thought);
      assert.deepEqual(binding.current(), {
        providerId: "local",
        modelId: "org/compact",
        source: "configured",
      });
      assert.ok(
        events.some(
          (e) =>
            e.type === "compaction_end" &&
            e.reason === reason &&
            e.result?.summary.includes("Local summary") &&
            !e.aborted,
        ),
      );
      assert.equal(manager.getEntries().filter((e) => e.type === "compaction").length, 1);
      await session.prompt("Ordinary request after compaction");
      assert.deepEqual(
        f.requests.map((r) => r.model),
        ["org/compact", "session"],
      );
    },
  );
}

test(
  "real SDK compact model: live clear follows session and cold binding reads persisted choice",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t);
    const a = await f.open();
    const updates: unknown[] = [];
    a.binding.subscribe(() => updates.push(a.binding.current()));
    assert.deepEqual(a.binding.current(), {
      providerId: "local",
      modelId: "session",
      source: "session",
    });
    await f.save();
    const b = await f.open();
    assert.deepEqual(b.binding.current(), a.binding.current());
    await compact(a.session, "manual");
    await f.save("", "");
    assert.deepEqual(updates, [
      { providerId: "local", modelId: "org/compact", source: "configured" },
      { providerId: "local", modelId: "session", source: "session" },
    ]);
    assert.deepEqual(b.binding.current(), a.binding.current());
    await compact(b.session, "threshold");
    assert.deepEqual(
      f.requests.map((r) => r.model),
      ["org/compact", "session"],
    );
  },
);

test(
  "real SDK compact model: removed model falls back without rewriting stored choice",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t);
    await f.save();
    const { session, binding } = await f.open();
    const file = join(f.agentDir, COMPACTION_MODEL_FILE);
    const before = await readFile(file, "utf8");
    // 会话保留原模型对象；目录删除仅影响独立 compact 模型的可用性。
    const modelsPath = join(f.dir, "models.json");
    const catalog = JSON.parse(await readFile(modelsPath, "utf8"));
    catalog.providers.local.models = catalog.providers.local.models.filter(
      (model: { id: string }) => model.id !== "org/compact",
    );
    await writeFile(modelsPath, JSON.stringify(catalog));
    await f.runtime.refresh({ allowNetwork: false });
    await notifyCompactionModelCatalogChanged(f.agentDir);
    assert.deepEqual(binding.current(), {
      providerId: "local",
      modelId: "session",
      source: "session",
    });
    await compact(session, "manual");
    assert.deepEqual(
      f.requests.map((r) => r.model),
      ["session"],
    );
    assert.equal(await readFile(file, "utf8"), before);
  },
);

for (const reason of ["manual", "threshold", "overflow"] as const) {
  test(
    `real SDK compact model: ${reason} provider error never falls back`,
    { timeout: 20_000 },
    async (t) => {
      const f = await fixture(t);
      await f.save();
      const { session, events, manager } = await f.open();
      f.setMode("error");
      if (reason === "manual")
        await assert.rejects(compact(session, reason), /compact fixture rejected/);
      else await compact(session, reason);
      assert.deepEqual(
        f.requests.map((r) => r.model),
        ["org/compact"],
      );
      assert.equal(manager.getEntries().filter((e) => e.type === "compaction").length, 0);
      assert.ok(events.some((e) => e.type === "compaction_end" && !e.result && !e.aborted));
    },
  );
}

for (const reason of ["manual", "threshold", "overflow"] as const) {
  test(
    `real SDK compact model: ${reason} abort is honored without fallback or persisted summary`,
    { timeout: 20_000 },
    async (t) => {
      const f = await fixture(t);
      await f.save();
      const { session, events, manager } = await f.open();
      f.setMode("hold");
      const pending = compact(session, reason);
      const settled = reason === "manual" ? assert.rejects(pending, /abort|cancel/i) : pending;
      await f.entered.promise;
      await session.abort();
      f.release.resolve();
      await settled;
      assert.deepEqual(
        f.requests.map((r) => r.model),
        ["org/compact"],
      );
      assert.equal(manager.getEntries().filter((e) => e.type === "compaction").length, 0);
      assert.ok(events.some((e) => e.type === "compaction_end" && e.aborted));
    },
  );
}

test(
  "real SDK compact model: configuration changes affect only subsequent summaries",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t);
    await f.save();
    const { session, seed } = await f.open();
    f.setMode("hold");
    const pending = compact(session, "manual");
    await f.entered.promise;
    await f.save("", "");
    f.release.resolve();
    await pending;
    f.setMode("ok");
    seed();
    await compact(session, "manual");
    assert.deepEqual(
      f.requests.map((r) => r.model),
      ["org/compact", "session"],
    );
    assert.deepEqual(await readCompactionModelSettings(f.agentDir), {});
  },
);

test(
  "SDK Host factory: live settings refresh context usage and following tracks session model",
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t);
    const factory = createSdkSessionFactory({ agentDir: f.agentDir, modelRuntime: f.runtime });
    const port = await factory({
      cwd: f.dir,
      sessionId: "compact-host",
      sessionFile: join(f.dir, "host.jsonl"),
      loadExtensions: false,
    });
    t.after(async () => {
      await port.abort();
      await port.dispose();
    });
    await port.setModel!("local", "session", "low");
    let changes = 0;
    const stop = port.subscribe((event) => {
      if (event.type === "context_usage_changed") changes++;
    });
    t.after(stop);
    await f.save();
    assert.equal(changes, 1);
    assert.deepEqual(port.compactionModel!(), {
      providerId: "local",
      modelId: "org/compact",
      source: "configured",
    });
    await f.save("", "");
    assert.equal(changes, 2);
    assert.deepEqual(port.compactionModel!(), {
      providerId: "local",
      modelId: "session",
      source: "session",
    });
    await port.setModel!("local", "org/compact", "low");
    assert.deepEqual(port.compactionModel!(), {
      providerId: "local",
      modelId: "org/compact",
      source: "session",
    });
    assert.deepEqual(f.requests, []);
  },
);
