import { parsePluginContributions } from "./contributions/parse.js";
import {
  PLUGIN_PI_EXTENSIONS_MAX_ENTRIES,
  PLUGIN_TOOL_LABELS_MAX_ENTRIES,
  type PluginContributionIssue,
  type PluginContributionsParseResult,
  type PluginManifestParseResult,
  type PluginToolLabelEntry,
} from "./contract.js";
import { parseI18nMap } from "./native-ui/parse-metadata.js";
import { PLUGIN_UI_LIMITS, type ParseState } from "./native-ui/parse-state.js";
import { CONTRIBUTION_PATH_MAX_CHARS, isRecord } from "./validation.js";

const PI_EXTENSION_EXT_PATTERN = /\.(?:ts|mts|mjs|js)$/i;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** 校验同包内 Pi Extension 相对路径：必须在包根内、使用 `/` 分隔、无盘符/控制字符/`..`/`.`。 */
export function isValidPluginPiExtensionEntry(value: string): boolean {
  if (!value || value.length > CONTRIBUTION_PATH_MAX_CHARS) return false;
  if (!PI_EXTENSION_EXT_PATTERN.test(value)) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  if (/[<>:"\\|?%#\p{Cc}]/u.test(value)) return false;
  return value.split("/").every((part) => part.length > 0 && part !== "." && part !== ".." && !/[. ]$/.test(part));
}

export function parsePluginManifestPiExtensions(raw: unknown): {
  piExtensions: string[];
  issues: PluginContributionIssue[];
} {
  const issues: PluginContributionIssue[] = [];
  if (raw === undefined) return { piExtensions: [], issues };
  if (!Array.isArray(raw)) {
    issues.push({
      code: "plugin_contribution_invalid",
      message: "`piExtensions` must be an array of plugin-relative paths",
      severity: "error",
    });
    return { piExtensions: [], issues };
  }
  if (raw.length > PLUGIN_PI_EXTENSIONS_MAX_ENTRIES) {
    issues.push({
      code: "plugin_contribution_invalid",
      message: `\`piExtensions\` must contain at most ${PLUGIN_PI_EXTENSIONS_MAX_ENTRIES} entries`,
      severity: "error",
    });
  }
  const seen = new Set<string>();
  const piExtensions: string[] = [];
  raw.slice(0, PLUGIN_PI_EXTENSIONS_MAX_ENTRIES).forEach((entry, index) => {
    const path = typeof entry === "string" ? entry.trim() : "";
    if (!isValidPluginPiExtensionEntry(path)) {
      issues.push({
        code: "plugin_contribution_invalid",
        index,
        message: `[${index}] \`piExtensions\` entry must be a plugin-relative .ts/.mts/.mjs/.js path inside package root`,
        severity: "error",
      });
      return;
    }
    if (seen.has(path)) {
      issues.push({
        code: "plugin_contribution_duplicate_id",
        index,
        message: `[${index}] duplicate \`piExtensions\` entry "${path}"`,
        severity: "error",
      });
      return;
    }
    seen.add(path);
    piExtensions.push(path);
  });
  return { piExtensions, issues };
}

/** 解析清单 `toolLabels`：为同包扩展工具声明可选多语言标题映射。 */
export function parsePluginManifestToolLabels(raw: unknown): {
  toolLabels: Record<string, PluginToolLabelEntry>;
  issues: PluginContributionIssue[];
} {
  const issues: PluginContributionIssue[] = [];
  if (raw === undefined) return { toolLabels: {}, issues };
  if (!isRecord(raw)) {
    issues.push({
      code: "plugin_contribution_invalid",
      message: "`toolLabels` must be an object mapping tool names to label descriptors",
      severity: "error",
    });
    return { toolLabels: {}, issues };
  }
  const entries = Object.entries(raw);
  if (entries.length > PLUGIN_TOOL_LABELS_MAX_ENTRIES) {
    issues.push({
      code: "plugin_contribution_invalid",
      message: `\`toolLabels\` must contain at most ${PLUGIN_TOOL_LABELS_MAX_ENTRIES} entries`,
      severity: "error",
    });
  }
  const toolLabels: Record<string, PluginToolLabelEntry> = {};
  for (const [toolName, descriptor] of entries.slice(0, PLUGIN_TOOL_LABELS_MAX_ENTRIES)) {
    if (!TOOL_NAME_PATTERN.test(toolName)) {
      issues.push({
        code: "plugin_contribution_invalid",
        message: `\`toolLabels\` key "${toolName}" must be a valid tool name`,
        severity: "error",
      });
      continue;
    }
    if (!isRecord(descriptor) || typeof descriptor.title !== "string" || !descriptor.title.trim()) {
      issues.push({
        code: "plugin_contribution_invalid",
        message: `\`toolLabels.${toolName}.title\` must be a non-empty string`,
        severity: "error",
      });
      continue;
    }
    const title = descriptor.title.trim();
    if (title.length > PLUGIN_UI_LIMITS.maxTitleChars) {
      issues.push({
        code: "plugin_contribution_invalid",
        message: `\`toolLabels.${toolName}.title\` exceeds ${PLUGIN_UI_LIMITS.maxTitleChars} chars`,
        severity: "error",
      });
      continue;
    }
    const state: ParseState = { declaredActions: new Set(), issues: [], writeCapabilities: new Set() };
    const titleI18n = parseI18nMap(
      descriptor.titleI18n ?? descriptor.title_i18n,
      PLUGIN_UI_LIMITS.maxTitleChars,
      `toolLabels.${toolName}.titleI18n`,
      state,
    );
    if (state.issues.length > 0) {
      issues.push(...state.issues);
      continue;
    }
    toolLabels[toolName] = { title, ...(titleI18n ? { titleI18n } : {}) };
  }
  return { toolLabels, issues };
}

/**
 * 作者侧完整清单校验入口：校验同包 `piExtensions`、`toolLabels` 与原生 GUI `contributions`。
 */
export function validatePluginManifest(manifest: unknown): PluginManifestParseResult {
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
      piExtensions: [],
    };
  }
  const extResult = parsePluginManifestPiExtensions(manifest.piExtensions);
  const labelResult = parsePluginManifestToolLabels(manifest.toolLabels);
  const contribResult = parsePluginContributions({ raw: manifest.contributions });
  return {
    contributions: contribResult.contributions,
    issues: [...extResult.issues, ...labelResult.issues, ...contribResult.issues],
    piExtensions: extResult.piExtensions,
    ...(Object.keys(labelResult.toolLabels).length > 0 ? { toolLabels: labelResult.toolLabels } : {}),
  };
}

/**
 * 兼容入口：整份 `.picode-plugin/plugin.json` 进，仅校验原生 `contributions` 字段。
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
