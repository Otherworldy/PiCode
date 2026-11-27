import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProvider, type AuthInteraction, type OAuthCredential } from "@earendil-works/pi-ai";
import { AuthStorage, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createDelegateProvider } from "./model-delegate.js";
import { refreshPiModelAvailability } from "./pi-model-availability.js";
import {
  attachPiModelCatalogObserver,
  markPiExtensionProvidersLoaded,
  subscribePiModelCatalogChanges,
  waitPiExtensionWarmupIfRunning,
  warmProductionExtensionProviders,
} from "./pi-model-catalog-sync.js";
import { createPiOAuthCredentialStore } from "./pi-oauth-credential-store.js";
import { createPiProviderAuthAdapter } from "./pi-provider-auth.js";
import { PiToV4Projector } from "./projector.js";
import { warmExtensionProvidersIntoRuntime } from "./session-factory.js";
import type { TestContext } from "node:test";

const providerId = "oauth-test";
const credential: OAuthCredential = {
  type: "oauth",
  access: "initial-value",
  refresh: "refresh-value",
  expires: 0,
};
const interaction: AuthInteraction = { prompt: async () => "fixture", notify() {} };

async function fixture(t: TestContext) {
  const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, "picode-provider-auth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const authPath = join(dir, "auth.json");
  const modelsPath = join(dir, "models.json");
  const accountPath = join(dir, "account-test.json");
  const modelConfig = JSON.stringify({
    providers: { [providerId]: { apiKey: "fallback-model-key" } },
  });
  await writeFile(modelsPath, modelConfig);
  await writeFile(accountPath, "account-fixture");
  const store = createPiOAuthCredentialStore(authPath);
  const otherStore = AuthStorage.create(authPath);
  return { store, otherStore, modelsPath, modelConfig, accountPath };
}

function register(
  runtime: ModelRuntime,
  login: () => Promise<OAuthCredential>,
  state = { refreshFails: false },
) {
  const { provider: delegate, model } = createDelegateProvider({
    provider: providerId,
    async *stream() {
      yield { type: "text", text: "ok" };
    },
  });
  const usedKeys: (string | undefined)[] = [];
  const provider = createProvider({
    id: providerId,
    name: "Test OAuth",
    models: [model],
    auth: {
      apiKey: {
        name: "API key",
        resolve: async ({ credential }) =>
          credential?.key ? { auth: { apiKey: credential.key } } : undefined,
      },
      oauth: {
        name: "OAuth",
        login,
        async refresh(current) {
          if (state.refreshFails) throw new Error("private vendor payload");
          return { ...current, access: "refreshed-value", expires: Date.now() + 600_000 };
        },
        async toAuth(current) {
          return { apiKey: current.access };
        },
      },
    },
    api: {
      stream: delegate.stream,
      streamSimple(requestModel, context, options) {
        usedKeys.push(options?.apiKey);
        return delegate.streamSimple(requestModel, context, options);
      },
    },
  });
  runtime.registerNativeProvider(provider);
  return { model, usedKeys };
}

test("catalog reads reconcile external Pi login and logout on the same runtime", async (t) => {
  const { store, otherStore } = await fixture(t);
  let failAvailability = false;
  const runtime = await ModelRuntime.create({
    credentials: {
      ...store.credentials,
      async list(options) {
        if (failAvailability) throw new Error("simulated credential-store failure");
        return store.credentials.list(options);
      },
    },
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const { model } = register(runtime, async () => assert.fail("unexpected login"));
  await runtime.refresh({ allowNetwork: false });
  const visible = () => runtime.getAvailableSnapshot().some((entry) => entry.id === model.id);
  assert.equal(visible(), false);

  await otherStore.modify(providerId, async () => credential);
  assert.equal(visible(), false);
  const settingsRead = refreshPiModelAvailability(runtime);
  assert.equal(refreshPiModelAvailability(runtime), settingsRead);
  await settingsRead;
  assert.equal(visible(), true);

  await otherStore.delete(providerId);
  assert.equal(visible(), true);
  failAvailability = true;
  await refreshPiModelAvailability(runtime);
  assert.equal(visible(), true, "a failed check preserves the last successful snapshot");

  failAvailability = false;
  await refreshPiModelAvailability(runtime);
  assert.equal(visible(), false);
});

test("Pi model availability, refresh and logout use the Pi store", async (t) => {
  const { store, otherStore, modelsPath, modelConfig, accountPath } = await fixture(t);
  await otherStore.modify("other", async () => ({ type: "api_key", key: "other-key" }));
  const runtime = await ModelRuntime.create({
    credentials: store.credentials,
    modelsPath: null,
    refreshOnCreate: false,
  });
  const state = { refreshFails: false };
  const { model, usedKeys } = register(runtime, async () => credential, state);
  const adapter = createPiProviderAuthAdapter(runtime, {}, store);
  const run = () => runtime.completeSimple(model, { messages: [] });
  assert.match((await run()).errorMessage ?? "", /Provider is not configured/);
  const login = await adapter.login(providerId, interaction);
  assert.equal(login.status, "ok");
  assert.ok(
    runtime
      .getAvailableSnapshot()
      .some(({ id, provider }) => id === model.id && provider === providerId),
  );
  assert.equal((await run()).stopReason, "stop");
  assert.deepEqual(usedKeys, ["refreshed-value"]);
  assert.equal((await otherStore.read(providerId))?.type, "oauth");
  await adapter.login(providerId, interaction);
  state.refreshFails = true;
  const failed = (await run()).errorMessage ?? "";
  assert.match(failed, /OAuth refresh failed/);
  const projection = new PiToV4Projector("session", "epoch");
  projection.apply({ type: "agent_start" });
  const banner = projection.apply({
    type: "auto_retry_start",
    attempt: 1,
    maxAttempts: 2,
    delayMs: 100,
    errorMessage: failed,
  });
  assert.match(JSON.stringify(banner), /模型供应商中重新登录/);
  assert.doesNotMatch(JSON.stringify(banner), /private vendor payload/);
  assert.equal((await adapter.logout(providerId)).status, "ok");
  assert.equal(await otherStore.read(providerId), undefined);
  assert.ok(!runtime.getAvailableSnapshot().some(({ provider }) => provider === providerId));
  assert.equal((await otherStore.read("other"))?.type, "api_key");
  assert.equal(await readFile(modelsPath, "utf8"), modelConfig);
  assert.equal(await readFile(accountPath, "utf8"), "account-fixture");
});

test("cancellation while Pi is waiting for a provider prevents a late credential write", async (t) => {
  const { store, otherStore } = await fixture(t);
  const runtime = await ModelRuntime.create({
    credentials: store.credentials,
    modelsPath: null,
    refreshOnCreate: false,
  });
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<OAuthCredential>();
  register(runtime, () => {
    entered.resolve();
    return finish.promise;
  });
  const controller = new AbortController();
  const adapter = createPiProviderAuthAdapter(runtime, {}, store);
  const login = adapter.login(providerId, { ...interaction, signal: controller.signal });
  await entered.promise;
  controller.abort();
  assert.deepEqual(await login, { status: "cancelled" });
  finish.resolve(credential);
  assert.equal(await otherStore.read(providerId), undefined);
});

test("OAuth logout restores access supplied by models.json", async (t) => {
  const { store, otherStore, modelsPath, modelConfig } = await fixture(t);
  const runtime = await ModelRuntime.create({
    credentials: store.credentials,
    modelsPath,
    refreshOnCreate: false,
  });
  const { model, usedKeys } = register(runtime, async () => credential);
  const adapter = createPiProviderAuthAdapter(runtime, {}, store);
  assert.equal((await adapter.login(providerId, interaction)).status, "ok");
  const result = await adapter.logout(providerId);
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.provider?.configured, true);
  assert.equal(result.provider?.storedCredential, null);
  assert.equal((await runtime.completeSimple(model, { messages: [] })).stopReason, "stop");
  assert.deepEqual(usedKeys, ["fallback-model-key"]);
  assert.equal(await otherStore.read(providerId), undefined);
  assert.equal(await readFile(modelsPath, "utf8"), modelConfig);
});

test("an API key written by a second store after OAuth preflight survives both mutations", async (t) => {
  const { store, otherStore } = await fixture(t);
  const runtime = await ModelRuntime.create({
    credentials: store.credentials,
    modelsPath: null,
    refreshOnCreate: false,
  });
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<OAuthCredential>();
  register(runtime, () => {
    entered.resolve();
    return finish.promise;
  });
  const adapter = createPiProviderAuthAdapter(runtime, {}, store);
  const signingIn = adapter.login(providerId, interaction);
  await entered.promise;
  await otherStore.modify(providerId, async () => ({ type: "api_key", key: "concurrent-key" }));
  finish.resolve(credential);
  assert.deepEqual(await signingIn, { status: "error", code: "stored-api-key" });
  assert.equal((await otherStore.read(providerId))?.type, "api_key");
  await otherStore.modify(providerId, async () => credential);
  const racingLogout = createPiProviderAuthAdapter(
    runtime,
    {},
    {
      list: store.list,
      async guarded(id, operation, signal, run) {
        await otherStore.modify(id, async () => ({ type: "api_key", key: "concurrent-key" }));
        return store.guarded(id, operation, signal, run);
      },
    },
  );
  assert.deepEqual(await racingLogout.logout(providerId), {
    status: "error",
    code: "no-stored-oauth",
  });
  assert.deepEqual(await otherStore.read(providerId), { type: "api_key", key: "concurrent-key" });
});

test("attachPiModelCatalogObserver emits on runtime catalog changes and warmup is idempotent", async (t) => {
  const { store, otherStore } = await fixture(t);
  const runtime = await ModelRuntime.create({
    credentials: store.credentials,
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  attachPiModelCatalogObserver(runtime);
  attachPiModelCatalogObserver(runtime);

  let notifications = 0;
  const unsubscribe = subscribePiModelCatalogChanges(() => {
    notifications += 1;
  });
  t.after(unsubscribe);

  await otherStore.modify(providerId, async () => credential);
  register(runtime, async () => assert.fail("unexpected login"));
  await runtime.refresh({ allowNetwork: false });
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.ok(notifications >= 1);

  const settled = notifications;
  await runtime.getAvailable();
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(notifications, settled);

  runtime.unregisterProvider(providerId);
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.ok(notifications > settled);

  let runs = 0;
  const gate = Promise.withResolvers<void>();
  warmProductionExtensionProviders({
    agentDir: "/tmp/agent-a",
    cwd: "/tmp/ws-a",
    run: async () => {
      runs += 1;
      await gate.promise;
    },
  });
  warmProductionExtensionProviders({
    agentDir: "/tmp/agent-a",
    cwd: "/tmp/ws-a",
    run: async () => {
      runs += 1;
    },
  });
  const waiting = waitPiExtensionWarmupIfRunning("/tmp/agent-a", "/tmp/ws-a");
  gate.resolve();
  await waiting;
  assert.equal(runs, 1);

  markPiExtensionProvidersLoaded("/tmp/agent-a", "/tmp/ws-b");
  warmProductionExtensionProviders({
    agentDir: "/tmp/agent-a",
    cwd: "/tmp/ws-b",
    run: async () => {
      runs += 1;
    },
  });
  await waitPiExtensionWarmupIfRunning("/tmp/agent-a", "/tmp/ws-b");
  assert.equal(runs, 1);
});

test("warmExtensionProvidersIntoRuntime registers enabled extensions, skips disabled ones, and never fires session_start", async (t) => {
  const base = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "picode-ext-warm-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, "agent");
  const cwd = join(root, "workspace");
  const extDir = join(agentDir, "extensions");
  const switchRoot = join(root, "switches");
  await mkdir(extDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await mkdir(switchRoot, { recursive: true });
  const markerFile = join(root, "session-start-marker.txt");
  await writeFile(
    join(extDir, "enabled-ext.js"),
    `import { writeFileSync } from "node:fs";
export default function (pi) {
  pi.on("session_start", () => { writeFileSync(${JSON.stringify(markerFile)}, "ran"); });
  pi.registerProvider("ext-enabled", {
    name: "Enabled Ext",
    baseUrl: "https://enabled.invalid/v1",
    api: "openai-completions",
    models: [{ id: "ext-model", name: "Ext Model", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 2048 }],
    oauth: { name: "Enabled OAuth", login: async () => { throw new Error("unused"); }, refreshToken: async (c) => c, getApiKey: (c) => c.access },
  });
}
`,
  );
  await writeFile(
    join(extDir, "disabled-ext.js"),
    `export default function (pi) {
  pi.registerProvider("ext-disabled", {
    name: "Disabled Ext",
    baseUrl: "https://disabled.invalid/v1",
    api: "openai-completions",
    models: [{ id: "disabled-model", name: "Disabled Model", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 2048 }],
  });
}
`,
  );
  await writeFile(
    join(switchRoot, "pi-plugin-switches.json"),
    JSON.stringify({ "ext:user:extensions/disabled-ext.js": false }),
  );
  const store = createPiOAuthCredentialStore(join(agentDir, "auth.json"));
  const runtime = await ModelRuntime.create({
    credentials: store.credentials,
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  attachPiModelCatalogObserver(runtime);
  let notifications = 0;
  const stop = subscribePiModelCatalogChanges(() => {
    notifications += 1;
  });
  t.after(stop);

  await warmExtensionProvidersIntoRuntime({ runtime, cwd, agentDir, switchRoot });
  await new Promise((resolve) => setTimeout(resolve, 45));

  assert.ok(runtime.getProviders().some((provider) => provider.id === "ext-enabled"));
  assert.equal(
    runtime.getProviders().some((provider) => provider.id === "ext-disabled"),
    false,
  );
  await assert.rejects(() => readFile(markerFile, "utf8"));
  assert.ok(notifications >= 1);
});
