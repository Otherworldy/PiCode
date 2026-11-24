import {
  isPluginContributionKind,
  isPluginUiContribution,
  PLUGIN_CONTRIBUTIONS_SCHEMA_VERSION,
  PLUGIN_CONTRIBUTION_HOST_VERSION,
  PLUGIN_CONTRIBUTION_MAX_ENTRIES,
  type PluginAskToolDescriptor,
  type PluginContribution,
  type PluginContributionBase,
  type PluginContributionIssue,
  type PluginContributionIssueCode,
  type PluginContributionKind,
  type PluginContributionsParseResult,
} from "../contract.js";
import { linkNavigationPages, PAGE_CONTRIBUTION_ID_SLOT_ERROR } from "../native-ui/parse-navigation.js";
import { parsePluginUiContribution } from "../native-ui/parse.js";
import {
  asStringList,
  asText,
  CONTRIBUTION_ID_PATTERN,
  CONTRIBUTION_PATH_MAX_CHARS,
  CONTRIBUTION_TITLE_MAX_CHARS,
  isRecord,
} from "../validation.js";

const PROMPT_MAX_CHARS = 8000;
/** 胶囊正文扩展点：入口的 `bodyContributionId` 只能指向这里。 */
const CAPSULE_BODY_SLOT = "session.capsule.body";
const PROMPT_SECTION_MAX_CHARS = 4000;
const MAX_TOOL_NAMES = 24;
const MAX_PATH_PATTERNS = 16;
const NATIVE_TOOL_DESCRIPTION_MAX_CHARS = 2000;

/** 原生工具入口：插件根内、只用 `/` 分隔的相对 `.mjs`，不接受盘符或 `..`。 */
function isNativeToolEntry(value: string): boolean {
  if (!value.toLowerCase().endsWith(".mjs")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  return !value.includes("\\") && !value.includes("..");
}

function asNativeTool(value: unknown): PluginAskToolDescriptor | null {
  if (!isRecord(value)) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const description = asText(value.description, NATIVE_TOOL_DESCRIPTION_MAX_CHARS);
  if (!CONTRIBUTION_ID_PATTERN.test(name) || !description) return null;
  if (!isRecord(value.inputSchema)) return null;
  return { description, inputSchema: value.inputSchema, name };
}

/**
 * 逐条校验 `contributions`。非法条目丢弃并记 issue；合法条目保留。
 * `schemaVersion` 不是 1 时整体拒绝（不认识后续语义，不能逐条猜）。
 */
export function parsePluginContributions(input: {
  raw: unknown;
  /** @deprecated 保留供既有调用方迁移；MCP 声明不参与原生贡献校验。 */
  declaredMcpServerNames?: readonly string[];
}): PluginContributionsParseResult {
  const issues: PluginContributionIssue[] = [];
  if (input.raw === undefined) return { contributions: [], issues };
  if (!isRecord(input.raw)) {
    issues.push({
      code: "plugin_contribution_unsupported_schema",
      message: "`contributions` must be an object",
      severity: "error",
    });
    return { contributions: [], issues };
  }
  if (input.raw.schemaVersion !== PLUGIN_CONTRIBUTIONS_SCHEMA_VERSION) {
    issues.push({
      code: "plugin_contribution_unsupported_schema",
      message: `\`contributions.schemaVersion\` must be ${PLUGIN_CONTRIBUTIONS_SCHEMA_VERSION}`,
      severity: "error",
    });
    return { contributions: [], issues };
  }
  const entries = input.raw.entries;
  if (entries === undefined) return { contributions: [], issues };
  if (!Array.isArray(entries)) {
    issues.push({
      code: "plugin_contribution_invalid",
      message: "`contributions.entries` must be an array",
      severity: "error",
    });
    return { contributions: [], issues };
  }
  if (entries.length > PLUGIN_CONTRIBUTION_MAX_ENTRIES) {
    issues.push({
      code: "plugin_contribution_invalid",
      message: `\`contributions.entries\` must contain at most ${PLUGIN_CONTRIBUTION_MAX_ENTRIES} items`,
      severity: "error",
    });
  }
  const contributions: PluginContribution[] = [];
  const seenIds = new Set<string>();
  const seenIndexes = new Map<string, number>();
  const push = (
    index: number,
    code: PluginContributionIssueCode,
    message: string,
    severity: "warning" | "error",
  ): void => {
    issues.push({ code, message: `[${index}] ${message}`, severity, index });
  };
  entries.slice(0, PLUGIN_CONTRIBUTION_MAX_ENTRIES).forEach((raw, index) => {
    const contribution = parseEntry({
      push: (code, message, severity) => push(index, code, message, severity),
      raw,
      seenIds,
    });
    if (!contribution) return;
    contributions.push(contribution);
    seenIndexes.set(contribution.id, index);
  });
  const linked = linkCapsuleBodies({ contributions, push, seenIndexes });
  return {
    contributions: linkNavigationPages(linked, (id, message) =>
      push(seenIndexes.get(id) ?? 0, "plugin_contribution_invalid", `"${id}": ${message}`, "error"),
    ),
    issues,
  };
}

/**
 * 胶囊入口 → 正文的清单级后置校验（见 docs/specs/picode-native-plugin-session-capsule.md）。
 *
 * 贡献 ID 在插件内唯一，所以入口与正文是两条不同贡献；入口的 `bodyContributionId` 必须指向
 * 同一份清单（即同一插件、同一安装副本）里 `slot: "session.capsule.body"` 的 `kind: "ui"` 贡献。
 * 未声明的目标、指向其它扩展位的目标与跨插件引用都无法解析，因此一律记录错误并丢弃该入口
 * 贡献；同一清单里的其它贡献照旧生效。
 */
function linkCapsuleBodies(input: {
  contributions: PluginContribution[];
  push: (
    index: number,
    code: PluginContributionIssueCode,
    message: string,
    severity: "warning" | "error",
  ) => void;
  seenIndexes: ReadonlyMap<string, number>;
}): PluginContribution[] {
  const kept: PluginContribution[] = [];
  for (const contribution of input.contributions) {
    if (!isPluginUiContribution(contribution) || contribution.bodyContributionId === undefined) {
      kept.push(contribution);
      continue;
    }
    const bodyId = contribution.bodyContributionId;
    const target = input.contributions.find((entry) => entry.id === bodyId);
    const index = input.seenIndexes.get(contribution.id) ?? 0;
    if (!target) {
      input.push(
        index,
        "plugin_contribution_invalid",
        `"${contribution.id}": \`bodyContributionId\` "${bodyId}" is not declared in this plugin`,
        "error",
      );
      continue;
    }
    if (!isPluginUiContribution(target) || target.slot !== CAPSULE_BODY_SLOT) {
      input.push(
        index,
        "plugin_contribution_invalid",
        `"${contribution.id}": \`bodyContributionId\` must target a session.capsule.body contribution`,
        "error",
      );
      continue;
    }
    kept.push(contribution);
  }
  return kept;
}

function parseEntry(input: {
  raw: unknown;
  push: (code: PluginContributionIssueCode, message: string, severity: "warning" | "error") => void;
  seenIds: Set<string>;
}): PluginContribution | null {
  const { push, seenIds } = input;
  if (!isRecord(input.raw)) {
    push("plugin_contribution_invalid", "entry must be an object", "error");
    return null;
  }
  const raw = input.raw;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!CONTRIBUTION_ID_PATTERN.test(id)) {
    push("plugin_contribution_invalid", "`id` must match [A-Za-z0-9][A-Za-z0-9_.-]{0,63}", "error");
    return null;
  }
  if (seenIds.has(id)) {
    push("plugin_contribution_duplicate_id", `duplicate contribution id "${id}"`, "error");
    return null;
  }
  if (!isPluginContributionKind(raw.kind)) {
    push("plugin_contribution_invalid", `"${id}": unknown \`kind\``, "error");
    return null;
  }
  const kind = raw.kind;
  if (kind !== "ui" && raw.pageContributionId !== undefined) {
    push("plugin_contribution_invalid", `"${id}": ${PAGE_CONTRIBUTION_ID_SLOT_ERROR}`, "error");
    return null;
  }
  if (kind === "ui" && typeof raw.version !== "number") {
    push("plugin_contribution_invalid", `"${id}": \`version\` must be explicitly declared`, "error");
    return null;
  }
  const required = raw.required !== false;
  const version = typeof raw.version === "number" ? raw.version : 1;
  if (!Number.isInteger(version) || version < 1) {
    push("plugin_contribution_invalid", `"${id}": \`version\` must be a positive integer`, "error");
    return null;
  }
  if (version > PLUGIN_CONTRIBUTION_HOST_VERSION[kind] && kind !== "ui") {
    const severity = required ? "error" : "warning";
    push(
      "plugin_contribution_unsupported_version",
      `"${id}": ${kind} v${version} is newer than host v${PLUGIN_CONTRIBUTION_HOST_VERSION[kind]}`,
      severity,
    );
    return null;
  }
  // 旧版贡献即使省略 server 也不能被普通 MCP 声明或已有授权恢复。
  if (version === 1 && (kind === "ask" || kind === "status" || kind === "backgroundWork")) {
    push(
      "plugin_contribution_unsupported_version",
      `"${id}": ${kind} v${version} is retired`,
      raw.required === true ? "error" : "warning",
    );
    return null;
  }
  if ("server" in raw) {
    push("plugin_contribution_invalid", `"${id}": must not declare \`server\``, "error");
    return null;
  }
  const base = { id, required, version };
  const contribution = parseKind({ base, id, kind, push, raw });
  if (!contribution) return null;
  seenIds.add(id);
  return contribution;
}

function parseKind(input: {
  kind: PluginContributionKind;
  raw: Record<string, unknown>;
  base: Omit<PluginContributionBase, "kind">;
  push: (code: PluginContributionIssueCode, message: string, severity: "warning" | "error") => void;
  id: string;
}): PluginContribution | null {
  const { raw, base, push, id } = input;
  const invalid = (message: string): null => {
    push("plugin_contribution_invalid", `"${id}": ${message}`, "error");
    return null;
  };
  switch (input.kind) {
    case "command":
    case "prompt": {
      const title = asText(raw.title, CONTRIBUTION_TITLE_MAX_CHARS);
      const prompt = asText(raw.prompt, PROMPT_MAX_CHARS);
      if (!title) return invalid("`title` must be a non-empty string");
      if (!prompt) return invalid("`prompt` must be a non-empty string");
      const description = asText(raw.description, CONTRIBUTION_TITLE_MAX_CHARS);
      return {
        ...base,
        kind: input.kind,
        title,
        prompt,
        ...(description ? { description } : {}),
      };
    }
    case "skill": {
      const path = asText(raw.path, CONTRIBUTION_PATH_MAX_CHARS);
      if (!path || path.startsWith("/") || path.includes("..")) {
        return invalid("`path` must be a plugin-relative path without `..`");
      }
      return { ...base, kind: "skill", path };
    }
    case "mode": {
      const modeId = asText(raw.modeId, 64);
      const title = asText(raw.title, CONTRIBUTION_TITLE_MAX_CHARS);
      const promptSection = asText(raw.promptSection, PROMPT_SECTION_MAX_CHARS);
      if (!modeId || !CONTRIBUTION_ID_PATTERN.test(modeId)) {
        return invalid("`modeId` must be a stable id");
      }
      if (!title) return invalid("`title` must be a non-empty string");
      if (!promptSection) return invalid("`promptSection` must be a non-empty string");
      return {
        ...base,
        kind: "mode",
        modeId,
        title,
        exclusive: raw.exclusive !== false,
        promptSection,
      };
    }
    case "toolPolicy": {
      const tools = asStringList(raw.tools, MAX_TOOL_NAMES, 64);
      const pathPatterns = asStringList(
        raw.pathPatterns,
        MAX_PATH_PATTERNS,
        CONTRIBUTION_PATH_MAX_CHARS,
      );
      const denyShell = raw.denyShell === true;
      if (!tools) return invalid("`tools` must be a non-empty string array");
      if (!pathPatterns && !denyShell) {
        return invalid(
          "`pathPatterns` or `denyShell` is required; a policy must tighten something",
        );
      }
      return {
        ...base,
        kind: "toolPolicy",
        tools,
        pathPatterns: pathPatterns ?? [],
        denyShell,
      };
    }
    case "turnSignal": {
      const max = typeof raw.maxContinuations === "number" ? raw.maxContinuations : 1;
      if (!Number.isInteger(max) || max < 0 || max > 3) {
        return invalid("`maxContinuations` must be an integer between 0 and 3");
      }
      return { ...base, kind: "turnSignal", maxContinuations: max };
    }
    case "review": {
      const title = asText(raw.title, CONTRIBUTION_TITLE_MAX_CHARS);
      const resourceUri = asText(raw.resourceUri, 2048);
      if (!title) return invalid("`title` must be a non-empty string");
      return {
        ...base,
        kind: "review",
        title,
        ...(resourceUri ? { resourceUri } : {}),
      };
    }
    case "modelCatalog": {
      const providerName = asText(raw.providerName, 64);
      if (!providerName) return invalid("`providerName` must be a non-empty string");
      return { ...base, kind: "modelCatalog", providerName };
    }
    case "ui": {
      // 版本协商、slot/scope 与引用校验都在纯 UI 校验器里，宿主与 SDK 共用同一份实现。
      const parsed = parsePluginUiContribution({
        declaredVersion: base.version,
        hostVersion: PLUGIN_CONTRIBUTION_HOST_VERSION.ui,
        raw,
      });
      for (const issue of parsed.issues)
        push(issue.code, `"${id}": ${issue.message}`, issue.severity);
      if (!parsed.contribution) return null;
      return {
        ...parsed.contribution,
        id: base.id,
        required: base.required,
        version: base.version,
      };
    }
    case "ask":
    case "status": {
      const entry = asText(raw.entry, CONTRIBUTION_PATH_MAX_CHARS);
      if (!entry || !isNativeToolEntry(entry)) {
        return invalid("`entry` must be a plugin-relative `.mjs` path without `..`");
      }
      const tool = asNativeTool(raw.tool);
      if (!tool) return invalid("`tool` must be { name, description, inputSchema }");
      return { ...base, kind: input.kind, entry, tool };
    }
    default:
      return invalid("unsupported `kind`");
  }
}
