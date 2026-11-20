import type { PluginDiagnostic } from "@picode/contracts";

/**
 * 连接命名空间归属：MCP 连接名只到 `plugin:<清单 name>:<server>`，不含来源，
 * 而授权记录按 `pluginId`（`name@marketplace`）存。两个 marketplace 的同名插件
 * 会撞到同一个连接名，后到者若接管同一条连接，授权就挂到别人的进程上。
 * 这里按发现顺序把连接名判给先登记者；后到者只保留不冲突的部分。
 */
export function claimMcpNamespaces(input: {
  diagnostics: PluginDiagnostic[];
  manifestPath: string;
  owners: Map<string, string>;
  pluginId: string;
  serverNames: readonly string[];
}): string[] {
  const claimed: string[] = [];
  for (const name of input.serverNames) {
    const owner = input.owners.get(name);
    if (owner !== undefined && owner !== input.pluginId) {
      input.diagnostics.push({
        code: "plugin_mcp_namespace_conflict",
        message: `MCP server "${name}" is already provided by ${owner}`,
        path: input.manifestPath,
        pluginId: input.pluginId,
        severity: "error",
      });
      continue;
    }
    input.owners.set(name, input.pluginId);
    claimed.push(name);
  }
  return claimed;
}