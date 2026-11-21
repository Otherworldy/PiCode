import type {
  ZCodePluginCapabilityKind,
  ZCodePluginInstallReview,
  ZCodePluginScope,
  ZCodePluginsInstallResult,
} from "@picode/shared";

/** 安装权限预览的来源：市场条目或本机 ZIP／目录。 */
export type PluginInstallSource =
  | {
      kind: "marketplace";
      marketplace: string;
      pluginName: string;
      scope: ZCodePluginScope;
    }
  | { kind: "local"; path: string };

/**
 * 设置页唯一持有的确认框状态。它绑定发起预览时的目标 Host：
 * 目标切换（含 A→B→A）时由 store 的 contextGeneration 清空，不跨 Host 复用。
 */
export interface PendingPluginInstallReview {
  reviewed: ZCodePluginInstallReview[];
  source: PluginInstallSource;
}

export interface PluginGrantPlanEntry {
  capabilities: ZCodePluginCapabilityKind[];
  installDigest: string;
  pluginId: string;
}

export function readReviewedPlugins(result: ZCodePluginsInstallResult): ZCodePluginInstallReview[] {
  if (!result.reviewedPlugins?.length) {
    throw new Error("The selected host did not return an installation review.");
  }
  return result.reviewedPlugins;
}

/** 有任一插件声明了宿主权限时才需要确认框；无权限声明直接继续安装。 */
export function hasReviewPermissions(reviewed: readonly ZCodePluginInstallReview[]): boolean {
  return reviewed.some((entry) => entry.capabilities.length > 0);
}

/**
 * 「安装并授权」只授予来源可授权的能力：canAuthorize=false 的条目仍然展示权限，
 * 但不进授权计划。摘要随授权一起提交，Host 用它核对安装树是否还是被审阅的那一份。
 */
export function collectGrantPlan(
  reviewed: readonly ZCodePluginInstallReview[],
): PluginGrantPlanEntry[] {
  return reviewed.flatMap((entry) => {
    if (!entry.canAuthorize) return [];
    const capabilities = entry.capabilities.filter(
      (kind) => !entry.unsupportedCapabilities?.includes(kind),
    );
    return capabilities.length
      ? [{ capabilities, installDigest: entry.installDigest, pluginId: entry.pluginId }]
      : [];
  });
}

/** 确认框标题里的包名：市场条目用 name@marketplace，本机导入用路径末段。 */
export function pluginInstallSourceLabel(source: PluginInstallSource): string {
  if (source.kind === "marketplace") return `${source.pluginName}@${source.marketplace}`;
  const segments = source.path.split(/[\\/]/).filter(Boolean);
  return segments.at(-1) ?? source.path;
}
