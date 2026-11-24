import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { createConfig } from "@picode/adapters/config";
import { createSharedZCodeCredentialStore } from "@picode/adapters/auth";
import { listInstalledPluginRecords } from "@picode/adapters/plugins";
import { PLUGIN_SETTINGS_VERSION_KEY } from "@picode/adapters/plugins";
import {
  configureZCodePlugin,
  installZCodeLocalPlugin,
  projectZCodePluginSettings,
  resetZCodePluginConfig,
  resolveZCodePlugins,
} from "./plugins.js";

const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function tempDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function writePluginDir(root: string, manifest: Record<string, unknown>): Promise<string> {
  await mkdir(join(root, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(root, ".picode-plugin", "plugin.json"),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
  return root;
}

interface Fixture {
  configPath: string;
  credentialsPath: string;
  credentialStore: ReturnType<typeof createSharedZCodeCredentialStore>;
  options: Parameters<typeof installZCodeLocalPlugin>[0];
  root: string;
  storageRoot: string;
}

/** 每个用例都用自己的 storage/config/凭据/workspace，绝不读写真实用户目录。 */
async function isolatedFixture(): Promise<Fixture> {
  const root = await tempDir("picode-native-settings-");
  const workspace = join(root, "workspace");
  const configPath = join(root, "config.json");
  const credentialsPath = join(root, "credentials.json");
  const storageRoot = join(root, "plugins");
  await mkdir(workspace, { recursive: true });
  return {
    configPath,
    credentialStore: createSharedZCodeCredentialStore({ filePath: credentialsPath }),
    credentialsPath,
    options: {
      env: {},
      pluginStorageRoot: storageRoot,
      userConfigPath: configPath,
      workingDirectory: workspace,
    },
    root,
    storageRoot,
  };
}

async function readJsonFile(path: string): Promise<Record<string, unknown>> {
  if (!existsSync(path)) return {};
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

function savedOptions(
  config: Record<string, unknown>,
  pluginId: string,
): Record<string, unknown> | undefined {
  const plugins = config.plugins as { options?: Record<string, Record<string, unknown>> } | undefined;
  return plugins?.options?.[pluginId];
}

async function nativePluginId(fixture: Fixture, name: string): Promise<string> {
  const records = listInstalledPluginRecords(fixture.storageRoot);
  const record = records.find((item) => item.name === name);
  assert.ok(record, `install record for ${name}`);
  return record.id;
}

async function project(fixture: Fixture, pluginId: string, scope: "user" | "workspace") {
  const workspacePath = fixture.options.workingDirectory;
  assert.ok(workspacePath);
  const configResult = createConfig({
    env: {},
    userConfigPath: fixture.configPath,
    workingDirectory: workspacePath,
  });
  const outcome = resolveZCodePlugins({ ...fixture.options, configResult });
  const plugin = outcome.plugins.find((item) => item.id === pluginId);
  assert.ok(plugin, `resolved plugin ${pluginId}`);
  return projectZCodePluginSettings({
    ...fixture.options,
    configResult,
    credentialStore: fixture.credentialStore,
    diagnostics: outcome.diagnostics,
    installRecords: listInstalledPluginRecords(fixture.storageRoot),
    plugin,
    plugins: outcome.plugins,
    pluginStorageRoot: fixture.storageRoot,
    scope,
    workingDirectory: workspacePath,
    workspacePath,
  });
}

const NATIVE_MANIFEST = {
  name: "native-sample",
  userConfig: {
    apiKey: { sensitive: true, type: "string" },
    channel: { default: "stable", type: "string" },
    region: { default: "global", type: "string" },
    retries: { type: "number" },
  },
  version: "1.0.0",
};

describe("native plugin settings routing", () => {
  it("saves declared settings through the owner and credential store in one commit", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-native-source-"), {
      ...NATIVE_MANIFEST,
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "native-sample");

    await configureZCodePlugin({
      ...fixture.options,
      clearOptionKeys: [],
      credentialStore: fixture.credentialStore,
      options: { apiKey: "sk-live", region: "us" },
      pluginId,
    });

    const config = await readJsonFile(fixture.configPath);
    assert.deepEqual(savedOptions(config, pluginId), {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "us",
    });
    // 敏感值只进凭据：配置文件连明文片段都不出现。
    assert.equal(JSON.stringify(config).includes("sk-live"), false);
    const credentials = await readJsonFile(fixture.credentialsPath);
    const credentialKey = `plugin-settings:${pluginId}:user:apiKey`;
    assert.equal(typeof credentials[credentialKey], "string");
    assert.equal(JSON.stringify(credentials).includes("sk-live"), false);
  });

  it("applies values, clears and sensitive writes of one save together", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-native-source-"), {
      ...NATIVE_MANIFEST,
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "native-sample");

    await configureZCodePlugin({
      ...fixture.options,
      credentialStore: fixture.credentialStore,
      options: { apiKey: "sk-first", region: "eu", retries: 2 },
      pluginId,
    });
    await configureZCodePlugin({
      ...fixture.options,
      clearOptionKeys: ["retries"],
      credentialStore: fixture.credentialStore,
      options: { apiKey: "sk-second", region: "us" },
      pluginId,
    });

    const config = await readJsonFile(fixture.configPath);
    assert.deepEqual(savedOptions(config, pluginId), {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "us",
    });
    const credentials = await readJsonFile(fixture.credentialsPath);
    const storedSecret = credentials[`plugin-settings:${pluginId}:user:apiKey`];
    assert.equal(typeof storedSecret, "string");
    assert.notEqual(storedSecret, "sk-second");
    // 旧值已被同一提交覆盖：凭据里只有一份，且不是旧明文。
    assert.equal(JSON.stringify(credentials).includes("sk-first"), false);
    assert.equal(JSON.stringify(credentials).includes("sk-second"), false);

    await configureZCodePlugin({
      ...fixture.options,
      clearOptionKeys: ["apiKey"],
      credentialStore: fixture.credentialStore,
      options: {},
      pluginId,
    });
    const cleared = await readJsonFile(fixture.credentialsPath);
    assert.equal(cleared[`plugin-settings:${pluginId}:user:apiKey`], undefined);
    assert.deepEqual(savedOptions(await readJsonFile(fixture.configPath), pluginId), {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "us",
    });
  });

  it("writes nothing for a dry run", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-native-source-"), {
      ...NATIVE_MANIFEST,
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "native-sample");
    const before = await readJsonFile(fixture.configPath);

    await configureZCodePlugin({
      ...fixture.options,
      clearOptionKeys: [],
      credentialStore: fixture.credentialStore,
      dryRun: true,
      options: { apiKey: "sk-live", region: "us" },
      pluginId,
    });

    assert.deepEqual(await readJsonFile(fixture.configPath), before);
    assert.equal(existsSync(fixture.credentialsPath), false);
  });

  it("projects saved non-sensitive values with their source and no secrets or defaults", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-native-source-"), {
      ...NATIVE_MANIFEST,
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "native-sample");
    await configureZCodePlugin({
      ...fixture.options,
      credentialStore: fixture.credentialStore,
      options: { apiKey: "sk-live", region: "us" },
      pluginId,
    });

    // 值只含已保存的非敏感项；来源含敏感键（抽屉靠它显示归属与清除）；
    // `channel` 只有清单默认值，不被当成已保存值。
    const projection = await project(fixture, pluginId, "user");
    assert.deepEqual(projection, {
      configuredOptions: { region: "us" },
      optionSources: { apiKey: "user", region: "user" },
    });
  });

  it("does not hand out a plaintext secret that still waits for migration", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-native-source-"), {
      ...NATIVE_MANIFEST,
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "native-sample");
    // 存量明文（旧入口或手改）：读取不交出任何值，用户可在设置界面保存完成迁移。
    const legacy = await readJsonFile(fixture.configPath);
    const plugins = (legacy.plugins ?? {}) as Record<string, unknown>;
    plugins.options = { [pluginId]: { apiKey: "sk-legacy", region: "eu" } };
    await writeFile(
      fixture.configPath,
      JSON.stringify({ ...legacy, plugins }, null, 2),
      "utf8",
    );

    const projection = await project(fixture, pluginId, "user");
    assert.deepEqual(projection, { configuredOptions: {}, optionSources: {} });

    // 设置界面的保存（即使没有新值）是完成迁移的出口：明文进凭据、配置只留非敏感值。
    await configureZCodePlugin({
      ...fixture.options,
      credentialStore: fixture.credentialStore,
      options: {},
      pluginId,
    });
    assert.deepEqual(savedOptions(await readJsonFile(fixture.configPath), pluginId), {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "eu",
    });
    const credentials = await readJsonFile(fixture.credentialsPath);
    assert.equal(typeof credentials[`plugin-settings:${pluginId}:user:apiKey`], "string");
    assert.deepEqual(await project(fixture, pluginId, "user"), {
      configuredOptions: { region: "eu" },
      optionSources: { apiKey: "user", region: "user" },
    });
  });

  it("keeps the legacy plaintext path for plugins that declare MCP servers", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-mcp-source-"), {
      mcpServers: {
        app: {
          args: ["server.mjs"],
          command: "node",
          env: { DEFAULT_DEVICE: "${user_config.device}" },
        },
      },
      name: "mcp-sample",
      userConfig: {
        device: { default: "iPhone", type: "string" },
        token: { sensitive: true, type: "string" },
      },
      version: "1.0.0",
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "mcp-sample");

    await configureZCodePlugin({
      ...fixture.options,
      clearOptionKeys: [],
      // 旧入口没有凭据概念：声明为 sensitive 的值也照旧明文写配置。
      credentialStore: fixture.credentialStore,
      options: { device: "Pixel", token: "sk-plain" },
      pluginId,
    });

    const config = await readJsonFile(fixture.configPath);
    assert.deepEqual(savedOptions(config, pluginId), { device: "Pixel", token: "sk-plain" });
    assert.equal(JSON.stringify(config).includes(PLUGIN_SETTINGS_VERSION_KEY), false);
    assert.equal(existsSync(fixture.credentialsPath), false);

    // 读取仍是旧投影：不接管就不返回新口径的视图。
    assert.equal(await project(fixture, pluginId, "user"), undefined);
  });

  it("keeps the legacy path when the MCP declaration cannot be read", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-broken-mcp-source-"), {
      name: "broken-mcp-sample",
      userConfig: { region: { type: "string" } },
      version: "1.0.0",
    });
    // 读不出来的 .mcp.json：声明集合为空且有 error 诊断，必须 fail closed 回旧路径。
    await writeFile(join(sourceRoot, ".mcp.json"), "{ not json", "utf8");
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "broken-mcp-sample");

    await configureZCodePlugin({
      ...fixture.options,
      clearOptionKeys: [],
      credentialStore: fixture.credentialStore,
      options: { region: "us" },
      pluginId,
    });

    const config = await readJsonFile(fixture.configPath);
    assert.deepEqual(savedOptions(config, pluginId), { region: "us" });
    assert.equal(JSON.stringify(config).includes(PLUGIN_SETTINGS_VERSION_KEY), false);
  });

  it("keeps user values and other workspaces out of a workspace override", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-native-source-"), {
      ...NATIVE_MANIFEST,
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "native-sample");
    const workspacePath = fixture.options.workingDirectory;
    assert.ok(workspacePath);

    await configureZCodePlugin({
      ...fixture.options,
      credentialStore: fixture.credentialStore,
      options: { region: "eu" },
      pluginId,
    });
    await configureZCodePlugin({
      ...fixture.options,
      credentialStore: fixture.credentialStore,
      options: { region: "us" },
      pluginId,
      scope: "workspace",
    });

    // 两层视图各自回答自己的值与来源；写工作区不改用户默认值。
    assert.deepEqual(await project(fixture, pluginId, "user"), {
      configuredOptions: { region: "eu" },
      optionSources: { region: "user" },
    });
    assert.deepEqual(await project(fixture, pluginId, "workspace"), {
      configuredOptions: { region: "us" },
      optionSources: { region: "workspace" },
    });
    assert.deepEqual(savedOptions(await readJsonFile(fixture.configPath), pluginId), {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "eu",
    });

    // 另一个工作区没有覆盖：同一插件在那里仍读用户默认值。
    const otherWorkspace = join(fixture.root, "workspace-b");
    await mkdir(otherWorkspace, { recursive: true });
    const otherConfig = createConfig({
      env: {},
      userConfigPath: fixture.configPath,
      workingDirectory: otherWorkspace,
    });
    const otherOutcome = resolveZCodePlugins({ ...fixture.options, configResult: otherConfig });
    const otherPlugin = otherOutcome.plugins.find((item) => item.id === pluginId);
    assert.ok(otherPlugin);
    assert.deepEqual(
      await projectZCodePluginSettings({
        ...fixture.options,
        configResult: otherConfig,
        credentialStore: fixture.credentialStore,
        diagnostics: otherOutcome.diagnostics,
        installRecords: listInstalledPluginRecords(fixture.storageRoot),
        plugin: otherPlugin,
        plugins: otherOutcome.plugins,
        pluginStorageRoot: fixture.storageRoot,
        scope: "workspace",
        workingDirectory: otherWorkspace,
        workspacePath: otherWorkspace,
      }),
      { configuredOptions: { region: "eu" }, optionSources: { region: "user" } },
    );
  });

  it("keeps the legacy path for the retired MCP-carried ask form", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-legacy-ask-source-"), {
      contributions: {
        entries: [
          { id: "legacy-ask", kind: "ask", required: true, server: "app", version: 1 },
        ],
        schemaVersion: 1,
      },
      name: "legacy-ask-sample",
      userConfig: { region: { type: "string" } },
      version: "1.0.0",
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "legacy-ask-sample");

    await configureZCodePlugin({
      ...fixture.options,
      clearOptionKeys: [],
      credentialStore: fixture.credentialStore,
      options: { region: "us" },
      pluginId,
    });

    // 退役的 ask v1 留下 error 诊断：不接管，按旧路径明文写配置。
    const config = await readJsonFile(fixture.configPath);
    assert.deepEqual(savedOptions(config, pluginId), { region: "us" });
    assert.equal(JSON.stringify(config).includes(PLUGIN_SETTINGS_VERSION_KEY), false);
    assert.equal(await project(fixture, pluginId, "user"), undefined);
  });

  it("keeps workspace reset semantics: only the enable override is removed", async () => {
    const fixture = await isolatedFixture();
    const sourceRoot = await writePluginDir(await tempDir("picode-native-source-"), {
      ...NATIVE_MANIFEST,
    });
    await installZCodeLocalPlugin({ ...fixture.options, path: sourceRoot });
    const pluginId = await nativePluginId(fixture, "native-sample");
    const workspacePath = fixture.options.workingDirectory;
    assert.ok(workspacePath);
    const workspaceConfigPath = join(workspacePath, ".PiCode", "config.json");

    await configureZCodePlugin({
      ...fixture.options,
      credentialStore: fixture.credentialStore,
      options: { region: "us" },
      pluginId,
      scope: "workspace",
    });
    assert.deepEqual(savedOptions(await readJsonFile(workspaceConfigPath), pluginId), {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "us",
    });

    await resetZCodePluginConfig({ ...fixture.options, pluginId, scope: "workspace" });

    const workspaceConfig = await readJsonFile(workspaceConfigPath);
    const enabled = (workspaceConfig.plugins as { enabledPlugins?: Record<string, boolean> })
      .enabledPlugins?.[pluginId];
    assert.equal(enabled, undefined);
    assert.deepEqual(savedOptions(workspaceConfig, pluginId), {
      [PLUGIN_SETTINGS_VERSION_KEY]: 1,
      region: "us",
    });
  });
});