import {
  PLUGIN_UI_KIND,
  PLUGIN_UI_KIND_VERSION,
  type PluginUiScopeKind,
} from "./native-ui/catalog.js";
import type {
  PluginUiActionDeclaration,
  PluginUiBindable,
  PluginUiCapabilityConstraint,
  PluginUiI18nMap,
  PluginUiRendererDeclaration,
} from "./native-ui/wire.js";

export const PLUGIN_CONTRIBUTIONS_SCHEMA_VERSION = 1;
export const PLUGIN_CONTRIBUTION_MAX_ENTRIES = 64;
export const PLUGIN_PI_EXTENSIONS_MAX_ENTRIES = 16;
export const PLUGIN_TOOL_LABELS_MAX_ENTRIES = 64;

export const PLUGIN_CONTRIBUTION_KINDS = [
  "command",
  "prompt",
  "skill",
  "ask",
  "status",
  "toolInteraction",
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
    toolInteraction: 1,
    mode: 1,
    toolPolicy: 1,
    turnSignal: 1,
    backgroundWork: 1,
    review: 1,
    modelCatalog: 1,
    ui: PLUGIN_UI_KIND_VERSION,
  });

export const PLUGIN_CONTRIBUTION_HOST_READY: ReadonlySet<PluginContributionKind> =
  new Set<PluginContributionKind>(["command", "skill", "ask", "status", "mode", "toolPolicy", "ui","toolInteraction"]);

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
  titleI18n?: Record<string, string>;
  description?: string;
  descriptionI18n?: Record<string, string>;
  icon?: string;
  exclusive: boolean;
  exclusiveGroup?: string;
  slashCommand?: string;
  promptSection?: string;
}

export interface PluginToolPolicyContribution extends PluginContributionBase {
  kind: "toolPolicy";
  /** 仅当同一插件中声明的该 `modeId` 处于激活态时生效；省略表示会话级常驻。 */
  whenMode?: string;
  /** 为 true 时仅放行内置只读工具与 `tools` 中显式列出的本插件工具，拒绝其余写工具与嵌套入口。 */
  readOnly?: boolean;
  tools: readonly string[];
  pathPatterns: readonly string[];
  /**
   * 显式声明本策略不收紧 Shell，Shell 回落到会话既有权限闸（用户授权/cowork 模式）。
   * 省略时保持最严格语义：策略生效期间所有 Shell 入口一律拒绝，避免策略悄悄放宽 Shell。
   * 与 `denyShell` 互斥。
   */
  allowShell?: boolean;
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

export interface PluginUiContribution extends PluginContributionBase {
  kind: "ui";
  slot: string;
  scope: PluginUiScopeKind;
  title?: string;
  titleI18n?: Record<string, string>;
  /** 可选语义图标名（如 terminal / activity / puzzle）。 */
  icon?: string;
  /** 徽章文案或绑定表达式（用于导航、标签与状态胶囊徽章）。 */
  badge?: PluginUiBindable<string>;
  /** 命令面板快捷键提示（仅 `app.commandPalette`）。 */
  activateOnWorkspace?:string;
  commandId?:string;
  shortcut?: string;
  /** 动作槽位点击打开的目标面板或区块 ID（同插件内声明）。 */
  targetSurfaceId?: string;
  /** Model-menu transaction completed by the named action in the target dialog. */
  confirmActionId?: string;
  configuredModel?: {
    providerId: string;
    modelId: string;
    displayName?: string;
    displayNameI18n?: PluginUiI18nMap;
  };
  /** Read-only runner action that loads state for each opening of a native dialog. */
  initialStateActionId?: string;
  /** 匹配的工具名称列表（仅 `session.tool.renderer` 与 `session.tool.actions`）。 */
  toolNames?: string[];
  /** 可选语义状态订阅通道 ID（默认等于贡献 `id`）。 */
  surfaceId?: string;
  /** 包内的 `.mjs` 入口，由 Host 按有效的贡献绑定启动（app/workspace 级）。 */
  runner?: string;
  /** Host-provided session identity for native session-scoped UI runners. */
  hostSessionContext?: true;
  contextReferenceVersion?: 1;
  primary?: PluginUiRendererDeclaration;
  fallback?: PluginUiRendererDeclaration;
  actions: PluginUiActionDeclaration[];
  capabilities: string[];
  capabilityConstraints?: Record<string, PluginUiCapabilityConstraint>;
  subscriptions: string[];
}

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

/** The registered name selects a definition; only its actual package-bound execute may open the page. */
export type PluginToolInteractionContribution = PluginContributionBase & {
  kind: "toolInteraction";
  version: 1;
  surfaceId: string;
} & (
  | { entry: string; tool: PluginAskToolDescriptor; registeredTool?: never }
  | { registeredTool: string; tool?: never; entry?: never }
);

export type NativePluginToolBinding = ({
  kind: NativePluginToolKind;
} | {kind:"toolInteraction"; surfaceId:string; workspaceKey:string; generation:string; viewId:string}) & {
  pluginId: string;
  storageRoot: string;
  epoch: number;
  installDigest: string;
  entryPath: string;
  rootPath: string;
  tool: PluginAskToolDescriptor;
};

export type PluginContribution =
  | PluginCommandContribution
  | PluginSkillContribution
  | PluginModeContribution
  | PluginToolPolicyContribution
  | PluginTurnSignalContribution
  | PluginReviewContribution
  | PluginModelCatalogContribution
  | PluginUiContribution
  | NativePluginToolContribution
  | PluginToolInteractionContribution;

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

export function isPluginModeContribution(
  contribution: PluginContribution,
): contribution is PluginModeContribution {
  return contribution.kind === "mode";
}

export function isPluginToolPolicyContribution(
  contribution: PluginContribution,
): contribution is PluginToolPolicyContribution {
  return contribution.kind === "toolPolicy";
}

export interface PluginToolLabelEntry {
  title: string;
  titleI18n?: Record<string, string>;
}

export interface PluginContributionsParseResult {
  contributions: PluginContribution[];
  issues: PluginContributionIssue[];
}

export interface PluginManifestParseResult extends PluginContributionsParseResult {
  piExtensions: string[];
  toolLabels?: Record<string, PluginToolLabelEntry>;
}

export function isPluginContributionKind(value: unknown): value is PluginContributionKind {
  return (
    typeof value === "string" && (PLUGIN_CONTRIBUTION_KINDS as readonly string[]).includes(value)
  );
}
