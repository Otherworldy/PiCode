import { useEffect, useState } from "react";
import type { PluginUiSurfaceEntry } from "@picode/services";
import {
  isRemoteWorkspaceIdentity,
  type ZCodeInstalledPluginSummary,
  type ZCodePluginScope,
} from "@picode/shared";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

export interface UsePluginUiSurfacesInput {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远端附件身份：只有与管理 store 绑定的目标一致时，才把该库存当成变更信号。 */
  remoteSessionId?: string;
  /** false 时不拉取（无会话 / 平台不支持），返回空数组。 */
  enabled?: boolean;
}

/** 参与变更信号判断的管理 store 投影；保留结构类型，避免依赖 store 全部字段。 */
export interface PluginInventorySignalState {
  workspacePath: string | null;
  workspaceIdentity: string | null;
  remoteSessionId: string | null;
  configScope: ZCodePluginScope | null;
  contextGeneration: number;
  installedPlugins: ZCodeInstalledPluginSummary[];
}

export interface PluginInventorySignalTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

/**
 * 从管理 store 的已确认库存派生 `listSurfaces` 的刷新信号（不另存库存）。
 * - 目标不一致（含同路径不同 Host/附件）时返回空串，避免拿别的目标当信号；
 * - 信号包含目标代数（A→B→A 回绑）、配置范围与 id/enabled/version/latestVersion/updateStatus，
 *   因此安装、卸载、启停、更新（版本变化）与重新绑定都会触发一次重读。
 */
export function buildPluginInventorySignal(
  state: PluginInventorySignalState,
  target: PluginInventorySignalTarget,
): string {
  const identity = target.workspaceIdentity?.trim() || null;
  const remoteSessionId = target.remoteSessionId?.trim() || null;
  const sameTarget =
    state.workspacePath === target.workspacePath &&
    state.workspaceIdentity === identity &&
    state.remoteSessionId === remoteSessionId;
  if (!sameTarget) return "";
  const inventory = state.installedPlugins
    .map(
      (plugin) =>
        `${plugin.id}:${plugin.enabled ? 1 : 0}:${plugin.version ?? ""}:${
          plugin.latestVersion ?? ""
        }:${plugin.updateStatus ?? ""}`,
    )
    .join("|");
  return `${state.contextGeneration}\u0000${state.configScope ?? "effective"}\u0000${inventory}`;
}

/**
 * 工作区级面板入口经本地桥读取 `plugins/listUiSurfaces`。
 * 刷新信号复用插件管理 store：`installedPlugins` 的 id+enabled+版本指纹变化（安装 / 卸载 / 启停 / 更新）
 * 即重新拉取；不再另起事件通道，也不缓存跨 workspace。
 */
export function usePluginUiSurfaces(input: UsePluginUiSurfacesInput): PluginUiSurfaceEntry[] {
  const bridge = useOptionalServices()?.pluginUiBridgeService;
  const pluginFingerprint = usePluginManagementStore((state) =>
    buildPluginInventorySignal(state, input),
  );
  const sandbox = useOptionalPlatform()?.pluginSandbox;
  const workspaceIdentity = input.workspaceIdentity?.trim() || undefined;
  const enabled =
    input.enabled !== false &&
    Boolean(sandbox && bridge) &&
    !input.remoteSessionId &&
    !isRemoteWorkspaceIdentity(workspaceIdentity ?? "");
  const targetKey = JSON.stringify([workspaceIdentity ?? input.workspacePath, input.workspacePath]);
  const [projection, setProjection] = useState<{
    targetKey: string;
    surfaces: PluginUiSurfaceEntry[];
  }>();

  useEffect(() => {
    if (!enabled || !bridge) return;
    let cancelled = false;
    void bridge
      .listSurfaces({
        workspacePath: input.workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      })
      .then((next) => {
        if (!cancelled) setProjection({ targetKey, surfaces: next });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.warn("[plugin-ui] listSurfaces failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        setProjection(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [bridge, enabled, input.workspacePath, pluginFingerprint, targetKey, workspaceIdentity]);

  return enabled && projection?.targetKey === targetKey ? projection.surfaces : [];
}

/** 清单 title 可为 locale → string；按 locale、语言前缀、en、任一值顺序取。 */
export function resolvePluginUiSurfaceTitle(
  title: PluginUiSurfaceEntry["title"],
  locale: string,
): string {
  if (typeof title === "string") return title;
  const language = locale.split("-")[0] ?? locale;
  return (
    title[locale] ??
    title[language] ??
    Object.entries(title).find(([key]) =>
      key.toLowerCase().startsWith(language.toLowerCase()),
    )?.[1] ??
    title.en ??
    Object.values(title)[0] ??
    ""
  );
}
