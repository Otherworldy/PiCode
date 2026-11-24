import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { PluginOptionValues } from "@picode/contracts";
import {
  PLUGIN_SETTINGS_VERSION_KEY,
  PluginSettingsError,
  type PluginSettingsCredentialPort,
  type PluginSettingsOwnerPort,
  type PluginSettingsPersistencePort,
  type PluginSettingsScope,
  type PluginSettingsScopeRef,
  type PluginSettingsStoredLayer,
} from "./contract.js";
import { createPluginSettingsOwner } from "./owner.js";
import { createPluginMetadataSettingsSchemaSource, pluginSettingsCredentialKey } from "./schema.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

interface FakePersistence extends PluginSettingsPersistencePort {
  layers: Map<string, PluginSettingsStoredLayer>;
  writes: Array<{
    pluginId: string;
    scope: PluginSettingsScope;
    set: PluginOptionValues;
    clear: readonly string[];
  }>;
  failNextWrite?: Error;
}

function layerKey(pluginId: string, scope: PluginSettingsScope): string {
  return `${pluginId}\u0000${scope}`;
}

function fakePersistence(seed: Record<string, PluginSettingsStoredLayer> = {}): FakePersistence {
  const layers = new Map<string, PluginSettingsStoredLayer>();
  for (const [key, value] of Object.entries(seed)) layers.set(key, structuredClone(value));
  const writes: FakePersistence["writes"] = [];
  const persistence: FakePersistence = {
    layers,
    writes,
    async read(input) {
      const layer = layers.get(layerKey(input.pluginId, input.scope));
      return layer ? structuredClone(layer) : undefined;
    },
    async write(input) {
      if (persistence.failNextWrite) {
        const error = persistence.failNextWrite;
        persistence.failNextWrite = undefined;
        throw error;
      }
      writes.push({
        clear: [...input.clear],
        pluginId: input.pluginId,
        scope: input.scope,
        set: { ...input.set },
      });
      const current = layers.get(layerKey(input.pluginId, input.scope))?.values ?? {};
      const next: PluginOptionValues = { ...current, ...input.set };
      for (const key of input.clear) delete next[key];
      layers.set(layerKey(input.pluginId, input.scope), { values: next });
    },
  };
  return persistence;
}

interface FakeCredentials extends PluginSettingsCredentialPort {
  values: Map<string, string>;
  savedMany: Array<Record<string, string>>;
  deleted: string[];
  present: Set<string>;
  failure?: Error;
}

function fakeCredentials(): FakeCredentials {
  const values = new Map<string, string>();
  const savedMany: Array<Record<string, string>> = [];
  const deleted: string[] = [];
  const credentials: FakeCredentials = {
    deleted,
    present: new Set<string>(),
    savedMany,
    values,
    async delete(key) {
      if (credentials.failure) throw credentials.failure;
      deleted.push(key);
      values.delete(key);
      credentials.present.delete(key);
    },
    async has(key) {
      if (credentials.failure) throw credentials.failure;
      return credentials.present.has(key);
    },
    async save(key, value) {
      if (credentials.failure) throw credentials.failure;
      savedMany.push({ [key]: value });
      values.set(key, value);
      credentials.present.add(key);
    },
    async saveMany(entries) {
      if (credentials.failure) throw credentials.failure;
      savedMany.push({ ...entries });
      for (const [key, value] of Object.entries(entries)) {
        values.set(key, value);
        credentials.present.add(key);
      }
    },
  };
  return credentials;
}

function testAuthority<Binding>(
  options: { denyAfterPrepare?: boolean } = {},
): PluginSettingsOwnerPort<Binding> & { commits: number } {
  const state = {
    commits: 0,
    authorize() {
      return undefined;
    },
    async commit<Prepared, Result>(
      _binding: Binding,
      input: {
        scope?: PluginSettingsScopeRef;
        prepare: () => Promise<Prepared>;
        write: (prepared: Prepared) => Promise<Result> | Result;
      },
    ): Promise<Result> {
      const prepared = await input.prepare();
      if (options.denyAfterPrepare) throw new Error("plugin_authority_scope");
      state.commits += 1;
      return input.write(prepared);
    },
    async deliver<T>(_binding: Binding, input: { produce: () => Promise<T> }): Promise<T> {
      return input.produce();
    },
  };
  return state;
}

async function createOwner(input: {
  persistence: PluginSettingsPersistencePort;
  credentials?: PluginSettingsCredentialPort;
  authority?: PluginSettingsOwnerPort<{ id: string }>;
}) {
  const storageRoot = await tempRoot("picode-owner-batch-");
  return createPluginSettingsOwner<{ id: string }>({
    persistence: input.persistence,
    owner: input.authority ?? testAuthority<{ id: string }>(),
    schema: createPluginMetadataSettingsSchemaSource([
      {
        id: "demo@market",
        userConfig: {
          apiKey: { type: "string", sensitive: true },
          region: { type: "string", default: "global" },
          retries: { type: "number" },
        },
      },
    ]),
    storageRoot,
    ...(input.credentials ? { credentials: input.credentials } : {}),
  });
}

const binding = { id: "binding" };
const target = { pluginId: "demo@market", workspacePath: "/work/a" };
const userApiKey = pluginSettingsCredentialKey({
  key: "apiKey",
  pluginId: "demo@market",
  scope: "user",
});

describe("plugin settings owner batch write", () => {
  it("applies values, clears and sensitive writes in one commit and one config write", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { region: "eu", retries: 3 } },
    });
    const credentials = fakeCredentials();
    const authority = testAuthority<{ id: string }>();
    const owner = await createOwner({ authority, credentials, persistence });

    const receipt = await owner.writeBatch(binding, {
      clearKeys: ["retries"],
      clearSensitiveKeys: [],
      scope: "user",
      sensitive: { apiKey: "sk-live" },
      target,
      values: { region: "us" },
    });

    assert.equal(authority.commits, 1);
    assert.equal(persistence.writes.length, 1);
    assert.deepEqual(persistence.writes[0]?.set, {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "us",
    });
    assert.deepEqual(persistence.writes[0]?.clear, ["retries"]);
    assert.equal(credentials.values.get(userApiKey), "sk-live");
    assert.deepEqual(receipt.appliedKeys.toSorted(), ["apiKey", "region", "retries"]);
    assert.equal(receipt.status, "ok");
    // 敏感值只进凭据：配置写入里没有任何明文。
    assert.equal(JSON.stringify(persistence.writes).includes("sk-live"), false);
  });

  it("clears a sensitive value without touching the other keys", async () => {
    const persistence = fakePersistence();
    const credentials = fakeCredentials();
    credentials.present.add(userApiKey);
    credentials.values.set(userApiKey, "sk-old");
    const owner = await createOwner({ credentials, persistence });

    await owner.writeBatch(binding, {
      clearKeys: ["region"],
      clearSensitiveKeys: ["apiKey"],
      scope: "user",
      sensitive: {},
      target,
      values: { retries: 1 },
    });

    assert.deepEqual(credentials.deleted, [userApiKey]);
    assert.equal(credentials.values.has(userApiKey), false);
    assert.equal(persistence.writes.length, 1);
  });

  it("rejects the whole batch before writing when one key is invalid", async () => {
    const persistence = fakePersistence();
    const credentials = fakeCredentials();
    const owner = await createOwner({ credentials, persistence });

    await assert.rejects(
      owner.writeBatch(binding, {
        clearKeys: ["unknownKey"],
        clearSensitiveKeys: [],
        scope: "user",
        sensitive: {},
        target,
        values: { region: "us" },
      }),
      (error: unknown) =>
        error instanceof PluginSettingsError && error.code === "plugin_settings_unknown_key",
    );
    // 敏感字段不能从值通道写入。
    await assert.rejects(
      owner.writeBatch(binding, {
        clearKeys: [],
        clearSensitiveKeys: [],
        scope: "user",
        sensitive: {},
        target,
        values: { apiKey: "plain" },
      }),
      (error: unknown) =>
        error instanceof PluginSettingsError && error.code === "plugin_settings_sensitive_field",
    );
    // 去掉「非敏感值 = undefined」的隐式行为：类型不符同样在提交前拒绝。
    await assert.rejects(
      owner.writeBatch(binding, {
        clearKeys: [],
        clearSensitiveKeys: [],
        scope: "user",
        sensitive: {},
        target,
        values: { retries: "many" },
      }),
      (error: unknown) =>
        error instanceof PluginSettingsError && error.code === "plugin_settings_invalid_value",
    );
    assert.equal(persistence.writes.length, 0);
    assert.equal(credentials.savedMany.length, 0);
    assert.equal(credentials.deleted.length, 0);
  });

  it("rejects the same key being set and cleared in one batch", async () => {
    const persistence = fakePersistence();
    const credentials = fakeCredentials();
    const owner = await createOwner({ credentials, persistence });

    await assert.rejects(
      owner.writeBatch(binding, {
        clearKeys: ["region"],
        clearSensitiveKeys: [],
        scope: "user",
        sensitive: {},
        target,
        values: { region: "us" },
      }),
      (error: unknown) =>
        error instanceof PluginSettingsError && error.code === "plugin_settings_invalid_value",
    );
    await assert.rejects(
      owner.writeBatch(binding, {
        clearKeys: [],
        clearSensitiveKeys: ["apiKey"],
        scope: "user",
        sensitive: { apiKey: "sk-new" },
        target,
        values: {},
      }),
      (error: unknown) =>
        error instanceof PluginSettingsError && error.code === "plugin_settings_invalid_value",
    );
    assert.equal(persistence.writes.length, 0);
  });

  it("does not write config when the credential store fails", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "plaintext", region: "eu" } },
    });
    const credentials = fakeCredentials();
    credentials.failure = new Error("credential store unavailable");
    const owner = await createOwner({ credentials, persistence });

    await assert.rejects(
      owner.writeBatch(binding, {
        clearKeys: [],
        clearSensitiveKeys: [],
        scope: "user",
        sensitive: { apiKey: "sk-new" },
        target,
        values: { region: "us" },
      }),
      (error: unknown) => error instanceof PluginSettingsError,
    );
    assert.equal(persistence.writes.length, 0);
    assert.equal(persistence.layers.get(layerKey("demo@market", "user"))?.values.apiKey, "plaintext");
  });

  it("writes neither credentials nor config when authorization lapses after prepare", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { region: "eu", apiKey: "plaintext" } },
    });
    const credentials = fakeCredentials();
    const owner = await createOwner({
      authority: testAuthority({ denyAfterPrepare: true }),
      credentials,
      persistence,
    });

    await assert.rejects(
      () =>
        owner.writeBatch(binding, {
          clearKeys: ["region"],
          clearSensitiveKeys: [],
          scope: "user",
          sensitive: { apiKey: "sk-new" },
          target,
          values: {},
        }),
      /plugin_authority_scope/,
    );
    assert.equal(persistence.writes.length, 0);
    assert.equal(credentials.savedMany.length, 0);
    assert.equal(credentials.deleted.length, 0);
    assert.equal(
      persistence.layers.get(layerKey("demo@market", "user"))?.values.apiKey,
      "plaintext",
    );
  });

  it("needs the credential port for sensitive keys declared in the same batch", async () => {
    const persistence = fakePersistence();
    const owner = await createOwner({ persistence });

    await assert.rejects(
      owner.writeBatch(binding, {
        clearKeys: [],
        clearSensitiveKeys: [],
        scope: "user",
        sensitive: { apiKey: "sk-new" },
        target,
        values: { region: "us" },
      }),
      (error: unknown) =>
        error instanceof PluginSettingsError &&
        error.code === "plugin_settings_credential_unavailable",
    );
    assert.equal(persistence.writes.length, 0);
  });
});