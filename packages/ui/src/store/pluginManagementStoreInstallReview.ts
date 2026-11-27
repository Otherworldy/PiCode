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
  type PendingPluginInstallReview,
  type PluginGrantPlanEntry,
  type PluginInstallSource,
} from "@/store/pluginInstallReview.js";
import {
  beginStoreOperation,
  deriveOperationState,
  endStoreOperation,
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
    // 只写安装结果字段，不写 error：安装已经成功，用安装失败的错误态会误导重装；
    // 队列连续提交时若已有前一项的授权失败提示，则合并保留而不是覆盖。
    const previous = get().installReviewGrantFailure;
    const merged = previous ? `${previous}; ${failures.join("; ")}` : failures.join("; ");
    set({ installReviewGrantFailure: merged });
  }
  return true;
}

function isSourceAlreadyPending(state: PluginManagementState, operationId: string): boolean {
  if (state.activeOperationIds.includes(operationId)) return true;
  if (state.installReview && operationIdFor(state.installReview.source) === operationId) return true;
  return state.installReviewQueue.some(
    (entry) => operationIdFor(entry.review.source) === operationId,
  );
}

function settleCurrentReviewAndAdvance(
  set: SetState,
  get: GetState,
  expectedContextGeneration: number,
  settledToken: number | null,
): void {
  const latest = get();
  if (latest.contextGeneration !== expectedContextGeneration) return;
  const nextOperations =
    settledToken !== null
      ? latest.activeOperations.filter((entry) => entry.token !== settledToken)
      : latest.activeOperations;
  const [next, ...rest] = latest.installReviewQueue;
  // 原子提交：同步释放当前审查项 token 并推进队列，避免两次 set 之间出现短暂状态不一致。
  set({
    ...deriveOperationState(nextOperations),
    installReview: next ? next.review : null,
    installReviewToken: next ? next.token : null,
    installReviewQueue: rest,
    installReviewCommitting: false,
  });
}

/**
 * 预览候选包的宿主权限。没有权限声明时直接继续安装；
 * 有权限时登记待确认状态（已有确认框展示或提交中时进入 FIFO 队列排队），绝不在这里写入安装记录。
 * 多个不同插件可并发预览，各自通过独立 operation token 在卡片上同时展示「安装中」。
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
  const operationId = operationIdFor(source);
  // 同一个插件已在安装／预览／等待确认队列中时拒绝重复发起，不同插件允许并发预览。
  if (isSourceAlreadyPending(current, operationId)) return false;
  const isFreshRound =
    current.activeOperations.length === 0 &&
    !current.installReview &&
    current.installReviewQueue.length === 0;
  const operationToken = beginStoreOperation(
    set,
    get,
    operationId,
    isFreshRound ? { installReviewGrantFailure: null } : undefined,
  );
  let handoffToReview = false;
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
    // 移交活跃操作 token 给权限确认框／排队项：卡片在等待用户确认和提交期间持续保持「安装中」，
    // 避免弹窗或排队期间按钮闪回可点击态。
    handoffToReview = true;
    const latest = get();
    const pending = { reviewed, source };
    if (!latest.installReview && !latest.installReviewCommitting) {
      set({ installReview: pending, installReviewToken: operationToken });
    } else {
      set({
        installReviewQueue: [...latest.installReviewQueue, { review: pending, token: operationToken }],
      });
    }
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
    if (!handoffToReview) {
      endStoreOperation(set, get, operationToken);
    }
  }
}

/**
 * 用户选择「仅安装」或「安装并授权」。提交期间确认框既不关闭也不接受第二次点击；
 * 提交结束后无论成败都释放当前项并自动弹出队列中的下一个待确认插件。
 */
export async function commitInstallReview(
  set: SetState,
  get: GetState,
  pluginService: IPluginManagementService,
  choice: "install" | "install-and-grant",
): Promise<boolean> {
  const current = get();
  if (current.pluginService && current.pluginService !== pluginService) {
    logger.warn("[plugins] reject install review commit from stale service binding");
    return false;
  }
  const pending = current.installReview;
  const settledToken = current.installReviewToken;
  if (!pending || current.installReviewCommitting) return false;
  // 目标在确认时取快照：授权必须落到用户审阅时选中的那个 Host，不跟随后续切换。
  const workspace = toWorkspaceTarget({
    remoteSessionId: current.remoteSessionId,
    workspaceIdentity: current.workspaceIdentity,
    workspacePath: current.workspacePath ?? "",
  });
  // 队列中连续审阅或存在其他并发操作时，不抹除前一项尚未向用户呈现的错误／部分授权失败提示。
  const hasOtherActiveWork =
    current.installReviewQueue.length > 0 ||
    current.activeOperations.some((entry) => entry.token !== settledToken);
  set({
    installReviewCommitting: true,
    ...(!hasOtherActiveWork ? { error: null } : {}),
  });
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
    settleCurrentReviewAndAdvance(set, get, current.contextGeneration, settledToken);
  }
}

/** 取消／关闭确认框：丢弃尚未提交的当前项、释放对应卡片忙碌态，并弹出下一项排队预览；提交进行中不允许关闭。 */
export function discardInstallReview(
  set: SetState,
  get: GetState,
  expectedReview?: PendingPluginInstallReview,
): void {
  const current = get();
  if (!current.installReview || current.installReviewCommitting) return;
  // 绑定当前弹窗渲染的 review 引用，避免双击取消或点击+Esc 连消紧接着出队的下一项。
  if (expectedReview && current.installReview !== expectedReview) return;
  settleCurrentReviewAndAdvance(set, get, current.contextGeneration, current.installReviewToken);
}
