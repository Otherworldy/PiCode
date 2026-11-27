import type { PluginContributionKind } from "./contributions.js";
import type { PluginUiScopeKind } from "@picode/plugin-sdk";

/**
 * 能力授权：唯一权威是插件存储根下的 `plugin_capability_grants.json`，
 * 由 CLI 侧插件管理在 `withPluginStorageLock` 内写入。
 * `epoch` 每次授予/撤销 +1，会话侧据此拒收旧代次请求。
 */
export const PLUGIN_CAPABILITY_GRANTS_VERSION = 1;

export type PluginCapabilitySourceKind = "official" | "zip" | "local" | "cache" | "inline";

export type PluginCapabilityTrustState =
  | "granted"
  | "pending"
  | "revoked"
  | "stale_digest"
  | "unsupported"
  | "untrusted_source";

export interface PluginCapabilityGrantRecord {
  pluginId: string;
  name: string;
  marketplace: string;
  scope: "user" | "workspace";
  capabilities: PluginContributionKind[];
  /** 授予时规范化安装树 sha256。 */
  installDigest: string;
  /** 宿主核验过的下载摘要（仅 zip 来源）。 */
  artifactDigest?: string;
  sourceKind: PluginCapabilitySourceKind;
  epoch: number;
  grantedAt: string;
  /**
   * 成形状的原生 UI 授权（task 1.2）。与上面的 kind 级 `capabilities` 分开保存：
   * 旧 kind 授权只在旧契约内有效，不能用作 UI 能力授权，也不能反向继承。
   */
  ui?: PluginUiCapabilityGrantRecord;
}

export interface PluginCapabilityGrantsFile {
  version: typeof PLUGIN_CAPABILITY_GRANTS_VERSION;
  plugins: Record<string, PluginCapabilityGrantRecord>;
}

export interface PluginCapabilityStateEntry {
  kind: PluginContributionKind;
  /** 清单声明的条目 id（同 kind 可能多条）。 */
  contributionIds: string[];
  requestedVersion: number;
  required: boolean;
  state: PluginCapabilityTrustState;
}

export interface PluginCapabilityState {
  pluginId: string;
  epoch: number;
  sourceKind?: PluginCapabilitySourceKind;
  installDigest?: string;
  capabilities: PluginCapabilityStateEntry[];
}

export function emptyPluginCapabilityGrants(): PluginCapabilityGrantsFile {
  return { version: PLUGIN_CAPABILITY_GRANTS_VERSION, plugins: {} };
}

/**
 * 成形状 UI 授权的存储版本。与授权文件版本独立：旧宿主读不到这一层，
 * 会因为忽略未知字段而在下一次写入时丢掉它，因此重装/降级后需要重新批准。
 */
export const PLUGIN_UI_CAPABILITY_GRANT_VERSION = 1;

/** 能力 ID 的授权状态。`available` 是另一个维度，不在这里折叠。 */
export type PluginUiCapabilityTrustState =
  | "granted"
  | "pending"
  | "review_required"
  | "revoked"
  | "unsupported"
  | "untrusted_source";

/** Renderer 可提交的授权申请：只描述能力身份与路径前缀约束，不含任何可信摘要。 */
export interface PluginUiCapabilityGrantRequest {
  id: string;
  version: number;
  scope: PluginUiScopeKind;
  pathPrefixes?: string[];
}

/**
 * 已持久化的单条授权：插件设置页统一为 Host 级全局授权，落盘时记为空工作区 key
 *（`PLUGIN_UI_GRANT_HOST_WIDE_KEY`）。兼容读取旧版本按工作区保存的历史记录。
 */
export interface PluginUiCapabilityGrantItem extends PluginUiCapabilityGrantRequest {
  /** Exact reviewed declarations for the static session menu capability. */
  contributionIds?: string[];
  /** Host 级全局授权记为 `""`；历史记录可能保留旧工作区 key。 */
  workspaceKey: string;
  grantedAt: string;
}

/**
 * Host 级全局授权的空工作区 key：所有在设置页或安装确认授予的能力都记为这个 key，
 * 同一 Host 下的所有工作区共享同一份授权（运行期仍按各自附件工作区隔离执行边界）。
 */
export const PLUGIN_UI_GRANT_HOST_WIDE_KEY = "";

/** 一条授权或撤销标记是否对给定工作区生效（Host 级条目对任何工作区都生效）。 */
export function pluginUiGrantMatchesWorkspace(
  itemWorkspaceKey: string,
  workspaceKey: string,
): boolean {
  return itemWorkspaceKey === PLUGIN_UI_GRANT_HOST_WIDE_KEY || itemWorkspaceKey === workspaceKey;
}

/** 显式撤销标记：全局撤销记为 `workspaceKey: ""`，历史记录可能带具体工作区。 */
export interface PluginUiCapabilityGrantRevocation {
  id: string;
  workspaceKey: string;
}

export interface PluginUiCapabilityGrantRecord {
  version: typeof PLUGIN_UI_CAPABILITY_GRANT_VERSION;
  /**
   * 成形状授权自己的代次：只随 shaped 授予/撤销递增，与 kind 级 `epoch` 互相独立。
   * 只改 shaped 不得让已装配的 `ask`/`status` 会话绑定失效。
   */
  epoch: number;
  /** 授予时宿主从安装记录推导的安装实例身份。 */
  installIdentity: string;
  /** 授予时规范化安装树 sha256。 */
  installDigest: string;
  sourceKind: PluginCapabilitySourceKind;
  artifactDigest?: string;
  grantedAt: string;
  /**
   * 本插件已获批的成形状 UI 能力列表（插件设置页按 Host 全局保存，工作区切替不失效）。
   */
  capabilities: PluginUiCapabilityGrantItem[];
  /** 用户显式撤销过的能力标记：重新授权时清除，避免把撤销误读成从未申请。 */
  revoked: PluginUiCapabilityGrantRevocation[];
}

/**
 * 来源资格：只有宿主校验过摘要的 HTTPS zip、宿主 seed 的官方缓存，以及用户在本机选择、
 * 由本地 Host 导入的受管快照能申请新增特权。目录/可变 git/npm 仍按既有规则使用普通能力。
 */
export function isCapabilitySourceEligible(sourceKind: PluginCapabilitySourceKind): boolean {
  return sourceKind === "official" || sourceKind === "zip" || sourceKind === "local";
}
