import {
  contributionKinds,
  PLUGIN_CONTRIBUTION_KINDS,
  type PluginContribution,
  type PluginContributionKind,
} from "@picode/plugin-sdk";

/**
 * 旧安装审查 / 能力授权的投影边界。
 *
 * `kind: "ui"` 不进入 kind 级集合：它按能力 ID + 契约版本 + 作用域单独授权
 * （见 capability-grants 的成形状授权）。这里继续只投影可授权的 kind，
 * 既不把 `ui` 折成一个 kind 授权，也不改动旧协议枚举与已保存的授权记录。
 */
export type PluginLegacyCapabilityKind = Exclude<PluginContributionKind, "ui" | "toolInteraction">;

export const PLUGIN_LEGACY_CAPABILITY_KINDS: readonly PluginLegacyCapabilityKind[] =
  PLUGIN_CONTRIBUTION_KINDS.filter((kind): kind is PluginLegacyCapabilityKind => kind !== "ui" && kind !== "toolInteraction");

export function isPluginLegacyCapabilityKind(kind: string): kind is PluginLegacyCapabilityKind {
  return (PLUGIN_LEGACY_CAPABILITY_KINDS as readonly string[]).includes(kind);
}

/** 旧投影：只保留可授权的 kind，顺序与贡献目录一致。 */
export function legacyCapabilityKinds(
  contributions: readonly PluginContribution[],
): PluginLegacyCapabilityKind[] {
  return contributionKinds(contributions).filter(isPluginLegacyCapabilityKind);
}
