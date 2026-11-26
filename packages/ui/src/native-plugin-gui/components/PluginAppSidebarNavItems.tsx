import { Puzzle } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { PluginGuiOpenSurfaceRequest } from "../contract.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";
import { usePluginGuiSlot } from "../store/PluginGuiDirectoryStore.js";

export function PluginAppSidebarNavItems({
  activeMainView,
  onSelectMainView,
}: {
  activeMainView: { pluginId: string; surfaceId: string } | null;
  onSelectMainView: (request: PluginGuiOpenSurfaceRequest) => void;
}) {
  const { locale } = useZCodeIntl();
  const { contributions, dir } = usePluginGuiSlot("app.sidebar.nav");
  const items = contributions.filter(
    (entry) => entry.container === "action" && entry.renderer === "native",
  );
  if (!dir || items.length === 0) return null;

  return (
    <>
      {items.map((entry) => {
        const targetSurfaceId = entry.targetSurfaceId ?? entry.surfaceId;
        const active =
          activeMainView?.pluginId === entry.pluginId &&
          activeMainView?.surfaceId === targetSurfaceId;
        const title = resolvePluginContributionTitle(entry, locale);
        return (
          <button
            className={cn(
              "inline-flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 overflow-hidden rounded-lg px-2.5 text-ui-base hover:bg-surface-hover hover:text-foreground",
              active && "bg-surface-hover text-foreground",
            )}
            data-testid={`sidebar-plugin-nav:${entry.pluginId}/${entry.contributionId}`}
            key={`${entry.pluginId}:${entry.contributionId}`}
            onClick={(event) => {
              if (!event.nativeEvent.isTrusted) return;
              if (entry.targetSurfaceId) {
                onSelectMainView({
                  pluginId: entry.pluginId,
                  surfaceId: entry.targetSurfaceId,
                  title: entry.title,
                  ...(entry.titleI18n ? { titleI18n: entry.titleI18n } : {}),
                  slot: "app.mainView",
                });
              } else {
                void dir.call({
                  pluginId: entry.pluginId,
                  method: entry.actionIds[0] ?? entry.contributionId,
                  frozenContext: { slot: entry.slot, surfaceId: entry.surfaceId },
                });
              }
            }}
            type="button"
          >
            <Puzzle className="size-4 shrink-0" />
            <span className="truncate">{title}</span>
          </button>
        );
      })}
    </>
  );
}
