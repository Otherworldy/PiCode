import type { PluginContribution, PluginUiContribution } from "../contract.js";
import {
  getPluginUiCapability,
  PLUGIN_UI_CATALOG,
  PLUGIN_UI_CONTRACT_VERSION,
  type PluginUiAccess,
  type PluginUiScopeKind,
} from "./catalog.js";
import {
  mergeCapabilityPathPrefixes,
  requiresPathPrefixConstraint,
  supportsPathPrefixConstraint,
} from "./capability-constraints.js";
import { isPluginUiContribution } from "../contract.js";

/**
 * 清单声明的原生 UI 能力投影。
 *
 * 授权以「能力 ID + 契约版本 + 作用域」为单位，不再按贡献 kind 合并；版本与作用域只来自
 * 公开目录，插件不能在自己的清单里声明更宽的版本或另一个作用域。
 * `available` 表示宿主当前是否真的实现了该 ID，未实现的 ID 不得被宣告为可用。
 */
export interface PluginUiCapabilityDeclaration {
  id: string;
  version: number;
  scope: PluginUiScopeKind;
  access: PluginUiAccess;
  available: boolean;
  /** 任一声明该能力的能力条目是 required 时为 true。 */
  required: boolean;
  /** 声明该能力的能力条目 id。 */
  contributionIds: string[];
  /** 可选路径前缀约束（已归一化去重排序）。 */
  pathPrefixes?: string[];
}

export interface PluginUiCapabilityProjection {
  declarations: PluginUiCapabilityDeclaration[];
  /** 清单声明但公开目录不认识的 ID（目录回退后遗留的旧声明）。 */
  unknown: string[];
}

/** 按公开目录顺序投影，避免清单条目顺序改变安装审查与详情列表。 */
export function projectDeclaredUiCapabilities(
  contributions: readonly PluginContribution[],
): PluginUiCapabilityProjection {
  const declaredBy = new Map<string, PluginUiContribution[]>();
  for (const contribution of contributions) {
    if (!isPluginUiContribution(contribution)) continue;
    for (const id of contribution.capabilities) {
      const entries = declaredBy.get(id);
      if (entries) entries.push(contribution);
      else declaredBy.set(id, [contribution]);
    }
  }
  const unknown = [...declaredBy.keys()].filter((id) => !getPluginUiCapability(id)).toSorted();
  const declarations: PluginUiCapabilityDeclaration[] = [];
  for (const descriptor of PLUGIN_UI_CATALOG.capabilities) {
    const entries = declaredBy.get(descriptor.id);
    if (!entries?.length) continue;
    const pathPrefixes = supportsPathPrefixConstraint(descriptor.id)
      ? mergeCapabilityPathPrefixes(
          entries.map((entry) => entry.capabilityConstraints?.[descriptor.id]?.pathPrefixes),
          requiresPathPrefixConstraint(descriptor.id),
        )
      : undefined;
    declarations.push({
      access: descriptor.access,
      available: descriptor.supported,
      contributionIds: entries.map((entry) => entry.id),
      id: descriptor.id,
      ...(pathPrefixes ? { pathPrefixes } : {}),
      required: entries.some((entry) => entry.required),
      scope: descriptor.scope,
      version: PLUGIN_UI_CONTRACT_VERSION,
    });
  }
  return { declarations, unknown };
}
