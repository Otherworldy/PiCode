import type { IPluginManagementService } from "@picode/services";
import {
  hasMethodNotFoundCode,
  isMethodNotFoundFor,
  type ZCodePluginDiagnostic,
  type ZCodePluginMarketplaceSourceState,
  type ZCodePluginScope,
  type ZCodePluginsOverviewResult,
} from "@picode/shared";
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

/** 进行中的插件操作项：用单调递增 token 标识单次调用，支持多张卡片并发展示各自进度。 */
export interface ActivePluginOperation {
  id: string;
  token: number;
}

export function deriveOperationState(activeOperations: readonly ActivePluginOperation[]): {
  activeOperations: ActivePluginOperation[];
  activeOperationIds: string[];
  operationId: string | null;
} {
  const seen = new Set<string>();
  const activeOperationIds: string[] = [];
  for (const entry of activeOperations) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      activeOperationIds.push(entry.id);
    }
  }
  return {
    activeOperations: [...activeOperations],
    activeOperationIds,
    operationId: activeOperations.at(-1)?.id ?? null,
  };
}

/**
 * 登记一次新的进行中操作，返回用于精确回收该次调用的唯一 token。
 * 仅在当前没有任何其他并发操作时清理旧 error，避免并发中前一项刚写入的失败信息被后一项静默抹除。
 */
export function beginStoreOperation(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  operationId: string,
  extra?: Partial<PluginManagementState>,
): number {
  const current = get();
  const token = current.operationVersion + 1;
  const nextOperations = [...current.activeOperations, { id: operationId, token }];
  const clearPreviousError = current.activeOperations.length === 0;
  set({
    ...deriveOperationState(nextOperations),
    operationVersion: token,
    ...(clearPreviousError ? { error: null, lastFailedPluginId: null } : {}),
    ...extra,
  });
  return token;
}

/** 按 token 精确移除已结束的操作，不误清其他并发操作或切换上下文后的新操作。 */
export function endStoreOperation(
  set: (partial: Partial<PluginManagementState>) => void,
  get: () => PluginManagementState,
  token: number,
): void {
  const current = get();
  if (!current.activeOperations.some((entry) => entry.token === token)) return;
  const nextOperations = current.activeOperations.filter((entry) => entry.token !== token);
  set(deriveOperationState(nextOperations));
}

/**
 * 先读带来源状态的新方法；只有确认“方法不存在”才回退旧读方法并把来源状态标记为未知。
 * 其余错误一律上抛，由调用方保留已显示目录。
 */
export async function readPluginsOverview(
  service: IPluginManagementService,
  params: Parameters<IPluginManagementService["getPluginsOverview"]>[0],
): Promise<{
  marketplaceSources: ZCodePluginMarketplaceSourceState[] | null;
  overview: ZCodePluginsOverviewResult;
}> {
  if (typeof service.getPluginsOverviewWithSources !== "function") {
    return { marketplaceSources: null, overview: await service.getPluginsOverview(params) };
  }
  try {
    const result = await service.getPluginsOverviewWithSources(params);
    return { marketplaceSources: result.marketplaceSources ?? null, overview: result };
  } catch (error) {
    // 只降级“这一层确实没有该方法”：结构化 -32601（本机 agent 服务）或
    // 旧 RPC 通道针对本方法名的精确文案。其它错误原样上抛。
    if (!hasMethodNotFoundCode(error) && !isMethodNotFoundFor(error, "getPluginsOverviewWithSources")) {
      throw error;
    }
    return { marketplaceSources: null, overview: await service.getPluginsOverview(params) };
  }
}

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
  const operationToken = beginStoreOperation(set, get, operationId);
  const isCurrentContext = (): boolean => {
    const state = get();
    // 代数而非字段比较：A→B→A 回绑后字段会重新相等，旧目标的回执仍必须拒绝。
    return state.contextGeneration === contextGeneration && state.pluginService === pluginService;
  };
  const ownsVisibleOperation = (): boolean =>
    isCurrentContext() &&
    get().activeOperations.some((entry) => entry.token === operationToken);
  try {
    await operation(toWorkspaceTarget({ workspacePath, workspaceIdentity, remoteSessionId }));
    // 并发操作或自动刷新可能同时存在，但不能因此把已经成功落盘的操作报告成失败。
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
    // 只有仍属于当前上下文且尚未被切走的在途操作才回写错误态。
    if (ownsVisibleOperation()) {
      set({ error: toMessage(error), lastFailedPluginId: null });
    }
    return false;
  } finally {
    // 只按本次调用的 token 回收忙碌态，避免并发安装时先结束的插件清掉仍在安装的插件卡片进度。
    endStoreOperation(set, get, operationToken);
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
      readPluginsOverview(params.pluginService, {
        ...toWorkspaceTarget(params),
        ...(params.configScope ? { configScope: params.configScope } : {}),
      }),
    ]);
    const overview = overviewResult.overview;
    const diagnostics = [...listResult.diagnostics, ...overview.diagnostics];
    setIfCurrent({
      plugins: listResult.plugins,
      marketplaces: overview.marketplaces,
      marketplaceSources: overviewResult.marketplaceSources,
      marketplaceAvailabilityKnown: true,
      availablePlugins: overview.availablePlugins,
      installedPlugins: overview.installedPlugins,
      restorableBuiltins: overview.restorableBuiltins,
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
        // 瞬时失败不覆盖已显示的目录与开关：完全省略这些字段，连续失败也不会
        // 把“读取超时”呈现成“所有来源都已删除/全部开启”。
        // overview 失败仍把来源存在性标记为未知，保留孤立安装判定边界。
        marketplaceAvailabilityKnown: false,
        diagnostics: result.diagnostics,
        loading: false,
        error: toMessage(error),
        lastFailedPluginId: null,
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
        // 呈现首次失败原因：它是这次读取真正的原因，回退失败只是连带的次生错误。
        error: toMessage(error),
      });
    }
  }
}
