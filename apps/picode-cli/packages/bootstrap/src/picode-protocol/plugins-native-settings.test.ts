import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { zcodeProtocolMethods, type ZCodePluginInfo } from "@picode/shared";
import { PLUGIN_SETTINGS_VERSION_KEY } from "@picode/adapters/plugins";
import { ZCodeProtocolAgentServer } from "./server.js";

/**
 * 列表/设置抽屉 DTO 与 configure 的接线（task 4.1 的人类配置切片）。
 * 用真实 storage / config / 凭据文件跑一遍，不 mock 设置 owner。
 */

const roots: string[] = [];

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

async function readJsonFile(path: string): Promise<Record<string, unknown>> {
  if (!existsSync(path)) return {};
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

interface Harness {
  configPath: string;
  credentialsPath: string;
  dispose(): Promise<void>;
  server: ZCodeProtocolAgentServer;
  workspace: { workspaceIdentity: string; workspaceKey: string; workspacePath: string };
}

async function createHarness(): Promise<Harness> {
  const root = await tempDir("picode-native-dto-");
  const previous = {
    home: process.env.HOME,
    storage: process.env.ZCODE_STORAGE_DIR,
    userProfile: process.env.USERPROFILE,
  };
  process.env.HOME = join(root, "home");
  process.env.USERPROFILE = join(root, "home");
  process.env.ZCODE_STORAGE_DIR = join(root, "storage");
  const workspacePath = join(root, "workspace");
  await mkdir(workspacePath, { recursive: true });
  const server = new ZCodeProtocolAgentServer({
    createZCodeApp() {
      assert.fail("Plugin configuration must not create a legacy app");
    },
  });
  return {
    configPath: join(root, "home", ".PiCode", "cli", "config.json"),
    credentialsPath: join(root, "home", ".PiCode", "v2", "credentials.json"),
    async dispose() {
      await server.shutdown();
      server.disposeProjections();
      for (const [key, value] of [
        ["HOME", previous.home],
        ["USERPROFILE", previous.userProfile],
        ["ZCODE_STORAGE_DIR", previous.storage],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
    server,
    workspace: {
      workspaceIdentity: `identity-${root}`,
      workspaceKey: `identity-${root}`,
      workspacePath,
    },
  };
}

after(async () => {
  for (const root of roots) await rm(root, { force: true, recursive: true });
});

async function listPlugins(
  harness: Harness,
  configScope?: "user" | "workspace",
): Promise<ZCodePluginInfo[]> {
  const response = await harness.server.handleMessage({
    id: 1,
    jsonrpc: "2.0",
    method: zcodeProtocolMethods.pluginsList,
    params: {
      workspace: harness.workspace,
      ...(configScope ? { configScope } : {}),
    },
  });
  assert.ok(response && "result" in response, JSON.stringify(response));
  return (response.result as { plugins: ZCodePluginInfo[] }).plugins;
}

async function requirePlugin(harness: Harness, pluginId: string): Promise<ZCodePluginInfo> {
  const plugin = (await listPlugins(harness)).find((item) => item.id === pluginId);
  assert.ok(plugin, `plugin ${pluginId} in list`);
  return plugin;
}

test("native settings plugin saves through the owner and lists no secrets or defaults", async () => {
  const harness = await createHarness();
  try {
    const sourceRoot = await writePluginDir(await tempDir("picode-native-dto-source-"), {
      name: "native-sample",
      userConfig: {
        apiKey: { sensitive: true, type: "string" },
        region: { default: "global", type: "string" },
      },
      version: "1.0.0",
    });
    const installed = await harness.server.handleMessage({
      id: 2,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsInstallLocal,
      params: { path: sourceRoot, workspace: harness.workspace },
    });
    assert.ok(installed && "result" in installed, JSON.stringify(installed));
    const pluginId = "native-sample@picode-local";

    const initial = await requirePlugin(harness, pluginId);
    assert.equal(initial.configuredOptions, undefined);
    assert.deepEqual(Object.keys(initial.userConfig ?? {}).toSorted(), ["apiKey", "region"]);

    const configured = await harness.server.handleMessage({
      id: 3,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsConfigure,
      params: {
        options: { apiKey: "sk-live", region: "us" },
        pluginId,
        credentialOptionKeys: ["apiKey"],
        workspace: harness.workspace,
      },
    });
    assert.ok(configured && "result" in configured, JSON.stringify(configured));

    const saved = await readJsonFile(harness.configPath);
    const savedOptions = (
      saved.plugins as { options?: Record<string, Record<string, unknown>> } | undefined
    )?.options?.[pluginId];
    assert.deepEqual(savedOptions, { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "us" });
    assert.equal(JSON.stringify(saved).includes("sk-live"), false);
    const credentials = await readJsonFile(harness.credentialsPath);
    assert.equal(typeof credentials[`plugin-settings:${pluginId}:user:apiKey`], "string");
    assert.equal(JSON.stringify(credentials).includes("sk-live"), false);

    // DTO 只给已保存的非敏感值与逐键来源：没有敏感值、没有清单默认值、没有宿主键。
    const after = await requirePlugin(harness, pluginId);
    assert.deepEqual(after.configuredOptions, { region: "us" });
    assert.deepEqual(after.optionSources, { apiKey: "user", region: "user" });

    // 已打开的抽屉认为 region 敏感，但当前安装声明已不再敏感。
    const staleSchema = await harness.server.handleMessage({
      id: 6,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsConfigure,
      params: {
        options: { apiKey: "synthetic-next-token", region: "synthetic-former-secret" },
        pluginId,
        credentialOptionKeys: ["apiKey", "region"],
        workspace: harness.workspace,
      },
    });
    assert.ok(staleSchema && "error" in staleSchema);
    assert.deepEqual(await readJsonFile(harness.configPath), saved);
    assert.deepEqual(await readJsonFile(harness.credentialsPath), credentials);

    // dryRun 不写盘。
    const dryRun = await harness.server.handleMessage({
      id: 4,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsConfigure,
      params: {
        dryRun: true,
        options: { region: "eu" },
        pluginId,
        workspace: harness.workspace,
      },
    });
    assert.ok(dryRun && "result" in dryRun, JSON.stringify(dryRun));
    assert.deepEqual(
      (
        (await readJsonFile(harness.configPath)).plugins as
          | { options?: Record<string, Record<string, unknown>> }
          | undefined
      )?.options?.[pluginId],
      { [PLUGIN_SETTINGS_VERSION_KEY]: 1, region: "us" },
    );
    assert.deepEqual((await requirePlugin(harness, pluginId)).configuredOptions, { region: "us" });

    // 清除敏感键只删凭据，不动其它键。
    const cleared = await harness.server.handleMessage({
      id: 5,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsConfigure,
      params: {
        clearOptionKeys: ["apiKey"],
        options: {},
        pluginId,
        workspace: harness.workspace,
      },
    });
    assert.ok(cleared && "result" in cleared, JSON.stringify(cleared));
    const clearedCredentials = await readJsonFile(harness.credentialsPath);
    assert.equal(clearedCredentials[`plugin-settings:${pluginId}:user:apiKey`], undefined);
    const clearedInfo = await requirePlugin(harness, pluginId);
    assert.deepEqual(clearedInfo.configuredOptions, { region: "us" });
    assert.deepEqual(clearedInfo.optionSources, { region: "user" });
  } finally {
    await harness.dispose();
  }
});

test("plugins with MCP declarations keep the legacy plaintext DTO and config path", async () => {
  const harness = await createHarness();
  try {
    const sourceRoot = await writePluginDir(await tempDir("picode-mcp-dto-source-"), {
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
    const installed = await harness.server.handleMessage({
      id: 2,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsInstallLocal,
      params: { path: sourceRoot, workspace: harness.workspace },
    });
    assert.ok(installed && "result" in installed, JSON.stringify(installed));
    const pluginId = "mcp-sample@picode-local";

    const before = await readJsonFile(harness.configPath);
    const guarded = await harness.server.handleMessage({
      id: 6,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsConfigure,
      params: {
        options: { device: "uncommitted", token: "synthetic-token" },
        pluginId,
        credentialOptionKeys: ["token"],
        workspace: harness.workspace,
      },
    });
    assert.ok(guarded && "error" in guarded);
    assert.match(JSON.stringify(guarded.error), /credential storage is unavailable/u);
    assert.deepEqual(await readJsonFile(harness.configPath), before);

    const configured = await harness.server.handleMessage({
      id: 3,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsConfigure,
      params: {
        options: { device: "Pixel", token: "sk-plain" },
        pluginId,
        workspace: harness.workspace,
      },
    });
    assert.ok(configured && "result" in configured, JSON.stringify(configured));

    const saved = await readJsonFile(harness.configPath);
    const savedOptions = (
      saved.plugins as { options?: Record<string, Record<string, unknown>> } | undefined
    )?.options?.[pluginId];
    // 旧路径原样保留：明文写配置、不写信封版本、不碰凭据。
    assert.deepEqual(savedOptions, { device: "Pixel", token: "sk-plain" });
    assert.equal(JSON.stringify(saved).includes(PLUGIN_SETTINGS_VERSION_KEY), false);
    assert.equal(existsSync(harness.credentialsPath), false);

    // 列表 DTO 的既有遮蔽不变：sensitive 字段不进 configuredOptions，逐键来源照旧给出。
    const info = await requirePlugin(harness, pluginId);
    assert.deepEqual(info.configuredOptions, { device: "Pixel" });
    assert.deepEqual(info.optionSources, { device: "user", token: "user" });
  } finally {
    await harness.dispose();
  }
});
