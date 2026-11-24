import {
  PLUGIN_UI_KIND,
  PLUGIN_UI_KIND_VERSION,
  type PluginUiScopeKind,
} from "./native-ui/catalog.js";
import type { PluginUiActionDeclaration, PluginUiRendererDeclaration } from "./native-ui/wire.js";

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
  PLUGIN_UI_KIND,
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
    ui: PLUGIN_UI_KIND_VERSION,
  });

/**
 * 宿主当前能兑现的 kind。其它有效声明仍可解析，但状态显示为 unsupported：
 * 不允许「显示已授权、实际零行为」。
 * `command` 已接入：启用、已授予且安装摘要一致时，由既有 generated markdown 适配器写成
 * 命令文件交给唯一命令所有者，但 `prompt` 仍未接入。
 * `ui` 在 task 1.1 只发布契约，尚未装配任何宿主位置，因此不在就绪集合内。
 */
export const PLUGIN_CONTRIBUTION_HOST_READY: ReadonlySet<PluginContributionKind> =
  new Set<PluginContributionKind>(["command", "skill", "ask", "status", "toolPolicy"]);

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

/**
 * 原生 UI 贡献：声明一个位置、作用域、渲染器（或显式降级渲染器）、
 * 以及该贡献自己声明的动作、所需能力与事件订阅。
 * `primary` 在声明版本高于宿主时缺省：此时只保留经同一套校验的 `fallback`。
 */
export interface PluginUiSessionMenuAction {
  version: 1;
  kind: "open-own-installed-details";
  title: string;
}

export interface PluginUiContribution extends PluginContributionBase {
  kind: "ui";
  slot: string;
  scope: PluginUiScopeKind;
  title?: string;
  /** 包内的 `.mjs` 入口，由 Host 按有效的贡献绑定启动。 */
  runner?: string;
  /**
   * 胶囊入口显式指向的正文贡献 ID。
   *
   * 贡献 ID 在插件内唯一，所以入口与正文是两条贡献；入口不能用自身 ID 当正文目标。
   * 该字段只允许出现在 `session.capsule.entry`，目标必须是同一份清单里
   * `slot: "session.capsule.body"` 的 `kind: "ui"` 贡献（同一插件、同一安装副本）。
   */
  bodyContributionId?: string;
  /** 同一清单内的 `app.page` 目标，仅用于应用和工作区导航。 */
  pageContributionId?: string;
  /** Static Host intent, never an executable runner action. */
  menuAction?: PluginUiSessionMenuAction;
  primary?: PluginUiRendererDeclaration;
  fallback?: PluginUiRendererDeclaration;
  actions: PluginUiActionDeclaration[];
  capabilities: string[];
  subscriptions: string[];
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
  | PluginUiContribution
  | NativePluginToolContribution;

export function isNativePluginToolContribution(
  contribution: PluginContribution,
): contribution is NativePluginToolContribution {
  return contribution.kind === "ask" || contribution.kind === "status";
}

export function isPluginUiContribution(
  contribution: PluginContribution,
): contribution is PluginUiContribution {
  return contribution.kind === PLUGIN_UI_KIND;
}

export interface PluginContributionsParseResult {
  contributions: PluginContribution[];
  issues: PluginContributionIssue[];
}

export function isPluginContributionKind(value: unknown): value is PluginContributionKind {
  return (
    typeof value === "string" && (PLUGIN_CONTRIBUTION_KINDS as readonly string[]).includes(value)
  );
}
