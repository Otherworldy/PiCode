import { cn } from "@/components/lib/utils.js";
import type {
  PluginGuiContribution,
  PluginGuiFrozenContext,
  PluginGuiMountSlot,
} from "../contract.js";
import { isGuiSectionVisible } from "../domain/surfaceVisibility.js";
import { usePluginGuiSlot, usePluginGuiSurface } from "../store/PluginGuiDirectoryStore.js";
import { PluginSurfaceBody } from "./PluginSurfaceBody.js";

export interface PluginSectionHostProps {
  slot: PluginGuiMountSlot;
  sessionId?: string;
  toolName?: string;
  frozenContext?: PluginGuiFrozenContext;
  /**
   * - `card`（默认）：独立圆角卡片容器，适合消息流或页面内嵌区块；
   * - `inline`：融入已有浮层/工具展开面板（如状态胶囊分区、工具卡内容区），不重复套外层卡片边框。
   */
  appearance?: "card" | "inline";
  /** `appearance="inline"` 且前有兄弟分区时绘制与宿主一致的顶部 hairline 分割线。 */
  separated?: boolean;
  className?: string;
  itemClassName?: string;
  /** 限制嵌入页卡片高度，避免恶意或过长插件撑坏聊天流。 */
  pageMaxHeightClass?: string;
}

function PluginSectionEntryItem({
  appearance,
  entry,
  frozenContext,
  itemClassName,
  pageMaxHeightClass,
  sessionId,
}: {
  appearance: "card" | "inline";
  entry: PluginGuiContribution;
  frozenContext?: PluginGuiFrozenContext;
  itemClassName?: string;
  pageMaxHeightClass: string;
  sessionId?: string;
}) {
  const effectiveSessionId = entry.scope === "session" ? sessionId : undefined;
  const { snapshot } = usePluginGuiSurface({
    pluginId: entry.pluginId,
    surfaceId: entry.surfaceId,
    sessionId: effectiveSessionId,
    enabled: entry.renderer === "native",
  });

  if (!isGuiSectionVisible(entry, snapshot)) {
    return null;
  }

  const body = (
    <PluginSurfaceBody
      contribution={entry}
      frozenContext={{
        ...frozenContext,
        surfaceId: entry.surfaceId,
        slot: entry.slot,
      }}
      pageClassName={pageMaxHeightClass}
      sessionId={effectiveSessionId}
      suspendWhenOffscreen
    />
  );

  if (appearance === "inline") {
    return (
      <div
        className={cn("min-w-0", itemClassName)}
        data-testid={`plugin-section:${entry.pluginId}/${entry.contributionId}`}
      >
        {body}
      </div>
    );
  }

  return (
    <div
      className={cn("min-w-0 rounded-xl border border-card-border bg-card p-3", itemClassName)}
      data-testid={`plugin-section:${entry.pluginId}/${entry.contributionId}`}
    >
      {body}
    </div>
  );
}

/**
 * 嵌入式区块宿主（`<PluginSectionHost />`）：
 * - 零贡献或所有条目 `when` 条件不满足时严格静默，不留空框、空标题或多余分隔线；
 * - 统一承载 `native` 与隔离 `page`（含离屏挂起与每窗口活跃 iframe 预算）。
 */
export function PluginSectionHost({
  appearance = "card",
  className,
  frozenContext,
  itemClassName,
  pageMaxHeightClass = "h-64 max-h-[420px]",
  separated = false,
  sessionId,
  slot,
  toolName,
}: PluginSectionHostProps) {
  const { contributions } = usePluginGuiSlot(slot, { sessionId, toolName });
  const sectionEntries = contributions.filter((entry) => entry.container === "section");
  if (sectionEntries.length === 0) return null;

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2 empty:hidden",
        appearance === "inline" && separated && "border-t border-border pt-2",
        className,
      )}
      data-testid={`plugin-section-host:${slot}`}
    >
      {sectionEntries.map((entry) => (
        <PluginSectionEntryItem
          appearance={appearance}
          entry={entry}
          frozenContext={frozenContext}
          itemClassName={itemClassName}
          key={`${entry.pluginId}:${entry.contributionId}`}
          pageMaxHeightClass={pageMaxHeightClass}
          sessionId={sessionId}
        />
      ))}
    </div>
  );
}
