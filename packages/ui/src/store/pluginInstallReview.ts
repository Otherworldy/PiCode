import type {
  ZCodePluginCapabilityKind,
  ZCodePluginInstallReview,
  ZCodePluginScope,
  ZCodePluginUiCapabilityRequest,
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
  /** 成形状 UI 能力申请：ID + 版本 + 作用域，版本与作用域来自宿主目录。 */
  uiCapabilities?: ZCodePluginUiCapabilityRequest[];
}

export function readReviewedPlugins(result: ZCodePluginsInstallResult): ZCodePluginInstallReview[] {
  if (!result.reviewedPlugins?.length) {
    throw new Error("The selected host did not return an installation review.");
  }
  return result.reviewedPlugins;
}

/** 有任一插件声明了宿主权限（含成形状 UI 能力）时才需要确认框。 */
export function hasReviewPermissions(reviewed: readonly ZCodePluginInstallReview[]): boolean {
  return reviewed.some(
    (entry) => entry.capabilities.length > 0 || (entry.uiCapabilities?.length ?? 0) > 0,
  );
}

/**
 * 「安装并授权」只授予来源可授权的能力：canAuthorize=false 的条目仍然展示权限，
 * 但不进授权计划。摘要随授权一起提交，Host 用它核对安装树是否还是被审阅的那一份。
 * UI 能力按 ID/版本/作用域逐项提交；`available=false` 不影响能否授权——
 * 授权与运行可用是两件事，但未实现的能力不得被说成可用。
 * 非本机 Desktop 目标不提交成形状申请（服务端也拒绝），否则一次会被整单拒绝的
 * v2 载荷会连带把同一插件的 legacy kind 级授权一起死掉。
 */
export function collectGrantPlan(
  reviewed: readonly ZCodePluginInstallReview[],
  options: { includeUiCapabilities?: boolean } = {},
): PluginGrantPlanEntry[] {
  const includeUiCapabilities = options.includeUiCapabilities ?? true;
  return reviewed.flatMap((entry) => {
    if (!entry.canAuthorize) return [];
    const capabilities = entry.capabilities.filter(
      (kind) => !entry.unsupportedCapabilities?.includes(kind),
    );
    const uiCapabilities = includeUiCapabilities
      ? (entry.uiCapabilities ?? []).map(({ id, pathPrefixes, scope, version }) => ({
          id,
          ...(pathPrefixes?.length ? { pathPrefixes: [...pathPrefixes] } : {}),
          scope,
          version,
        }))
      : [];
    if (capabilities.length === 0 && uiCapabilities.length === 0) return [];
    return [
      {
        capabilities,
        installDigest: entry.installDigest,
        pluginId: entry.pluginId,
        ...(uiCapabilities.length ? { uiCapabilities } : {}),
      },
    ];
  });
}

/** 确认框标题里的包名：市场条目用 name@marketplace，本机导入用路径末段。 */
export function pluginInstallSourceLabel(source: PluginInstallSource): string {
  if (source.kind === "marketplace") return `${source.pluginName}@${source.marketplace}`;
  const segments = source.path.split(/[\\/]/).filter(Boolean);
  return segments.at(-1) ?? source.path;
}
