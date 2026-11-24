import { parsePluginContributions } from "./contributions/parse.js";
import type { PluginContributionsParseResult } from "./contract.js";
import { isRecord } from "./validation.js";

/**
 * 作者侧清单校验入口：整份 `.picode-plugin/plugin.json` 进，贡献与诊断出。
 * 只校验原生 `contributions`；顶层 `ui.surfaces`（MCP Apps 面板）由宿主按 MCP 规则单独解析，
 * 两边的诊断互不影响。
 */
export function validatePluginManifestContributions(
  manifest: unknown,
): PluginContributionsParseResult {
  if (!isRecord(manifest)) {
    return {
      contributions: [],
      issues: [
        {
          code: "plugin_contribution_invalid",
          message: "plugin manifest must be an object",
          severity: "error",
        },
      ],
    };
  }
  return parsePluginContributions({ raw: manifest.contributions });
}
