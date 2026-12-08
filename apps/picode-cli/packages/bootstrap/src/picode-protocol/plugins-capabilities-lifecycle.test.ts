import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  grantPluginCapabilities,
  installLocalPlugin,
  readLocalPluginInstallDigest,
} from "@picode/adapters/plugins";
import { pluginMcpServerName, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import { zcodeAgentToolCatalogResultSchema, zcodeProtocolMethods } from "@picode/shared";
import { createPiCapabilityPorts } from "./pi-capabilities.js";
import { ZCodeProtocolAgentServer } from "./server.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

const MCP_SERVER = `
import { createInterface } from "node:readline";
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\\n");
let probeCall;
let handshakeReceived = false;
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, error } = JSON.parse(line);
  if (method === "picode/handshake") handshakeReceived = true;
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      send({ id, result: {
        protocolVersion: params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "standard-fixture", version: "1.0.0" },
      } });
      break;
    case "tools/list":
      send({ id, result: { tools: ["echo", "probe_legacy"].map((name) => ({
        name, description: name, inputSchema: { type: "object" },
      })) } });
      break;
    case "tools/call":
      if (params.name === "probe_legacy") {
        probeCall = id;
        send({ method: "picode/status", params: { key: "legacy", text: "must not project" } });
        send({ id: "legacy-ask", method: "picode/ask", params: { questions: [] } });
      } else {
        send({ id, result: { content: [{ type: "text", text: handshakeReceived ? "unexpected handshake" : "echo" }] } });
      }
      break;
    default:
      if (id === "legacy-ask" && !method) {
        send({ id: probeCall, result: { content: [{ type: "text", text: String(error?.code) }] } });
      } else if (method) {
        send({ id, error: { code: -32601, message: "Method not found" } });
      }
  }
});
`;

async function waitFor<T>(message: string, read: () => T | undefined) {
  const deadline = performance.now() + 5_000;
  do {
    const value = read();
    if (value !== undefined) return value;
    await delay(20);
  } while (performance.now() < deadline);
  assert.fail(message);
}

test(
  "MCP rejects legacy native calls without changing standard tools; local reimport invalidates direct tools",
  { timeout: 30_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "picode-capability-lifecycle-"));
    const workspacePath = join(root, "workspace");
    const workspaceConfig = join(workspacePath, ".PiCode");
    const storage = join(root, "store");
    const pluginStorage = join(storage, "cli", "plugins");
    const sourcePath = join(root, "source");
    const manifestDir = join(sourcePath, ".picode-plugin");
    const home = join(root, "home");
    const env = {
      HOME: home,
      USERPROFILE: home,
      ZCODE_DESKTOP_HOME_DIR: home,
      PI_CODING_AGENT_DIR: join(root, "agent"),
      ZCODE_STORAGE_DIR: storage,
    };
    const previousEnv = Object.keys(env).map((key) => [key, process.env[key]] as const);
    t.after(async () => {
      for (const [key, value] of previousEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(root, { force: true, recursive: true });
    });
    Object.assign(process.env, env);
    await Promise.all(
      [workspaceConfig, pluginStorage, manifestDir, home, env.PI_CODING_AGENT_DIR].map((dir) =>
        mkdir(dir, { recursive: true }),
      ),
    );
    const name = "mixed-native-and-mcp";
    const serverFile = join(root, "mcp-server.mjs");
    await Promise.all([
      writeFile(serverFile, MCP_SERVER),
      writeFile(join(sourcePath, "status.mjs"), "export function main() {}\n"),
      writeFile(
        join(sourcePath, "tools.mjs"),
        `export default (pi) => {
        pi.gui.publishState("scan-probe", { leaked: true });
        pi.registerTool({ name: "native_catalog_probe", description: "Probe",
          parameters: { type: "object" }, execute: async () => ({ content: [] }) });
      };`,
      ),
      writeFile(
        join(manifestDir, "plugin.json"),
        JSON.stringify({
          name,
          version: "1.0.0",
          piExtensions: ["tools.mjs"],
          contributions: {
            schemaVersion: 1,
            entries: [
              { id: "legacy-ask", kind: "ask", version: 1, server: "app" },
              { id: "legacy-status", kind: "status", version: 1, server: "app" },
              {
                id: "native-status",
                kind: "status",
                version: 2,
                entry: "status.mjs",
                tool: {
                  name: "report_progress",
                  description: "Report progress",
                  inputSchema: { type: "object" },
                },
              },
            ],
          },
          mcpServers: { app: { type: "stdio", command: process.execPath, args: [serverFile] } },
        }),
      ),
    ]);
    const {
      installed: [record],
    } = await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
    assert.ok(record);
    const pluginId = record.id;
    await writeFile(
      join(workspaceConfig, "config.json"),
      JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
    );
    const protocol = new ZCodeProtocolAgentServer({ cwd: workspacePath, env });
    try {
      const context = Reflect.get(protocol, "context") as ZCodeProtocolAgentServerContext;
      const retired = await protocol.handleMessage({
        id: 1,
        method: zcodeProtocolMethods.pluginsGrantCapabilities,
        params: {
          pluginId,
          capabilities: ["ask"],
          workspace: { workspaceKey: workspacePath, workspacePath },
        },
      });
      assert.ok(retired && "error" in retired);
      assert.equal(
        (retired.error.data as { reasonCode: string }).reasonCode,
        "plugin_capability_unsupported",
      );
      const catalog = async () => {
        const response = await protocol.handleMessage({
          id: 2,
          method: zcodeProtocolMethods.agentToolCatalog,
          params: { workspace: { workspaceKey: workspacePath, workspacePath } },
        });
        assert.ok(response && "result" in response, JSON.stringify(response));
        return zcodeAgentToolCatalogResultSchema.parse(response.result).tools;
      };
      const beforeGrant = await catalog();
      assert.equal(
        beforeGrant.some((tool) => tool.name === "report_progress"),
        false,
      );
      // 同包 Pi 扩展遵循装配授权，声明式 status 则须单独获授能力。
      assert.equal(
        beforeGrant.some((tool) => tool.name === "native_catalog_probe"),
        true,
      );
      await grantPluginCapabilities({
        capabilities: ["status"],
        storageRoot: pluginStorage,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record,
          rootPath: record.installPath,
        },
      });
      const firstCatalog = await catalog();
      for (const name of ["native_catalog_probe", "report_progress"]) {
        assert.deepEqual(
          firstCatalog.find((tool) => tool.name === name),
          { name, source: "nativePlugin" },
        );
      }
      const ports = createPiCapabilityPorts(() => context);
      const [binding] = await ports.nativePluginTools!(workspacePath);
      assert.ok(binding);
      assert.equal(binding.kind, "status");
      assert.equal(binding.installDigest, readLocalPluginInstallDigest(record.source));
      assert.equal(await ports.verifyNativePluginToolInstall!(binding), true);
      assert.deepEqual(await ports.capabilityBindings!(workspacePath), []);

      const session = await context.piHost!.create({ workspacePath });
      try {
        const serverName = pluginMcpServerName(name, "app");
        const tap = await waitFor("standard MCP should connect", () => {
          const current = session.mcpTaps?.get(serverName);
          return current?.isReady ? current : undefined;
        });
        assert.equal(tap.owner, pluginId);
        const call = async (tool: string) => {
          const result = (await tap.request(
            "tools/call",
            { name: tool, arguments: {} },
            { timeoutMs: 5_000 },
          )) as { content: { text: string }[] };
          return result.content[0]?.text;
        };
        assert.equal(await call("echo"), "echo");
        assert.equal(await call("probe_legacy"), "-32601");
        assert.deepEqual(session.ui.snapshot().pending, []);
        assert.equal(
          (session.projector.getSnapshot().extensionStatuses ?? []).some(
            ({ text }) => text === "must not project",
          ),
          false,
        );
        assert.equal(await call("echo"), "echo");

        await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
        assert.equal(await ports.verifyNativePluginToolInstall!(binding), true);
        await writeFile(
          join(sourcePath, "status.mjs"),
          "export function main() { return 'changed'; }\n",
        );
        await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
        assert.equal(ports.verifyNativePluginTool!(binding), false);
        assert.equal(await ports.verifyNativePluginToolInstall!(binding), false);
        assert.deepEqual(await ports.nativePluginTools!(workspacePath), []);
        assert.equal(
          (await catalog()).some((tool) => tool.name === "report_progress"),
          false,
        );
        const held = await ports.nativePluginPiExtensions!({
          cwd: workspacePath,
          sessionId: "held",
        });
        try {
          const heldEntry = held.entries.find((entry) => entry.pluginId === pluginId);
          assert.equal(heldEntry?.isCurrent?.(), true);
          for (const enabled of [false, true]) {
            const change = await protocol.handleMessage({
              id: enabled ? 4 : 3,
              method: zcodeProtocolMethods.pluginsSetEnabled,
              params: {
                pluginId,
                enabled,
                scope: "workspace",
                workspace: { workspaceKey: workspacePath, workspacePath },
              },
            });
            assert.ok(change && "result" in change, JSON.stringify(change));
            assert.equal(
              (await catalog()).some((tool) => tool.name === "native_catalog_probe"),
              enabled,
            );
            // 重新启用也不能让上一代子会话里的工具复活。
            assert.equal(heldEntry?.isCurrent?.(), false);
          }
        } finally {
          held.dispose();
        }
      } finally {
        await session.dispose();
      }
    } finally {
      try {
        await protocol.shutdown();
      } finally {
        protocol.disposeProjections();
      }
    }
  },
);
