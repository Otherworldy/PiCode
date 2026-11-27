import { useCallback, useMemo, useState } from "react";
import type { ZCodeInstalledPluginSummary, ZCodePluginInfo } from "@picode/shared";
import type { IPluginManagementService } from "@picode/services";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

interface UsePluginUninstallInput {
  pluginService: IPluginManagementService;
  installedPlugins: ZCodeInstalledPluginSummary[];
  plugins: ZCodePluginInfo[];
  operationId: string | null;
  activeOperationIds?: readonly string[];
  // 卸载会让插件提供的技能/命令失效，调用方传入统一的「能力变更后刷新」收尾逻辑。
  onAfterUninstall: () => Promise<void>;
}

interface PluginUninstallController {
  pendingPlugin: ZCodePluginInfo | ZCodeInstalledPluginSummary | null;
  uninstalling: boolean;
  /** 保留配置与数据的选项；每次打开确认框时默认不勾选。 */
  keepData: boolean;
  setKeepData: (keepData: boolean) => void;
  requestUninstall: (pluginId: string) => void;
  cancelUninstall: () => void;
  confirmUninstall: () => Promise<void>;
}

/**
 * 集中管理插件卸载的确认流程：UI 各入口（已安装详情、市场面板）都通过它发起卸载，
 * 共用同一份 pending 状态、确认弹窗目标解析与卸载收尾逻辑。
 */
export function usePluginUninstall({
  pluginService,
  installedPlugins,
  plugins,
  operationId,
  activeOperationIds,
  onAfterUninstall,
}: UsePluginUninstallInput): PluginUninstallController {
  const uninstallPlugin = usePluginManagementStore((state) => state.uninstallPlugin);
  const [pendingId, setPendingId] = useState<string | null>(null);
  // 保留数据是破坏性卸载的例外，必须由用户每次显式选择：不落盘、不记忆上次选择。
  const [keepData, setKeepData] = useState(false);

  const pendingPlugin = useMemo(() => {
    if (!pendingId) return null;
    return (
      installedPlugins.find((item) => item.id === pendingId) ??
      plugins.find((item) => item.id === pendingId) ??
      null
    );
  }, [installedPlugins, pendingId, plugins]);

  const uninstallOpId = pendingId !== null ? `plugin:uninstall:${pendingId}` : null;
  const uninstalling =
    uninstallOpId !== null &&
    (activeOperationIds ? activeOperationIds.includes(uninstallOpId) : operationId === uninstallOpId);

  const requestUninstall = useCallback((pluginId: string) => {
    setKeepData(false);
    setPendingId(pluginId);
  }, []);

  const cancelUninstall = useCallback(() => {
    setKeepData(false);
    setPendingId(null);
  }, []);

  const confirmUninstall = useCallback(async () => {
    if (!pendingId) return;
    // 失败由插件页展示，保留安装行及其重试入口；不能触发成功后的能力刷新。
    const removed = await uninstallPlugin(pendingId, pluginService, undefined, keepData);
    setKeepData(false);
    setPendingId(null);
    if (removed) await onAfterUninstall();
  }, [pluginService, onAfterUninstall, pendingId, keepData, uninstallPlugin]);

  return {
    pendingPlugin,
    uninstalling,
    keepData,
    setKeepData,
    requestUninstall,
    cancelUninstall,
    confirmUninstall,
  };
}
