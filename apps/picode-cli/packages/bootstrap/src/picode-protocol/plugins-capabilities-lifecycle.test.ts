import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  installLocalPlugin,
  PICODE_LOCAL_PLUGIN_MARKETPLACE,
  readLocalPluginInstallDigest,
  readPluginCapabilityGrants,
  writePluginCapabilityGrants,
} from "@picode/adapters/plugins";
import {
  pluginMcpServerName,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type PluginManifest,
} from "@picode/contracts";
import {
  ZCODE_PLUGIN_ID_ENV_KEY,
  zcodePluginsRevokeCapabilitiesResultSchema,
  zcodeProtocolMethods,
} from "@picode/shared";
import type { HostedSession } from "@picode/pi-host";
import { ZCodeProtocolAgentServer } from "./server.js";
import { createPiCapabilityPorts } from "./pi-capabilities.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

const sample = new URL("../../../pi-host/test/fixtures/native-capabilities/", import.meta.url);

async function waitFor<T>(message: string, read: () => T | undefined | Promise<T | undefined>) {
  const deadline = performance.now() + 5_000;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await delay(20);
  } while (performance.now() < deadline);
  assert.fail(message);
}

test(
  "the hosted Pi session settles a plugin ask on revoke and reloads the actual owner",
  { timeout: 30_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "picode-capability-lifecycle-"));
    const workspacePath = join(root, "workspace");
    const workspaceConfig = join(workspacePath, ".PiCode");
    const workspace = { workspaceKey: workspacePath, workspacePath };
    const storage = join(root, "store");
    const pluginStorage = join(storage, "cli", "plugins");
    const home = join(root, "home");
    const envOverrides = {
      HOME: home,
      USERPROFILE: home,
      ZCODE_DESKTOP_HOME_DIR: home,
      PI_CODING_AGENT_DIR: join(root, "agent"),
      ZCODE_STORAGE_DIR: storage,
    };
    const previousEnv = Object.keys(envOverrides).map((key) => [key, process.env[key]] as const);
    t.after(async () => {
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { recursive: true, force: true });
    });
    let protocol: ZCodeProtocolAgentServer | undefined;
    let hosted: HostedSession | undefined;
    try {
      Object.assign(process.env, envOverrides);
      await Promise.all(
        [workspaceConfig, pluginStorage, home, envOverrides.PI_CODING_AGENT_DIR].map((dir) =>
          mkdir(dir, { recursive: true }),
        ),
      );
      const manifest = JSON.parse(
        await readFile(new URL(".picode-plugin/plugin.json", sample), "utf8"),
      ) as PluginManifest;
      const { name, version } = manifest;
      const serverName = pluginMcpServerName(name, "app");
      const installedAt = new Date(0).toISOString();

      async function installFixture(marketplace: string) {
        const installPath = join(root, marketplace);
        const ownerPath = join(root, `${marketplace}-owner.txt`);
        const manifestDir = join(installPath, ".picode-plugin");
        await mkdir(manifestDir, { recursive: true });
        // 从子进程观察启动身份，避免用宿主发来的握手自证 tap 归属。
        const launcher = join(installPath, "launch.mjs");
        await Promise.all([
          copyFile(new URL("server.mjs", sample), join(installPath, "server.mjs")),
          writeFile(
            launcher,
            [
              'import { writeFile } from "node:fs/promises";',
              `await writeFile(process.argv[2], process.env[${JSON.stringify(ZCODE_PLUGIN_ID_ENV_KEY)}] ?? "");`,
              'await import("./server.mjs");',
            ].join("\n"),
          ),
          writeFile(
            join(manifestDir, "plugin.json"),
            JSON.stringify({
              ...manifest,
              mcpServers: {
                app: { type: "stdio", command: process.execPath, args: [launcher, ownerPath] },
              },
            }),
          ),
        ]);
        const id = `${name}@${marketplace}`;
        return {
          ownerPath,
          record: {
            id,
            name,
            marketplace,
            version,
            installPath,
            installedAt,
            scope: "user" as const,
          },
        };
      }

      async function selectFixture(fixture: Awaited<ReturnType<typeof installFixture>>) {
        const { record } = fixture;
        await Promise.all([
          writeFile(
            join(workspaceConfig, "config.json"),
            JSON.stringify({
              plugins: { enabledPlugins: { [record.id]: true } },
            }),
          ),
          writeFile(
            join(pluginStorage, "installed_plugins.json"),
            JSON.stringify({
              version: 1,
              plugins: [record],
            }),
          ),
        ]);
      }

      async function grantFixture(fixture: Awaited<ReturnType<typeof installFixture>>) {
        const { record } = fixture;
        const file = readPluginCapabilityGrants(pluginStorage);
        file.plugins[record.id] = {
          pluginId: record.id,
          name,
          marketplace: record.marketplace,
          scope: "user",
          installDigest: computePluginInstallDigest(record.installPath),
          sourceKind: "zip",
          capabilities: ["ask", "status"],
          epoch: 1,
          grantedAt: installedAt,
        };
        await writePluginCapabilityGrants(pluginStorage, file);
      }

      const first = await installFixture("fixture-first");
      const pluginId = first.record.id;
      await selectFixture(first);
      await grantFixture(first);

      protocol = new ZCodeProtocolAgentServer({
        cwd: workspacePath,
        env: envOverrides,
        createZCodeApp() {
          assert.fail("The plugin lifecycle must use the hosted Pi session");
        },
      });
      const context = Reflect.get(protocol, "context") as ZCodeProtocolAgentServerContext;
      assert.ok(context.piHost);
      const session = await context.piHost.create({ workspacePath });
      hosted = session;
      const taps = session.mcpTaps;
      assert.ok(taps, "the hosted session must expose the production tap registry");
      const tap = await waitFor("the fixture must connect on stdio", () => {
        const registered = taps.get(serverName);
        return registered?.isReady ? registered : undefined;
      });
      assert.equal(tap.owner, pluginId);
      assert.equal(await readFile(first.ownerPath, "utf8"), pluginId);
      const readHandshake = async (current: typeof tap) => {
        const diagnostics = (await current.request(
          "picode/diagnostics",
          {},
          { timeoutMs: 1_500 },
        )) as {
          state: {
            handshake: {
              pluginId: string;
              capabilities: string[];
              epoch: number;
              version: number;
            } | null;
          };
        };
        return diagnostics.state.handshake;
      };
      const handshake = await waitFor(
        "the production host must handshake with the fixture",
        async () => (await readHandshake(tap)) ?? undefined,
      );
      assert.equal(handshake.pluginId, pluginId);
      assert.equal(handshake.epoch, 1);
      assert.equal(handshake.version, 1);
      assert.deepEqual([...handshake.capabilities].sort(), ["ask", "status"]);

      const callAsk = () =>
        tap.request("tools/call", { name: "ask_user", arguments: {} }, { timeoutMs: 10_000 });
      const ask = callAsk();
      void ask.catch(() => {});
      const pending = await waitFor(
        "the fixture ask must be projected before revoke",
        () => session.projector.getSnapshot().pendingInteractions[0],
      );
      assert.deepEqual(
        session.ui.snapshot().pending.map((item) => item.interactionId),
        [pending.interactionId],
      );

      const revoked = await protocol.handleMessage({
        id: 1,
        method: zcodeProtocolMethods.pluginsRevokeCapabilities,
        params: { workspace, pluginId, protocolVersion: 1 },
      });
      assert.ok(revoked && "result" in revoked, JSON.stringify(revoked));
      const { state } = zcodePluginsRevokeCapabilitiesResultSchema.parse(revoked.result);
      assert.equal(state?.pluginId, pluginId);
      assert.equal(state.epoch, 2);
      // 回执是提交边界，之后不答卷、不发送新请求，也应已持久化并移除待答项。
      const grant = readPluginCapabilityGrants(pluginStorage).plugins[pluginId];
      assert.ok(grant);
      assert.equal(grant.epoch, 2);
      assert.deepEqual(grant.capabilities, []);
      assert.deepEqual(session.ui.snapshot().pending, []);
      assert.deepEqual(session.projector.getSnapshot().pendingInteractions, []);

      function assertRevokedToolResult(raw: unknown) {
        const { content } = raw as { content: Array<{ type: string; text: string }> };
        const item = content[0];
        assert.ok(item?.type === "text");
        const error = JSON.parse(item.text) as {
          code: number;
          message: string;
          data: { code: string };
        };
        assert.equal(typeof error.code, "number");
        assert.equal(typeof error.message, "string");
        assert.equal(error.data.code, "plugin_capability_revoked");
      }
      assertRevokedToolResult(await ask);
      assertRevokedToolResult(await callAsk());

      const alternate = await installFixture("fixture-alternate");
      await selectFixture(alternate);
      await grantFixture(alternate);
      await session.reloadResources();
      const reloadedTap = await waitFor("reload must connect a new tap for the same name", () => {
        const current = taps.get(serverName);
        return current?.isReady && current !== tap ? current : undefined;
      });
      assert.equal(tap.isOpen, false);
      const reloadedHandshake = await waitFor(
        "reload must handshake with the new owner",
        async () => (await readHandshake(reloadedTap)) ?? undefined,
      );
      const owner = await readFile(alternate.ownerPath, "utf8");
      assert.equal(owner, alternate.record.id);
      assert.equal(reloadedTap.owner, owner);
      assert.equal(reloadedHandshake.pluginId, owner);

      // 同名项目配置依然可连接，但不能继承插件的身份或授权。
      const piConfig = join(workspacePath, ".pi");
      await mkdir(piConfig, { recursive: true });
      await writeFile(
        join(piConfig, "mcp.json"),
        JSON.stringify({
          mcpServers: {
            [serverName]: {
              type: "stdio",
              command: process.execPath,
              args: [join(alternate.record.installPath, "server.mjs")],
            },
          },
        }),
      );
      await session.reloadResources();
      const configured = await waitFor("reload must connect the project MCP server", () => {
        const current = taps.get(serverName);
        return current?.isReady && current !== reloadedTap ? current : undefined;
      });
      assert.equal(configured.owner, undefined);
      assert.equal(await readHandshake(configured), null);
    } finally {
      try {
        await hosted?.dispose();
      } finally {
        try {
          await protocol?.shutdown();
        } finally {
          protocol?.disposeProjections();
        }
      }
    }
  },
);

/**
 * 本机导入的重新导入沿用同一条安装记录：id、version 与授权 epoch 都可能不变。
 * 只有 Host 在 staging 时写入本地来源标记的安装树摘要能发现内容被换过，
 * 所以活着的绑定必须按摘要拒绝，会话装配也不能再绑定。
 */
test(
  "a local reimport invalidates the binding that already serves the old content",
  { timeout: 30_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "picode-local-reimport-"));
    const workspacePath = join(root, "workspace");
    const workspaceConfig = join(workspacePath, ".PiCode");
    const storage = join(root, "store");
    const pluginStorage = join(storage, "cli", "plugins");
    const home = join(root, "home");
    const envOverrides = {
      HOME: home,
      PI_CODING_AGENT_DIR: join(root, "agent"),
      USERPROFILE: home,
      ZCODE_DESKTOP_HOME_DIR: home,
      ZCODE_STORAGE_DIR: storage,
    };
    const previousEnv = Object.keys(envOverrides).map((key) => [key, process.env[key]] as const);
    t.after(async () => {
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { force: true, recursive: true });
    });
    let protocol: ZCodeProtocolAgentServer | undefined;
    let hosted: HostedSession | undefined;
    try {
      Object.assign(process.env, envOverrides);
      await Promise.all(
        [workspaceConfig, pluginStorage, home, envOverrides.PI_CODING_AGENT_DIR].map((dir) =>
          mkdir(dir, { recursive: true }),
        ),
      );
      const manifest = JSON.parse(
        await readFile(new URL(".picode-plugin/plugin.json", sample), "utf8"),
      ) as PluginManifest;
      const { name, version } = manifest;
      const serverName = pluginMcpServerName(name, "app");
      const sourcePath = join(root, "local-source");
      const ownerPath = join(root, "local-owner.txt");
      await mkdir(join(sourcePath, ".picode-plugin"), { recursive: true });
      const launcher = join(sourcePath, "launch.mjs");
      await Promise.all([
        copyFile(new URL("server.mjs", sample), join(sourcePath, "server.mjs")),
        writeFile(
          launcher,
          [
            'import { writeFile } from "node:fs/promises";',
            `await writeFile(process.argv[2], process.env[${JSON.stringify(ZCODE_PLUGIN_ID_ENV_KEY)}] ?? "");`,
            'await import("./server.mjs");',
          ].join("\n"),
        ),
        writeFile(
          join(sourcePath, ".picode-plugin", "plugin.json"),
          JSON.stringify({
            ...manifest,
            mcpServers: {
              app: { type: "stdio", command: process.execPath, args: [launcher, ownerPath] },
            },
          }),
        ),
      ]);

      const installed = await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
      const record = installed.installed[0];
      assert.ok(record);
      const pluginId = `${name}@${PICODE_LOCAL_PLUGIN_MARKETPLACE}`;
      assert.equal(record.id, pluginId);
      const installDigest = readLocalPluginInstallDigest(record.source);
      assert.match(installDigest ?? "", /^[a-f0-9]{64}$/u);
      await writeFile(
        join(workspaceConfig, "config.json"),
        JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
      );
      const granted = await grantPluginCapabilities({
        capabilities: ["ask", "status"],
        storageRoot: pluginStorage,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record,
          rootPath: record.installPath,
        },
      });
      assert.equal(granted.record.sourceKind, "local");
      assert.equal(granted.record.installDigest, installDigest);

      protocol = new ZCodeProtocolAgentServer({
        cwd: workspacePath,
        env: envOverrides,
        createZCodeApp() {
          assert.fail("The local plugin reimport must use the hosted Pi session");
        },
      });
      const context = Reflect.get(protocol, "context") as ZCodeProtocolAgentServerContext;
      assert.ok(context.piHost);
      const ports = createPiCapabilityPorts(() => context);
      const [staged] = await ports.capabilityBindings(workspacePath);
      assert.ok(staged, "the staged marker must match the actual install tree");
      assert.equal(staged.pluginId, pluginId);
      assert.equal(staged.installDigest, installDigest);
      assert.equal(ports.verifyCapabilityBinding?.(staged), true);

      const session = await context.piHost.create({ workspacePath });
      hosted = session;
      const taps = session.mcpTaps;
      assert.ok(taps, "the hosted session must expose the production tap registry");
      const tap = await waitFor("the local plugin must connect on stdio", () => {
        const registered = taps.get(serverName);
        return registered?.isReady ? registered : undefined;
      });
      assert.equal(tap.owner, pluginId);
      assert.equal(await readFile(ownerPath, "utf8"), pluginId);
      const binding = session.capabilities?.bindings.find((item) => item.pluginId === pluginId);
      assert.ok(binding, "the session must bind the local plugin");
      assert.equal(binding.installDigest, installDigest);
      assert.equal(ports.verifyCapabilityBinding?.(binding), true);

      // 同内容重导入：摘要不变，活着的绑定继续成立。
      await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
      assert.equal(ports.verifyCapabilityBinding?.(binding), true);

      // 新内容、同 id/version/epoch：只加一个文件，运行中的子进程不受影响，
      // 但安装树已经不是被授权的那份。
      await mkdir(join(sourcePath, "skills", "reimported"), { recursive: true });
      await writeFile(join(sourcePath, "skills", "reimported", "SKILL.md"), "# reimported\n");
      const reimported = await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
      const reimportedDigest = readLocalPluginInstallDigest(reimported.installed[0]?.source);
      assert.ok(reimportedDigest);
      assert.notEqual(reimportedDigest, installDigest);
      assert.equal(reimportedDigest, computePluginInstallDigest(record.installPath));
      const committed = readPluginCapabilityGrants(pluginStorage).plugins[pluginId];
      assert.ok(committed);
      assert.equal(committed.epoch, binding.epoch);
      assert.deepEqual(committed.capabilities, ["ask", "status"]);

      // 活着的旧绑定：摘要对不上，每个请求重核即拒绝，不等到重开会话。
      assert.equal(ports.verifyCapabilityBinding?.(binding), false);
      const denied = (await tap.request(
        "tools/call",
        { arguments: {}, name: "ask_user" },
        { timeoutMs: 10_000 },
      )) as { content: Array<{ text: string; type: string }> };
      const denial = JSON.parse(denied.content[0]?.text ?? "{}") as {
        data?: { code?: string };
      };
      assert.equal(denial.data?.code, "plugin_capability_revoked");
      assert.deepEqual(session.ui.snapshot().pending, []);
      // 会话装配同样拒绝：staging 标记与当前安装树摘要不一致就不绑定。
      assert.deepEqual(await ports.capabilityBindings(workspacePath), []);
    } finally {
      try {
        await hosted?.dispose();
      } finally {
        try {
          await protocol?.shutdown();
        } finally {
          protocol?.disposeProjections();
        }
      }
    }
  },
);
