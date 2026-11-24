import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { createSharedZCodeCredentialStore } from "../../auth/shared-credentials.js";
import { PLUGIN_SETTINGS_VERSION_KEY, PluginSettingsError } from "./contract.js";
import { createPluginSettingsCredentialPort } from "./credential.js";
import { createFilePluginSettingsPersistence } from "./persistence.js";
import { createPluginSettingsOwner } from "./owner.js";
import { createPluginMetadataSettingsSchemaSource, pluginSettingsCredentialKey } from "./schema.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function workspace(prefix: string): Promise<{ home: string; root: string }> {
  const home = await mkdtemp(join(tmpdir(), `${prefix}-home-`));
  const root = await mkdtemp(join(tmpdir(), `${prefix}-ws-`));
  roots.push(home, root);
  return { home, root };
}

const PLUGIN_ID = "demo@market";
const binding = { id: "binding" };
const target = { pluginId: PLUGIN_ID, workspacePath: "/work/a" };

/**
 * 端到端：真实的既有配置文件持久化 + 真实的 shared credential store。
 * 目的不是再验一遍顺序，而是证明迁过去的键在真凭据存储里合法、被加密，配置里不再有明文。
 */
describe("plugin settings legacy plaintext migration over real stores", () => {
  it("clears only the requested credential and migrates the other legacy secret", async () => {
    const ws = await workspace("plugin-migration-clear-one");
    const userConfigPath = join(ws.home, "config.json");
    await writeFile(
      userConfigPath,
      JSON.stringify({
        plugins: { options: { [PLUGIN_ID]: { apiKey: "legacy-one", token: "legacy-two" } } },
      }),
    );
    const store = createSharedZCodeCredentialStore({
      env: { ZCODE_CREDENTIAL_SECRET: "plugin-settings-test-secret" },
      filePath: join(ws.home, "credentials.json"),
    });
    const owner = createPluginSettingsOwner<typeof binding>({
      credentials: createPluginSettingsCredentialPort(store),
      owner: {
        authorize: () => undefined,
        commit: async (_binding, input) => input.write(await input.prepare()),
        deliver: async (_binding, input) => input.produce(),
      },
      persistence: createFilePluginSettingsPersistence({
        userConfigPath,
        workingDirectory: ws.root,
      }),
      schema: createPluginMetadataSettingsSchemaSource([
        {
          id: PLUGIN_ID,
          userConfig: {
            apiKey: { type: "string", sensitive: true },
            token: { type: "string", sensitive: true },
          },
        },
      ]),
      storageRoot: ws.root,
    });
    const credential = (key: string) =>
      pluginSettingsCredentialKey({ key, pluginId: PLUGIN_ID, scope: "user" });
    await store.save(credential("apiKey"), "saved-one");

    await owner.clearSensitive(binding, { key: "apiKey", scope: "user", target });

    assert.equal(await store.load(credential("apiKey")), null);
    assert.equal(await store.load(credential("token")), "legacy-two");
    assert.deepEqual(
      JSON.parse(await readFile(userConfigPath, "utf8")).plugins.options[PLUGIN_ID],
      {
        [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      },
    );
  });

  it("moves a plaintext secret from the config file into the encrypted credential file", async () => {
    const ws = await workspace("plugin-migration-e2e");
    const userConfigPath = join(ws.home, "user", "config.json");
    await mkdir(join(ws.home, "user"), { recursive: true });
    await writeFile(
      userConfigPath,
      JSON.stringify({
        plugins: { options: { [PLUGIN_ID]: { apiKey: "sk-legacy", region: "eu" } } },
      }),
      "utf-8",
    );
    const credentialPath = join(ws.home, "credentials.json");
    const store = createSharedZCodeCredentialStore({
      env: { ZCODE_CREDENTIAL_SECRET: "plugin-settings-test-secret" },
      filePath: credentialPath,
    });
    const owner = createPluginSettingsOwner<typeof binding>({
      credentials: createPluginSettingsCredentialPort(store),
      owner: {
        authorize: () => undefined,
        commit: async (_binding, input) => input.write(await input.prepare()),
        deliver: async (_binding, input) => input.produce(),
      },
      persistence: createFilePluginSettingsPersistence({
        env: {},
        userConfigPath,
        workingDirectory: ws.root,
      }),
      schema: createPluginMetadataSettingsSchemaSource([
        {
          id: PLUGIN_ID,
          userConfig: {
            apiKey: { type: "string", sensitive: true },
            region: { type: "string", default: "global" },
          },
        },
      ]),
      storageRoot: ws.root,
    });

    // 未迁移时读取 fail closed：不交出字段，也不改任何文件。
    const pending = await owner.read(binding, { scope: "user", target });
    assert.equal(pending.status, "migration_failed");
    assert.ok(!JSON.stringify(pending).includes("sk-legacy"));
    assert.match(await readFile(userConfigPath, "utf-8"), /sk-legacy/);

    const receipt = await owner.write(binding, {
      scope: "user",
      target,
      values: { region: "us" },
    });
    assert.equal(receipt.status, "ok");

    const configText = await readFile(userConfigPath, "utf-8");
    assert.ok(!configText.includes("sk-legacy"));
    assert.deepEqual(JSON.parse(configText).plugins.options[PLUGIN_ID], {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "us",
    });

    // 明文只存在加密后的凭据文件里：文件文本看不到，凭据端口能读回同一值。
    const credentialKey = pluginSettingsCredentialKey({
      key: "apiKey",
      pluginId: PLUGIN_ID,
      scope: "user",
    });
    const credentialText = await readFile(credentialPath, "utf-8");
    assert.ok(!credentialText.includes("sk-legacy"));
    assert.match(credentialText, /enc:v1:/);
    assert.equal(await store.load(credentialKey), "sk-legacy");

    const migrated = await owner.read(binding, { scope: "user", target });
    assert.equal(migrated.status, "ok");
    const apiKey = migrated.fields.find((field) => field.key === "apiKey");
    assert.equal(apiKey?.configured, true);
    assert.equal(apiKey?.value, undefined);
  });

  it("keeps the config plaintext when the credential file is unusable", async () => {
    const ws = await workspace("plugin-migration-e2e-fail");
    const userConfigPath = join(ws.home, "user", "config.json");
    await mkdir(join(ws.home, "user"), { recursive: true });
    const seed = { plugins: { options: { [PLUGIN_ID]: { apiKey: "sk-legacy" } } } };
    await writeFile(userConfigPath, JSON.stringify(seed), "utf-8");
    // 凭据文件位置被目录占用：既有凭据存储读/写都会失败。
    const credentialPath = join(ws.home, "credentials.json");
    await mkdir(credentialPath, { recursive: true });
    const store = createSharedZCodeCredentialStore({
      env: { ZCODE_CREDENTIAL_SECRET: "plugin-settings-test-secret" },
      filePath: credentialPath,
    });
    const owner = createPluginSettingsOwner<typeof binding>({
      credentials: createPluginSettingsCredentialPort(store),
      owner: {
        authorize: () => undefined,
        commit: async (_binding, input) => input.write(await input.prepare()),
        deliver: async (_binding, input) => input.produce(),
      },
      persistence: createFilePluginSettingsPersistence({
        env: {},
        userConfigPath,
        workingDirectory: ws.root,
      }),
      schema: createPluginMetadataSettingsSchemaSource([
        { id: PLUGIN_ID, userConfig: { apiKey: { type: "string", sensitive: true } } },
      ]),
      storageRoot: ws.root,
    });

    await assert.rejects(
      () => owner.setSensitive(binding, { scope: "user", target, key: "apiKey", value: "sk-new" }),
      (error: unknown) =>
        error instanceof PluginSettingsError &&
        error.code === "plugin_settings_migration_failed" &&
        !JSON.stringify(error.message).includes("sk-legacy"),
    );
    // fail closed：配置文件一个字节都没改，明文与旧值都还在。
    assert.deepEqual(JSON.parse(await readFile(userConfigPath, "utf-8")), seed);
    assert.equal((await owner.read(binding, { scope: "user", target })).status, "migration_failed");
  });
});
