import {
  parsePluginContributions,
  parsePluginManifestPiExtensions,
  type PluginContribution,
  type PluginDiagnostic,
} from "@picode/contracts";
import type { LoadedPlugin } from "./types.js";

/**
 * 清单 `contributions` 解析。纯校验在 contracts，这里只把 issue 投影成 PluginDiagnostic，
 * 并保留插件 id/清单路径作为定位信息。非法条目不阻断其它组件。
 */
export function parsePluginContributionsForPlugin(input: {
  loaded: LoadedPlugin;
  /** @deprecated MCP 声明不参与原生贡献校验。 */
  declaredMcpServerNames?: readonly string[];
  diagnostics: PluginDiagnostic[];
}): PluginContribution[] {
  const parsed = parsePluginContributions({ raw: input.loaded.manifest.contributions });
  for (const issue of parsed.issues) {
    input.diagnostics.push({
      code: issue.code,
      message: `Plugin contributions: ${issue.message}`,
      path: input.loaded.manifestPath,
      pluginId: input.loaded.id,
      severity: issue.severity,
    });
  }
  return parsed.contributions;
}

/** 清单 `piExtensions` 解析：校验包内相对 `.ts`/`.mts`/`.mjs`/`.js` 入口并将错误投影到诊断。 */
export function parsePluginPiExtensionsForPlugin(input: {
  loaded: LoadedPlugin;
  diagnostics: PluginDiagnostic[];
}): string[] {
  const parsed = parsePluginManifestPiExtensions(input.loaded.manifest.piExtensions);
  for (const issue of parsed.issues) {
    input.diagnostics.push({
      code: issue.code,
      message: `Plugin piExtensions: ${issue.message}`,
      path: input.loaded.manifestPath,
      pluginId: input.loaded.id,
      severity: issue.severity,
    });
  }
  return parsed.piExtensions;
}
