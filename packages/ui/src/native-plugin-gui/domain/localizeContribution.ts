import { resolveLocalizedText } from "@picode/shared";
import type {
  PluginGuiContribution,
  PluginGuiModeDescriptor,
  PluginGuiOpenSurfaceRequest,
  PluginGuiToolLabel,
} from "../contract.js";

/** 将打开请求补齐来自目录注册表的多语言标题、图标和槽位元数据；优先匹配 panel/section 目标而非触发按钮。 */
export function enrichOpenSurfaceRequest(
  contributions: readonly PluginGuiContribution[],
  request: PluginGuiOpenSurfaceRequest,
): PluginGuiOpenSurfaceRequest {
  const matchesId = (entry: PluginGuiContribution) =>
    entry.pluginId === request.pluginId &&
    (entry.surfaceId === request.surfaceId || entry.contributionId === request.surfaceId);
  const target =
    contributions.find(
      (entry) =>
        matchesId(entry) && (entry.container === "panel" || entry.container === "section"),
    ) ?? contributions.find(matchesId);
  if (!target) return request;
  return {
    ...request,
    slot: target.slot,
    title: target.title,
    ...(target.titleI18n ? { titleI18n: target.titleI18n } : {}),
    ...(target.icon ? { icon: target.icon } : {}),
  };
}

/** 从插件后端推送的 `openSurface` 事件构造补齐目录元数据的打开请求。 */
export function buildOpenSurfaceRequestFromEvent(
  contributions: readonly PluginGuiContribution[],
  event: {
    pluginId: string;
    surfaceId: string;
    sessionId?: string;
    params?: unknown;
  },
): PluginGuiOpenSurfaceRequest {
  const params =
    event.params && typeof event.params === "object" && !Array.isArray(event.params)
      ? (event.params as Record<string, unknown>)
      : undefined;
  return enrichOpenSurfaceRequest(contributions, {
    pluginId: event.pluginId,
    surfaceId: event.surfaceId,
    title: event.surfaceId,
    ...(event.sessionId ? { sessionId: event.sessionId } : {}),
    ...(params ? { params } : {}),
  });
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

/** 解析插件会话模式在当前界面语言下的展示标题。 */
export function resolvePluginModeTitle(
  mode: Pick<PluginGuiModeDescriptor, "title" | "titleI18n">,
  locale: string,
): string {
  return resolveLocalizedText(locale, mode.title, mode.titleI18n) ?? mode.title;
}

/** 解析插件会话模式在当前界面语言下的简短说明。 */
export function resolvePluginModeDescription(
  mode: Pick<PluginGuiModeDescriptor, "description" | "descriptionI18n">,
  locale: string,
): string | undefined {
  return resolveLocalizedText(locale, mode.description, mode.descriptionI18n);
}
