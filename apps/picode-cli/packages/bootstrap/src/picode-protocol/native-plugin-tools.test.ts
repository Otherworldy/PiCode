import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  PICODE_LOCAL_PLUGIN_MARKETPLACE,
  readPluginCapabilityGrants,
  writePluginCapabilityGrants,
} from "@picode/adapters/plugins";
import {
  pluginMcpServerName,
  type NativePluginToolBinding,
  type PluginManifest,
} from "@picode/contracts";
import { createPiCapabilityPorts, piRuntimeMcpServers } from "./pi-capabilities.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

const ASK_TOOL = {
  name: "ask_user_question",
  description: "Ask the user",
  inputSchema: { type: "object", properties: { questions: { type: "array" } } },
};

const silentLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

interface FixturePlugin {
  contributions: unknown[];
  files?: Record<string, string>;
  marketplace?: string;
  mcpServers?: Record<string, unknown>;
  name: string;
  source?: unknown;
}

function createHarness(root: string) {
  const workspacePath = join(root, "workspace");
  const workspaceConfig = join(workspacePath, ".PiCode");
  const storage = join(root, "store");
  const pluginStorage = join(storage, "cli", "plugins");
  const home = join(root, "home");
  const env = {
    HOME: home,
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    ZCODE_STORAGE_DIR: storage,
  };
  const context = {
    deps: { env, platform: process.platform },
    logger: silentLogger,
  } as unknown as ZCodeProtocolAgentServerContext;
  const ports = createPiCapabilityPorts(() => context);
  const records: Array<Record<string, unknown>> = [];
  const enabled: Record<string, boolean> = {};

  async function reset() {
    await Promise.all([
      mkdir(workspaceConfig, { recursive: true }),
      mkdir(pluginStorage, { recursive: true }),
      mkdir(home, { recursive: true }),
      mkdir(env.PI_CODING_AGENT_DIR, { recursive: true }),
    ]);
  }

  async function install(fixture: FixturePlugin): Promise<{
    id: string;
    installPath: string;
    marketplace: string;
  }> {
    const marketplace = fixture.marketplace ?? "fixture-market";
    const installPath = join(root, `${fixture.name}-${marketplace}`);
    const manifestDir = join(installPath, ".picode-plugin");
    await mkdir(manifestDir, { recursive: true });
    const manifest: PluginManifest = {
      name: fixture.name,
      version: "1.0.0",
      contributions: { schemaVersion: 1, entries: fixture.contributions },
      ...(fixture.mcpServers ? { mcpServers: fixture.mcpServers } : {}),
    };
    await writeFile(join(manifestDir, "plugin.json"), JSON.stringify(manifest));
    for (const [name, content] of Object.entries(
      fixture.files ?? { "ask.mjs": "export const asked = true;\n" },
    )) {
      await writeFile(join(installPath, name), content);
    }
    const id = `${fixture.name}@${marketplace}`;
    records.push({
      id,
      installPath,
      installedAt: new Date(0).toISOString(),
      marketplace,
      name: fixture.name,
      scope: "user",
      version: "1.0.0",
      ...(fixture.source ? { source: fixture.source } : {}),
    });
    enabled[id] = true;
    return { id, installPath, marketplace };
  }

  /** 写入安装记录与启用态：发现只看这两份文件，不要求安装目录在缓存里。 */
  async function commit() {
    await Promise.all([
      writeFile(
        join(workspaceConfig, "config.json"),
        JSON.stringify({ plugins: { enabledPlugins: enabled } }),
      ),
      writeFile(
        join(pluginStorage, "installed_plugins.json"),
        JSON.stringify({ version: 1, plugins: records }),
      ),
    ]);
  }

  async function grant(input: {
    capabilities?: string[];
    epoch?: number;
    installPath: string;
    marketplace: string;
    id: string;
    sourceKind?: "zip" | "local";
  }) {
    const file = readPluginCapabilityGrants(pluginStorage);
    file.plugins[input.id] = {
      pluginId: input.id,
      name: input.id.slice(0, input.id.lastIndexOf("@")),
      marketplace: input.marketplace,
      scope: "user",
      installDigest: computePluginInstallDigest(input.installPath),
      sourceKind: input.sourceKind ?? "zip",
      capabilities: (input.capabilities ?? ["ask"]) as never,
      epoch: input.epoch ?? 1,
      grantedAt: new Date(0).toISOString(),
    };
    await writePluginCapabilityGrants(pluginStorage, file);
  }

  return {
    commit,
    grant,
    install,
    listTools: () => ports.nativePluginTools!(workspacePath),
    listMcpServers: () => piRuntimeMcpServers(context, workspacePath),
    pluginStorage,
    ports,
    reset,
    verify: (binding: NativePluginToolBinding) => ports.verifyNativePluginTool!(binding),
    verifyInstall: (binding: NativePluginToolBinding) =>
      ports.verifyNativePluginToolInstall!(binding),
    workspacePath,
  };
}

async function withHarness(
  t: { after: (run: () => Promise<void>) => void },
  run: (harness: ReturnType<typeof createHarness>, root: string) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-tools-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const harness = createHarness(root);
  await harness.reset();
  await run(harness, root);
}

test("only authorized ask v2 entries with a usable entry become host tools", async (t) => {
  await withHarness(t, async (harness, root) => {
    const plugin = await harness.install({
      name: "native-ask",
      contributions: [
        {
          entry: "ask.mjs",
          id: "ask",
          kind: "ask",
          tool: ASK_TOOL,
          version: 2,
        },
        // 入口不存在；无效入口不注册，也不回退到 MCP。
        { entry: "missing.mjs", id: "ask-missing", kind: "ask", tool: ASK_TOOL, version: 2 },
        // 同名目录不是常规文件。
        { entry: "dir.mjs", id: "ask-dir", kind: "ask", tool: ASK_TOOL, version: 2 },
      ],
      files: { "ask.mjs": "export const asked = true;\n", "other.mjs": "export {};\n" },
    });
    await mkdir(join(plugin.installPath, "dir.mjs"), { recursive: true });
    await harness.commit();
    await harness.grant(plugin);

    const tools = await harness.listTools();
    assert.equal(tools.length, 1);
    const binding = tools[0]!;
    assert.equal(binding.pluginId, plugin.id);
    assert.equal(binding.epoch, 1);
    assert.equal(binding.installDigest, computePluginInstallDigest(plugin.installPath));
    assert.equal(binding.entryPath, join(plugin.installPath, "ask.mjs"));
    assert.equal(binding.rootPath, plugin.installPath);
    assert.deepEqual(binding.tool, ASK_TOOL);
    assert.equal(harness.verify(binding), true);

    // 入口被换成插件根外的文件（realpath 后越界）时拒绝执行。
    assert.equal(
      harness.verify({ ...binding, entryPath: join(root, "workspace", "outside.mjs") }),
      false,
    );

    // 撤销：代次 +1 且能力清空，旧绑定不能再调用，也不再被发现。
    await harness.grant({ ...plugin, capabilities: [], epoch: 2 });
    assert.equal(harness.verify(binding), false);
    assert.deepEqual(await harness.listTools(), []);
  });
});

test("an in-place tampered install tree is rejected on invoke even though metadata still matches", async (t) => {
  await withHarness(t, async (harness) => {
    const plugin = await harness.install({
      name: "tampered-ask",
      contributions: [{ entry: "ask.mjs", id: "ask", kind: "ask", tool: ASK_TOOL, version: 2 }],
    });
    await harness.commit();
    await harness.grant(plugin);

    const [binding] = await harness.listTools();
    assert.ok(binding, "expected a discovered native tool");
    assert.equal(await harness.verifyInstall(binding), true);

    // 只改安装树内容，不动安装记录与授权：轻量复核看不到内容，调用前重算必须拒绝。
    await writeFile(join(plugin.installPath, "ask.mjs"), "export const asked = false;\n");
    assert.equal(harness.verify(binding), true);
    assert.equal(await harness.verifyInstall(binding), false);
    // 授权摘要已和当前内容不一致：新会话也不再发现这个入口。
    assert.deepEqual(await harness.listTools(), []);

    // 授权撤销后即使内容恢复也不放行。
    await writeFile(join(plugin.installPath, "ask.mjs"), "export const asked = true;\n");
    assert.equal(await harness.verifyInstall(binding), true);
    await harness.grant({ ...plugin, capabilities: [], epoch: 2 });
    assert.equal(await harness.verifyInstall(binding), false);
  });
});

test("mixed plugins expose native status and ask directly while standard MCP stays independent", async (t) => {
  await withHarness(t, async (harness) => {
    const plugin = await harness.install({
      name: "mixed-ask",
      contributions: [
        { entry: "ask.mjs", id: "ask", kind: "ask", tool: ASK_TOOL, version: 2 },
        { id: "legacy-ask", kind: "ask", version: 1, server: "app" },
        { id: "legacy-status", kind: "status", version: 1, server: "app" },
        {
          entry: "ask.mjs",
          id: "progress",
          kind: "status",
          version: 2,
          tool: { ...ASK_TOOL, name: "report_progress" },
        },
        { id: "policy", kind: "toolPolicy", denyShell: true, tools: ["write"] },
      ],
      mcpServers: {
        app: { args: [], command: process.execPath, type: "stdio" },
      },
    });
    await harness.commit();
    await harness.grant({ ...plugin, capabilities: ["ask", "toolPolicy"] });
    assert.deepEqual(
      (await harness.listTools()).map(({ kind }) => kind),
      ["ask"],
    );
    await harness.grant({ ...plugin, capabilities: ["ask", "status", "toolPolicy"], epoch: 2 });

    const tools = await harness.listTools();
    assert.deepEqual(
      tools.map(({ kind, tool }) => [kind, tool.name]),
      [
        ["ask", "ask_user_question"],
        ["status", "report_progress"],
      ],
    );
    const [binding] = await harness.ports.capabilityBindings!(harness.workspacePath);
    assert.deepEqual(binding?.capabilities, ["toolPolicy"]);
    assert.equal(Object.hasOwn(binding!, "serverName"), false);
    const server = (await harness.listMcpServers()).find(
      ({ name }) => name === pluginMcpServerName("mixed-ask", "app"),
    );
    assert.ok(server, "retired native declarations must not disable standard MCP");
  });
});

test("a local reimport with different content stops offering the old entry", async (t) => {
  await withHarness(t, async (harness) => {
    const plugin = await harness.install({
      name: "local-ask",
      marketplace: PICODE_LOCAL_PLUGIN_MARKETPLACE,
      // staging 时写入的来源摘要与当前安装树不同：内容已被换过。
      source: { installDigest: "0".repeat(64), kind: "directory", source: "local" },
      contributions: [{ entry: "ask.mjs", id: "ask", kind: "ask", tool: ASK_TOOL, version: 2 }],
    });
    await harness.commit();
    await harness.grant({ ...plugin, sourceKind: "local" });

    assert.deepEqual(await harness.listTools(), []);
  });
});

test("retired backgroundProcessSnapshot and local-ipc-v1 declarations are ignored when binding tools", async (t) => {
  await withHarness(t, async (harness) => {
    const plugin = await harness.install({
      name: "retired-snapshot-status",
      contributions: [
        {
          backgroundProcessSnapshot: true,
          backgroundProcessSnapshotTransport: "local-ipc-v1",
          entry: "status.mjs",
          id: "progress",
          kind: "status",
          tool: { ...ASK_TOOL, name: "report_progress" },
          version: 2,
        },
        { entry: "ask.mjs", id: "ask", kind: "ask", tool: ASK_TOOL, version: 2 },
      ],
      files: { "ask.mjs": "export {};\n", "status.mjs": "export {};\n" },
    });
    await harness.commit();
    await harness.grant({ ...plugin, capabilities: ["ask", "status"] });

    const tools = await harness.listTools();
    assert.equal(tools.some(({ kind }) => kind === "status"), false);
    assert.equal(tools.some(({ kind }) => kind === "ask"), true);
  });
});
