import type { IPluginManagementService } from "@picode/services";
import type { ZCodePluginDiagnostic, ZCodePluginScope } from "@picode/shared";
import { logger } from "@/logger.js";
import type { PluginManagementState } from "@/store/pluginManagementStore.js";

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 插件安装／更新／卸载的失败契约：CLI 为了保留结构化诊断会回成功 envelope，
 * 实际错误放在 diagnostics 里。带 error 诊断就抛，避免 UI 把失败当成无响应。
 */
export function throwForErrorDiagnostic(diagnostics: ZCodePluginDiagnostic[]): void {
  const blockingDiagnostic = diagnostics.find((diagnostic) => diagnostic.severity === "error");
  if (blockingDiagnostic) {
    throw new Error(blockingDiagnostic.message);
  }
}

function buildWorkspaceKey(workspacePath: string, workspaceIdentity: string | null): string {
  return workspaceIdentity?.trim() || workspacePath;
}

/** 统一的 workspace 目标参数：服务公开签名（ZCodeAgentWorkspaceTarget）支持 remoteSessionId。 */
export function toWorkspaceTarget(input: {
  workspacePath: string;
  workspaceIdentity: string | null;
  remoteSessionId: string | null;
}): { workspacePath: string; workspaceIdentity?: string; remoteSessionId?: string } {
  return {
    workspacePath: input.workspacePath,
    ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
    ...(input.remoteSessionId ? { remoteSessionId: input.remoteSessionId } : {}),
  };
}

const inFlightLoads = new Map<string, Promise<void>>();

export async function runWorkspaceOperation(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  pluginService: IPluginManagementService,
  operationId: string,
  operation: (workspace: {
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
  }) => Promise<void>,
): Promise<boolean> {
  const current = get();
  const { workspacePath, workspaceIdentity, remoteSessionId, configScope, contextGeneration } =
    current;
  if (!workspacePath) return false;
  // 旧服务引用属于其他 Host 绑定：拒绝写入，避免把同一路径的写操作送到错误附件。
  if (current.pluginService && current.pluginService !== pluginService) {
    logger.warn("[plugins] reject operation from stale service binding", { operationId });
    return false;
  }
  const operationVersion = current.operationVersion + 1;
  set({ operationId, operationVersion, error: null, lastFailedPluginId: null });
  const isCurrentContext = (): boolean => {
    const state = get();
    // 代数而非字段比较：A→B→A 回绑后字段会重新相等，旧目标的回执仍必须拒绝。
    return state.contextGeneration === contextGeneration && state.pluginService === pluginService;
  };
  const ownsVisibleOperation = (): boolean =>
    isCurrentContext() && get().operationId === operationId;
  try {
    await operation(toWorkspaceTarget({ workspacePath, workspaceIdentity, remoteSessionId }));
    // operationId 只是共享的 UI 忙碌指示器。自动刷新可能在当前操作完成前覆盖它，
    // 但不能因此把已经成功落盘的添加/安装操作报告成失败，否则调用方会保留弹窗。
    if (!isCurrentContext()) return false;
    // 写回执后推进读取代次：写前启动的 overview/list 不能回答写后事实。
    set({ readGeneration: get().readGeneration + 1 });
    await loadInto(set, get, {
      workspacePath,
      workspaceIdentity,
      remoteSessionId,
      configScope,
      pluginService,
    });
    return isCurrentContext();
  } catch (error) {
    // marketplace add/update 等通用操作失败：无插件目标，归属清空。
    logger.error("[plugins] operation failed", { operationId, error: toMessage(error) });
    // 旧操作不能覆盖同一配置层中新操作的错误态；只有仍持有可见 operationId 的操作才回写。
    if (ownsVisibleOperation()) {
      set({ error: toMessage(error), lastFailedPluginId: null });
    }
    return false;
  } finally {
    // 防止旧操作结束时清掉后来操作的忙碌态。
    // Scope/workspace 切换后当前上下文可能已经变化，不能再用 isCurrentContext 判断；
    // 只要 operationId 仍然属于这次已结束的操作，就应该清掉它。否则用户在 User
    // 配置保存完成、刷新尚未结束时切到 Workspace，新的配置视图会一直被旧操作锁成只读。
    if (get().operationId === operationId && get().operationVersion === operationVersion) {
      set({ operationId: null });
    }
  }
}

export async function loadInto(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  params: {
    workspacePath: string;
    workspaceIdentity: string | null;
    remoteSessionId: string | null;
    configScope: ZCodePluginScope | null;
    pluginService: IPluginManagementService;
  },
): Promise<void> {
  const workspaceKey = buildWorkspaceKey(params.workspacePath, params.workspaceIdentity);
  // 读取代次与目标代数一起进 key：换绑或写回执后的读取不复用旧请求（否则写后会读到写前快照）。
  const loadKey = [
    workspaceKey,
    params.remoteSessionId ?? "",
    params.configScope ?? "effective",
    get().contextGeneration,
    get().readGeneration,
  ].join("\u0000");
  const existing = inFlightLoads.get(loadKey);
  if (existing) {
    logger.debug("[plugins] join in-flight list", {
      configScope: params.configScope,
      workspaceKey,
    });
    // 复用请求但按自己的读取代次回写：调用方可能已在等待期间推进代数。
    await existing;
    return;
  }
  const loadTask = runLoadInto(set, get, { ...params, workspaceKey });
  inFlightLoads.set(loadKey, loadTask);
  try {
    await loadTask;
  } finally {
    if (inFlightLoads.get(loadKey) === loadTask) {
      inFlightLoads.delete(loadKey);
    }
  }
}

async function runLoadInto(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  params: {
    workspacePath: string;
    workspaceIdentity: string | null;
    remoteSessionId: string | null;
    configScope: ZCodePluginScope | null;
    workspaceKey: string;
    pluginService: IPluginManagementService;
  },
): Promise<void> {
  const contextGeneration = get().contextGeneration;
  const readGeneration = get().readGeneration;
  const setIfCurrent = (partial: Partial<PluginManagementState>): void => {
    const current = get();
    // 目标已换绑（含 A→B→A）或写入推进了读取代次时，本次读取结果已过期，不能回写。
    if (
      current.contextGeneration !== contextGeneration ||
      current.readGeneration !== readGeneration
    ) {
      return;
    }
    set(partial);
  };
  try {
    // React StrictMode、settings service 引用刷新或快速切换设置页时，
    // 同一 workspace 会并发触发 initialize。每次触发都发成独立 plugins/list 的话，
    // agent 已经 stale 时这些请求会排队产生多个 30s timeout。按 workspaceKey 复用 in-flight
    // 请求，并在仍处于同一 workspace 时才回写结果，避免过期响应覆盖当前设置页。
    const [listResult, overviewResult] = await Promise.all([
      params.pluginService.listPlugins({
        ...toWorkspaceTarget(params),
        ...(params.configScope ? { configScope: params.configScope } : {}),
      }),
      params.pluginService.getPluginsOverview({
        ...toWorkspaceTarget(params),
        ...(params.configScope ? { configScope: params.configScope } : {}),
      }),
    ]);
    const diagnostics = [...listResult.diagnostics, ...overviewResult.diagnostics];
    setIfCurrent({
      plugins: listResult.plugins,
      marketplaces: overviewResult.marketplaces,
      marketplaceAvailabilityKnown: true,
      availablePlugins: overviewResult.availablePlugins,
      installedPlugins: overviewResult.installedPlugins,
      restorableBuiltins: overviewResult.restorableBuiltins,
      diagnostics,
      loading: false,
    });
  } catch (error) {
    logger.error("[plugins] overview/list failed", {
      workspacePath: params.workspacePath,
      workspaceKey: params.workspaceKey,
      lastFailedPluginId: null,
      error: error instanceof Error ? error.message : String(error),
    });
    try {
      const result = await params.pluginService.listPlugins({
        ...toWorkspaceTarget(params),
        ...(params.configScope ? { configScope: params.configScope } : {}),
      });
      setIfCurrent({
        plugins: result.plugins,
        marketplaces: [],
        // overview 失败时空数组表示“来源状态未知”，而不是“所有来源已删除”。
        // 保留该边界，避免 list fallback 返回的 official/cache 插件被批量误判为孤立安装。
        marketplaceAvailabilityKnown: false,
        availablePlugins: [],
        installedPlugins: [],
        restorableBuiltins: [],
        diagnostics: result.diagnostics,
        loading: false,
      });
      return;
    } catch (listError) {
      logger.error("[plugins] list fallback failed", {
        workspacePath: params.workspacePath,
        workspaceKey: params.workspaceKey,
        lastFailedPluginId: null,
        error: listError instanceof Error ? listError.message : String(listError),
      });
      setIfCurrent({
        loading: false,
        marketplaceAvailabilityKnown: false,
        lastFailedPluginId: null,
        error: listError instanceof Error ? listError.message : String(listError),
      });
    }
  }
}
