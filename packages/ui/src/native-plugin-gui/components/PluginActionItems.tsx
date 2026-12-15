import {dispatchPaletteCommand} from "./PluginPaletteCommands.js";
import {useEffectiveShortcutBindings} from "@/shortcuts/useShortcutBindings.js";
import {formatShortcutBindingLabel} from "@/shortcuts/label.js";
import {isPluginShortcutId} from "@picode/shared";
import {useSessionHandoff} from "./useSessionHandoff.js";
import { useSessionSurfaceObservations } from "./useSessionSurfaceObservations.js";
import { PluginPopupActions } from "./PluginPopupActions.js";
import { cn } from "@/components/lib/utils.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { CommandItem } from "@/components/ui/command.js";
import { ContextMenuItem } from "@/components/ui/context-menu.js";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PluginUiIcon } from "@/native-plugin-ui/index.js";
import type {
  PluginGuiCallResult,
  PluginGuiContribution,
  PluginGuiFrozenContext,
  PluginGuiMountSlot,
  PluginGuiOpenSurfaceRequest,
  PluginGuiSurfaceSnapshot,
} from "../contract.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";
import { usePluginGuiSlot, usePluginGuiSurface } from "../store/PluginGuiDirectoryStore.js";

export interface PluginActionItemsProps {
  slot: PluginGuiMountSlot;
  mode:
    | "buttons"
    | "popupItems"
    | "dropdownItems"
    | "contextItems"
    | "badges"
    | "paletteItems"
    | "customMenuItems"
    | "selectionMenuButtons";
  MenuItemComponent?: React.ComponentType<{
    children: React.ReactNode;
    "data-testid"?: string;
    onSelect?: () => void;
  }>;
  /** null 表示这个入口没有会话。 */
  sessionId?: string | null;
  /** 工作区贡献以工作区为执行目标，即使菜单在一个会话里打开。 */
  respectActionScope?: boolean;
  toolName?: string;
  /** 仅用于展示静态或动态状态，在用户真正点击/选择时连同当前目标一起冻结提交。 */
  getFrozenContext?: (entry: PluginGuiContribution) => PluginGuiFrozenContext;
  frozenContext?: PluginGuiFrozenContext;
  isEntryCurrent?: (entry: PluginGuiContribution) => boolean | undefined;
  isEntryDisabled?: (entry: PluginGuiContribution) => boolean;
  onAfterTrigger?: () => void;
  onActionDispatch?: (
    entry: PluginGuiContribution,
    result?: Promise<PluginGuiCallResult>,
  ) => PluginGuiOpenSurfaceRequest["confirmation"] | void;
  className?: string;
}

function PaletteBindingLabel({entry}:{entry:PluginGuiContribution}){
  const effective=useEffectiveShortcutBindings();
  const id=entry.shortcutCommandId;
  const text=id&&isPluginShortcutId(id)?(effective[id]??[]).map(b=>formatShortcutBindingLabel(b)).join(" / "):entry.shortcut;
  return text?<span className="text-ui-xs text-foreground-subtlest">{text}</span>:null;
}
function resolveContributionBadgeText(
  contribution: PluginGuiContribution,
  snapshot: PluginGuiSurfaceSnapshot,
): string {
  const count = snapshot.state.runningCount ?? snapshot.state.count;
  const staticFallback =
    typeof contribution.badge === "string"
      ? contribution.badge
      : (contribution.badge?.fallback ?? "");
  if (typeof snapshot.state.badge === "string") return snapshot.state.badge;
  if (typeof count === "number") return count > 0 ? String(count) : "";
  return staticFallback;
}

function PluginDynamicBadge({
  contribution,
  sessionId,
}: {
  contribution: PluginGuiContribution;
  sessionId?: string;
}) {
  const { locale } = useZCodeIntl();
  const { snapshot } = usePluginGuiSurface({
    pluginId: contribution.pluginId,
    surfaceId: contribution.surfaceId,
    sessionId,
    enabled: contribution.hasBackend,
  });
  const title = resolvePluginContributionTitle(contribution, locale);
  const dynamicText = resolveContributionBadgeText(contribution, snapshot);
  if (!dynamicText && (contribution.hasBackend || contribution.badge !== undefined)) return null;
  if (!dynamicText && !title) return null;
  const label = dynamicText ? `${title} ${dynamicText}` : title;
  return (
    <Badge
      className="gap-1 border-border bg-surface text-ui-xs text-foreground-subtle"
      data-testid={`plugin-badge:${contribution.pluginId}/${contribution.contributionId}`}
      variant="outline"
    >
      {contribution.icon ? <PluginUiIcon className="size-3" name={contribution.icon} /> : null}
      <span>{label}</span>
    </Badge>
  );
}

function PluginActionButtonItem({
  entry,
  onTrigger,
  sessionId,
}: {
  entry: PluginGuiContribution;
  onTrigger: (entry: PluginGuiContribution, trusted: boolean) => void;
  sessionId?: string;
}) {
  const { locale } = useZCodeIntl();
  const title = resolvePluginContributionTitle(entry, locale);
  const hasDynamicBadge = entry.badge !== undefined;
  const { snapshot } = usePluginGuiSurface({
    pluginId: entry.pluginId,
    surfaceId: entry.surfaceId,
    sessionId,
    enabled: hasDynamicBadge && entry.hasBackend,
  });

  if (hasDynamicBadge) {
    const badgeText = resolveContributionBadgeText(entry, snapshot);
    if (!badgeText) return null;
    return (
      <ControlHintTooltip title={title}>
        <Button
          aria-label={`${title} (${badgeText})`}
          className="rounded-lg px-1.5 text-ui-base text-[var(--color-foreground-subtle)] tabular-nums"
          data-testid={`plugin-action:${entry.pluginId}/${entry.contributionId}`}
          onClick={(event) => onTrigger(entry, event.nativeEvent.isTrusted)}
          size="default"
          type="button"
          variant="ghost"
        >
          <PluginUiIcon className="size-3.5 shrink-0" name={entry.icon} />
          <span>{badgeText}</span>
        </Button>
      </ControlHintTooltip>
    );
  }

  return (
    <Button
      className="gap-1.5 text-ui-sm"
      data-testid={`plugin-action:${entry.pluginId}/${entry.contributionId}`}
      onClick={(event) => onTrigger(entry, event.nativeEvent.isTrusted)}
      size="sm"
      type="button"
      variant="ghost"
    >
      <PluginUiIcon className="size-3.5 shrink-0" name={entry.icon} />
      <span>{title}</span>
    </Button>
  );
}

/**
 * 轻量触发器 / 菜单项 / 状态徽章 / 命令项容器（`<PluginActionItems />`）：
 * - 零贡献严格返回 `null`；
 * - 仅接受 `renderer: "native"` 元数据，禁止在高频菜单/行内挂载 `iframe`；
 * - 真实点击/选择时刻冻结上下文，决定调用 `openSurface` 或后端 `call`。
 */
export function PluginActionItems({
  MenuItemComponent,
  className,
  frozenContext,
  getFrozenContext,
  isEntryCurrent,
  isEntryDisabled,
  mode,
  onActionDispatch,
  onAfterTrigger,
  respectActionScope = false,
  sessionId,
  slot,
  toolName,
}: PluginActionItemsProps) {
  const { locale } = useZCodeIntl();
  const { contributions, dir } = usePluginGuiSlot(slot, { sessionId, toolName });
  const entries = contributions.filter(
    (entry) => entry.container === "action" && entry.renderer === "native",
  );
  useSessionSurfaceObservations(dir?.workspace ?? null, sessionId ?? undefined, entries);
  const handoff=useSessionHandoff(dir?.workspace??null,slot==="session.menu"?sessionId??undefined:undefined,entries);
  if (!dir || entries.length === 0) return null;

  const trigger = (entry: PluginGuiContribution, trusted: boolean) => {
    if (!trusted || isEntryDisabled?.(entry)) return;
    if(entry.slot==="app.commandPalette"){
      void dispatchPaletteCommand(dir,entry,sessionId??undefined)?.catch(()=>{});
      onAfterTrigger?.();return;
    }
    const handingOver=handoff(entry);
    if(handingOver){void handingOver.catch(()=>{});onAfterTrigger?.();return;}
    const actionSessionId = respectActionScope && entry.scope === "workspace"
      ? undefined
      : (sessionId ?? undefined);
    const resolvedContext: PluginGuiFrozenContext = {
      ...(getFrozenContext ? getFrozenContext(entry) : frozenContext),
      slot: entry.slot,
      surfaceId: entry.surfaceId,
    };
    if (entry.targetSurfaceId) {
      const confirmation = onActionDispatch?.(entry);
      dir.openSurface({
        ...(confirmation ? { confirmation } : {}),
        pluginId: entry.pluginId,
        surfaceId: entry.targetSurfaceId,
        title: entry.title,
        ...(entry.titleI18n ? { titleI18n: entry.titleI18n } : {}),
        ...(entry.icon ? { icon: entry.icon } : {}),
        slot: entry.slot,
        sessionId: actionSessionId,
        frozenContext: resolvedContext,
      });
    } else {
      const method = entry.actionIds[0] ?? entry.contributionId;
      const result = dir.call({
        pluginId: entry.pluginId,
        method,
        sessionId: actionSessionId,
        frozenContext: resolvedContext,
      });
      onActionDispatch?.(entry, result);
    }
    onAfterTrigger?.();
  };

  if (mode === "badges") {
    return (
      <span
        className={cn("inline-flex items-center gap-1 empty:hidden", className)}
        data-testid={`plugin-badges:${slot}`}
      >
        {entries.map((entry) => (
          <PluginDynamicBadge
            contribution={entry}
            key={`${entry.pluginId}:${entry.contributionId}`}
            sessionId={sessionId ?? undefined}
          />
        ))}
      </span>
    );
  }

  if (mode === "buttons") {
    return (
      <div
        className={cn("flex items-center gap-1 empty:hidden", className)}
        data-testid={`plugin-actions:${slot}`}
      >
        {entries.map((entry) => (
          <PluginActionButtonItem
            entry={entry}
            key={`${entry.pluginId}:${entry.contributionId}`}
            onTrigger={trigger}
            sessionId={sessionId ?? undefined}
          />
        ))}
      </div>
    );
  }

  if (mode === "popupItems") {
    return (
      <PluginPopupActions
        entries={entries}
        isEntryCurrent={isEntryCurrent}
        isEntryDisabled={isEntryDisabled}
        trigger={trigger}
      />
    );
  }

  if (mode === "dropdownItems") {
    return (
      <>
        {entries.map((entry) => (
          <DropdownMenuItem
            disabled={isEntryDisabled?.(entry)}
            data-testid={`plugin-action:${entry.pluginId}/${entry.contributionId}`}
            key={`${entry.pluginId}:${entry.contributionId}`}
            // Radix DropdownMenuItem 的 onSelect 传入内部合成 CustomEvent，其 isTrusted 恒为 false；
            // 与 customMenuItems / CommandItem 保持一致直接按菜单用户选择触发。
            onSelect={() => trigger(entry, true)}
          >
            <PluginUiIcon className="size-4 shrink-0 text-foreground-subtle" name={entry.icon} />
            <span className="min-w-0 flex-1 truncate">
              {resolvePluginContributionTitle(entry, locale)}
            </span>
          </DropdownMenuItem>
        ))}
      </>
    );
  }

  if (mode === "contextItems") {
    return (
      <>
        {entries.map((entry) => (
          <ContextMenuItem
            data-testid={`plugin-action:${entry.pluginId}/${entry.contributionId}`}
            key={`${entry.pluginId}:${entry.contributionId}`}
            // Radix ContextMenuItem 的 onSelect 同样是合成 CustomEvent（isTrusted 恒为 false）。
            onSelect={() => trigger(entry, true)}
          >
            <PluginUiIcon className="size-4 shrink-0 text-foreground-subtle" name={entry.icon} />
            <span className="min-w-0 flex-1 truncate">
              {resolvePluginContributionTitle(entry, locale)}
            </span>
          </ContextMenuItem>
        ))}
      </>
    );
  }

  if (mode === "customMenuItems" && MenuItemComponent) {
    return (
      <>
        {entries.map((entry) => (
          <MenuItemComponent
            data-testid={`plugin-action:${entry.pluginId}/${entry.contributionId}`}
            key={`${entry.pluginId}:${entry.contributionId}`}
            onSelect={() => trigger(entry, true)}
          >
            {resolvePluginContributionTitle(entry, locale)}
          </MenuItemComponent>
        ))}
      </>
    );
  }

  if (mode === "selectionMenuButtons") {
    return (
      <>
        {entries.map((entry) => (
          <div className="contents" key={`${entry.pluginId}:${entry.contributionId}`}>
            <div className="w-px shrink-0 bg-border" />
            <button
              className="min-w-0 px-2.5 py-1.5 text-ui-sm hover:bg-menu-hover"
              data-testid={`plugin-action:${entry.pluginId}/${entry.contributionId}`}
              onClick={(event) => trigger(entry, event.nativeEvent.isTrusted)}
              type="button"
            >
              {resolvePluginContributionTitle(entry, locale)}
            </button>
          </div>
        ))}
      </>
    );
  }

  return (
    <>
      {entries.map((entry) => {
        const title = resolvePluginContributionTitle(entry, locale);
        return (
          <CommandItem
            data-testid={`plugin-palette:${entry.pluginId}/${entry.contributionId}`}
            key={`${entry.pluginId}:${entry.contributionId}`}
            onSelect={() => trigger(entry, true)}
            value={`${title} ${entry.title} ${entry.pluginId}`}
          >
            <PluginUiIcon className="size-4 shrink-0 text-foreground-subtle" name={entry.icon} />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {entry.shortcutCommandId?<PaletteBindingLabel entry={entry}/>:entry.shortcut?<span className="text-ui-xs text-foreground-subtlest">{entry.shortcut}</span>:null}
          </CommandItem>
        );
      })}
    </>
  );
}
