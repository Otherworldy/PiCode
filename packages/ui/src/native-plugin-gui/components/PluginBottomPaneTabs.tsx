import { TabsContent, TabsTrigger } from "@/components/ui/tabs.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PluginUiIcon } from "@/native-plugin-ui/index.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";
import { useOptionalPluginGuiDirectory, usePluginGuiSlot } from "../store/PluginGuiDirectoryStore.js";
import { PluginPaneHost } from "./PluginPaneHost.js";

export function useBottomPanePluginTabs() {
  const dir = useOptionalPluginGuiDirectory();
  const { contributions } = usePluginGuiSlot("workspace.bottomPane.tab", {
    sessionId: dir?.activeSessionId,
  });
  return { tabs: contributions, activeSessionId: dir?.activeSessionId };
}

export function PluginBottomPaneTabTriggers() {
  const { locale } = useZCodeIntl();
  const { tabs } = useBottomPanePluginTabs();
  return (
    <>
      {tabs.map((entry) => {
        const tabValue = `plugin:${entry.pluginId}:${entry.surfaceId}`;
        return (
          <TabsTrigger
            className="h-7 gap-1.5 rounded-md px-2 text-ui-sm font-normal"
            data-testid={`bottom-pane-plugin-tab:${entry.pluginId}/${entry.contributionId}`}
            key={tabValue}
            value={tabValue}
          >
            <PluginUiIcon className="size-3.5 shrink-0" name={entry.icon} />
            <span className="truncate">{resolvePluginContributionTitle(entry, locale)}</span>
          </TabsTrigger>
        );
      })}
    </>
  );
}

export function PluginBottomPaneTabContents() {
  const { locale } = useZCodeIntl();
  const { tabs, activeSessionId } = useBottomPanePluginTabs();
  return (
    <>
      {tabs.map((entry) => {
        const tabValue = `plugin:${entry.pluginId}:${entry.surfaceId}`;
        return (
          <TabsContent
            className="h-full min-h-0 flex-1 data-[state=inactive]:hidden"
            key={tabValue}
            value={tabValue}
          >
            <PluginPaneHost
              pluginId={entry.pluginId}
              presentation="auto"
              sessionId={entry.scope === "session" ? activeSessionId : undefined}
              surfaceId={entry.surfaceId}
              title={resolvePluginContributionTitle(entry, locale)}
              titleI18n={entry.titleI18n}
            />
          </TabsContent>
        );
      })}
    </>
  );
}
