import type { IPluginManagementService } from "@picode/services";
import type { ZCodePluginScope } from "@picode/shared";
import { logger } from "@/logger.js";
import { loadInto, toWorkspaceTarget } from "@/store/pluginManagementStoreLoading.js";
import type { PluginManagementState } from "@/store/pluginManagementStore.js";

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let nextToggleRequestId = 0;
const activeToggleRequests = new Map<string, number>();

function buildToggleRequestKey(input: {
  workspacePath: string;
  workspaceIdentity: string | null;
  remoteSessionId: string | null;
  configScope: ZCodePluginScope | null;
  pluginId: string;
}): string {
  const workspaceKey = input.workspaceIdentity?.trim() || input.workspacePath;
  return `${workspaceKey}\u0000${input.remoteSessionId ?? ""}\u0000${input.configScope ?? "effective"}\u0000${input.pluginId}`;
}

export async function setPluginEnabledOptimistically(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  pluginId: string,
  enabled: boolean,
  pluginService: IPluginManagementService,
  scope: ZCodePluginScope = "user",
): Promise<boolean> {
  const current = get();
  const { workspacePath, workspaceIdentity, remoteSessionId, configScope, contextGeneration } =
    current;
  if (!workspacePath) return false;
  // 旧服务引用属于其他 Host 绑定：拒绝写入，避免把启停送错附件。
  if (current.pluginService && current.pluginService !== pluginService) {
    logger.warn("[plugins] reject setEnabled from stale service binding", { pluginId });
    return false;
  }

  const requestKey = buildToggleRequestKey({
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    configScope,
    pluginId,
  });
  const requestId = ++nextToggleRequestId;
  activeToggleRequests.set(requestKey, requestId);
  const isCurrentRequest = (): boolean => {
    const state = get();
    // 目标代数变化（含 A→B→A 回绑）后，旧请求的迟到回执不能投影到新目标的库存。
    return (
      activeToggleRequests.get(requestKey) === requestId &&
      state.contextGeneration === contextGeneration &&
      state.pluginService === pluginService &&
      state.configScope === configScope &&
      state.togglingPluginId === pluginId
    );
  };

  const previousPlugin = get().plugins.find((plugin) => plugin.id === pluginId);
  // 启停 RPC 和后续列表刷新存在可感知延迟。先投影最终状态，让开关立刻响应；失败时
  // 在 catch 中恢复快照，避免用户把正常的异步写入误判成“点了没反应”。
  set({
    togglingPluginId: pluginId,
    error: null,
    lastFailedPluginId: null,
    ...(previousPlugin
      ? {
          plugins: get().plugins.map((plugin) =>
            plugin.id === pluginId ? { ...plugin, enabled, enabledSource: scope } : plugin,
          ),
        }
      : {}),
  });

  try {
    const result = await pluginService.setPluginEnabled({
      ...toWorkspaceTarget({ workspacePath, workspaceIdentity, remoteSessionId }),
      pluginId,
      enabled,
      scope,
    });
    if (!isCurrentRequest()) return false;
    set({
      plugins: get().plugins.map((plugin) =>
        plugin.id === pluginId ? { ...plugin, ...result.plugin, enabled: result.enabled } : plugin,
      ),
    });
    // 写回执后推进读取代次，强制读取启停后的事实而不是复用写前 in-flight 请求。
    set({ readGeneration: get().readGeneration + 1 });
    await loadInto(set, get, {
      workspacePath,
      workspaceIdentity,
      remoteSessionId,
      configScope,
      pluginService,
    });
    return isCurrentRequest();
  } catch (error) {
    // 启停失败时必须返回 false 并恢复 optimistic projection，避免
    // 调用方继续刷新其它能力，或让界面把失败的切换误报成成功。
    logger.error("[plugins] setEnabled failed", { pluginId, enabled, error: toMessage(error) });
    if (isCurrentRequest()) {
      set({
        error: toMessage(error),
        lastFailedPluginId: pluginId,
        ...(previousPlugin
          ? {
              plugins: get().plugins.map((plugin) =>
                plugin.id === pluginId ? previousPlugin : plugin,
              ),
            }
          : {}),
      });
    }
    return false;
  } finally {
    if (isCurrentRequest()) {
      set({ togglingPluginId: null });
    }
    if (activeToggleRequests.get(requestKey) === requestId) {
      activeToggleRequests.delete(requestKey);
    }
  }
}
