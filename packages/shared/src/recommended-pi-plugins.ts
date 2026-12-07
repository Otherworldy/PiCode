/** 固定推荐入口已移除；Pi 包统一通过目录搜索或用户指定来源发现。 */
export const recommendedPiPlugins: readonly { source: string; needles: readonly string[] }[] = [];

export type RecommendedPiPluginSource = string;

export const recommendedPiPluginSources: readonly RecommendedPiPluginSource[] = [];

export function isRecommendedPiPluginSource(_source: string): _source is RecommendedPiPluginSource {
  return false;
}

export function recommendedPiPluginSourceMatches(
  _configuredSource: string,
  _source: RecommendedPiPluginSource,
): boolean {
  return false;
}

export function isRecommendedPiPluginInstalled(
  _plugins: readonly {
    id: string;
    detail: string;
    name: string;
    scope: string;
    kind: string;
  }[],
  _source: RecommendedPiPluginSource,
  _scope: "user" | "project",
): boolean {
  return false;
}
