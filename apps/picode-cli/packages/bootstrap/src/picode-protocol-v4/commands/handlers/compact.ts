import {
  sessionModel,
  sessionThought,
  sessionThoughtLevels,
  setSessionAutoDrain,
  setSessionModel,
  setSessionThought,
} from "../../../picode-protocol/session-config.js";
import { legacyApp, sessionIdOf } from "../../../picode-protocol/session-owner.js";
import { runWithSessionResidencyFinalization } from "../../../picode-protocol/session-residency.js";
import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@picode/shared/picode-protocol-v4";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "../types.js";

/** compact 组的裁决拒绝（gateway 捕获后进 ACK failed，message 透传给客户端）。 */
export class V4CompactRejectedError extends Error {
  constructor(
    readonly reasonCode:
      | "activeTurn"
      | "compactOperationLock"
      | "restoreWarning"
      | "modelUnavailable",
    message: string,
  ) {
    super(message);
    this.name = "V4CompactRejectedError";
  }
}

// 手动 compact 在后台 turn 真正登记前，下一条 command 已可能完成 admission。
// 仅看 runtime activeTurn 会留下一个极短的重复 compact 窗口；controller WeakSet 只补齐
// operation lock 的同步边界，不复制 queue 或 lifecycle 业务状态。
const manualCompactControllers = new WeakSet<AbortController>();

/**
 * compact：手动上下文压缩。跟 Pi 一样立刻执行，不进输入队列。
 * Pi `session.compact()` 会先中断当前操作。已有一次压缩在跑时拒绝重复启动。
 */
export async function compact(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const record = requireRecord(host, envelope.sessionId);
  const activeTurn = record.app?.runtime.getActiveTurnInfo();
  const activeController = record.activeAbortController;
  if (
    activeTurn?.kind === "compact" ||
    (activeController ? manualCompactControllers.has(activeController) : false) ||
    host.hasQueueItemKind?.(sessionIdOf(record), "compact")
  ) {
    host.logger?.info?.("v4 compact already running, rejected", {
      commandId: envelope.commandId,
      sessionId: sessionIdOf(record),
      workspacePath: record.workspace.workspacePath,
    });
    throw new V4CompactRejectedError("compactOperationLock", "Compact is already running");
  }
  if (record.restoreWarning) {
    // 与 prompt-turn 相同的闸门：恢复失败的会话不能静默续写（含 compact turn）。
    throw new V4CompactRejectedError("restoreWarning", record.restoreWarning.message);
  }

  const payload = envelope.payload as CommandPayloadMap["compact"];
  await startManualCompact(host, record, envelope.commandId, undefined, payload.modelSelection);
  return undefined;
}

/** queue promotion 与直接命令共用唯一手动 compact 启动路径。 */
export async function startManualCompact(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  inputId: string,
  foregroundPromotionLeaseId?: string,
  modelSelection?: CommandPayloadMap["compact"]["modelSelection"],
): Promise<void> {
  if (record.restoreWarning) {
    throw new V4CompactRejectedError("restoreWarning", record.restoreWarning.message);
  }
  await useCompactModel(record, modelSelection);
  // 冷恢复后用户可能直接触发 /compact（不先经 sendText），compact 的后台模型请求
  // 同样需要模型就绪检查——钩子（见 types.ts）。
  await host.ensureModelReady?.(record);
  const abortController = new AbortController();
  // compact 的真实模型请求在后台执行，但 Stop 仍通过
  // record.activeAbortController 中断。不登记 controller，压缩中的请求会跑到自然结束。
  record.activeAbortController = abortController;
  manualCompactControllers.add(abortController);
  void runWithSessionResidencyFinalization(record, () =>
    runCompactTurnInBackground(host, record, {
      abortController,
      foregroundPromotionLeaseId,
      inputId,
    }),
  ).catch(() => {
    // 后台 compact 的错误经事件流（CompactStarted/终态 marker）降级上报；兜底防 unhandled rejection。
  });
}

async function useCompactModel(
  record: V4SessionRecordView,
  selection: CommandPayloadMap["compact"]["modelSelection"],
): Promise<void> {
  const provider = selection?.providerId?.trim();
  const model = selection?.modelId?.trim();
  if (!provider || !model) return;
  const wanted = `${provider}/${model}`;
  if (sessionModel(record) !== wanted) {
    await setSessionModel(record, wanted);
  }
  if (sessionModel(record) !== wanted) {
    throw new V4CompactRejectedError("modelUnavailable", `Model not available: ${wanted}`);
  }
  const thought = selection?.options?.reasoningLevel?.trim();
  if (
    thought &&
    sessionThoughtLevels(record).includes(thought) &&
    sessionThought(record) !== thought
  ) {
    await setSessionThought(record, thought);
  }
}

async function runCompactTurnInBackground(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: {
    abortController: AbortController;
    foregroundPromotionLeaseId?: string;
    inputId: string;
  },
): Promise<void> {
  const startedAt = Date.now();
  let mutationReason = "session_compacted";
  let lifecycleStatus: "success" | "failed" | "cancelled" = "success";
  host.logger?.info?.("v4 background compact started", {
    inputId: params.inputId,
    sessionId: sessionIdOf(record),
    workspacePath: record.workspace.workspacePath,
  });
  try {
    if (record.hosted) {
      const hosted = record.hosted;
      const abort = () => {
        void hosted.abort();
      };
      params.abortController.signal.addEventListener("abort", abort, { once: true });
      try {
        if (params.abortController.signal.aborted) throw new Error("Compaction cancelled");
        await hosted.compact();
      } finally {
        params.abortController.signal.removeEventListener("abort", abort);
      }
    } else
      await legacyApp(record).submitPrompt("/compact", {
        abortSignal: params.abortController.signal,
        inputId: params.inputId,
      });
  } catch (error) {
    lifecycleStatus = params.abortController.signal.aborted ? "cancelled" : "failed";
    mutationReason =
      lifecycleStatus === "cancelled" ? "session_compact_cancelled" : "session_compact_failed";
    if ((host.getQueueLength?.(sessionIdOf(record)) ?? 0) > 0) {
      try {
        // queued compact 是 FIFO barrier；失败/Stop 后若继续 auto-drain，
        // 后续文本会越过用户显式维护意图。与普通 Stop 一致切为 held。
        await setSessionAutoDrain(record, false);
      } catch (holdError) {
        host.logger?.warn?.("v4 compact failed to hold following queue", {
          error: holdError instanceof Error ? holdError.message : String(holdError),
          inputId: params.inputId,
          sessionId: sessionIdOf(record),
        });
      }
    }
    host.logger?.warn?.("v4 background compact failed", {
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
      inputId: params.inputId,
      sessionId: sessionIdOf(record),
      workspacePath: record.workspace.workspacePath,
    });
  } finally {
    if (params.foregroundPromotionLeaseId && !record.hosted) {
      legacyApp(record).runtime.releaseForegroundPromotionLease(params.foregroundPromotionLeaseId);
    }
    manualCompactControllers.delete(params.abortController);
    if (record.activeAbortController === params.abortController) {
      // ready 边界（关键约束）：compact 结束后必须先释放 active lock 再广播；
      // 否则 queued prompt 或后续 /compact 会在 ready 边界短暂撞上旧 controller。
      record.activeAbortController = undefined;
    }
  }
  try {
    // compact 没有 user message，不能依赖 SessionInputPromoted 解 pin；无论 lifecycle
    // 成功/失败/取消，都用 timeline command fact 阻止重启后把已执行命令再次提示重放。
    await host.recordPersistentCommandFact?.(
      sessionIdOf(record),
      "timeline",
      {
        commandId: params.inputId,
        status: "accepted",
        revisionAtDecision: 0,
      },
      { lifecycleStatus },
    );
  } catch (error) {
    // compact 已执行，不能因查重旁路写失败伪装为模型执行失败。
    host.logger?.warn?.("v4 compact persistent command fact failed", {
      commandId: params.inputId,
      error: error instanceof Error ? error.message : String(error),
      sessionId: sessionIdOf(record),
    });
  }
  // 旧协议路径在此调 afterStateMutation → 用钩子等价替代（随旧广播删除）。
  await host.afterLegacyStateMutation?.(record, mutationReason);
}

export const compactHandlers = { compact };
