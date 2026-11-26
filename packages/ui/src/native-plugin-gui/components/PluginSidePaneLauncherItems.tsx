import { DropdownMenuItem } from "@/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PluginUiIcon } from "@/native-plugin-ui/index.js";
import type { PluginGuiContribution } from "../contract.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";
import { usePluginGuiSlot } from "../store/PluginGuiDirectoryStore.js";

export interface PluginSidePaneTarget {
  pluginId: string;
  contributionId: string;
  surfaceId: string;
  title: string;
  titleI18n?: Record<string, string>;
  icon?: string;
  sessionId?: string;
}

export function PluginSidePaneLauncherItems({
  itemClassName,
  mode,
  onOpenTab,
  sessionId,
}: {
  mode: "dropdown" | "launcher";
  sessionId?: string;
  itemClassName?: string;
  onOpenTab: (target: PluginSidePaneTarget) => void;
}) {
  const { locale } = useZCodeIntl();
  const { contributions } = usePluginGuiSlot("workspace.sidePane.tab", { sessionId });
  const tabs = contributions.filter((entry) => entry.container === "panel");
  if (tabs.length === 0) return null;

  const toTarget = (entry: PluginGuiContribution): PluginSidePaneTarget => ({
    pluginId: entry.pluginId,
    contributionId: entry.contributionId,
    surfaceId: entry.surfaceId,
    title: entry.title,
    ...(entry.titleI18n ? { titleI18n: entry.titleI18n } : {}),
    ...(entry.icon ? { icon: entry.icon } : {}),
    ...(entry.scope === "session" && sessionId ? { sessionId } : {}),
  });

  if (mode === "dropdown") {
    return (
      <>
        {tabs.map((entry) => (
          <DropdownMenuItem
            data-side-pane-add-item={`plugin-gui:${entry.pluginId}/${entry.contributionId}`}
            key={`${entry.pluginId}:${entry.contributionId}`}
            onSelect={() => onOpenTab(toTarget(entry))}
          >
            <PluginUiIcon className="size-4 shrink-0" name={entry.icon} />
            <span className="truncate">{resolvePluginContributionTitle(entry, locale)}</span>
          </DropdownMenuItem>
        ))}
      </>
    );
  }

  return (
    <>
      {tabs.map((entry) => (
        <button
          className={itemClassName}
          data-side-pane-open-tab-item={`plugin-gui:${entry.pluginId}/${entry.contributionId}`}
          key={`${entry.pluginId}:${entry.contributionId}`}
          onClick={() => onOpenTab(toTarget(entry))}
          type="button"
        >
          <PluginUiIcon className="size-4 text-foreground-subtle" name={entry.icon} />
          <span className="side-pane-open-tab-button-label min-w-0 flex-1 truncate text-left">
            {resolvePluginContributionTitle(entry, locale)}
          </span>
        </button>
      ))}
    </>
  );
}
