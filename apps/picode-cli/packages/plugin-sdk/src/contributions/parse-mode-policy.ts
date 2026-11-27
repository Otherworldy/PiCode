import type {
  PluginContribution,
  PluginContributionBase,
  PluginContributionIssueCode,
  PluginModeContribution,
  PluginToolPolicyContribution,
} from "../contract.js";
import { parseIcon, parseI18nMap } from "../native-ui/parse-metadata.js";
import type { ParseState } from "../native-ui/parse-state.js";
import {
  asStringList,
  asText,
  CONTRIBUTION_ID_PATTERN,
  CONTRIBUTION_PATH_MAX_CHARS,
  CONTRIBUTION_TITLE_MAX_CHARS,
} from "../validation.js";

const PROMPT_SECTION_MAX_CHARS = 4000;
const MODE_DESCRIPTION_MAX_CHARS = 240;
const MAX_TOOL_NAMES = 24;
const MAX_PATH_PATTERNS = 16;
const SLASH_COMMAND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const EXCLUSIVE_GROUP_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

type IssuePusher = (
  code: PluginContributionIssueCode,
  message: string,
  severity: "warning" | "error",
) => void;

export function parseModeContribution(input: {
  base: Omit<PluginContributionBase, "kind">;
  id: string;
  raw: Record<string, unknown>;
  push: IssuePusher;
}): PluginModeContribution | null {
  const { base, id, raw, push } = input;
  const invalid = (message: string): null => {
    push("plugin_contribution_invalid", `"${id}": ${message}`, "error");
    return null;
  };
  const modeId = asText(raw.modeId, 64);
  const title = asText(raw.title, CONTRIBUTION_TITLE_MAX_CHARS);
  if (!modeId || !CONTRIBUTION_ID_PATTERN.test(modeId)) {
    return invalid("`modeId` must be a stable id");
  }
  if (!title) return invalid("`title` must be a non-empty string");

  const metaState: ParseState = {
    issues: [],
    declaredActions: new Set(),
    writeCapabilities: new Set(),
  };
  const titleI18n = parseI18nMap(
    raw.titleI18n ?? raw.title_i18n,
    CONTRIBUTION_TITLE_MAX_CHARS,
    "titleI18n",
    metaState,
  );
  const description =
    raw.description === undefined ? undefined : asText(raw.description, MODE_DESCRIPTION_MAX_CHARS);
  if (raw.description !== undefined && !description) {
    return invalid(`\`description\` must be a non-empty string up to ${MODE_DESCRIPTION_MAX_CHARS} chars`);
  }
  const descriptionI18n = parseI18nMap(
    raw.descriptionI18n ?? raw.description_i18n,
    MODE_DESCRIPTION_MAX_CHARS,
    "descriptionI18n",
    metaState,
  );
  const icon = parseIcon(raw.icon, metaState);
  if (metaState.issues.length > 0) {
    for (const issue of metaState.issues) {
      push(issue.code, `"${id}": ${issue.message}`, issue.severity);
    }
    return null;
  }

  let slashCommand: string | undefined;
  if (raw.slashCommand !== undefined) {
    const cleaned =
      typeof raw.slashCommand === "string"
        ? raw.slashCommand.trim().replace(/^\/+/, "").toLowerCase()
        : "";
    if (!SLASH_COMMAND_PATTERN.test(cleaned)) {
      return invalid("`slashCommand` must match [a-z][a-z0-9-]{0,31}");
    }
    slashCommand = cleaned;
  }

  const exclusive = raw.exclusive !== false;
  let exclusiveGroup: string | undefined;
  if (raw.exclusiveGroup !== undefined) {
    const cleaned = typeof raw.exclusiveGroup === "string" ? raw.exclusiveGroup.trim() : "";
    if (!EXCLUSIVE_GROUP_PATTERN.test(cleaned)) {
      return invalid("`exclusiveGroup` must match [a-z0-9][a-z0-9_.-]{0,63}");
    }
    exclusiveGroup = cleaned;
  } else if (exclusive) {
    exclusiveGroup = "session-mode";
  }

  const promptSection =
    raw.promptSection === undefined
      ? undefined
      : asText(raw.promptSection, PROMPT_SECTION_MAX_CHARS);
  if (raw.promptSection !== undefined && !promptSection) {
    return invalid(`\`promptSection\` must be a non-empty string up to ${PROMPT_SECTION_MAX_CHARS} chars`);
  }

  return {
    ...base,
    kind: "mode",
    modeId,
    title,
    ...(titleI18n ? { titleI18n } : {}),
    ...(description ? { description } : {}),
    ...(descriptionI18n ? { descriptionI18n } : {}),
    ...(icon ? { icon } : {}),
    exclusive,
    ...(exclusiveGroup ? { exclusiveGroup } : {}),
    ...(slashCommand ? { slashCommand } : {}),
    ...(promptSection ? { promptSection } : {}),
  };
}

export function parseToolPolicyContribution(input: {
  base: Omit<PluginContributionBase, "kind">;
  id: string;
  raw: Record<string, unknown>;
  push: IssuePusher;
}): PluginToolPolicyContribution | null {
  const { base, id, raw, push } = input;
  const invalid = (message: string): null => {
    push("plugin_contribution_invalid", `"${id}": ${message}`, "error");
    return null;
  };
  const readOnly = raw.readOnly === true;
  const denyShell = raw.denyShell === true;
  const allowShell = raw.allowShell === true;
  if (allowShell && denyShell) {
    return invalid("`allowShell` and `denyShell` are mutually exclusive");
  }

  let whenMode: string | undefined;
  if (raw.whenMode !== undefined) {
    const cleaned = asText(raw.whenMode, 64);
    if (!cleaned || !CONTRIBUTION_ID_PATTERN.test(cleaned)) {
      return invalid("`whenMode` must be a valid modeId");
    }
    whenMode = cleaned;
  }

  let tools: readonly string[];
  if (raw.tools === undefined && readOnly) {
    tools = [];
  } else if (Array.isArray(raw.tools) && raw.tools.length === 0 && readOnly) {
    tools = [];
  } else {
    const parsedTools = asStringList(raw.tools, MAX_TOOL_NAMES, 64);
    if (!parsedTools) return invalid("`tools` must be a non-empty string array");
    tools = parsedTools;
  }

  const pathPatterns = asStringList(
    raw.pathPatterns,
    MAX_PATH_PATTERNS,
    CONTRIBUTION_PATH_MAX_CHARS,
  );
  // `allowShell` 不是收紧项，单独声明它不构成有效策略。
  if (!readOnly && !pathPatterns && !denyShell) {
    return invalid(
      "`readOnly`, `pathPatterns`, or `denyShell` is required; a policy must tighten something",
    );
  }
  return {
    ...base,
    kind: "toolPolicy",
    ...(whenMode ? { whenMode } : {}),
    ...(readOnly ? { readOnly: true } : {}),
    tools,
    pathPatterns: pathPatterns ?? [],
    ...(allowShell ? { allowShell: true } : {}),
    denyShell,
  };
}

/** 校验同一清单内 modeId 唯一性及 `toolPolicy.whenMode` 引用完整性。 */
export function linkModeContributions(input: {
  contributions: PluginContribution[];
  push: (
    index: number,
    code: PluginContributionIssueCode,
    message: string,
    severity: "warning" | "error",
  ) => void;
  seenIndexes: ReadonlyMap<string, number>;
}): PluginContribution[] {
  const declaredModeIds = new Set<string>();
  const keptModes: PluginContribution[] = [];
  for (const entry of input.contributions) {
    if (entry.kind !== "mode") {
      keptModes.push(entry);
      continue;
    }
    if (declaredModeIds.has(entry.modeId)) {
      const index = input.seenIndexes.get(entry.id) ?? 0;
      input.push(
        index,
        "plugin_contribution_duplicate_id",
        `"${entry.id}": duplicate modeId "${entry.modeId}"`,
        "error",
      );
      continue;
    }
    declaredModeIds.add(entry.modeId);
    keptModes.push(entry);
  }
  const kept: PluginContribution[] = [];
  for (const entry of keptModes) {
    if (entry.kind === "toolPolicy" && entry.whenMode && !declaredModeIds.has(entry.whenMode)) {
      const index = input.seenIndexes.get(entry.id) ?? 0;
      input.push(
        index,
        "plugin_contribution_invalid",
        `"${entry.id}": \`whenMode\` "${entry.whenMode}" must reference a \`mode\` contribution declared in this plugin`,
        "error",
      );
      continue;
    }
    kept.push(entry);
  }
  return kept;
}
