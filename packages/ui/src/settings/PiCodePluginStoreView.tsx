import { useEffect, useMemo, useState, type ComponentProps } from "react";
import type { RemoteTarget } from "@picode/shared";
import type { CreateTaskRequest } from "@/app-shell/types.js";
import { toast } from "@/components/ui/toast.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { PluginStoreOpenTarget } from "@/lib/pluginStoreNavigation.js";
import { AddMarketplaceSourceDialog } from "./AddMarketplaceSourceDialog.js";
import { LocalPluginInstallMenu } from "./LocalPluginInstallMenu.js";
import { PluginDetailDrawer } from "./PluginDetailDrawer.js";
import { PluginInstallReviewDialog } from "./PluginInstallReviewDialog.js";
import { PluginInventoryView } from "./PluginInventoryView.js";
import type { PluginStoreActions } from "./PluginStoreCard.js";
import { PluginStoreSourcesDialog } from "./PluginStoreSourcesDialog.js";
import { PluginUninstallConfirmDialog } from "./PluginUninstallConfirmDialog.js";
import {
  buildStoreItems,
  canUpdatePluginItem,
  resolvePluginDisplayName,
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
  const inventory = usePluginManagementStore();
  const {
    initialize,
    describePlugin,
    addMarketplace,
    updateMarketplace,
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
  const [detailId, setDetailId] = useState<string | null>(null);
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
    inventory.configScope === "user";
  const busy = ready ? inventory.operationId : null;
  const onViewChange = viewProps.onViewChange;

  useEffect(() => {
    if (!resolution.rpcReady) return;
    void initialize({
      workspacePath,
      workspaceIdentity,
      remoteSessionId: resolution.remoteSessionId ?? undefined,
      configScope: "user",
      pluginService,
    });
  }, [
    initialize,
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
    marketplaces,
    plugins,
    restorableBuiltins,
  } = inventory;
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
  const detail = ready ? (items.find((item) => item.id === detailId) ?? null) : null;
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

  useEffect(() => {
    if (!initialTarget || !ready) return;
    if (initialTarget.intent === "add-marketplace") {
      setAddSourceOpen(true);
    } else if (initialTarget.pluginId) {
      if (inventory.loading) return;
      const item = items.find(({ id }) => id === initialTarget.pluginId);
      if (item) {
        onViewChange(item.installed || item.restorable ? "installed" : "marketplace");
        setDetailId(item.id);
      } else {
        toast(intl.formatMessage({ id: "settings.plugins.picode.detailUnavailable" }));
      }
    }
    onConsumeTarget();
  }, [initialTarget, intl, inventory.loading, items, onConsumeTarget, onViewChange, ready]);

  const uninstall = usePluginUninstall({
    pluginService,
    installedPlugins: ready ? installedPlugins : [],
    plugins: ready ? plugins : [],
    operationId: busy,
    onAfterUninstall: afterUninstall,
  });
  const handleInstall = (item: StorePluginItem) => {
    if (!ready) return;
    // 市场／内置恢复：恢复内置插件不涉及新内容，不走权限预览；市场安装先预览权限与摘要。
    if (item.restorable) void restoreBuiltin(item.id, pluginService);
    else void previewPluginInstall(item.name, item.marketplace, pluginService, "user");
  };
  const actions: PluginStoreActions = {
    onOpenDetail: setDetailId,
    onInstall: handleInstall,
    onUninstall: (id) => {
      if (ready) {
        setDetailId(null);
        uninstall.requestUninstall(id);
      }
    },
    onUpdate: (id) => {
      if (ready && canUpdatePluginItem(items.find((item) => item.id === id)))
        void updatePlugin(id, pluginService);
    },
    onSetEnabled: (id, enabled) => {
      if (ready) void setEnabled(id, enabled, pluginService, "user");
    },
    operationId: busy,
    togglingPluginId: ready ? inventory.togglingPluginId : null,
  };
  const openAddSource = () => {
    setSourcesOpen(false);
    setAddError(null);
    setAddSourceOpen(true);
  };
  const refresh = (id: string | null) => {
    if (!ready) return;
    // 没有任何可用来源时，刷新只能是重读 overview：不要对空来源发更新请求。
    if (id === null && !marketplaces.length) void reloadOverview(pluginService);
    else void updateMarketplace(id, pluginService);
  };

  return (
    <div className="space-y-4" data-testid="picode-plugin-store" data-target-loaded={String(ready)}>
      {ready && inventory.installReviewGrantFailure ? (
        <p
          role="status"
          data-testid="picode-plugin-install-review-partial"
          className="rounded-lg bg-warning/10 px-3 py-2 text-ui-sm text-warning"
        >
          {intl.formatMessage(
            { id: "settings.plugins.installReview.partialGrantFailure" },
            { error: inventory.installReviewGrantFailure },
          )}
        </p>
      ) : null}
      <PluginInventoryView
        {...viewProps}
        actions={actions}
        items={ready ? items : []}
        sources={ready ? marketplaces : []}
        nativeLoading={resolution.rpcReady && (!ready || inventory.loading)}
        catalogKnown={ready && marketplaceAvailabilityKnown}
        catalogUnavailable={ready && !inventory.loading && !marketplaceAvailabilityKnown}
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
        onClose={() => setDetailId(null)}
      />
      <PluginInstallReviewDialog
        review={ready ? inventory.installReview : null}
        committing={inventory.installReviewCommitting}
        onCancel={cancelPluginInstallReview}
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
        onCancel={uninstall.cancelUninstall}
        onConfirm={() => {
          if (ready) void uninstall.confirmUninstall();
        }}
      />
      <PluginStoreSourcesDialog
        open={ready && sourcesOpen}
        onOpenChange={setSourcesOpen}
        marketplaces={ready ? marketplaces : []}
        onUpdateMarketplace={refresh}
        onRemoveMarketplace={(id) => {
          if (ready) void removeMarketplace(id, pluginService);
        }}
        operationId={busy}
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
        error={addError}
      />
    </div>
  );
}
