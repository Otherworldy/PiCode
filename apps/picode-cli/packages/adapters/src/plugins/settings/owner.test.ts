import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { PluginOptionValues } from "@picode/contracts";
import { withFileLock } from "@picode/shared/node";
import {
  PLUGIN_SETTINGS_VERSION_KEY,
  PluginSettingsError,
  type PluginPrivateStorageCommit,
  type PluginSettingsCredentialPort,
  type PluginSettingsOwnerPort,
  type PluginSettingsPersistencePort,
  type PluginSettingsScope,
  type PluginSettingsScopeRef,
  type PluginSettingsStoredLayer,
} from "./contract.js";
import { createPluginSettingsOwner } from "./owner.js";
import { createPluginMetadataSettingsSchemaSource, pluginSettingsCredentialKey } from "./schema.js";
import {
  readPluginPrivateStorageDocument,
  resolvePluginPrivateStorageLocation,
} from "./storage.js";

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
  /** 设置后，下一次写入抛错（模拟既有原子写失败），用于验证失败时配置文件不变。 */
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
  saved: Array<[string, string]>;
  savedMany: Array<Record<string, string>>;
  deleted: string[];
  present: Set<string>;
  /** 置后凭据存储读写失败（模拟凭据文件不可用）。 */
  failure?: Error;
}

function fakeCredentials(): FakeCredentials {
  const values = new Map<string, string>();
  const saved: Array<[string, string]> = [];
  const savedMany: Array<Record<string, string>> = [];
  const deleted: string[] = [];
  const credentials: FakeCredentials = {
    deleted,
    present: new Set<string>(),
    saved,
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
      saved.push([key, value]);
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

/** 与 `NativePluginAuthority` 同形的替身：prepare 之后再复核一次，越权即抛错。 */
function testAuthority<Binding>(
  options: { denyAfterPrepare?: boolean } = {},
): PluginSettingsOwnerPort<Binding> & { prepared: number; committed: number } {
  const state = {
    prepared: 0,
    committed: 0,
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
      state.prepared += 1;
      const prepared = await input.prepare();
      if (options.denyAfterPrepare) throw new Error("plugin_authority_scope");
      state.committed += 1;
      return input.write(prepared);
    },
    async deliver<T>(_binding: Binding, input: { produce: () => Promise<T> }): Promise<T> {
      return input.produce();
    },
  };
  return state;
}

function createOwner(input: {
  persistence: PluginSettingsPersistencePort;
  credentials?: PluginSettingsCredentialPort;
  storageRoot: string;
  authority?: PluginSettingsOwnerPort<{ id: string }>;
}) {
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
    storageRoot: input.storageRoot,
    ...(input.credentials ? { credentials: input.credentials } : {}),
  });
}

const binding = { id: "binding" };
const userTarget = { pluginId: "demo@market", workspacePath: "/work/a" };
const workspaceTarget = {
  pluginId: "demo@market",
  workspaceIdentity: "remote:abc",
  workspacePath: "/work/a",
};

describe("plugin settings owner read path", () => {
  it("migrates in memory without writing anything before an authorized commit", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { region: "eu" } },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    const view = await owner.read(binding, { scope: "user", target: userTarget });
    assert.equal(view.status, "ok");
    assert.equal(view.schemaVersion, 1);
    assert.deepEqual(
      view.fields.map((field) => [field.key, field.configured, field.value]),
      [
        ["apiKey", false, undefined],
        ["region", true, "eu"],
        ["retries", false, undefined],
      ],
    );
    // 读取只解释旧版本，不落盘、不碰凭据。
    assert.equal(persistence.writes.length, 0);
    assert.equal(credentials.saved.length, 0);
    assert.equal(credentials.deleted.length, 0);
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { region: "eu" },
    });
  });

  it("withholds every field while a legacy plaintext secret waits for an authorized commit", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "sk-legacy", region: "eu" } },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    const view = await owner.read(binding, { scope: "workspace", target: workspaceTarget });
    assert.equal(view.status, "migration_failed");
    assert.deepEqual(view.fields, []);
    assert.equal(view.diagnostics[0]?.code, "plugin_settings_migration_pending");
    assert.match(view.diagnostics[0]?.message ?? "", /apiKey/);
    // 读取只解释旧版本：不落盘、不碰凭据，也不把明文交给任何人。
    assert.equal(persistence.writes.length, 0);
    assert.equal(credentials.savedMany.length, 0);
    assert.equal(credentials.saved.length, 0);
    assert.ok(!JSON.stringify(view).includes("sk-legacy"));
  });

  it("fails closed when plaintext secrets need a credential port that is missing", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "sk-legacy" } },
    });
    const owner = createOwner({
      persistence,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    const view = await owner.read(binding, { scope: "user", target: userTarget });
    assert.equal(view.status, "migration_failed");
    assert.deepEqual(view.fields, []);
    assert.equal(view.diagnostics[0]?.code, "plugin_settings_migration_failed");
    await assert.rejects(
      () => owner.write(binding, { scope: "user", target: userTarget, values: { region: "us" } }),
      (error: unknown) =>
        error instanceof PluginSettingsError &&
        error.code === "plugin_settings_credential_unavailable",
    );
    assert.equal(persistence.writes.length, 0);
    // 不退回明文配置：原数据一直都在。
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { apiKey: "sk-legacy" },
    });
  });

  it("reports corrupted persisted scalars as migration_failed instead of serving them", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: {
        values: { [PLUGIN_SETTINGS_VERSION_KEY]: "1" } as unknown as PluginOptionValues,
      },
    });
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence,
      storageRoot: await tempRoot("plugin-settings-"),
    });
    const view = await owner.read(binding, { scope: "user", target: userTarget });
    assert.equal(view.status, "migration_failed");
    assert.deepEqual(view.fields, []);
    assert.equal(view.diagnostics[0]?.code, "plugin_settings_invalid_value");
  });

  it("does not serve persisted values that contradict the declared field type", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: {
        values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "eu", retries: "three" },
      },
    });
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence,
      storageRoot: await tempRoot("plugin-settings-"),
    });
    const view = await owner.read(binding, { scope: "user", target: userTarget });
    assert.equal(view.status, "ok");
    const retries = view.fields.find((field) => field.key === "retries");
    assert.equal(retries?.configured, false);
    assert.equal(retries?.value, undefined);
    assert.match(
      view.diagnostics.find((diagnostic) => diagnostic.key === "retries")?.message ?? "",
      /wrong type/,
    );
  });

  it("ignores plaintext leftovers the field type cannot express as a credential value", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: {
        values: {
          [PLUGIN_SETTINGS_VERSION_KEY]: 1,
          apiKey: 42 as unknown as string,
          region: "eu",
        },
      },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });
    const view = await owner.read(binding, { scope: "user", target: userTarget });
    assert.equal(view.status, "ok");
    const apiKey = view.fields.find((field) => field.key === "apiKey");
    assert.equal(apiKey?.configured, false);
    assert.equal(apiKey?.value, undefined);
    assert.equal(credentials.savedMany.length, 0);
  });

  it("scopes sensitive credentials by the trusted workspace key", async () => {
    const persistence = fakePersistence();
    const credentials = fakeCredentials();
    const keyA = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "workspace",
      workspaceKey: "/work/a",
    });
    credentials.present.add(keyA);
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    const sameWorkspace = await owner.read(binding, { scope: "workspace", target: userTarget });
    const fieldA = sameWorkspace.fields.find((field) => field.key === "apiKey");
    assert.equal(fieldA?.configured, true);
    assert.equal(fieldA?.source, "workspace");
    assert.equal(fieldA?.value, undefined);

    const otherWorkspace = await owner.read(binding, {
      scope: "workspace",
      target: { pluginId: "demo@market", workspacePath: "/work/b" },
    });
    const fieldB = otherWorkspace.fields.find((field) => field.key === "apiKey");
    assert.equal(fieldB?.configured, false);
  });
});

describe("plugin settings owner write path", () => {
  it("performs no write when authorization fails after prepare", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { region: "eu" } },
    });
    const owner = createOwner({
      persistence,
      credentials: fakeCredentials(),
      storageRoot: await tempRoot("plugin-settings-"),
      authority: testAuthority({ denyAfterPrepare: true }),
    });

    await assert.rejects(
      () => owner.write(binding, { scope: "user", target: userTarget, values: { region: "us" } }),
      /plugin_authority_scope/,
    );
    await assert.rejects(
      () =>
        owner.setSensitive(binding, {
          scope: "user",
          target: userTarget,
          key: "apiKey",
          value: "sk-new",
        }),
      /plugin_authority_scope/,
    );
    assert.equal(persistence.writes.length, 0);
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { region: "eu" },
    });
  });

  it("flushes the pending migration together with the new value in one write", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { region: "eu", retries: 2 } },
    });
    const owner = createOwner({
      persistence,
      credentials: fakeCredentials(),
      storageRoot: await tempRoot("plugin-settings-"),
    });

    const receipt = await owner.write(binding, {
      scope: "user",
      target: userTarget,
      values: { region: "us" },
    });
    assert.equal(receipt.status, "ok");
    assert.deepEqual(receipt.appliedKeys, ["region"]);
    assert.equal(receipt.schemaVersion, 1);
    assert.equal(persistence.writes.length, 1);
    assert.deepEqual(persistence.writes[0], {
      clear: [],
      pluginId: "demo@market",
      scope: "user",
      set: { region: "us", [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
    });
  });

  it("moves plaintext secrets into the credential store before removing them from the config", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "sk-legacy", region: "eu" } },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    const receipt = await owner.write(binding, {
      scope: "user",
      target: userTarget,
      values: { region: "us" },
    });
    assert.equal(receipt.status, "ok");
    const credentialKey = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "user",
    });
    // 先写凭据（按层一次 saveMany），再用一次配置写入删掉明文。
    assert.deepEqual(credentials.savedMany, [{ [credentialKey]: "sk-legacy" }]);
    assert.deepEqual(persistence.writes, [
      {
        clear: ["apiKey"],
        pluginId: "demo@market",
        scope: "user",
        set: { region: "us", [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
      },
    ]);
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "us" },
    });
    // 迁移后视图恢复正常：敏感字段只有「已配置」。
    const view = await owner.read(binding, { scope: "user", target: userTarget });
    assert.equal(view.status, "ok");
    const apiKey = view.fields.find((field) => field.key === "apiKey");
    assert.equal(apiKey?.configured, true);
    assert.equal(apiKey?.value, undefined);
    assert.ok(!JSON.stringify(view).includes("sk-legacy"));
  });

  it("keeps the plaintext when the credential write fails, then retries without overwriting", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "sk-legacy", region: "eu" } },
    });
    const credentials = fakeCredentials();
    credentials.failure = new Error("credentials are corrupt");
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    await assert.rejects(
      () => owner.write(binding, { scope: "user", target: userTarget, values: { region: "us" } }),
      (error: unknown) =>
        error instanceof PluginSettingsError &&
        error.code === "plugin_settings_migration_failed" &&
        !JSON.stringify(error.message).includes("sk-legacy"),
    );
    // 凭据写失败：配置一个字节都没改，明文原样保留。
    assert.equal(persistence.writes.length, 0);
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { apiKey: "sk-legacy", region: "eu" },
    });
    assert.equal(
      (await owner.read(binding, { scope: "user", target: userTarget })).status,
      "migration_failed",
    );

    // 凭据恢复，但树里已有同键值（上一次已写入、配置写失败）：不重写、不覆盖。
    credentials.failure = undefined;
    const credentialKey = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "user",
    });
    credentials.present.add(credentialKey);
    credentials.values.set(credentialKey, "sk-newer");
    const receipt = await owner.write(binding, {
      scope: "user",
      target: userTarget,
      values: { region: "us" },
    });
    assert.equal(receipt.status, "ok");
    assert.deepEqual(credentials.savedMany, []);
    assert.equal(credentials.values.get(credentialKey), "sk-newer");
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "us" },
    });
  });

  it("leaves the plaintext in place when the config write fails after the credential write", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "sk-legacy" } },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });
    persistence.failNextWrite = new Error("disk is full");

    await assert.rejects(() =>
      owner.write(binding, { scope: "user", target: userTarget, values: { region: "us" } }),
    );
    const credentialKey = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "user",
    });
    assert.equal(credentials.values.get(credentialKey), "sk-legacy");
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { apiKey: "sk-legacy" },
    });

    // 重试走同一顺序：凭据已存在则跳过，配置写入删掉明文。
    await owner.write(binding, { scope: "user", target: userTarget, values: { region: "us" } });
    assert.equal(credentials.savedMany.length, 1);
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "us" },
    });
  });

  it("writes the legacy secret before the newly entered value in the same save", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "sk-legacy" } },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    await owner.setSensitive(binding, {
      scope: "user",
      target: userTarget,
      key: "apiKey",
      value: "sk-new",
    });
    const credentialKey = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "user",
    });
    // 迁移写旧值，随后本次保存写新值：最终凭据是新值。
    assert.deepEqual(credentials.savedMany, [{ [credentialKey]: "sk-legacy" }]);
    assert.deepEqual(credentials.saved, [[credentialKey, "sk-new"]]);
    assert.equal(credentials.values.get(credentialKey), "sk-new");
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1 },
    });
  });

  it("clears a legacy plaintext secret without writing it back into the credential store", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "sk-legacy", region: "eu" } },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    const receipt = await owner.clearSensitive(binding, {
      scope: "user",
      target: userTarget,
      key: "apiKey",
    });
    assert.equal(receipt.status, "ok");
    assert.deepEqual(credentials.savedMany, []);
    assert.deepEqual(credentials.deleted, [
      pluginSettingsCredentialKey({ key: "apiKey", pluginId: "demo@market", scope: "user" }),
    ]);
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "eu" },
    });
  });

  it("drops an empty legacy value without calling the credential store", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { apiKey: "", region: "eu" } },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    const receipt = await owner.write(binding, {
      scope: "user",
      target: userTarget,
      values: { retries: 2 },
    });
    assert.equal(receipt.status, "ok");
    assert.deepEqual(credentials.savedMany, []);
    assert.deepEqual(credentials.saved, []);
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "eu", retries: 2 },
    });
  });

  it("refuses to write on top of an unmigratable layer", async () => {
    // 损坏的信封标记：既不能当成任何版本继续用，也不能在它上面写。
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: {
        values: { [PLUGIN_SETTINGS_VERSION_KEY]: "1" } as unknown as PluginOptionValues,
      },
    });
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    await assert.rejects(
      () => owner.write(binding, { scope: "user", target: userTarget, values: { region: "us" } }),
      (error: unknown) =>
        error instanceof PluginSettingsError && error.code === "plugin_settings_migration_failed",
    );
    await assert.rejects(
      () =>
        owner.setSensitive(binding, {
          scope: "user",
          target: userTarget,
          key: "apiKey",
          value: "sk-new",
        }),
      (error: unknown) =>
        error instanceof PluginSettingsError && error.code === "plugin_settings_migration_failed",
    );
    assert.equal(persistence.writes.length, 0);
    assert.equal(credentials.saved.length, 0);
    assert.equal(credentials.savedMany.length, 0);
  });

  it("writes workspace credentials under the trusted workspace namespace", async () => {
    const persistence = fakePersistence();
    const credentials = fakeCredentials();
    const owner = createOwner({
      persistence,
      credentials,
      storageRoot: await tempRoot("plugin-settings-"),
    });

    await owner.setSensitive(binding, {
      scope: "workspace",
      target: workspaceTarget,
      key: "apiKey",
      value: "sk-workspace",
    });
    assert.deepEqual(credentials.saved, [
      [
        pluginSettingsCredentialKey({
          key: "apiKey",
          pluginId: "demo@market",
          scope: "workspace",
          workspaceKey: "remote:abc",
        }),
        "sk-workspace",
      ],
    ]);

    await owner.clearSensitive(binding, {
      scope: "workspace",
      target: workspaceTarget,
      key: "apiKey",
    });
    assert.deepEqual(
      credentials.deleted,
      credentials.saved.map(([key]) => key),
    );
  });

  it("survives a revoke between prepare and write for private storage", async () => {
    const root = await tempRoot("plugin-settings-private-");
    const owner = createOwner({
      authority: testAuthority({ denyAfterPrepare: true }),
      credentials: fakeCredentials(),
      persistence: fakePersistence(),
      storageRoot: root,
    });
    await assert.rejects(
      () =>
        owner.writePrivateStorage(binding, {
          scope: "user",
          target: userTarget,
          values: { draft: "x" },
        }),
      /plugin_authority_scope/,
    );
    const location = resolvePluginPrivateStorageLocation({
      pluginId: "demo@market",
      scope: "user",
      storageRoot: root,
      workspaceKey: "/work/a",
    });
    assert.deepEqual(await readPluginPrivateStorageDocument(location), {});
  });
});

describe("plugin settings layered view", () => {
  it("serves the manifest default, then the user value, without workspace leakage", async () => {
    const persistence = fakePersistence({
      // 同一插件的另一个工作区已经覆盖了 region：User 视图不能把它投影成 User 值。
      [layerKey("demo@market", "workspace")]: {
        values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "ap" },
      },
    });
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence,
      storageRoot: await tempRoot("plugin-settings-layered-"),
    });

    const unset = await owner.read(binding, { scope: "user", target: userTarget });
    const region = unset.fields.find((field) => field.key === "region");
    assert.deepEqual(
      { configured: region?.configured, source: region?.source, value: region?.value },
      { configured: true, source: "default", value: "global" },
    );
    assert.equal(unset.fields.find((field) => field.key === "retries")?.configured, false);

    await owner.write(binding, { scope: "user", target: userTarget, values: { region: "eu" } });
    const saved = await owner.read(binding, { scope: "user", target: userTarget });
    const savedRegion = saved.fields.find((field) => field.key === "region");
    assert.deepEqual(
      { source: savedRegion?.source, value: savedRegion?.value },
      { source: "user", value: "eu" },
    );
  });

  it("lets a workspace override win without changing the user default or other workspaces", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: {
        values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "eu", retries: 2 },
      },
      [layerKey("demo@market", "workspace")]: {
        values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "us" },
      },
    });
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence,
      storageRoot: await tempRoot("plugin-settings-override-"),
    });

    const workspace = await owner.read(binding, { scope: "workspace", target: userTarget });
    assert.equal(workspace.status, "ok");
    const region = workspace.fields.find((field) => field.key === "region");
    assert.deepEqual(
      { source: region?.source, value: region?.value },
      { source: "workspace", value: "us" },
    );
    // 只有被覆盖的键来自工作区；其余键回落到 User 值并保留 User 来源。
    const retries = workspace.fields.find((field) => field.key === "retries");
    assert.deepEqual(
      { source: retries?.source, value: retries?.value },
      { source: "user", value: 2 },
    );

    // User 视图不把工作区覆盖投影成 User 值。
    const userView = await owner.read(binding, { scope: "user", target: userTarget });
    const userRegion = userView.fields.find((field) => field.key === "region");
    assert.deepEqual(
      { source: userRegion?.source, value: userRegion?.value },
      { source: "user", value: "eu" },
    );
    // 读取不写盘：覆盖只存在于 seed 的那一层。
    assert.equal(persistence.writes.length, 0);
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "eu", retries: 2 },
    });
  });

  it("falls back to the user value after clearing a workspace override", async () => {
    const persistence = fakePersistence({
      [layerKey("demo@market", "user")]: { values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "eu" } },
      [layerKey("demo@market", "workspace")]: {
        values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "us" },
      },
    });
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence,
      storageRoot: await tempRoot("plugin-settings-clear-override-"),
    });

    await owner.clear(binding, { scope: "workspace", target: userTarget, keys: ["region"] });
    const workspace = await owner.read(binding, { scope: "workspace", target: userTarget });
    const region = workspace.fields.find((field) => field.key === "region");
    assert.deepEqual(
      { source: region?.source, value: region?.value },
      { source: "user", value: "eu" },
    );
    // 清除只动工作区覆盖：User 值一个字节都不改。
    assert.deepEqual(persistence.layers.get(layerKey("demo@market", "user")), {
      values: { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "eu" },
    });
  });

  it("reports a sensitive field's configured layer and never its value", async () => {
    const credentials = fakeCredentials();
    const userApiKey = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "user",
    });
    const workspaceApiKey = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: "demo@market",
      scope: "workspace",
      workspaceKey: "/work/a",
    });
    credentials.present.add(userApiKey);
    credentials.values.set(userApiKey, "sk-user");
    const owner = createOwner({
      credentials,
      persistence: fakePersistence(),
      storageRoot: await tempRoot("plugin-settings-sensitive-status-"),
    });

    // User 已配置：工作区没有自己的凭据时继承 User 的来源。
    const inherited = await owner.read(binding, { scope: "workspace", target: userTarget });
    const inheritedField = inherited.fields.find((field) => field.key === "apiKey");
    assert.deepEqual(
      { configured: inheritedField?.configured, source: inheritedField?.source },
      { configured: true, source: "user" },
    );
    assert.equal(inheritedField?.value, undefined);

    // 工作区自己的凭据优先，清除后回到 User 的来源。
    credentials.present.add(workspaceApiKey);
    credentials.values.set(workspaceApiKey, "sk-workspace");
    const overridden = await owner.read(binding, { scope: "workspace", target: userTarget });
    assert.equal(
      overridden.fields.find((field) => field.key === "apiKey")?.source,
      "workspace",
    );
    await owner.clearSensitive(binding, {
      key: "apiKey",
      scope: "workspace",
      target: userTarget,
    });
    const fallenBack = await owner.read(binding, { scope: "workspace", target: userTarget });
    assert.equal(fallenBack.fields.find((field) => field.key === "apiKey")?.source, "user");
    assert.ok(!JSON.stringify([inherited, overridden, fallenBack]).includes("sk-user"));
  });

  it("keeps saved values and configured secrets across a reinstall with a changed manifest", async () => {
    // 同一 pluginId、同一份配置与凭据：重装只换了一份清单声明。
    const persistence = fakePersistence();
    const credentials = fakeCredentials();
    const storageRoot = await tempRoot("plugin-settings-reinstall-");
    const before = createOwner({ credentials, persistence, storageRoot });
    await before.writeBatch(binding, {
      clearKeys: [],
      clearSensitiveKeys: [],
      scope: "user",
      sensitive: { apiKey: "sk-live" },
      target: userTarget,
      values: { region: "us", retries: 3 },
    });

    // 重装后的清单不再声明 retries：它的值不能因为一次无关保存被抹掉。
    const afterReinstall = createPluginSettingsOwner<{ id: string }>({
      credentials,
      owner: testAuthority<{ id: string }>(),
      persistence,
      schema: createPluginMetadataSettingsSchemaSource([
        { id: "demo@market", userConfig: { apiKey: { type: "string", sensitive: true }, region: { type: "string" } } },
      ]),
      storageRoot,
    });
    const kept = await afterReinstall.read(binding, { scope: "user", target: userTarget });
    assert.equal(kept.status, "ok");
    assert.deepEqual(
      kept.fields.filter((field) => field.key === "region").map((field) => field.value),
      ["us"],
    );
    assert.equal(kept.fields.find((field) => field.key === "apiKey")?.configured, true);
    assert.ok(
      kept.diagnostics.some(
        (diagnostic) => diagnostic.code === "plugin_settings_unknown_key" && diagnostic.key === "retries",
      ),
    );

    await afterReinstall.write(binding, {
      scope: "user",
      target: userTarget,
      values: { region: "eu" },
    });
    const layer = persistence.layers.get(layerKey("demo@market", "user"))?.values ?? {};
    assert.equal(layer.retries, 3);
    assert.equal(layer.region, "eu");
    assert.equal(layer.apiKey, undefined);
    assert.equal(credentials.values.get(
      pluginSettingsCredentialKey({ key: "apiKey", pluginId: "demo@market", scope: "user" }),
    ), "sk-live");
  });

  it("does not treat inherited properties as saved settings", async () => {
    const userConfig = JSON.parse('{"__proto__":{"type":"string"},"toString":{"type":"string","default":"fallback"}}') as Parameters<
      typeof createPluginMetadataSettingsSchemaSource
    >[0][number]["userConfig"];
    const owner = createPluginSettingsOwner<{ id: string }>({
      owner: testAuthority<{ id: string }>(),
      persistence: fakePersistence({}),
      schema: createPluginMetadataSettingsSchemaSource([{ id: "demo@market", userConfig }]),
      storageRoot: await tempRoot("plugin-settings-absent-proto-"),
    });
    const view = await owner.read(binding, { scope: "user", target: userTarget });
    assert.equal(view.status, "ok");
    const missing = view.fields.find(({ key }) => key === "__proto__");
    assert.equal(missing?.configured, false);
    assert.equal(missing?.value, undefined);
    assert.equal(missing?.source, undefined);
    const fallback = view.fields.find(({ key }) => key === "toString");
    assert.equal(fallback?.value, "fallback");
    assert.equal(fallback?.source, "default");
  });

  it("keeps an own key such as __proto__ through the view", async () => {
    // 清单声明与已存值都来自 JSON：`__proto__` 是自有属性，不是原型写入。
    const userConfig = JSON.parse('{"__proto__":{"type":"string"}}') as Parameters<
      typeof createPluginMetadataSettingsSchemaSource
    >[0][number]["userConfig"];
    const owner = createPluginSettingsOwner<{ id: string }>({
      credentials: fakeCredentials(),
      owner: testAuthority<{ id: string }>(),
      persistence: fakePersistence({
        [layerKey("demo@market", "user")]: {
          values: JSON.parse(`{"$settingsVersion":1,"__proto__":"x"}`) as PluginOptionValues,
        },
      }),
      schema: createPluginMetadataSettingsSchemaSource([{ id: "demo@market", userConfig }]),
      storageRoot: await tempRoot("plugin-settings-proto-"),
    });

    const view = await owner.read(binding, { scope: "user", target: userTarget });
    assert.equal(view.status, "ok");
    const field = view.fields.find((entry) => entry.key === "__proto__");
    assert.deepEqual(
      { configured: field?.configured, source: field?.source, value: field?.value },
      { configured: true, source: "user", value: "x" },
    );
  });
});

describe("plugin settings private storage", () => {
  const workspaceCall = { scope: "workspace", target: workspaceTarget } as const;
  function documentPathOf(storageRoot: string): string {
    return resolvePluginPrivateStorageLocation({
      pluginId: workspaceTarget.pluginId,
      scope: "workspace",
      storageRoot,
      workspaceKey: workspaceTarget.workspaceIdentity,
    }).documentPath;
  }

  it("signals each atomic replacement synchronously in document lock order", async () => {
    const storageRoot = await tempRoot("plugin-settings-commit-order-");
    const documentPath = documentPathOf(storageRoot);
    const observed: Array<{ locked: boolean; values: unknown }> = [];
    const owner = createPluginSettingsOwner({
      owner: testAuthority(),
      storageRoot,
      onPrivateStorageCommit() {
        observed.push({
          locked: existsSync(`${documentPath}.lock`),
          values: JSON.parse(readFileSync(documentPath, "utf-8")),
        });
      },
    });
    await Promise.all([
      owner.writePrivateStorage(binding, { ...workspaceCall, values: { first: 1 } }),
      owner.writePrivateStorage(binding, { ...workspaceCall, values: { second: 2 } }),
    ]);
    assert.deepEqual(observed, [
      { locked: true, values: { first: 1 } },
      { locked: true, values: { first: 1, second: 2 } },
    ]);
    assert.equal(existsSync(`${documentPath}.lock`), false);
  });

  it("signals only workspace private commits with the host plugin ID and canonical workspace key", async () => {
    const commits: PluginPrivateStorageCommit[] = [];
    const owner = createPluginSettingsOwner({
      owner: testAuthority(),
      storageRoot: await tempRoot("plugin-settings-commit-identity-"),
      onPrivateStorageCommit(commit) {
        commits.push(commit);
      },
    });
    for (const target of [
      { ...workspaceTarget, workspaceIdentity: " remote:abc " },
      { ...workspaceTarget, workspaceIdentity: "remote:other" },
      { ...workspaceTarget, pluginId: "other@market" },
      { ...workspaceTarget, workspaceIdentity: " " },
    ]) {
      await owner.writePrivateStorage(binding, { ...workspaceCall, target, values: { flag: true } });
    }
    await owner.writePrivateStorage(binding, { ...workspaceCall, scope: "user", values: { flag: true } });
    await owner.readPrivateStorage(binding, workspaceCall);
    assert.deepEqual(commits, [
      { pluginId: "demo@market", workspaceKey: "remote:abc" },
      { pluginId: "demo@market", workspaceKey: "remote:other" },
      { pluginId: "other@market", workspaceKey: "remote:abc" },
      { pluginId: "demo@market", workspaceKey: "/work/a" },
    ]);
  });

  it("does not await notifications and isolates rejected promises and synchronous throws", async () => {
    const delivery = Promise.withResolvers<void>();
    let commits = 0;
    const owner = createPluginSettingsOwner({
      owner: testAuthority(),
      storageRoot: await tempRoot("plugin-settings-commit-failure-"),
      onPrivateStorageCommit() {
        commits += 1;
        if (commits === 1) return delivery.promise;
        throw new Error("Notification failed");
      },
    });
    const first = await owner.writePrivateStorage(binding, { ...workspaceCall, values: { first: 1 } });
    const second = await owner.writePrivateStorage(binding, { ...workspaceCall, values: { second: 2 } });
    delivery.reject(new Error("Notification rejected"));
    assert.equal(first.status, "ok");
    assert.equal(second.status, "ok");
    assert.equal(commits, 2);
    assert.deepEqual((await owner.readPrivateStorage(binding, workspaceCall)).values, { first: 1, second: 2 });
  });

  it("counts accepted no-op updates that still atomically replace the document", async () => {
    let commits = 0;
    const owner = createPluginSettingsOwner({
      owner: testAuthority(),
      storageRoot: await tempRoot("plugin-settings-commit-no-op-"),
      onPrivateStorageCommit() {
        commits += 1;
      },
    });
    await owner.writePrivateStorage(binding, { ...workspaceCall, values: { flag: true } });
    await owner.writePrivateStorage(binding, { ...workspaceCall, values: { flag: true } });
    await owner.writePrivateStorage(binding, { ...workspaceCall, clear: ["missing"], values: {} });
    assert.deepEqual((await owner.readPrivateStorage(binding, workspaceCall)).values, { flag: true });
    assert.equal(commits, 3);
  });

  it("does not signal preparation or authorization rejection or a failed atomic replacement", async () => {
    const storageRoot = await tempRoot("plugin-settings-commit-rejected-");
    const documentPath = documentPathOf(storageRoot);
    const commits: PluginPrivateStorageCommit[] = [];
    const authority = testAuthority({ denyAfterPrepare: true });
    const owner = createPluginSettingsOwner({
      owner: authority,
      storageRoot,
      onPrivateStorageCommit(commit) {
        commits.push(commit);
      },
    });
    await assert.rejects(owner.writePrivateStorage(binding, { ...workspaceCall, values: { "": true } }), {
      code: "plugin_settings_invalid_value",
    });
    const call = { ...workspaceCall, values: { flag: true } };
    await assert.rejects(owner.writePrivateStorage(binding, call), /plugin_authority_scope/);
    await assert.rejects(readFile(documentPath), { code: "ENOENT" });

    authority.commit = testAuthority().commit;
    // 锁内读取完成后再创建同名目录，让后续原子替换确实失败。
    authority.authorize = () => mkdir(documentPath);
    await assert.rejects(owner.writePrivateStorage(binding, call), { code: "plugin_settings_storage_failed" });
    assert.deepEqual(commits, []);
  });

  it("does not write or signal when the binding is revoked while waiting for the document lock", async () => {
    const root = await tempRoot("plugin-settings-revoke-locked-");
    const documentPath = documentPathOf(root);
    const commits: PluginPrivateStorageCommit[] = [];
    const locked = Promise.withResolvers<void>();
    const unlock = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    let revoked = false;
    const authority: PluginSettingsOwnerPort<typeof binding> = {
      ...testAuthority<typeof binding>(),
      async authorize() {
        if (revoked) throw new Error("plugin_authority_revoked");
      },
      async commit(_binding, { prepare, write }) {
        const pending = write(await prepare());
        writeStarted.resolve();
        return pending;
      },
    };
    const owner = createPluginSettingsOwner({
      owner: authority,
      storageRoot: root,
      onPrivateStorageCommit(commit) {
        commits.push(commit);
      },
    });
    const holding = withFileLock(documentPath, async () => {
      locked.resolve();
      await unlock.promise;
    });
    await locked.promise;
    const writing = owner.writePrivateStorage(binding, { ...workspaceCall, values: { draft: "x" } });
    await writeStarted.promise;
    revoked = true;
    unlock.resolve();
    await assert.rejects(writing, /plugin_authority_revoked/);
    await holding;
    await assert.rejects(readFile(documentPath), { code: "ENOENT" });
    assert.deepEqual(commits, []);
  });

  it("serializes concurrent read-modify-write so no key is lost", async () => {
    const root = await tempRoot("plugin-settings-rMW-");
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence: fakePersistence(),
      storageRoot: root,
    });

    const keys = Array.from({ length: 8 }, (_value, index) => `k${index}`);
    const receipts = await Promise.all(
      keys.map((key) =>
        owner.writePrivateStorage(binding, {
          scope: "workspace",
          target: workspaceTarget,
          values: { [key]: key },
        }),
      ),
    );
    assert.equal(receipts.length, keys.length);

    const view = await owner.readPrivateStorage(binding, {
      scope: "workspace",
      target: workspaceTarget,
    });
    assert.deepEqual(Object.keys(view.values).sort(), keys.sort());

    // 文档本身是普通 JSON：不额外造状态文件。
    const location = resolvePluginPrivateStorageLocation({
      pluginId: "demo@market",
      scope: "workspace",
      storageRoot: root,
      workspaceKey: "remote:abc",
    });
    const raw = JSON.parse(await readFile(location.documentPath, "utf-8"));
    assert.deepEqual(Object.keys(raw).sort(), keys.sort());
  });

  it("keeps user and workspace private storage apart", async () => {
    const root = await tempRoot("plugin-settings-isolation-");
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence: fakePersistence(),
      storageRoot: root,
    });
    await owner.writePrivateStorage(binding, {
      scope: "workspace",
      target: workspaceTarget,
      values: { note: "workspace" },
    });
    await owner.writePrivateStorage(binding, {
      scope: "user",
      target: userTarget,
      values: { note: "user" },
    });
    const workspaceView = await owner.readPrivateStorage(binding, {
      scope: "workspace",
      target: workspaceTarget,
    });
    const userView = await owner.readPrivateStorage(binding, {
      scope: "user",
      target: userTarget,
    });
    assert.deepEqual(workspaceView.values, { note: "workspace" });
    assert.deepEqual(userView.values, { note: "user" });
  });

  it("round-trips an own key such as __proto__ instead of dropping it", async () => {
    const root = await tempRoot("plugin-settings-proto-storage-");
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence: fakePersistence(),
      storageRoot: root,
    });
    const values = JSON.parse('{"__proto__":"x","keep":"a"}') as PluginOptionValues;
    await owner.writePrivateStorage(binding, { scope: "user", target: userTarget, values });

    const view = await owner.readPrivateStorage(binding, { scope: "user", target: userTarget });
    assert.deepEqual(Object.keys(view.values).sort(), ["__proto__", "keep"]);
    assert.equal(Object.getOwnPropertyDescriptor(view.values, "__proto__")?.value, "x");
    const location = resolvePluginPrivateStorageLocation({
      pluginId: "demo@market",
      scope: "user",
      storageRoot: root,
      workspaceKey: "/work/a",
    });
    const raw = JSON.parse(await readFile(location.documentPath, "utf-8")) as Record<string, unknown>;
    assert.equal(Object.getOwnPropertyDescriptor(raw, "__proto__")?.value, "x");

    await owner.writePrivateStorage(binding, {
      clear: ["__proto__"],
      scope: "user",
      target: userTarget,
      values: {},
    });
    const cleared = await owner.readPrivateStorage(binding, { scope: "user", target: userTarget });
    assert.deepEqual(cleared.values, { keep: "a" });
  });

  it("applies clear keys inside the same serialized write", async () => {
    const root = await tempRoot("plugin-settings-clear-");
    const owner = createOwner({
      credentials: fakeCredentials(),
      persistence: fakePersistence(),
      storageRoot: root,
    });
    await owner.writePrivateStorage(binding, {
      scope: "user",
      target: userTarget,
      values: { keep: "a", drop: "b" },
    });
    const receipt = await owner.writePrivateStorage(binding, {
      scope: "user",
      target: userTarget,
      clear: ["drop"],
      values: { added: "c" },
    });
    assert.deepEqual(receipt.appliedKeys, ["added"]);
    const view = await owner.readPrivateStorage(binding, {
      scope: "user",
      target: userTarget,
    });
    assert.deepEqual(view.values, { added: "c", keep: "a" });
  });
});

describe("plugin settings owner without the config layer", () => {
  /** runner 侧装配只装私有存储：没有配置持久化端口，也没有清单 schema。 */
  function createPrivateStorageOnlyOwner(storageRoot: string) {
    return createPluginSettingsOwner<{ id: string }>({
      owner: testAuthority<{ id: string }>(),
      storageRoot,
    });
  }

  it("reads and writes private storage without any config port", async () => {
    const root = await tempRoot("plugin-settings-private-only-");
    const owner = createPrivateStorageOnlyOwner(root);
    const receipt = await owner.writePrivateStorage(binding, {
      scope: "workspace",
      target: workspaceTarget,
      values: { note: "draft" },
    });
    assert.deepEqual(receipt.appliedKeys, ["note"]);
    const view = await owner.readPrivateStorage(binding, {
      scope: "workspace",
      target: workspaceTarget,
    });
    assert.deepEqual(view.values, { note: "draft" });
  });

  it("fails the config paths with an explicit code instead of falling back to a second store", async () => {
    const root = await tempRoot("plugin-settings-private-only-config-");
    const owner = createPrivateStorageOnlyOwner(root);
    await assert.rejects(
      () => owner.read(binding, { scope: "user", target: userTarget }),
      (error: unknown) =>
        error instanceof PluginSettingsError &&
        error.code === "plugin_settings_schema_unavailable",
    );
    await assert.rejects(
      () =>
        owner.writeBatch(binding, {
          clearKeys: [],
          clearSensitiveKeys: [],
          scope: "user",
          sensitive: {},
          target: userTarget,
          values: { region: "eu" },
        }),
      (error: unknown) =>
        error instanceof PluginSettingsError &&
        error.code === "plugin_settings_schema_unavailable",
    );
  });
});
