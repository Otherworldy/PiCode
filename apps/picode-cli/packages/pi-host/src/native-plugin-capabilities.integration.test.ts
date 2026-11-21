import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";
import { parsePluginContributions, pluginMcpServerName } from "@picode/contracts";
import { McpTapRegistry, createTappedTransport } from "./mcp-connection-tap.js";
import {
  NativePluginCapabilityHost,
  type NativePluginCapabilityBinding,
} from "./native-plugin-capabilities.js";

/**
 * 样包验收：真实的 stdio MCP 子进程 + Pi 自己的 McpClient + 宿主 tap。
 * 证明命令/问答/状态/模型目录/门禁走同一条连接；不是「另起一个服务」。
 */

const FIXTURE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "native-capabilities");
const SERVER = pluginMcpServerName("native-capabilities-fixture", "app");

function loadFixtureBinding(): NativePluginCapabilityBinding {
  const manifest = JSON.parse(readFileSync(join(FIXTURE_ROOT, ".picode-plugin", "plugin.json"), "utf8")) as {
    contributions: unknown;
  };
  const parsed = parsePluginContributions({
    declaredMcpServerNames: ["app"],
    raw: manifest.contributions,
  });
  assert.deepEqual(parsed.issues, []);
  return {
    capabilities: ["ask", "backgroundWork", "modelCatalog", "status", "toolPolicy"],
    contributions: parsed.contributions,
    epoch: 7,
    installDigest: "f".repeat(64),
    pluginId: "native-capabilities-fixture@remote",
    serverName: SERVER,
  };
}

describe("native capability sample package", () => {
  it("serves ask, status, catalog and tool policy over one MCP connection", async () => {
    const binding = loadFixtureBinding();
    const taps = new McpTapRegistry();
    const tap = taps.ensure(SERVER, "native-capabilities-fixture@remote");
    const transport = createTappedTransport({
      inner: new StdioTransport({
        args: [join(FIXTURE_ROOT, "server.mjs")],
        command: process.execPath,
        cwd: FIXTURE_ROOT,
        stderr: "pipe",
      }),
      stamp: (message) => message,
      tap,
    });
    const client = new McpClient({ name: "pi", version: "0" });
    const clientErrors: Error[] = [];
    client.onError((error) => clientErrors.push(error));

    const statuses: Array<{ key: string; text: string }> = [];
    const catalog: Array<{ entries: readonly unknown[]; providerName: string }> = [];
    const host = new NativePluginCapabilityHost({
      bindings: [binding],
      ports: {
        ask: async () => ({ answers: [{ optionId: "yes" }] }),
        modelCatalog: async (input) => {
          catalog.push({ entries: input.entries, providerName: input.providerName });
        },
        status: (input) => statuses.push({ key: input.key, text: input.text }),
      },
      sessionId: "session-fixture",
      taps,
      workspaceIdentity: "D:/fixture",
      workspacePath: "D:/fixture",
    });

    try {
      // Pi 的连接先建立：只有一次 initialize。
      await client.connect(transport);
      await host.attach();

      // 模型工具调用触发插件反向提问，宿主端口答复后回到工具结果。
      const toolResult = await client.callTool("ask_user", {});
      const answerText = (toolResult.content[0] as { text: string }).text;
      assert.deepEqual(JSON.parse(answerText), { answers: [{ optionId: "yes" }] });

      // 同一条连接上的状态通知与目录刷新。
      assert.deepEqual(statuses, [{ key: "fixture", text: "asking" }]);
      await host.refreshModelCatalog(binding.pluginId);
      assert.equal(catalog.length, 1);
      assert.equal(catalog[0]?.providerName, "fixture-provider");
      assert.equal((catalog[0]?.entries[0] as { id: string }).id, "fixture-small");

      // 门禁：白名单路径放行，越界/Shell/嵌套入口拒绝。
      await host.checkToolPolicy("write", { file_path: "D:/fixture/designs/page.html" });
      await assert.rejects(
        () => host.checkToolPolicy("write", { file_path: "D:/fixture/src/app.ts" }),
        /rejects path/,
      );
      await assert.rejects(() => host.checkToolPolicy("bash", {}), /denies shell/);

      // 工具可见性由插件自己的 `_meta.ui.visibility` 决定，宿主不猜。
      assert.deepEqual(clientErrors, []);
    } finally {
      host.dispose();
      await client.close();
      taps.closeAll();
    }
  });
});