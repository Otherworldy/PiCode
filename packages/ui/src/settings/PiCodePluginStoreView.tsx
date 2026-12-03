import { useCallback, useEffect, useMemo, useState, type ComponentProps } from "react";
import type { RemoteTarget, ZCodePluginScope } from "@picode/shared";
import type { CreateTaskRequest } from "@/app-shell/types.js";
import { toast } from "@/components/ui/toast.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useLocalDesktopHost } from "@/hooks/useLocalDesktopHost.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { PluginStoreOpenTarget } from "@/lib/pluginStoreNavigation.js";
import { AddMarketplaceSourceDialog } from "./AddMarketplaceSourceDialog.js";
import { LocalPluginInstallMenu } from "./LocalPluginInstallMenu.js";
import { PluginSectionHost } from "@/native-plugin-gui/index.js";
import { InstalledPluginDetailConfiguration } from "./InstalledPluginDetailConfiguration.js";
import { canEditPluginUserConfig } from "./pluginConfigPatch.js";
import { PluginDetailDrawer } from "./PluginDetailDrawer.js";
import { PluginInstallReviewDialog } from "./PluginInstallReviewDialog.js";
import { PluginInstallReviewPartialNotice } from "./PluginInstallReviewPartialNotice.js";
import { PluginInventoryView } from "./PluginInventoryView.js";
import type { PluginStoreActions } from "./PluginStoreCard.js";
import { PluginStoreSourcesDialog } from "./PluginStoreSourcesDialog.js";
import { usePluginStoreAutoRefresh } from "./usePluginStoreAutoRefresh.js";
import { PluginUninstallConfirmDialog } from "./PluginUninstallConfirmDialog.js";
import {
  buildStoreItems,
  canUpdatePluginItem,
  filterEnabledMarketplaceSources,
  resolvePluginDisplayName,
  resolvePluginStoreDetail,
  type StorePluginItem,
} from "./pluginStoreListing.js";
import { buildPluginStoreTryMention, buildPluginStoreTryPrompt } from "./pluginStoreTryPrompt.js";
import { usePluginUninstall } from "./usePluginUninstall.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

const afterUninstall = async () => {};

export function PiCodePluginStoreView({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  remoteTarget,
  configScope,
  onCreateTask,
  initialTarget,
  onConsumeTarget,
  ...viewProps
}: Pick<
  ComponentProps<typeof PluginInventoryView>,
  "kind" | "view" | "onKindChange" | "onViewChange" | "pi" | "piScopeAction" | "query" | "search"
> & {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget | null;
  /** 设置页作用域所有者给出的配置层：User 默认值或该工作区的覆盖。 */
  configScope: ZCodePluginScope;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  initialTarget?: PluginStoreOpenTarget;
  onConsumeTarget: () => void;
}) {
  const { intl, locale } = useZCodeIntl();
  const resolution = useWorkspaceServicesResolution(
    workspacePath,
    remoteSessionId,
    workspaceIdentity,
    remoteTarget,
  );
  const pluginService = resolution.services.pluginManagementService;
  const nativePageService = resolution.services.nativePluginPageService;
  const [sectionRevision, setSectionRevision] = useState(0);
  const sectionWorkspace = useMemo(() => ({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(resolution.remoteSessionId ? { remoteSessionId: resolution.remoteSessionId } : {}),
  }), [workspacePath, workspaceIdentity, resolution.remoteSessionId]);
  // 成形状能力授权只在本机 Desktop 本地工作区存在：手机／Web／远端 workspace 只走 legacy 语义。
  const localDesktopHost = useLocalDesktopHost({
    remoteSessionId: resolution.remoteSessionId,
    workspaceIdentity,
  });
  // 配对 Web 已通过同一窗口 Host 的插件管理附件读写。配置区复用该附件，避免桌面专用端口挡住提交入口。
  const canEditUserConfig = canEditPluginUserConfig({
    localDesktopHost,
    hasNativePluginPageService: Boolean(nativePageService),
    isRemoteTarget: resolution.isRemoteTarget,
  });
  const inventory = usePluginManagementStore();
  const {
    initialize,
    describePlugin,
    addMarketplace,
    updateMarketplace,
    autoRefreshMarketplace,
    removeMarketplace,
    previewPluginInstall,
    previewLocalPluginInstall,
    commitPluginInstallReview,
    cancelPluginInstallReview,
    restoreBuiltin,
    updatePlugin,
    setEnabled,
    refresh: reloadOverview,
  } = inventory;
  const [detailTarget, setDetailTarget] = useState<string | PluginStoreOpenTarget | null>(null);
  const [validatedTarget, setValidatedTarget] = useState<PluginStoreOpenTarget>();
  const installedRequest = initialTarget?.installIdentity ? initialTarget : undefined;
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const identity = workspaceIdentity?.trim() || null;
  const ready =
    resolution.rpcReady &&
    inventory.workspacePath === workspacePath &&
    inventory.workspaceIdentity === identity &&
    inventory.remoteSessionId === resolution.remoteSessionId &&
    inventory.pluginService === pluginService &&
    inventory.configScope === configScope;
  const busy = ready ? inventory.operationId : null;
  const activeOperationIds = ready ? inventory.activeOperationIds : [];
  const onViewChange = viewProps.onViewChange;

  useEffect(() => {
    if (!resolution.rpcReady) return;
    let current = true;
    void initialize({
      localDesktopHost,
      workspacePath,
      workspaceIdentity,
      remoteSessionId: resolution.remoteSessionId ?? undefined,
      configScope,
      pluginService,
    }).then(() => {
      if (current && installedRequest) setValidatedTarget(installedRequest);
    });
    return () => { current = false; };
  }, [
    configScope,
    initialize,
    installedRequest,
    localDesktopHost,
    pluginService,
    resolution.remoteSessionId,
    resolution.rpcReady,
    workspaceIdentity,
    workspacePath,
  ]);

  const {
    availablePlugins,
    installedPlugins,
    marketplaceAvailabilityKnown,
    marketplaceSources,
    marketplaces,
    plugins,
    restorableBuiltins,
    setSourceEnabled,
  } = inventory;
  // 关闭的来源不呈现为筛选 chip、也不参与自动刷新；来源管理弹窗仍显示全部来源。
  const visibleMarketplaces = useMemo(
    () => filterEnabledMarketplaceSources(marketplaces, marketplaceSources),
    [marketplaceSources, marketplaces],
  );
  const items = useMemo(
    () =>
      buildStoreItems({
        availablePlugins,
        installedPlugins,
        marketplaceAvailabilityKnown,
        marketplaces,
        plugins,
        restorableBuiltins,
      }),
    [
      availablePlugins,
      installedPlugins,
      marketplaceAvailabilityKnown,
      marketplaces,
      plugins,
      restorableBuiltins,
    ],
  );
  const currentScope = useMemo(() => ({ workspacePath, workspaceIdentity, remoteSessionId: resolution.remoteSessionId }), [workspacePath, workspaceIdentity, resolution.remoteSessionId]);
  const detail = ready ? resolvePluginStoreDetail(detailTarget, currentScope, items) : null;
  const describe = useMemo(
    () =>
      (force = false) => {
        if (!detail || detail.orphaned || detail.restorable) return;
        void describePlugin(detail.id, detail.name, detail.marketplace, pluginService, force);
      },
    [describePlugin, detail, pluginService],
  );
  useEffect(() => {
    if (!detail?.info) describe();
  }, [describe, detail?.info]);

  const autoRefreshScopeKey = localDesktopHost
    ? "local"
    : `remote:${resolution.remoteSessionId ?? workspaceIdentity ?? workspacePath}`;
  const refreshMarketplaceSource = useCallback(
    (marketplace: string) => void autoRefreshMarketplace(marketplace, pluginService),
    [autoRefreshMarketplace, pluginService],
  );

  usePluginStoreAutoRefresh({
    enabled: ready && marketplaceAvailabilityKnown,
    loading: inventory.loading,
    marketplaces: visibleMarketplaces,
    onRefresh: refreshMarketplaceSource,
    scopeKey: autoRefreshScopeKey,
  });

  useEffect(() => {
    if (!initialTarget || !ready) return;
    if (initialTarget.intent === "add-marketplace") {
      setAddSourceOpen(true);
    } else if (initialTarget.pluginId) {
      if (inventory.loading) return;
      if (installedRequest && validatedTarget !== installedRequest) return;
      const item = resolvePluginStoreDetail(installedRequest ?? initialTarget.pluginId, currentScope, items);
      if (item) {
        onViewChange(item.installed || item.restorable ? "installed" : "marketplace");
        setDetailTarget(installedRequest ?? item.id);
      } else {
        toast(intl.formatMessage({ id: "settings.plugins.picode.detailUnavailable" }));
      }
    }
    onConsumeTarget();
  }, [currentScope, initialTarget, installedRequest, intl, inventory.loading, items, onConsumeTarget, onViewChange, ready, validatedTarget]);

  const uninstall = usePluginUninstall({
    pluginService,
    installedPlugins: ready ? installedPlugins : [],
    plugins: ready ? plugins : [],
    operationId: busy,
    activeOperationIds,
    onAfterUninstall: afterUninstall,
  });
  const handleInstall = (item: StorePluginItem) => {
    if (!ready) return;
    // 市场／内置恢复：恢复内置插件不涉及新内容，不走权限预览；市场安装先预览权限与摘要。
    if (item.restorable) void restoreBuiltin(item.id, pluginService);
    else void previewPluginInstall(item.name, item.marketplace, pluginService, "user");
  };
  const actions: PluginStoreActions = {
    onOpenDetail: setDetailTarget,
    onInstall: handleInstall,
    onUninstall: (id) => {
      if (ready) {
        setDetailTarget(null);
        uninstall.requestUninstall(id);
      }
    },
    onUpdate: (id) => {
      if (ready && canUpdatePluginItem(items.find((item) => item.id === id)))
        void updatePlugin(id, pluginService);
    },
    onSetEnabled: (id, enabled) => {
      // 启停也是配置层事实：Workspace 视图写该工作区的启用覆盖，User 视图写 User 层，
      // 否则已有覆盖时切换开关会被上一层的值立刻覆盖回去。
      if (ready) void setEnabled(id, enabled, pluginService, configScope);
    },
    operationId: busy,
    activeOperationIds,
    togglingPluginId: ready ? inventory.togglingPluginId : null,
  };
  const openAddSource = () => {
    setSourcesOpen(false);
    setAddError(null);
    setAddSourceOpen(true);
  };
  const refresh = (id: string | null) => {
    if (!ready) return;
    // 没有任何可用来源时只能重读 overview：不对全部关闭的来源发更新请求。
    if (id === null && !visibleMarketplaces.length) void reloadOverview(pluginService);
    else void updateMarketplace(id, pluginService);
  };

  return (
    <div className="space-y-4" data-testid="picode-plugin-store" data-target-loaded={String(ready)}>
      {ready ? (
        <PluginInstallReviewPartialNotice failure={inventory.installReviewGrantFailure} />
      ) : null}
      <PluginInventoryView
        {...viewProps}
        actions={actions}
        items={ready ? items : []}
        sources={ready ? visibleMarketplaces : []}
        nativeLoading={resolution.rpcReady && (!ready || inventory.loading)}
        catalogKnown={ready && marketplaceAvailabilityKnown}
        catalogUnavailable={ready && !inventory.loading && !marketplaceAvailabilityKnown}
        registeredSourceCount={ready ? marketplaces.length : 0}
        ready={resolution.rpcReady}
        error={ready && !addSourceOpen ? inventory.error : null}
        onAddSource={ready ? openAddSource : undefined}
        onManageSources={ready ? () => setSourcesOpen(true) : undefined}
        onRefresh={ready ? () => refresh(null) : undefined}
        onRefreshSource={ready ? refresh : undefined}
        installLocal={
          // 本地导入的 path 由本机选择器给出，只对本地 Host 有意义：
          // 远端目标（机机分离 / 手机复用本机 Host）不展示该入口。
          ready && !resolution.isRemoteTarget ? (
            <LocalPluginInstallMenu
              disabled={Boolean(busy)}
              onInstall={(path) => previewLocalPluginInstall(path, pluginService)}
            />
          ) : undefined
        }
      />
      <PluginDetailDrawer
        detailItem={detail}
        actions={actions}
        onUiCapabilitiesChanged={() => setSectionRevision((revision) => revision + 1)}
        configuration={<>
          {detail?.installed && detail.info?.enabled && workspacePath &&
            !resolution.isRemoteTarget && (
              <PluginSectionHost
                frozenContext={{ installedPluginId: detail.id }}
                slot="settings.section"
              />
            )}
          {detail?.installed && detail.info && !detail.info.packageStatus ? (
            <InstalledPluginDetailConfiguration
              key={JSON.stringify([inventory.contextGeneration, detail.id, sectionRevision, detail.installedMeta?.version, detail.installedMeta?.installedAt])}
              plugin={detail.info} pluginService={pluginService} scope={configScope}
              contextGeneration={inventory.contextGeneration} operationId={busy}
              canEdit={canEditUserConfig} workspace={sectionWorkspace}
              pageService={viewProps.view === "installed" && !resolution.isRemoteTarget ? nativePageService : undefined}
            />
          ) : null}
        </>}
        describeEntry={detail ? inventory.describeCache[detail.id] : undefined}
        detailWarnings={
          detail
            ? inventory.diagnostics.filter(
                (warning) => warning.pluginId === detail.id && warning.severity === "warning",
              )
            : []
        }
        onRetryDescribe={() => describe(true)}
        onUsePrompt={(item, prompt) => {
          if (!item.installed) handleInstall(item);
          else
            onCreateTask?.({
              initialPrompt: buildPluginStoreTryPrompt({ item, locale, prompt }),
              initialPromptMention: buildPluginStoreTryMention({ item, locale }),
            });
        }}
        onClose={() => setDetailTarget(null)}
      />
      <PluginInstallReviewDialog
        review={ready ? inventory.installReview : null}
        committing={ready && inventory.installReviewCommitting}
        onCancel={() => {
          if (!ready) return;
          cancelPluginInstallReview(inventory.installReview ?? undefined);
        }}
        onChoice={(choice) => {
          if (!ready) return;
          void commitPluginInstallReview(choice, pluginService);
        }}
      />
      <PluginUninstallConfirmDialog
        open={ready && uninstall.pendingPlugin !== null}
        pluginName={
          uninstall.pendingPlugin
            ? resolvePluginDisplayName(
                items.find(({ id }) => id === uninstall.pendingPlugin?.id) ??
                  uninstall.pendingPlugin,
                locale,
              )
            : ""
        }
        pending={uninstall.uninstalling}
        keepData={uninstall.keepData}
        onKeepDataChange={uninstall.setKeepData}
        onCancel={uninstall.cancelUninstall}
        onConfirm={() => {
          if (ready) void uninstall.confirmUninstall();
        }}
      />
      <PluginStoreSourcesDialog
        open={ready && sourcesOpen}
        onOpenChange={setSourcesOpen}
        marketplaces={ready ? marketplaces : []}
        marketplaceSources={ready ? marketplaceSources : null}
        onSetSourceEnabled={(id, enabled) => {
          void setSourceEnabled(id, enabled, pluginService);
        }}
        onUpdateMarketplace={refresh}
        onRemoveMarketplace={(id) => {
          if (ready) void removeMarketplace(id, pluginService);
        }}
        operationId={busy}
        activeOperationIds={activeOperationIds}
        onAddMarketplace={ready ? openAddSource : undefined}
      />
      <AddMarketplaceSourceDialog
        open={ready && addSourceOpen}
        onOpenChange={setAddSourceOpen}
        allowLocalPath={!resolution.isRemoteTarget}
        onAddMarketplace={async (source) => {
          if (!ready) return false;
          const added = await addMarketplace(source, pluginService);
          setAddError(added ? null : usePluginManagementStore.getState().error);
          return added;
        }}
        operationId={busy}
        activeOperationIds={activeOperationIds}
        error={addError}
      />
    </div>
  );
}
