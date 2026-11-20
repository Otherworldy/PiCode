import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginDiagnostic } from "@picode/contracts";
import { claimMcpNamespaces } from "./mcp-namespace.js";

/**
 * 连接命名空间归属：授权按 `pluginId`（`name@marketplace`）记录，
 * 连接名只到 `plugin:<name>:<server>`。两个来源的同名插件撞到同一个名字时，
 * 后到者不能接管同一条连接，否则能力会被挂到别人的进程上。
 */
describe("mcp namespace ownership", () => {
  it("keeps the first owner and refuses the second claimant", () => {
    const owners = new Map<string, string>();
    const diagnostics: PluginDiagnostic[] = [];
    const serverName = "plugin:canvas:app";

    const first = claimMcpNamespaces({
      diagnostics,
      manifestPath: "/plugins/a/plugin.json",
      owners,
      pluginId: "canvas@official",
      serverNames: [serverName],
    });
    const second = claimMcpNamespaces({
      diagnostics,
      manifestPath: "/plugins/b/plugin.json",
      owners,
      pluginId: "canvas@remote",
      serverNames: [serverName],
    });

    assert.deepEqual(first, [serverName]);
    assert.deepEqual(second, []);
    assert.equal(owners.get(serverName), "canvas@official");
    assert.deepEqual(
      diagnostics.map((entry) => [entry.code, entry.pluginId, entry.severity]),
      [["plugin_mcp_namespace_conflict", "canvas@remote", "error"]],
    );
  });

  it("lets the same plugin reclaim its own servers without a diagnostic", () => {
    const owners = new Map<string, string>();
    const diagnostics: PluginDiagnostic[] = [];
    const input = {
      diagnostics,
      manifestPath: "/plugins/a/plugin.json",
      owners,
      pluginId: "canvas@official",
      serverNames: ["plugin:canvas:app", "plugin:canvas:worker"],
    };
    assert.equal(claimMcpNamespaces(input).length, 2);
    // 会话重载会用同一个 pluginId 重新解析；这不是冲突。
    assert.equal(claimMcpNamespaces(input).length, 2);
    assert.deepEqual(diagnostics, []);
  });

  it("claims the non-conflicting servers of a partially conflicting plugin", () => {
    const owners = new Map<string, string>([["plugin:canvas:app", "canvas@official"]]);
    const diagnostics: PluginDiagnostic[] = [];
    const claimed = claimMcpNamespaces({
      diagnostics,
      manifestPath: "/plugins/b/plugin.json",
      owners,
      pluginId: "canvas@remote",
      serverNames: ["plugin:canvas:app", "plugin:canvas:extra"],
    });
    assert.deepEqual(claimed, ["plugin:canvas:extra"]);
    assert.equal(owners.get("plugin:canvas:extra"), "canvas@remote");
    assert.equal(diagnostics.length, 1);
  });
});