import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import type { RemoteTarget } from "@picode/shared";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { piPluginUpdateWorkspaceKey } from "@/lib/piPluginUpdateCheck.js";
import { logger } from "@/logger.js";
import { PiPluginConfigDialog } from "@/settings/PiPluginConfigDialog.js";
import {
  PiPluginInstalledCards,
  type PiPluginPendingAction,
} from "@/settings/PiPluginInstalledCards.js";
import { PiPluginMarket } from "@/settings/PiPluginMarket.js";
import { PiPluginToolNotice } from "@/settings/PiPluginToolNotice.js";
import { PiPluginUninstallDialog } from "@/settings/PiPluginUninstallDialog.js";
import { applyPiPluginsResult } from "@/settings/piPluginsResult.js";
import { useJustAddedIds, usePluginRowFlash } from "@/settings/pluginRowMotion.js";
import {
  configFor,
  draftOf,
  type PiPlugin,
  type PiPluginConfig,
  type PiPluginConfigValue,
} from "@/settings/piPluginConfigMatch.js";
import { usePiPluginUpdateStore, type PiPluginUpdate } from "@/store/piPluginUpdateStore.js";

/** 其它目标工作区的快照不能当成本目标的更新列表；常量让选择器返回稳定引用。 */
const NO_UPDATES: PiPluginUpdate[] = [];

/**
 * 已安装面板 + 操作按钮 + 可安装面板的投影。
 * 页面骨架（分类、列表容器、内嵌滚动）由上层设置页提供，Pi 侧只交出这组片段。
 */
export interface PiPluginInventory {
  cards: ReactNode;
  check: ReactNode;
  market: (visible: boolean) => ReactNode;
  openSource: () => void;
  count: number;
  total: number;
  updateCount: number;
  notice: ReactNode;
  loading: boolean;
}

function defaultRenderInventory({ cards, notice }: PiPluginInventory) {
  return (
    <div className="space-y-3">
      {cards}
      {notice}
    </div>
  );
}

export function PiPluginsSection({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  remoteTarget,
  scope,
  searchQuery,
  renderInventory = defaultRenderInventory,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget | null;
  scope: "user" | "project";
  searchQuery: string;
  renderInventory?: (inventory: PiPluginInventory) => ReactNode;
}) {
  const { intl } = useZCodeIntl();
  const {
    services: { zcodeSessionService: session },
    rpcReady,
    remoteSessionId: attachmentId,
  } = useWorkspaceServicesResolution(
    workspacePath,
    remoteSessionId,
    workspaceIdentity,
    remoteTarget,
  );
  const [plugins, setPlugins] = useState<PiPlugin[] | null>(null);
  const [configs, setConfigs] = useState<PiPluginConfig[]>([]);
  const [editing, setEditing] = useState<PiPluginConfig | null>(null);
  const [draft, setDraft] = useState<Record<string, PiPluginConfigValue>>({});
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PiPluginPendingAction | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [tools, setTools] = useState<{ npm: boolean; git: boolean } | null>(null);
  const workspaceKey = piPluginUpdateWorkspaceKey(workspacePath, workspaceIdentity);
  const updates = usePiPluginUpdateStore((state) =>
    state.workspaceKey === workspaceKey ? state.updates : NO_UPDATES,
  );
  const workspace = useMemo(
    () => ({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(attachmentId ? { remoteSessionId: attachmentId } : {}),
    }),
    [attachmentId, workspaceIdentity, workspacePath],
  );

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(async () => {
    try {
      const result = await session.mutatePiPlugins({ ...workspace, action: "list" });
      if (!mounted.current) return;
      setPlugins(result.plugins);
      setConfigs(result.configs ?? []);
      usePiPluginUpdateStore
        .getState()
        .apply(workspaceKey, result.updates ?? [], result.updatesCheckedAt);
    } catch (error) {
      logger.warn("[pi-plugins] load failed", { error });
      if (!mounted.current) return;
      setPlugins([]);
      toast(intl.formatMessage({ id: "settings.plugins.pi.failed" }));
    }
  }, [intl, session, workspace, workspaceKey]);

  useEffect(() => {
    if (rpcReady) void load();
  }, [load, rpcReady]);

  useEffect(() => {
    if (!rpcReady) return;
    let cancelled = false;
    session
      .mutatePiPlugins({ ...workspace, action: "prerequisites" })
      .then((result) => {
        if (!cancelled) setTools(result.tools ?? null);
      })
      .catch((error) => {
        logger.warn("[pi-plugins] tool check failed", { error });
      });
    return () => {
      cancelled = true;
    };
  }, [rpcReady, session, workspace]);

  const needle = searchQuery.trim().toLowerCase();
  const scoped = (plugins ?? []).filter((plugin) => plugin.scope === scope);
  const visible = scoped.filter((plugin) => {
    if (!needle) return true;
    return `${plugin.name} ${plugin.detail}`.toLowerCase().includes(needle);
  });
  // 刚装好的条目靠「上一轮 id」比对高亮，更新成功由回调手动标记。
  const justAdded = useJustAddedIds(
    scoped.map((plugin) => plugin.id),
    { key: `${workspaceKey}|${scope}` },
  );
  const [updated, markUpdated] = usePluginRowFlash();
  const flashed = useMemo(() => new Set([...justAdded, ...updated]), [justAdded, updated]);
  const checkUpdates = useCallback(() => {
    setChecking(true);
    void session
      .mutatePiPlugins({ ...workspace, action: "checkUpdates" })
      .then((result) => {
        if (!mounted.current) return;
        const found = result.updates ?? [];
        const count = found.filter((item) => item.scope === scope).length;
        setPlugins(result.plugins);
        setConfigs(result.configs ?? []);
        usePiPluginUpdateStore.getState().apply(workspaceKey, found, result.updatesCheckedAt);
        toast(
          intl.formatMessage(
            {
              id:
                count > 0
                  ? "settings.plugins.checkForUpdates.found"
                  : "settings.plugins.checkForUpdates.none",
            },
            { count },
          ),
        );
      })
      .catch((error) => {
        logger.warn("[pi-plugins] update check failed", { error });
        toast(intl.formatMessage({ id: "settings.plugins.pi.checkFailed" }));
      })
      .finally(() => setChecking(false));
  }, [intl, scope, session, workspace, workspaceKey]);

  // 卸载是破坏性操作：行内菜单只负责发起确认，真正执行放在确认之后。
  const confirmRemove = useCallback(() => {
    const id = removingId;
    if (!id) return;
    setRemoving(true);
    setPendingId(id);
    setPendingAction("remove");
    void session
      .mutatePiPlugins({ ...workspace, action: "remove", id })
      .then((result) => {
        applyPiPluginsResult(
          workspaceKey,
          result,
          { plugins: setPlugins, configs: setConfigs },
          id,
        );
        toast(intl.formatMessage({ id: "settings.plugins.pi.removed" }));
      })
      .catch((error) => {
        logger.warn("[pi-plugins] remove failed", { error });
        toast(intl.formatMessage({ id: "settings.plugins.pi.failed" }));
      })
      .finally(() => {
        setPendingId(null);
        setPendingAction(null);
        setRemoving(false);
        setRemovingId(null);
      });
  }, [intl, removingId, session, workspace, workspaceKey]);

  const cards = (
    <PiPluginInstalledCards
      plugins={visible}
      pendingId={pendingId}
      hasUpdate={(id) => updates.some((item) => item.id === id && item.scope === scope)}
      hasConfig={(id) => {
        const plugin = visible.find((item) => item.id === id);
        return scope === "user" && plugin !== undefined && configFor(plugin, configs) !== undefined;
      }}
      pendingAction={pendingAction}
      flashed={flashed}
      onUpdate={(id) => {
        setPendingId(id);
        setPendingAction("update");
        void session
          .mutatePiPlugins({ ...workspace, action: "update", id })
          .then((result) => {
            applyPiPluginsResult(
              workspaceKey,
              result,
              { plugins: setPlugins, configs: setConfigs },
              id,
            );
            markUpdated(id);
            toast(intl.formatMessage({ id: "settings.plugins.pi.updated" }));
          })
          .catch((error) => {
            logger.warn("[pi-plugins] update failed", { error });
            toast(intl.formatMessage({ id: "settings.plugins.pi.failed" }));
          })
          .finally(() => {
            setPendingId(null);
            setPendingAction(null);
          });
      }}
      onRemove={setRemovingId}
      onConfigure={(id) => {
        const plugin = visible.find((item) => item.id === id);
        const config = plugin ? configFor(plugin, configs) : undefined;
        if (!config) return;
        setEditing(config);
        setDraft(draftOf(config));
      }}
      onToggle={(id, enabled) => {
        setPendingId(id);
        setPendingAction("toggle");
        void session
          .mutatePiPlugins({
            ...workspace,
            action: "setEnabled",
            id,
            enabled,
          })
          .then((result) => setPlugins(result.plugins))
          .catch((error) => {
            logger.warn("[pi-plugins] toggle failed", { error });
            toast(intl.formatMessage({ id: "settings.plugins.pi.failed" }));
          })
          .finally(() => {
            setPendingId(null);
            setPendingAction(null);
          });
      }}
    />
  );
  const check = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={checking || !plugins}
      onClick={checkUpdates}
    >
      <RefreshCw />
      {intl.formatMessage({ id: "settings.plugins.checkForUpdates" })}
    </Button>
  );
  const openSource = () => setSourceOpen(true);
  const market = (showCatalog: boolean) =>
    plugins !== null ? (
      <PiPluginMarket
        key={scope}
        plugins={plugins}
        scope={scope}
        searchQuery={searchQuery}
        showCatalog={showCatalog}
        sourceOpen={sourceOpen}
        setSourceOpen={setSourceOpen}
        workspace={workspace}
        session={session}
        install={(source) =>
          session.mutatePiPlugins({ ...workspace, action: "install", source, scope })
        }
        onInstalled={(result) => {
          setPlugins(result.plugins);
          setConfigs(result.configs ?? []);
        }}
      />
    ) : showCatalog ? (
      <p className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "settings.plugins.pi.loading" })}
      </p>
    ) : null;

  const toolsNotice = <PiPluginToolNotice tools={tools} />;
  const reloadHint = (
    <p className="text-ui-sm text-foreground-subtle">
      {intl.formatMessage({ id: "settings.plugins.pi.reloadHint" })}
    </p>
  );

  return (
    <div className="space-y-4" data-testid="pi-plugin-inventory">
      {renderInventory({
        cards,
        check,
        market,
        openSource,
        count: visible.length,
        total: scoped.length,
        updateCount: updates.filter((item) => item.scope === scope).length,
        notice: (
          <>
            {toolsNotice}
            {reloadHint}
          </>
        ),
        // 目标尚未连接就绪时不会发起加载请求，不能把未连接一直显示成「正在加载插件…」。
        loading: rpcReady && plugins === null,
      })}
      <PiPluginUninstallDialog
        open={removingId !== null}
        name={plugins?.find((plugin) => plugin.id === removingId)?.name ?? removingId ?? ""}
        pending={removing}
        onCancel={() => {
          if (!removing) setRemovingId(null);
        }}
        onConfirm={confirmRemove}
      />
      <PiPluginConfigDialog
        editing={editing}
        draft={draft}
        saving={saving}
        onOpenChange={(open) => {
          if (!open && !saving) setEditing(null);
        }}
        onDraft={(key, value) => setDraft((current) => ({ ...current, [key]: value }))}
        onSave={() => {
          if (!editing) return;
          setSaving(true);
          void session
            .mutatePiPlugins({
              ...workspace,
              action: "writeConfig",
              id: editing.id,
              values: draft,
            })
            .then((result) => {
              setConfigs(result.configs ?? []);
              setEditing(null);
              toast(intl.formatMessage({ id: "settings.plugins.pi.configSaved" }));
            })
            .catch((error) => {
              logger.warn("[pi-plugins] config save failed", { error });
              toast(intl.formatMessage({ id: "settings.plugins.pi.failed" }));
            })
            .finally(() => setSaving(false));
        }}
      />
    </div>
  );
}
