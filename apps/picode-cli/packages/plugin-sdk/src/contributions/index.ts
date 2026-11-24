import type { PluginContribution, PluginContributionKind } from "../contract.js";
import { PLUGIN_CONTRIBUTION_KINDS } from "../contract.js";

export * from "../contract.js";
export { parsePluginContributions } from "./parse.js";

/**
 * 某插件声明的贡献 kind 集合（去重、按目录顺序）。
 * 宿主侧安装审查/授权投影使用 `PLUGIN_LEGACY_CAPABILITY_KINDS` 过滤，见 contracts。
 */
export function contributionKinds(
  contributions: readonly PluginContribution[],
): PluginContributionKind[] {
  const kinds = new Set<PluginContributionKind>();
  for (const contribution of contributions) kinds.add(contribution.kind);
  return PLUGIN_CONTRIBUTION_KINDS.filter((kind) => kinds.has(kind));
}
