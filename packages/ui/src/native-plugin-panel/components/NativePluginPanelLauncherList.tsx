import { PuzzleIcon } from "lucide-react";
import type { NativePluginPanelRef } from "../contract.js";

/** 打开按钮的稳定标识，供测试与自动化定位；不承载授权或代次。 */
export function buildNativePluginPanelLauncherItemId(
  panel: Pick<NativePluginPanelRef, "contributionId" | "pluginId">,
): string {
  return `native-plugin-panel:${panel.pluginId}/${panel.contributionId}`;
}

/**
 * "打开标签页"里的原生插件面板入口，与内建项和插件页面项共用同一列表/网格。
 * 标题与来源都来自宿主已授权的快照，客户端不自造名称。
 */
export function NativePluginPanelLauncherList({
  itemClassName,
  onOpen,
  panels,
}: {
  itemClassName: string;
  onOpen: (panel: NativePluginPanelRef) => void;
  panels: readonly NativePluginPanelRef[];
}) {
  if (panels.length === 0) return null;
  return (
    <>
      {panels.map((panel) => (
        <button
          key={buildNativePluginPanelLauncherItemId(panel)}
          type="button"
          data-side-pane-open-tab-item={buildNativePluginPanelLauncherItemId(panel)}
          className={itemClassName}
          onClick={() => onOpen(panel)}
        >
          <PuzzleIcon className="size-4 shrink-0 text-foreground-subtle" />
          <span className="side-pane-open-tab-button-label min-w-0 flex-1 truncate text-left">
            {panel.title}
          </span>
          <span className="max-w-[45%] shrink truncate text-ui-sm text-foreground-subtlest">
            {panel.pluginId}
          </span>
        </button>
      ))}
    </>
  );
}
