import { useMemo } from "react";
import {
  isPluginShortcutId,
  type ShortcutCommandEntry,
  type ShortcutCommandId,
} from "@picode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  usePluginGuiSlot,
  type PluginGuiDirectoryValue,
} from "../store/PluginGuiDirectoryStore.js";
import type { PluginGuiContribution } from "../contract.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";

/** Both input devices dispatch the same current menu entry, not a globally registered callback. */
export function dispatchPaletteCommand(
  dir: Pick<
    PluginGuiDirectoryValue,
    "refreshRevision" | "loading" | "contributions" | "activeSessionId" | "openSurface" | "call"
  >,
  entry: PluginGuiContribution,
  sessionId?: string,
) {
  if (
    entry.slot !== "app.commandPalette" ||
    dir.loading ||
    dir.refreshRevision === null ||
    !dir.contributions.includes(entry) ||
    (entry.scope === "session" && (!sessionId || sessionId !== dir.activeSessionId))
  )
    return;
  const frozenContext = { slot: entry.slot, surfaceId: entry.surfaceId };
  if (entry.targetSurfaceId)
    dir.openSurface({
      pluginId: entry.pluginId,
      surfaceId: entry.targetSurfaceId,
      title: entry.title,
      titleI18n: entry.titleI18n,
      icon: entry.icon,
      slot: entry.slot,
      sessionId,
      frozenContext,
    });
  else
    return dir.call({
      pluginId: entry.pluginId,
      method: entry.actionIds[0] ?? entry.contributionId,
      // 旧 Host 也会列出 viewId，但严格校验旧调用形状；只有显式协商的命令才携带新字段。
      ...(entry.shortcutCommandId && entry.viewId ? { expectedViewId: entry.viewId } : {}),
      sessionId,
      frozenContext,
    });
}

export function usePluginPaletteCommands(configure = false) {
  const { dir, contributions } = usePluginGuiSlot("app.commandPalette");
  const { locale } = useZCodeIntl();
  return useMemo(() => {
    const entries: ShortcutCommandEntry[] = [],
      labels = new Map<ShortcutCommandId, string>(),
      handlers: Partial<Record<ShortcutCommandId, () => void>> = {};
    if (dir && !dir.loading && dir.refreshRevision !== null)
      for (const entry of configure ? dir.contributions : contributions) {
        if (entry.slot !== "app.commandPalette") continue;
        const id = entry.shortcutCommandId;
        if (!id || !isPluginShortcutId(id) || entry.renderer !== "native") continue;
        entries.push({ id, channel: "window", defaultBindings: [] });
        labels.set(id, resolvePluginContributionTitle(entry, locale) + " · " + entry.pluginId);
        handlers[id] = () => {
          void dispatchPaletteCommand(dir, entry, dir.activeSessionId)?.catch(() => {});
        };
      }
    return { entries, labels, handlers };
  }, [configure, dir, contributions, locale]);
}
