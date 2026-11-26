import { resolveLocalizedText } from "@picode/shared";
import type {
  PluginGuiContribution,
  PluginGuiOpenSurfaceRequest,
  PluginGuiToolLabel,
} from "../contract.js";

/** 将打开请求补齐来自目录注册表的多语言标题、图标和槽位元数据。 */
export function enrichOpenSurfaceRequest(
  contributions: readonly PluginGuiContribution[],
  request: PluginGuiOpenSurfaceRequest,
): PluginGuiOpenSurfaceRequest {
  const target = contributions.find(
    (entry) =>
      entry.pluginId === request.pluginId &&
      (entry.surfaceId === request.surfaceId || entry.contributionId === request.surfaceId),
  );
  if (!target) return request;
  return {
    ...request,
    slot: target.slot,
    title: target.title,
    ...(target.titleI18n ? { titleI18n: target.titleI18n } : {}),
    ...(target.icon ? { icon: target.icon } : {}),
  };
}

/** 解析原生插件 GUI 贡献在指定界面语言下的展示标题。 */
export function resolvePluginContributionTitle(
  contribution: Pick<PluginGuiContribution, "title" | "titleI18n">,
  locale: string,
): string {
  return (
    resolveLocalizedText(locale, contribution.title, contribution.titleI18n) ??
    contribution.title
  );
}

/** 解析插件扩展工具在指定界面语言下的摘要类别名称。 */
export function resolvePluginToolLabel(
  toolLabels: Readonly<Record<string, PluginGuiToolLabel>> | undefined,
  toolName: string | undefined,
  locale: string,
): string | undefined {
  if (!toolLabels || !toolName) return undefined;
  const entry = Object.prototype.hasOwnProperty.call(toolLabels, toolName)
    ? toolLabels[toolName]
    : undefined;
  if (!entry) return undefined;
  return resolveLocalizedText(locale, entry.title, entry.titleI18n) ?? entry.title;
}
