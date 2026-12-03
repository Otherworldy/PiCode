/* eslint-disable max-lines -- 插件页外壳集中维护两级 Tabs、两个维度的计数与空/失败态投影，拆分需先定状态边界。 */
import type { ReactNode } from "react";
import { Box, Plus, Puzzle, RefreshCw } from "lucide-react";
import type { ZCodePluginMarketplaceSummary } from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { PiPluginInventory } from "@/settings/PiPluginsSection.js";
import {
  PluginStoreCard,
  PluginStoreInstallButton,
  type PluginStoreActions,
} from "@/settings/PluginStoreCard.js";
import {
  resolvePluginDisplayName,
  storeItemMatches,
  type StorePluginItem,
} from "@/settings/pluginStoreListing.js";
import { PluginInventorySourcesButton } from "@/settings/PluginInventorySourcesButton.js";
import { PluginStoreCardList } from "@/settings/PluginStoreCardList.js";
import { resolveMarketplaceDisplayName } from "@/settings/pluginSourceLabel.js";
import {
  SETTINGS_SEGMENTED_TABS_LIST_CLASS,
  SETTINGS_SEGMENTED_TABS_TRIGGER_CLASS,
} from "@/settings/SettingsSegmentedTabs.js";

export type PluginView = "installed" | "marketplace";
export type PluginKind = "picode" | "pi";

const dimensions = [
  { kind: "picode", label: "settings.plugins.picode.inlineTitle", Icon: Puzzle },
  { kind: "pi", label: "settings.plugins.pi.title", Icon: Box },
] as const;

const statuses = [
  { view: "installed", label: "settings.plugins.store.installedStrip" },
  { view: "marketplace", label: "settings.plugins.picode.availableTab" },
] as const;

/**
 * 插件页主体：一级用原生 Tabs（line）切插件类型，二级用原生 Tabs（分段）切已安装 / 可安装。
 * 目录、安装记录与启停态由目标 Host 所有；这里只按当前维度与状态投影，并转发动作。
 */
export function PluginInventoryView({
  view,
  kind,
  onKindChange,
  onViewChange,
  pi,
  piScopeAction,
  items,
  query,
  sources,
  actions,
  nativeLoading,
  catalogKnown,
  catalogUnavailable,
  registeredSourceCount,
  ready,
  search,
  error,
  onAddSource,
  onManageSources,
  onRefresh,
  onRefreshSource,
  installLocal,
}: {
  view: PluginView;
  kind: PluginKind;
  onKindChange: (kind: PluginKind) => void;
  onViewChange: (view: PluginView) => void;
  pi: PiPluginInventory;
  piScopeAction?: ReactNode;
  items: StorePluginItem[];
  query: string;
  sources: ZCodePluginMarketplaceSummary[];
  actions: PluginStoreActions;
  nativeLoading: boolean;
  /** overview 成功读取过，目录与来源状态可信。 */
  catalogKnown: boolean;
  /** overview 读取失败且当前不在加载中：目录状态未知，需要显式重试。 */
  catalogUnavailable: boolean;
  /** 目标 Host 已登记的来源数：用于区分「全部关闭」与「还没有来源」两种空目录。 */
  registeredSourceCount: number;
  ready: boolean;
  search?: ReactNode;
  error: string | null;
  onAddSource?: () => void;
  onManageSources?: () => void;
  onRefresh?: () => void;
  onRefreshSource?: (id: string) => void;
  /** 已安装页的「从本地安装」入口；仅当目标 Host 是本地 Desktop 时传入。 */
  installLocal?: ReactNode;
}) {
  const { intl, locale } = useZCodeIntl();
  const installed = view === "installed";
  const native = kind === "picode";
  const sourceIds = new Set(sources.map((source) => source.id));
  // 维度上的数字是「已安装」；目录条目数属于「可安装」tab，不在这里重复。
  const nativeInstalled = items.filter((item) => item.installed);
  const piInstalledCount = pi.loading ? undefined : pi.total;
  // overview 失败时安装记录可能不完整，但 list 回退仍给出已知安装行：
  // 有已知行就按实际行数显示；0 行属于「状态未知」，不显示假 0。
  const nativeCount = nativeLoading
    ? undefined
    : catalogKnown
      ? nativeInstalled.length
      : nativeInstalled.length || undefined;
  const current = native
    ? items.filter((item) =>
        installed
          ? item.installed
          : !item.installed && !item.restorable && sourceIds.has(item.marketplace),
      )
    : [];
  // 已登记来源全部关闭：空目录是可解释的正常空态，不是「还没有插件来源」。
  const sourcesAllDisabled = registeredSourceCount > 0 && sources.length === 0;
  const needle = query.trim().toLowerCase();
  const matches = (item: StorePluginItem) => !needle || storeItemMatches(item, needle, locale);
  const matching = current.filter(matches);
  const restorable =
    installed && native ? items.filter((item) => item.restorable && matches(item)) : [];
  // 两个维度都显示自己的已安装数，否则切走前看不到另一类装了什么。
  const count = native ? nativeCount : piInstalledCount;
  const dimensionCount = (value: PluginKind) =>
    value === "picode" ? nativeCount : piInstalledCount;
  const card = (item: StorePluginItem) => (
    <PluginStoreCard key={item.id} item={item} actions={actions} locale={locale} />
  );
  const empty = (id: string) => (
    <p className="rounded-xl border border-dashed border-border p-3 text-ui-sm text-foreground-subtle">
      {intl.formatMessage({ id })}
    </p>
  );
  const sourcesButton = <PluginInventorySourcesButton onManageSources={onManageSources} />;
  const statusTabs = (
    <TabsList
      aria-label={intl.formatMessage({ id: "settings.plugins.picode.filterLabel" })}
      className={`${SETTINGS_SEGMENTED_TABS_LIST_CLASS} max-w-full`}
    >
      {statuses.map(({ view: status, label }) => (
        <TabsTrigger
          key={status}
          value={status}
          data-testid={`plugin-view-${status}`}
          className={SETTINGS_SEGMENTED_TABS_TRIGGER_CLASS}
        >
          {intl.formatMessage({ id: label })}
          {status === "installed" && count !== undefined ? (
            <span className="pl-1 text-ui-sm font-normal text-foreground-subtle">{count}</span>
          ) : null}
        </TabsTrigger>
      ))}
    </TabsList>
  );
  const toolbar = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      {statusTabs}
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        {native ? (
          <>
            {installed ? (
              <>
                {installLocal}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="picode-plugin-store-refresh"
                  disabled={!onRefresh || Boolean(actions.operationId)}
                  onClick={onRefresh}
                >
                  <RefreshCw aria-hidden="true" />
                  {intl.formatMessage({ id: "settings.plugins.checkForUpdates" })}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!onRefresh || Boolean(actions.operationId)}
                  onClick={onRefresh}
                >
                  <RefreshCw aria-hidden="true" />
                  {intl.formatMessage({ id: "settings.plugins.picode.refreshAll" })}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="picode-plugin-store-add-source"
                  disabled={!onAddSource || Boolean(actions.operationId)}
                  onClick={onAddSource}
                >
                  <Plus aria-hidden="true" />
                  {intl.formatMessage({ id: "settings.plugins.picode.addSource" })}
                </Button>
              </>
            )}
            {sourcesButton}
          </>
        ) : (
          <>
            {piScopeAction}
            {installed ? (
              pi.check
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pi.loading}
                onClick={pi.openSource}
              >
                {intl.formatMessage({ id: "settings.plugins.pi.market.sourceOpen" })}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );

  return (
    <Tabs
      value={kind}
      onValueChange={(value) => onKindChange(value as PluginKind)}
      className="min-w-0 gap-4"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <TabsList
          variant="line"
          aria-label={intl.formatMessage({ id: "settings.plugins.picode.viewLabel" })}
          className="h-8 min-w-0 max-w-full gap-1 overflow-x-auto p-0"
        >
          {dimensions.map(({ kind: dimension, label, Icon }) => (
            <TabsTrigger
              key={dimension}
              value={dimension}
              data-testid={`plugin-kind-${dimension}`}
              className="h-8 flex-none gap-1.5 rounded-full px-3 text-ui-base hover:bg-hover data-active:!bg-selected data-active:hover:!bg-hover data-active:font-semibold after:hidden"
            >
              <Icon aria-hidden="true" />
              {intl.formatMessage({ id: label })}
              {dimensionCount(dimension) !== undefined ? (
                <span className="text-ui-sm font-normal text-foreground-subtle">
                  {dimensionCount(dimension)}
                </span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
        {search ? <div className="ml-auto min-w-0">{search}</div> : null}
      </div>

      {native && error ? (
        <p
          role="alert"
          data-testid="picode-plugin-store-error"
          className="rounded-lg bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
        >
          {error}
        </p>
      ) : null}

      {dimensions.map(({ kind: dimension }) => (
        <TabsContent
          key={dimension}
          value={dimension}
          className="min-w-0 focus-visible:outline-ring"
        >
          {kind === dimension ? (
            <Tabs value={view} onValueChange={(value) => onViewChange(value as PluginView)}>
              <div className="flex min-w-0 flex-col gap-3">
                {toolbar}
                {statuses.map(({ view: status }) => (
                  <TabsContent
                    key={status}
                    value={status}
                    className="min-w-0 focus-visible:outline-ring"
                  >
                    {view === status ? (
                      <section
                        className="space-y-2"
                        data-testid={`plugin-inventory-${status === "installed" ? "installed" : "available"}`}
                      >
                        {status === "installed" ? (
                          <>
                            {restorable.length ? (
                              <section className="space-y-2">
                                <h3 className="text-ui-base font-semibold">
                                  {intl.formatMessage({
                                    id: "settings.plugins.restorableBuiltins.title",
                                  })}
                                </h3>
                                {restorable.map((item) => (
                                  <div
                                    key={item.id}
                                    className="flex items-center justify-between gap-3"
                                  >
                                    <span className="min-w-0 break-words text-ui-base">
                                      {resolvePluginDisplayName(item, locale)}
                                    </span>
                                    <PluginStoreInstallButton item={item} actions={actions} />
                                  </div>
                                ))}
                              </section>
                            ) : null}
                            {matching.length || (!native && pi.count) ? (
                              // 列表自己滚：容器高度受视口限制，页面与 tabs 不动。
                              <div
                                data-testid="plugin-inventory-installed-list"
                                className="flex max-h-[calc(100dvh-20rem)] min-h-32 flex-col gap-0.5 overflow-y-auto rounded-xl border border-border bg-card p-1"
                              >
                                <PluginStoreCardList
                                  items={matching.toSorted((left, right) =>
                                    left.name.localeCompare(right.name, locale),
                                  )}
                                  actions={actions}
                                  locale={locale}
                                />
                                {!native ? pi.cards : null}
                              </div>
                            ) : (
                              !restorable.length &&
                              empty(
                                // Pi 的加载态只由 Pi 自己决定，不能被 PiCode 目标就绪情况影响。
                                (native ? nativeLoading : pi.loading)
                                  ? "settings.plugins.marketplace.catalogLoading"
                                  : !ready && ((native && !nativeInstalled.length) || (!native && !pi.count))
                                    ? "settings.plugins.picode.targetUnavailable"
                                    : native && catalogUnavailable && !nativeInstalled.length
                                      ? "settings.plugins.picode.inventoryUnknown"
                                      : needle
                                        ? "settings.plugins.store.searchEmpty"
                                        : native
                                          ? "settings.plugins.picode.manageEmpty"
                                          : "settings.plugins.pi.empty",
                              )
                            )}
                            {native ? (
                              <p className="text-ui-sm text-foreground-subtle">
                                {intl.formatMessage({ id: "settings.plugins.picode.manageHint" })}
                              </p>
                            ) : null}
                          </>
                        ) : native && nativeLoading ? (
                          empty("settings.plugins.marketplace.catalogLoading")
                        ) : native && !ready ? (
                          <p className="text-ui-sm text-warning">
                            {intl.formatMessage({
                              id: "settings.plugins.picode.targetUnavailable",
                            })}
                          </p>
                        ) : native ? (
                          <>
                            {sources.length ? (
                              <div
                                className="flex flex-wrap items-center gap-1.5"
                                data-testid="plugin-store-source-chips"
                              >
                                {sources.map((source) => {
                                  const sourceCount = matching.filter(
                                    (item) => item.marketplace === source.id,
                                  ).length;
                                  return (
                                    <span
                                      key={source.id}
                                      data-testid="plugin-store-source-chip"
                                      data-source-id={source.id}
                                      title={source.refreshFailure?.message}
                                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card py-0.5 pr-1 pl-2.5 text-ui-sm text-foreground-subtle"
                                    >
                                      <span className="size-1.5 rounded-full bg-success" />
                                      {resolveMarketplaceDisplayName(source.id, [source])}
                                      <span>{sourceCount}</span>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="size-5 p-0"
                                        aria-label={intl.formatMessage({
                                          id: "settings.plugins.refresh",
                                        })}
                                        disabled={!onRefreshSource || Boolean(actions.operationId)}
                                        onClick={() => onRefreshSource?.(source.id)}
                                      >
                                        <RefreshCw aria-hidden="true" />
                                      </Button>
                                    </span>
                                  );
                                })}
                              </div>
                            ) : null}
                            {matching.length ? (
                              <div
                                className="flex max-h-[calc(100dvh-20rem)] min-h-24 flex-col gap-0.5 overflow-y-auto rounded-xl border border-border bg-card p-1"
                                data-testid="plugin-inventory-native-catalog"
                              >
                                {matching
                                  .toSorted((left, right) =>
                                    left.name.localeCompare(right.name, locale),
                                  )
                                  .map(card)}
                              </div>
                            ) : catalogKnown ? (
                              empty(
                                sources.length
                                  ? needle
                                    ? "settings.plugins.store.searchEmpty"
                                    : "settings.plugins.marketplacePlugins.empty"
                                  : sourcesAllDisabled
                                    ? "settings.plugins.store.sources.allDisabled"
                                    : "settings.plugins.picode.emptySources",
                              )
                            ) : catalogUnavailable ? (
                              // overview 失败时不能留白，也不能显示「没有来源」：状态未知只给明确重试。
                              <div
                                data-testid="plugin-inventory-native-catalog-unavailable"
                                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-border p-3"
                              >
                                <span className="text-ui-sm text-foreground-subtle">
                                  {intl.formatMessage({
                                    id: "settings.plugins.picode.catalogFailed",
                                  })}
                                </span>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  data-testid="plugin-inventory-native-catalog-retry"
                                  disabled={!onRefresh || Boolean(actions.operationId)}
                                  onClick={onRefresh}
                                >
                                  <RefreshCw aria-hidden="true" />
                                  {intl.formatMessage({ id: "common.retry" })}
                                </Button>
                              </div>
                            ) : null}
                          </>
                        ) : (
                          <>
                            {pi.market(true)}
                            {pi.notice}
                          </>
                        )}
                      </section>
                    ) : null}
                  </TabsContent>
                ))}
              </div>
            </Tabs>
          ) : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}
