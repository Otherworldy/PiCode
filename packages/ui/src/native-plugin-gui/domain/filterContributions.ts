import type { PluginGuiContribution, PluginGuiMountSlot } from "../contract.js";

export const PLUGIN_GUI_MAX_STREAM_CHARS = 64 * 1024;
export const PLUGIN_GUI_MAX_ACTIVE_PAGES = 6;
export const PLUGIN_GUI_NARROW_BREAKPOINT_PX = 768;

/**
 * 过滤并稳定排序指定挂载点的插件贡献：
 * - `session` 作用域贡献在无 `sessionId` 时不展示；
 * - 若传入 `toolName` 且贡献声明了 `toolNames` 白名单，则只保留匹配项；
 * - 按 `pluginId` + `contributionId` 稳定排序，与服务端列举顺序无关。
 */
export function filterGuiContributions(
  contributions: readonly PluginGuiContribution[],
  options: {
    slot: PluginGuiMountSlot;
    sessionId?: string;
    toolName?: string;
  },
): PluginGuiContribution[] {
  const seen = new Set<string>();
  const matched: PluginGuiContribution[] = [];
  for (const entry of contributions) {
    if (entry.slot !== options.slot) continue;
    if (entry.scope === "session" && !options.sessionId) continue;
    if (options.toolName && entry.toolNames && entry.toolNames.length > 0) {
      if (!entry.toolNames.includes(options.toolName)) continue;
    }
    const key = `${entry.pluginId}\u0000${entry.contributionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(entry);
  }
  return matched.toSorted(
    (a, b) =>
      a.pluginId.localeCompare(b.pluginId) ||
      a.contributionId.localeCompare(b.contributionId),
  );
}

/**
 * 合并流式文本增量或重置快照，并裁切至前端有界驻留窗口（64 KiB）。
 */
export function mergeStreamText(existing: string | undefined, chunk: string, reset?: boolean): string {
  const combined = reset || !existing ? chunk : `${existing}${chunk}`;
  if (combined.length <= PLUGIN_GUI_MAX_STREAM_CHARS) return combined;
  return combined.slice(combined.length - PLUGIN_GUI_MAX_STREAM_CHARS);
}

/**
 * 维护窗口内活跃隔离页面 `iframe` 的 LRU 预算，超出上限时淘汰最久未使用的实例键。
 */
export function touchActivePageBudget(
  order: readonly string[],
  pageKey: string,
  maxActive = PLUGIN_GUI_MAX_ACTIVE_PAGES,
): string[] {
  const next = order.filter((item) => item !== pageKey);
  next.push(pageKey);
  if (next.length <= maxActive) return next;
  return next.slice(next.length - maxActive);
}

export function isNarrowPluginViewport(widthOverride?: number): boolean {
  if (typeof widthOverride === "number") return widthOverride < PLUGIN_GUI_NARROW_BREAKPOINT_PX;
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(`(max-width: ${PLUGIN_GUI_NARROW_BREAKPOINT_PX - 1}px)`).matches;
  }
  return window.innerWidth < PLUGIN_GUI_NARROW_BREAKPOINT_PX;
}
