/**
 * PiCode 原生插件清单（标准路径 `.picode-plugin/plugin.json`）的 `contributions` 字段。
 * 纯校验：不读文件、不写诊断，由 adapters 投影成 PluginDiagnostic。
 * 版本是宿主能力版本，不是插件包版本，也不复用旧 `extension.apiVersion`。
 */

export const PLUGIN_CONTRIBUTIONS_SCHEMA_VERSION = 1;
export const PLUGIN_CONTRIBUTION_MAX_ENTRIES = 64;

export const PLUGIN_CONTRIBUTION_KINDS = [
  "command",
  "prompt",
  "skill",
  "ask",
  "status",
  "mode",
  "toolPolicy",
  "turnSignal",
  "backgroundWork",
  "review",
  "modelCatalog",
] as const;

export type PluginContributionKind = (typeof PLUGIN_CONTRIBUTION_KINDS)[number];

/** 清单可识别的最高能力版本。更高版本的条目按 required 处理。 */
export const PLUGIN_CONTRIBUTION_HOST_VERSION: Readonly<Record<PluginContributionKind, number>> =
  Object.freeze({
    command: 1,
    prompt: 1,
    skill: 1,
    ask: 2,
    status: 2,
    mode: 1,
    toolPolicy: 1,
    turnSignal: 1,
    backgroundWork: 1,
    review: 1,
    modelCatalog: 1,
  });

/**
 * 宿主当前能兑现的 kind。其它有效声明仍可解析，但状态显示为 unsupported：
 * 不允许「显示已授权、实际零行为」。
 */
export const PLUGIN_CONTRIBUTION_HOST_READY: ReadonlySet<PluginContributionKind> =
  new Set<PluginContributionKind>(["skill", "ask", "status", "toolPolicy"]);

export const PLUGIN_CONTRIBUTION_ISSUE_CODES = [
  "plugin_contribution_invalid",
  "plugin_contribution_unsupported_schema",
  "plugin_contribution_unsupported_version",
  "plugin_contribution_duplicate_id",
] as const;

export type PluginContributionIssueCode = (typeof PLUGIN_CONTRIBUTION_ISSUE_CODES)[number];

export interface PluginContributionIssue {
  code: PluginContributionIssueCode;
  message: string;
  severity: "warning" | "error";
  /** 条目下标；schema 级问题省略。 */
  index?: number;
}

export interface PluginContributionBase {
  id: string;
  kind: PluginContributionKind;
  version: number;
  required: boolean;
}

export interface PluginCommandContribution extends PluginContributionBase {
  kind: "command" | "prompt";
  title: string;
  prompt: string;
  description?: string;
}

export interface PluginSkillContribution extends PluginContributionBase {
  kind: "skill";
  path: string;
}

export interface PluginModeContribution extends PluginContributionBase {
  kind: "mode";
  modeId: string;
  title: string;
  exclusive: boolean;
  promptSection: string;
}

export interface PluginToolPolicyContribution extends PluginContributionBase {
  kind: "toolPolicy";
  tools: readonly string[];
  pathPatterns: readonly string[];
  denyShell: boolean;
}

export interface PluginTurnSignalContribution extends PluginContributionBase {
  kind: "turnSignal";
  maxContinuations: number;
}

export interface PluginReviewContribution extends PluginContributionBase {
  kind: "review";
  title: string;
  resourceUri?: string;
}

export interface PluginModelCatalogContribution extends PluginContributionBase {
  kind: "modelCatalog";
  providerName: string;
}

/** ask/status v2 让模型看到的工具描述。执行由宿主绑定，插件不能自报身份。 */
export interface PluginAskToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type NativePluginToolKind = "ask" | "status";

/** 宿主直接运行插件根内的 `.mjs` 入口，不回退到 MCP。 */
export interface NativePluginToolContribution extends PluginContributionBase {
  kind: NativePluginToolKind;
  entry: string;
  tool: PluginAskToolDescriptor;
}

/**
 * 宿主可执行的插件工具绑定：由已授予、安装树摘要一致的 ask/status v2 条目生成。
 * 入口已解析为插件根内的常规文件，调用方不得按插件自报路径执行。
 */
export interface NativePluginToolBinding {
  kind: NativePluginToolKind;
  pluginId: string;
  storageRoot: string;
  epoch: number;
  installDigest: string;
  entryPath: string;
  rootPath: string;
  tool: PluginAskToolDescriptor;
}

export type PluginContribution =
  | PluginCommandContribution
  | PluginSkillContribution
  | PluginModeContribution
  | PluginToolPolicyContribution
  | PluginTurnSignalContribution
  | PluginReviewContribution
  | PluginModelCatalogContribution
  | NativePluginToolContribution;

export function isNativePluginToolContribution(
  contribution: PluginContribution,
): contribution is NativePluginToolContribution {
  return contribution.kind === "ask" || contribution.kind === "status";
}

export interface PluginContributionsParseResult {
  contributions: PluginContribution[];
  issues: PluginContributionIssue[];
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const PROMPT_MAX_CHARS = 8000;
const TITLE_MAX_CHARS = 200;
const PROMPT_SECTION_MAX_CHARS = 4000;
const MAX_TOOL_NAMES = 24;
const MAX_PATH_PATTERNS = 16;
const MAX_PATH_PATTERN_CHARS = 200;
const NATIVE_TOOL_DESCRIPTION_MAX_CHARS = 2000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asText(value: unknown, maxChars: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, maxChars);
}

function asStringList(value: unknown, maxItems: number, maxChars: number): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxItems) return null;
  const items: string[] = [];
  for (const entry of value) {
    const text = asText(entry, maxChars);
    if (!text) return null;
    items.push(text);
  }
  return items;
}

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
  if (!ID_PATTERN.test(name) || !description) return null;
  if (!isRecord(value.inputSchema)) return null;
  return { name, description, inputSchema: value.inputSchema };
}

export function isPluginContributionKind(value: unknown): value is PluginContributionKind {
  return (
    typeof value === "string" && (PLUGIN_CONTRIBUTION_KINDS as readonly string[]).includes(value)
  );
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
  entries.slice(0, PLUGIN_CONTRIBUTION_MAX_ENTRIES).forEach((raw, index) => {
    const push = (
      code: PluginContributionIssueCode,
      message: string,
      severity: "warning" | "error",
    ): void => {
      issues.push({ code, message: `[${index}] ${message}`, severity, index });
    };
    const contribution = parseEntry({ raw, push, seenIds });
    if (contribution) contributions.push(contribution);
  });
  return { contributions, issues };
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
  if (!ID_PATTERN.test(id)) {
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
  const required = raw.required !== false;
  const version = typeof raw.version === "number" ? raw.version : 1;
  if (!Number.isInteger(version) || version < 1) {
    push("plugin_contribution_invalid", `"${id}": \`version\` must be a positive integer`, "error");
    return null;
  }
  if (version > PLUGIN_CONTRIBUTION_HOST_VERSION[kind]) {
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
  const base = { id, version, required };
  const contribution = parseKind({ kind, raw, base, push, id });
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
      const title = asText(raw.title, TITLE_MAX_CHARS);
      const prompt = asText(raw.prompt, PROMPT_MAX_CHARS);
      if (!title) return invalid("`title` must be a non-empty string");
      if (!prompt) return invalid("`prompt` must be a non-empty string");
      const description = asText(raw.description, TITLE_MAX_CHARS);
      return {
        ...base,
        kind: input.kind,
        title,
        prompt,
        ...(description ? { description } : {}),
      };
    }
    case "skill": {
      const path = asText(raw.path, MAX_PATH_PATTERN_CHARS);
      if (!path || path.startsWith("/") || path.includes("..")) {
        return invalid("`path` must be a plugin-relative path without `..`");
      }
      return { ...base, kind: "skill", path };
    }
    case "mode": {
      const modeId = asText(raw.modeId, 64);
      const title = asText(raw.title, TITLE_MAX_CHARS);
      const promptSection = asText(raw.promptSection, PROMPT_SECTION_MAX_CHARS);
      if (!modeId || !ID_PATTERN.test(modeId)) return invalid("`modeId` must be a stable id");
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
        MAX_PATH_PATTERN_CHARS,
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
      const title = asText(raw.title, TITLE_MAX_CHARS);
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
    case "ask":
    case "status": {
      const entry = asText(raw.entry, MAX_PATH_PATTERN_CHARS);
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

/** 某插件声明的能力集合（去重、稳定顺序）。 */
export function contributionKinds(
  contributions: readonly PluginContribution[],
): PluginContributionKind[] {
  const kinds = new Set<PluginContributionKind>();
  for (const contribution of contributions) kinds.add(contribution.kind);
  return PLUGIN_CONTRIBUTION_KINDS.filter((kind) => kinds.has(kind));
}
