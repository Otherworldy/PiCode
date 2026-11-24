import { AppWindowIcon } from "lucide-react";
import type { ZCodeNativePluginPageControlResult } from "@picode/shared";
import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { NativePluginPageNavigationEntry } from "../contract.js";

export type PageListItem = Extract<
  ZCodeNativePluginPageControlResult,
  { status: "listed" }
>["pages"][number];

/** 菜单列举状态：产品入口只区分空闲/加载/就绪/失败，不缓存宿主错误码。 */
export interface ListState {
  status: "idle" | "loading" | "ready" | "failed";
  pages: PageListItem[];
  navigationEntries?: readonly NativePluginPageNavigationEntry[];
}

export const IDLE_LIST: ListState = { pages: [], status: "idle" };

export type NativePluginPageLauncherNotice = "failed" | "unavailable" | null;

export interface NativePluginPageLauncherMenuProps {
  listState: ListState;
  navigationEntries?: readonly NativePluginPageNavigationEntry[] | undefined;
  notice: NativePluginPageLauncherNotice;
  onSelect: (item: PageListItem) => void;
}

/** 菜单里的列举结果与中性提示；入口按钮、下拉容器与打开后的视图仍由 `NativePluginPageLauncher` 持有。 */
export function NativePluginPageLauncherMenu({
  listState,
  navigationEntries = [],
  notice,
  onSelect,
}: NativePluginPageLauncherMenuProps) {
  const { intl } = useZCodeIntl();
  const items = listState.pages.map((page) => ({
    target: page,
    title: page.title,
    testId: `native-plugin-page-item:${page.pluginId}/${page.contributionId}`,
  }));
  for (const entry of navigationEntries) {
    const target = listState.pages.find(
      (page) =>
        page.pluginId === entry.pluginId && page.contributionId === entry.pageContributionId,
    );
    if (!target) continue;
    items.push({
      target,
      title: entry.title,
      testId: `native-plugin-navigation-item:${entry.slot}:${entry.pluginId}/${entry.contributionId}`,
    });
  }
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
