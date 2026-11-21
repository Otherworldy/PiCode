import type { PluginContributionKind } from "./contributions.js";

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
 * 来源资格：只有宿主校验过摘要的 HTTPS zip、宿主 seed 的官方缓存，以及用户在本机选择、
 * 由本地 Host 导入的受管快照能申请新增特权。目录/可变 git/npm 仍按既有规则使用普通能力。
 */
export function isCapabilitySourceEligible(sourceKind: PluginCapabilitySourceKind): boolean {
  return sourceKind === "official" || sourceKind === "zip" || sourceKind === "local";
}
