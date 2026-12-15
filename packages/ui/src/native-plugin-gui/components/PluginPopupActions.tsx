import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { PluginUiIcon } from "@/native-plugin-ui/index.js";
import type { PluginGuiContribution } from "../contract.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";

export function PluginPopupActions({
  entries,
  isEntryCurrent,
  isEntryDisabled,
  trigger,
}: {
  entries: readonly PluginGuiContribution[];
  isEntryCurrent?: (entry: PluginGuiContribution) => boolean | undefined;
  isEntryDisabled?: (entry: PluginGuiContribution) => boolean;
  trigger: (entry: PluginGuiContribution, trusted: boolean) => void;
}) {
  const { locale } = useZCodeIntl();
  return (
    <div className="min-w-0 border-t border-border">
      {entries.map((entry) => {
        const title = resolvePluginContributionTitle(entry, locale);
        const current = isEntryCurrent?.(entry);
        return (
          <button
            key={`${entry.pluginId}:${entry.contributionId}`}
            type="button"
            data-testid={`plugin-action:${entry.pluginId}/${entry.contributionId}`}
            title={title}
            aria-current={current}
            disabled={isEntryDisabled?.(entry)}
            className="flex min-h-9 w-full min-w-0 items-center gap-2 px-4 text-left text-ui-sm text-foreground-subtle hover:bg-menu-hover hover:text-foreground focus-visible:bg-selected disabled:opacity-50"
            onClick={(event) => trigger(entry, event.nativeEvent.isTrusted)}
          >
            <PluginUiIcon className="size-3.5 shrink-0" name={entry.icon} />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {current ? (
              <CheckIcon aria-hidden className="size-3.5 shrink-0" />
            ) : entry.targetSurfaceId ? (
              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
