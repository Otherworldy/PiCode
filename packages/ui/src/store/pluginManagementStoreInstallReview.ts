import type { IPluginManagementService } from "@picode/services";
import {
  PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
  type ZCodePluginInstallReview,
} from "@picode/shared";
import { logger } from "@/logger.js";
import {
  collectGrantPlan,
  hasReviewPermissions,
  readReviewedPlugins,
  type PluginGrantPlanEntry,
  type PluginInstallSource,
} from "@/store/pluginInstallReview.js";
import {
  throwForErrorDiagnostic,
  toWorkspaceTarget,
} from "@/store/pluginManagementStoreLoading.js";
import type { PluginManagementState } from "@/store/pluginManagementStore.js";

type SetState = (partial: Partial<PluginManagementState>) => void;
type GetState = () => PluginManagementState;
type WorkspaceTarget = ReturnType<typeof toWorkspaceTarget>;

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function operationIdFor(source: PluginInstallSource): string {
  // 与既有安装操作共用同一个 operationId：预览期间入口按钮保持忙碌，重复点击不会连发预览。
  return source.kind === "marketplace"
    ? `plugin:install:${source.pluginName}@${source.marketplace}`
    : `plugin:install-local:${source.path}`;
}

function requestInstall(
  pluginService: IPluginManagementService,
  workspace: WorkspaceTarget,
  source: PluginInstallSource,
  review?: "preview" | ZCodePluginInstallReview[],
) {
  const reviewParam = review === undefined ? {} : { review };
  return source.kind === "marketplace"
    ? pluginService.installPlugin({
        ...workspace,
        ...reviewParam,
        marketplace: source.marketplace,
        pluginName: source.pluginName,
        scope: source.scope,
      })
    : pluginService.installLocalPlugin({ ...workspace, ...reviewParam, path: source.path });
}

/**
 * 安装提交（含可选授权）。安装本身沿用 runWorkspaceOperation：写回执后刷新库存。
 * 授权发生在安装成功之后，失败只报告部分成功——不能把已经落盘的安装说成失败，
 * 也不能因为授权失败跳过库存刷新。
 */
async function commitInstall(
  set: SetState,
  get: GetState,
  pluginService: IPluginManagementService,
  workspace: WorkspaceTarget,
  pending: { reviewed?: ZCodePluginInstallReview[]; source: PluginInstallSource },
  grantPlan: readonly PluginGrantPlanEntry[],
): Promise<boolean> {
  const contextGeneration = get().contextGeneration;
  const isCurrent = () =>
    get().contextGeneration === contextGeneration && get().pluginService === pluginService;
  // 成形状授权需要宿主在安装回执里返回安装实例身份，因此只在真的要提交 shaped 时走 v2；
  // 只安装或只授 kind 级的请求保持旧形状。
  const installProtocolVersion = grantPlan.some((entry) => (entry.uiCapabilities?.length ?? 0) > 0)
    ? PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION
    : undefined;
  const installedResult =
    pending.source.kind === "marketplace"
      ? await get().installPlugin(
          pending.source.pluginName,
          pending.source.marketplace,
          pluginService,
          pending.source.scope,
          pending.reviewed,
          installProtocolVersion,
        )
      : await get().installLocalPlugin(
          pending.source.path,
          pluginService,
          pending.reviewed,
          installProtocolVersion,
        );
  if (!installedResult) return false;
  if (grantPlan.length === 0) return true;
  // 只用这次安装回执里的身份：安装后再读一次最新身份会在重装竞态下授权错代次。
  const installIdentityById = new Map(
    installedResult.installedPlugins.map((plugin) => [plugin.id, plugin.installIdentity]),
  );
  const failures: string[] = [];
  for (const entry of grantPlan) {
    if (!isCurrent()) return false;
    const installIdentity = installIdentityById.get(entry.pluginId);
    const uiCapabilities = installIdentity ? entry.uiCapabilities : undefined;
    if (entry.uiCapabilities?.length && !installIdentity) {
      failures.push(`${entry.pluginId}: the host did not return the installed plugin identity`);
    }
    if (entry.capabilities.length === 0 && !uiCapabilities?.length) continue;
    try {
      const result = await pluginService.grantPluginCapabilities({
        ...workspace,
        ...(entry.capabilities.length ? { capabilities: entry.capabilities } : {}),
        expectedInstallDigest: entry.installDigest,
        pluginId: entry.pluginId,
        // 带成形状 UI 能力时走 v2，并附上安装回执里的实例身份；
        // 只授予旧 kind 时保持 v1 请求形状不变。
        ...(uiCapabilities?.length && installIdentity
          ? {
              expectedInstallIdentity: installIdentity,
              protocolVersion: PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
              uiCapabilities,
            }
          : {}),
      });
      if (!result.capability.supported) {
        failures.push(`${entry.pluginId}: ${result.capability.reason ?? "unsupported"}`);
        continue;
      }
      const blocking = result.diagnostics.find((diagnostic) => diagnostic.severity === "error");
      if (blocking) {
        failures.push(`${entry.pluginId}: ${blocking.message}`);
        continue;
      }
      if (
        !entry.capabilities.every((kind) =>
          result.state?.capabilities.some(
            (capability) => capability.kind === kind && capability.state === "granted",
          ),
        ) ||
        !(uiCapabilities ?? []).every((requested) =>
          result.state?.uiCapabilities?.some(
            (capability) => capability.id === requested.id && capability.state === "granted",
          ),
        )
      ) {
        failures.push(`${entry.pluginId}: the host did not confirm the requested permissions`);
      }
    } catch (error) {
      failures.push(`${entry.pluginId}: ${toMessage(error)}`);
    }
  }
  if (failures.length > 0 && isCurrent()) {
    logger.warn("[plugins] grant after install failed", { failures });
    // 只写安装结果字段，不写 error：安装已经成功，用安装失败的错误态会误导重装。
    set({ installReviewGrantFailure: failures.join("; ") });
  }
  return true;
}

/**
 * 预览候选包的宿主权限。没有权限声明时直接继续安装；
 * 有权限时只登记待确认状态，绝不在这里写入安装记录。
 */
export async function previewInstall(
  set: SetState,
  get: GetState,
  pluginService: IPluginManagementService,
  source: PluginInstallSource,
): Promise<boolean> {
  const current = get();
  const { workspacePath, contextGeneration } = current;
  if (!workspacePath) return false;
  // 旧服务引用属于其他 Host 绑定：拒绝预览而不是静默绕到别的 Host 安装。
  if (current.pluginService && current.pluginService !== pluginService) {
    logger.warn("[plugins] reject install preview from stale service binding", {
      source: source.kind,
    });
    return false;
  }
  // 一次只审阅一个包：已有未提交的预览或正在提交时拒绝新预览，避免两个确认框抢同一次提交。
  if (current.installReview || current.installReviewCommitting) return false;
  const operationId = operationIdFor(source);
  const operationVersion = current.operationVersion + 1;
  set({
    operationId,
    operationVersion,
    error: null,
    installReviewGrantFailure: null,
    lastFailedPluginId: null,
  });
  const isCurrent = (): boolean => {
    const state = get();
    // 代数而非字段比较：A→B→A 回绑后字段会重新相等，旧目标的预览仍必须丢弃。
    return state.contextGeneration === contextGeneration && state.pluginService === pluginService;
  };
  const workspace = toWorkspaceTarget({
    remoteSessionId: current.remoteSessionId,
    workspaceIdentity: current.workspaceIdentity,
    workspacePath,
  });
  try {
    const result = await requestInstall(pluginService, workspace, source, "preview");
    // 目标已切换：丢弃预览，既不弹确认框也不提交。
    if (!isCurrent()) return false;
    throwForErrorDiagnostic(result.diagnostics);
    const reviewed = readReviewedPlugins(result);
    if (!hasReviewPermissions(reviewed)) {
      return await commitInstall(set, get, pluginService, workspace, { reviewed, source }, []);
    }
    set({ installReview: { reviewed, source } });
    return true;
  } catch (error) {
    logger.error("[plugins] install preview failed", {
      source: source.kind,
      error: toMessage(error),
    });
    // 预览失败不降级成「不审阅直接安装」：用户必须看到失败原因后重新审阅。
    if (isCurrent()) set({ error: toMessage(error), lastFailedPluginId: null });
    return false;
  } finally {
    if (get().operationId === operationId && get().operationVersion === operationVersion) {
      set({ operationId: null });
    }
  }
}

/**
 * 用户选择「仅安装」或「安装并授权」。提交期间确认框既不关闭也不接受第二次点击；
 * 提交结束后无论成败都丢弃预览——旧摘要不能再用来提交一次内容可能已变化的安装。
 */
export async function commitInstallReview(
  set: SetState,
  get: GetState,
  pluginService: IPluginManagementService,
  choice: "install" | "install-and-grant",
): Promise<boolean> {
  const current = get();
  const pending = current.installReview;
  if (!pending || current.installReviewCommitting) return false;
  // 目标在确认时取快照：授权必须落到用户审阅时选中的那个 Host，不跟随后续切换。
  const workspace = toWorkspaceTarget({
    remoteSessionId: current.remoteSessionId,
    workspaceIdentity: current.workspaceIdentity,
    workspacePath: current.workspacePath ?? "",
  });
  set({ installReviewCommitting: true, error: null, installReviewGrantFailure: null });
  try {
    const grantPlan =
      choice === "install-and-grant"
        ? collectGrantPlan(pending.reviewed, {
            // 成形状授权只在目标为本机 Desktop Host 时存在；其他目标只提交 legacy kind 级。
            includeUiCapabilities: current.localDesktopHost,
          })
        : [];
    return await commitInstall(set, get, pluginService, workspace, pending, grantPlan);
  } finally {
    if (get().contextGeneration === current.contextGeneration) {
      set({ installReview: null, installReviewCommitting: false });
    }
  }
}

/** 取消／关闭确认框：只丢弃尚未提交的预览。提交进行中不允许关闭。 */
export function discardInstallReview(set: SetState, get: GetState): void {
  if (get().installReviewCommitting) return;
  set({ installReview: null });
}
