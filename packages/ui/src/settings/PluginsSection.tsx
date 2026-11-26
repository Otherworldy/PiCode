import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "@/components/ui/toast.js";
import type { CreateTaskRequest } from "@/app-shell/types.js";
import type { PluginStoreOpenTarget } from "@/lib/pluginStoreNavigation.js";
import { getPathLeaf } from "@/lib/path.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { McpSettingsSection } from "@/settings/McpSettingsSection.js";
import { PiPluginsSection } from "@/settings/PiPluginsSection.js";
import { PiCodePluginStoreView } from "@/settings/PiCodePluginStoreView.js";
import type { PluginKind, PluginView } from "@/settings/PluginInventoryView.js";
import { SkillsSection } from "@/settings/SkillsSection.js";
import { CommandsSection } from "@/settings/CommandsSection.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { useTabStore } from "@/store/TabStoreProvider.js";
import { useResolvedRemoteWorkspaceSessionId } from "@/hooks/useResolvedRemoteWorkspaceSessionId.js";
import { isWorkspaceTab, type WorkspaceTabState } from "@/store/tabStore.js";
import {
  PluginScopeMenu,
  getPluginWorkspaceKey,
  isPluginScopeWorkspaceConnected,
} from "@/settings/PluginScopeMenu.js";

type PluginScope =
  | { kind: "user"; key: "user" }
  | { kind: "workspace"; key: string; tab: WorkspaceTabState };

interface PluginsSectionProps {
  initialScopeKey?: string;
  initialTab?: "plugins" | "mcps" | "skills" | "commands";
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  showMarketplaceBreadcrumb?: boolean;
  pluginStoreTarget?: PluginStoreOpenTarget;
  mode?: "plugin" | "mcp" | "skill" | "command";
  workspacePath?: string | null;
  workspaceIdentity?: string;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  /** 非 plugin 分区（MCP/技能/命令）请求打开插件页时，由设置页切换到 plugin 分区。 */
  onOpenPluginStore?: (returnScopeKey?: string, intent?: "add-marketplace") => void;
}

function workspaceKey(tab: WorkspaceTabState): string {
  return getPluginWorkspaceKey(tab);
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-ui-base text-foreground-subtle">
      {message}
    </div>
  );
}

export function PluginsSection({
  initialScopeKey,
  pluginStoreTarget,
  mode = "plugin",
  workspacePath,
  workspaceIdentity,
  onCreateTask,
  onOpenPluginStore,
}: PluginsSectionProps) {
  const { intl } = useZCodeIntl();
  const tabs = useTabStore((state) => state.tabs);
  const storeActiveWorkspacePath = useTabStore((state) => state.activeWorkspacePath);
  const storeActiveWorkspaceIdentity = useTabStore((state) => state.activeWorkspaceIdentity);
  const activeWorkspacePath = workspacePath ?? storeActiveWorkspacePath;
  const activeWorkspaceIdentity = workspaceIdentity ?? storeActiveWorkspaceIdentity ?? undefined;
  const workspaceTabs = useMemo(() => {
    const seen = new Set<string>();
    const scopedTabs = tabs
      .filter(isWorkspaceTab)
      .filter(isPluginScopeWorkspaceConnected)
      .filter((tab) => {
        const key = workspaceKey(tab);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    if (
      activeWorkspacePath &&
      !activeWorkspaceIdentity?.trim() &&
      !scopedTabs.some(
        (tab) => workspaceKey(tab) === (activeWorkspaceIdentity?.trim() || activeWorkspacePath),
      )
    ) {
      // 启动恢复可能先恢复 activeWorkspacePath，再异步补齐 tabs；此时不能把
      // Workspace 配置范围误显示成不可用，否则用户无法读取/修改项目配置。
      scopedTabs.push({
        id: `__active_workspace__:${activeWorkspaceIdentity?.trim() || activeWorkspacePath}`,
        kind: "workspace",
        workspacePath: activeWorkspacePath,
        workspaceIdentity: activeWorkspaceIdentity ?? undefined,
        label: getPathLeaf(activeWorkspacePath) || activeWorkspacePath,
      });
    }
    return scopedTabs;
  }, [activeWorkspaceIdentity, activeWorkspacePath, tabs]);
  const preferredHost = useMemo(
    () =>
      workspaceTabs.find(
        (tab) =>
          workspaceKey(tab) === (activeWorkspaceIdentity?.trim() || activeWorkspacePath || ""),
      ) ??
      workspaceTabs[0] ??
      null,
    [activeWorkspaceIdentity, activeWorkspacePath, workspaceTabs],
  );
  const [pickedScopeKey, setPickedScopeKey] = useState(() => initialScopeKey?.trim() || "user");
  const selectedScopeKey = pickedScopeKey;
  useEffect(() => {
    setPickedScopeKey(initialScopeKey?.trim() || "user");
  }, [initialScopeKey]);
  const [searchQuery, setSearchQuery] = useState("");
  const [view, setView] = useState<PluginView>(
    pluginStoreTarget && pluginStoreTarget.intent !== "installed" && !pluginStoreTarget.pluginId
      ? "marketplace"
      : "installed",
  );
  const [pendingTarget, setPendingTarget] = useState(pluginStoreTarget);
  const consumeTarget = useCallback(() => setPendingTarget(undefined), []);
  const [kind, setKind] = useState<PluginKind>("picode");
  const [capabilityCount, setCapabilityCount] = useState(0);
  const [mcpEditorOpen, setMcpEditorOpen] = useState(false);
  const [mcpFormScopeKey, setMcpFormScopeKey] = useState<string | null>(null);
  const [commandEditorOpen, setCommandEditorOpen] = useState(false);
  const [commandFormScopeKey, setCommandFormScopeKey] = useState<string | null>(null);
  const selectedScope: PluginScope = useMemo(() => {
    const tab = workspaceTabs.find((candidate) => workspaceKey(candidate) === selectedScopeKey);
    return tab ? { kind: "workspace", key: workspaceKey(tab), tab } : { kind: "user", key: "user" };
  }, [selectedScopeKey, workspaceTabs]);
  // 插件页的 User / Workspace 两个视图共用这一个作用域所有者：列表 DTO、配置读取与保存
  // 都按这里的选择下发 configScope，Pi 与 PiCode 都不自建第二份作用域状态。
  const pluginConfigScope = selectedScopeKey === "user" ? "user" : "workspace";
  const openPluginStoreForSelectedScope = useCallback(
    (_returnScopeKey?: string, intent?: "add-marketplace") => {
      // Workspace 是已安装 Plugin 的配置视图，不提供 Marketplace 入口；市场只在 User
      // 视图中负责 package/cache 生命周期。商店现在挂载在设置页内，不离开设置层。
      if (selectedScope.kind !== "user") return;
      onOpenPluginStore?.("user", intent);
    },
    [onOpenPluginStore, selectedScope.kind],
  );
  const intendedPath = pluginStoreTarget?.workspacePath;
  const intendedIdentity = pluginStoreTarget?.workspaceIdentity;
  const intendedTab = intendedPath
    ? tabs.find(
        (tab): tab is WorkspaceTabState =>
          isWorkspaceTab(tab) &&
          tab.workspacePath === intendedPath &&
          (tab.workspaceIdentity?.trim() || "") === (intendedIdentity?.trim() || ""),
      )
    : undefined;
  const configuredPluginTab =
    mode === "plugin" && selectedScopeKey !== "user"
      ? tabs.find(
          (tab): tab is WorkspaceTabState =>
            isWorkspaceTab(tab) && workspaceKey(tab) === selectedScopeKey,
        )
      : undefined;
  const activePluginTab =
    mode === "plugin"
      ? tabs.find(
          (tab): tab is WorkspaceTabState =>
            isWorkspaceTab(tab) &&
            workspaceKey(tab) === (activeWorkspaceIdentity?.trim() || activeWorkspacePath),
        )
      : undefined;
  // 插件页断连时保留选中的目标；显式目标已关闭则不借用当前 Host。
  const target =
    mode === "plugin" && selectedScopeKey !== "user"
      ? configuredPluginTab
      : selectedScope.kind === "workspace"
        ? selectedScope.tab
        : intendedPath
          ? (intendedTab ??
            workspaceTabs.find(
              (tab) =>
                tab.workspacePath === intendedPath &&
                (tab.workspaceIdentity?.trim() || "") === (intendedIdentity?.trim() || ""),
            ))
          : (activePluginTab ?? preferredHost);
  const remoteTarget =
    target?.remoteTarget ??
    (target?.workspaceIdentity || target?.remoteSessionId ? undefined : null);
  const resolvedAttachmentId = useResolvedRemoteWorkspaceSessionId(
    mode === "plugin" ? target?.workspacePath : null,
    target?.remoteSessionId,
    target?.workspaceIdentity,
    remoteTarget,
  );
  const effectiveMcpScopeKey =
    mcpEditorOpen && mcpFormScopeKey ? mcpFormScopeKey : selectedScopeKey;
  const effectiveMcpWorkspace = workspaceTabs.find(
    (tab) => workspaceKey(tab) === effectiveMcpScopeKey,
  );
  // 编辑器锁定的 Workspace 断连后，回退 preferredHost 会把保存请求发到
  // 另一个项目。失效当帧先移除写入目标，随后 effect 关闭编辑器，避免配置写错位置。
  const mcpEditorWorkspaceMissing = Boolean(
    mcpEditorOpen && mcpFormScopeKey && mcpFormScopeKey !== "user" && !effectiveMcpWorkspace,
  );
  const mcpTarget = mcpEditorWorkspaceMissing ? null : (effectiveMcpWorkspace ?? preferredHost);
  const effectiveCommandScopeKey =
    commandEditorOpen && commandFormScopeKey ? commandFormScopeKey : selectedScopeKey;
  const effectiveCommandWorkspace = workspaceTabs.find(
    (tab) => workspaceKey(tab) === effectiveCommandScopeKey,
  );
  const commandEditorWorkspaceMissing = Boolean(
    commandEditorOpen &&
    commandFormScopeKey &&
    commandFormScopeKey !== "user" &&
    !effectiveCommandWorkspace,
  );
  const commandTarget = commandEditorWorkspaceMissing
    ? null
    : (effectiveCommandWorkspace ?? preferredHost);

  useEffect(() => {
    if (!mcpEditorWorkspaceMissing) return;
    setMcpEditorOpen(false);
    setMcpFormScopeKey(null);
  }, [mcpEditorWorkspaceMissing]);

  useEffect(() => {
    if (!commandEditorWorkspaceMissing) return;
    setCommandEditorOpen(false);
    setCommandFormScopeKey(null);
  }, [commandEditorWorkspaceMissing]);

  useEffect(() => {
    if (pickedScopeKey === "user" || mode === "plugin") return;
    if (!workspaceTabs.some((tab) => workspaceKey(tab) === pickedScopeKey)) {
      // 市场返回记录的是具体 workspace identity；目标已关闭或断连时，
      // 静默选中 User 会让用户误以为 Workspace 配置仍在展示，因此提示并显式切换。
      setPickedScopeKey("user");
      toast(
        intl.formatMessage({
          id: "settings.plugin.scopeUnavailableFallback",
        }),
      );
    }
  }, [intl, mode, pickedScopeKey, workspaceTabs]);
  const handleMcpEditorOpenChange = useCallback((open: boolean) => {
    setMcpEditorOpen(open);
    if (!open) setMcpFormScopeKey(null);
  }, []);

  const pluginSearch = (
    <SettingsSearchInput
      data-testid="plugin-settings-search"
      containerClassName="w-full sm:ml-auto sm:w-64"
      clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
      value={searchQuery}
      onClear={() => setSearchQuery("")}
      onChange={(event) => setSearchQuery(event.target.value)}
      aria-label={intl.formatMessage({ id: "settings.plugin.plugins.searchPlaceholder" })}
      placeholder={intl.formatMessage({ id: "settings.plugin.plugins.searchPlaceholder" })}
    />
  );
  const noWorkspace = (
    <EmptyState message={intl.formatMessage({ id: "settings.plugin.noWorkspace" })} />
  );

  if (mode === "plugin") {
    const piScopeAction = workspaceTabs.length ? (
      <PluginScopeMenu
        align="end"
        selectedScopeKey={selectedScopeKey}
        triggerTestId="pi-plugin-scope-trigger"
        workspaceOptionTestIdPrefix="pi-plugin-scope-option"
        workspaceTabs={workspaceTabs}
        onScopeKeyChange={setPickedScopeKey}
      />
    ) : undefined;
    return target ? (
      <PiPluginsSection
        // 重连先于 tab 元数据回填时也要按实际附件重置，隔离原组件的 Pi 请求。
        key={JSON.stringify([workspaceKey(target), target.workspacePath, resolvedAttachmentId])}
        workspacePath={target.workspacePath}
        workspaceIdentity={target.workspaceIdentity}
        remoteSessionId={target.remoteSessionId}
        remoteTarget={remoteTarget}
        scope={selectedScopeKey === "user" ? "user" : "project"}
        searchQuery={searchQuery}
        renderInventory={(pi) => (
          <PiCodePluginStoreView
            workspacePath={target.workspacePath}
            workspaceIdentity={target.workspaceIdentity}
            remoteSessionId={target.remoteSessionId}
            remoteTarget={remoteTarget}
            configScope={pluginConfigScope}
            view={view}
            onViewChange={setView}
            kind={kind}
            onKindChange={setKind}
            onCreateTask={onCreateTask}
            query={searchQuery}
            search={pluginSearch}
            pi={pi}
            piScopeAction={piScopeAction}
            initialTarget={pendingTarget}
            onConsumeTarget={consumeTarget}
          />
        )}
      />
    ) : intendedPath ? (
      <EmptyState
        message={intl.formatMessage({ id: "settings.plugins.picode.sourceWorkspaceClosed" })}
      />
    ) : (
      noWorkspace
    );
  }

  return (
    <div className="space-y-6">
      {!mcpEditorOpen && !commandEditorOpen ? (
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <PluginScopeMenu
            align="start"
            selectedScopeKey={selectedScopeKey}
            triggerTestId="plugin-settings-scope-trigger"
            userOptionTestId="plugin-settings-scope-user-option"
            workspaceOptionTestIdPrefix="plugin-settings-scope-option"
            workspaceTabs={workspaceTabs}
            onScopeKeyChange={setPickedScopeKey}
          />
          <div className="hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
          <div
            data-independent-capability-count="true"
            className="flex h-7 items-center gap-1 px-3 text-ui-base font-medium text-foreground"
          >
            <span>
              {intl.formatMessage({
                id:
                  mode === "mcp"
                    ? "settings.plugin.tab.mcps"
                    : mode === "skill"
                      ? "settings.plugin.tab.skills"
                      : "settings.plugin.tab.commands",
              })}
            </span>
            <span className="text-ui-sm text-foreground-subtle">{capabilityCount}</span>
          </div>
          <SettingsSearchInput
            data-testid="plugin-settings-search"
            containerClassName="w-full sm:ml-auto sm:w-64"
            clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
            value={searchQuery}
            onClear={() => setSearchQuery("")}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={intl.formatMessage({
              id:
                mode === "mcp"
                  ? "settings.mcp.searchPlaceholder"
                  : mode === "skill"
                    ? "settings.skills.searchPlaceholder"
                    : "settings.commands.searchPlaceholder",
            })}
          />
        </div>
      ) : null}
      {mode === "mcp" && mcpTarget ? (
        <McpSettingsSection
          workspacePath={mcpTarget.workspacePath}
          workspaceIdentity={mcpTarget.workspaceIdentity}
          remoteSessionId={mcpTarget.remoteSessionId}
          remoteTarget={mcpTarget.remoteTarget}
          localWorkspacePath={mcpTarget.localWorkspacePath}
          scopeFilter={effectiveMcpScopeKey === "user" ? "user" : "workspace"}
          parentScopeKey={selectedScopeKey}
          workspaceTabs={workspaceTabs}
          searchQuery={searchQuery}
          onVisibleCountChange={setCapabilityCount}
          onEditorOpenChange={handleMcpEditorOpenChange}
          onFormScopeKeyChange={setMcpFormScopeKey}
          onOpenPluginStore={
            selectedScope.kind === "user" ? openPluginStoreForSelectedScope : undefined
          }
        />
      ) : mode === "skill" && target ? (
        <SkillsSection
          workspacePath={target.workspacePath}
          workspaceIdentity={target.workspaceIdentity}
          remoteSessionId={target.remoteSessionId}
          remoteTarget={target.remoteTarget}
          scopeFilter={selectedScope.kind === "user" ? "user" : "workspace"}
          searchQuery={searchQuery}
          onCreateTask={onCreateTask}
          onOpenPluginStore={
            selectedScope.kind === "user" ? openPluginStoreForSelectedScope : undefined
          }
          reportDetailBreadcrumb={false}
          onVisibleCountChange={setCapabilityCount}
        />
      ) : mode === "command" && commandTarget ? (
        <CommandsSection
          workspacePath={commandTarget.workspacePath}
          workspaceIdentity={commandTarget.workspaceIdentity}
          scopeFilter={effectiveCommandScopeKey === "user" ? "user" : "workspace"}
          parentScopeKey={selectedScopeKey}
          workspaceTabs={workspaceTabs}
          searchQuery={searchQuery}
          onVisibleCountChange={setCapabilityCount}
          onEditorOpenChange={setCommandEditorOpen}
          onFormScopeKeyChange={setCommandFormScopeKey}
        />
      ) : (
        noWorkspace
      )}
    </div>
  );
}
