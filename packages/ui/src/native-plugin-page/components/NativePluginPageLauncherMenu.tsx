import { AppWindowIcon } from "lucide-react";
import type { ZCodeNativePluginPageControlResult } from "@picode/shared";
import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export type PageListItem = Extract<
  ZCodeNativePluginPageControlResult,
  { status: "listed" }
>["pages"][number];

export interface ListState {
  status: "idle" | "loading" | "ready" | "failed";
  pages: PageListItem[];
}

export const IDLE_LIST: ListState = { pages: [], status: "idle" };

export type NativePluginPageLauncherNotice = "failed" | "unavailable" | null;

export interface NativePluginPageLauncherMenuProps {
  listState: ListState;
  notice: NativePluginPageLauncherNotice;
  onSelect: (item: PageListItem) => void;
}

export function NativePluginPageLauncherMenu({
  listState,
  notice,
  onSelect,
}: NativePluginPageLauncherMenuProps) {
  const { intl } = useZCodeIntl();
  const items = listState.pages.map((page) => ({
    target: page,
    title: page.title,
    testId: `native-plugin-page-item:${page.pluginId}/${page.contributionId}`,
  }));
  return (
    <>
      {listState.status === "ready" ? (
        items.map(({ target, title, testId }) => (
          <DropdownMenuItem data-testid={testId} key={testId} onSelect={() => onSelect(target)}>
            <AppWindowIcon className="size-4 shrink-0 text-foreground-subtle" />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            <span className="max-w-[45%] shrink truncate text-ui-sm text-foreground-subtlest">
              {target.pluginId}
            </span>
          </DropdownMenuItem>
        ))
      ) : (
        <DropdownMenuLabel className="max-w-72 whitespace-normal text-ui-sm text-foreground-subtlest">
          {intl.formatMessage({
            id:
              listState.status === "loading"
                ? "nativePluginPage.menu.loading"
                : listState.status === "failed"
                  ? "nativePluginPage.menu.failed"
                  : "nativePluginPage.menu.empty",
          })}
        </DropdownMenuLabel>
      )}
      {notice ? (
        <DropdownMenuLabel
          className="max-w-72 whitespace-normal text-ui-sm text-foreground-subtlest"
          data-testid="native-plugin-page-notice"
        >
          {intl.formatMessage({
            id:
              notice === "unavailable"
                ? "pluginUi.page.unavailable"
                : "nativePluginPage.openFailed",
          })}
        </DropdownMenuLabel>
      ) : null}
    </>
  );
}
