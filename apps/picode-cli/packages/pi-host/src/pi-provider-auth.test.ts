import assert from "node:assert/strict";
import test from "node:test";
import type { AuthInteraction, CredentialInfo } from "@earendil-works/pi-ai";
import { CredentialSynchronizationError } from "@earendil-works/pi-coding-agent";
import { createPiProviderAuthAdapter, type PiProviderAuthRuntime } from "./pi-provider-auth.js";

function setup(stored?: CredentialInfo["type"]) {
  const calls: string[] = [];
  const provider = {
    id: "provider",
    name: "Provider",
    auth: { apiKey: { name: "Key" }, oauth: { name: "OAuth" } },
  };
  const interaction: AuthInteraction = { prompt: async () => "answer", notify() {} };
  const runtime: PiProviderAuthRuntime = {
    getProviders: () => [provider],
    listCredentials: async () => (stored ? [{ providerId: provider.id, type: stored }] : []),
    getProviderAuthStatus: () => ({ configured: true }),
    async login(id, type, _interaction, options) {
      calls.push(`${id}:${type}:${options?.getDeviceId?.()}`);
      stored = "oauth";
      return { type: "oauth", access: "access-token", refresh: "refresh-token", expires: 123 };
    },
    async logout(id) {
      calls.push(`logout:${id}`);
      stored = undefined;
    },
  };
  const adapter = createPiProviderAuthAdapter(runtime, { getDeviceId: () => "device" });
  return { adapter, calls, interaction, runtime };
}

test("maps providers and distinguishes stored OAuth from other access", async () => {
  const { adapter, interaction, calls } = setup();
  const initial = {
    providerId: "provider",
    name: "Provider",
    methods: [
      { type: "api_key", name: "Key" },
      { type: "oauth", name: "OAuth" },
    ],
    configured: true,
    storedCredential: null,
  };
  assert.deepEqual(await adapter.list(), { status: "ok", providers: [initial] });
  assert.deepEqual(await adapter.login("provider", interaction), {
    status: "ok",
    provider: { ...initial, storedCredential: "oauth" },
  });
  assert.deepEqual(await adapter.logout("provider"), { status: "ok", provider: initial });
  assert.deepEqual(calls, ["provider:oauth:device", "logout:provider"]);
});

test("rejects OAuth login and logout for existing stored API keys", async () => {
  const { adapter, interaction, calls } = setup("api_key");
  assert.deepEqual(await adapter.login("provider", interaction), {
    status: "error",
    code: "stored-api-key",
  });
  assert.deepEqual(await adapter.logout("provider"), { status: "error", code: "no-stored-oauth" });
  assert.deepEqual(calls, []);
});

test("maps SDK failures without exposing errors or committed credentials", async () => {
  const { adapter, interaction, runtime } = setup();
  const login = runtime.login;
  runtime.login = async () => {
    throw new Error("private response body");
  };
  assert.deepEqual(await adapter.login("provider", interaction), {
    status: "error",
    code: "login-failed",
  });
  runtime.login = async (...args) => {
    const credential = await login(...args);
    throw new CredentialSynchronizationError("provider", "login", credential, {
      cause: new Error("private"),
    });
  };
  const result = await adapter.login("provider", interaction);
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(result.provider?.storedCredential, "oauth");
  assert.equal(result.warning, "catalog-refresh-failed");
  assert.doesNotMatch(JSON.stringify(result), /access-token|refresh-token|private/);
});

test("copies supported prompt and notification fields without passing SDK objects through", async () => {
  const { adapter, runtime } = setup();
  const login = runtime.login;
  const events: unknown[] = [];
  runtime.login = async (id, type, interaction, options) => {
    const prompt = {
      type: "select" as const,
      message: "Choose",
      options: [{ id: "one", label: "One", extra: "private" }],
      extra: "private",
    };
    assert.equal(await interaction.prompt(prompt), "one");
    const event = {
      type: "device_code" as const,
      userCode: "code",
      verificationUri: "https://oauth.example.test/device",
      extra: "private",
    };
    interaction.notify(event);
    return login(id, type, interaction, options);
  };
  await adapter.login("provider", {
    async prompt(prompt) {
      events.push(prompt);
      return "one";
    },
    notify(event) {
      events.push(event);
    },
  });
  assert.deepEqual(events, [
    {
      type: "select",
      message: "Choose",
      options: [{ id: "one", label: "One", description: undefined }],
      signal: undefined,
    },
    {
      type: "device_code",
      userCode: "code",
      verificationUri: "https://oauth.example.test/device",
      openBrowserOnConfirm: undefined,
      copyCodeOnConfirm: undefined,
      intervalSeconds: undefined,
      expiresInSeconds: undefined,
    },
  ]);
});
