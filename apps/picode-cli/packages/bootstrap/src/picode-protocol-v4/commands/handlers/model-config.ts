import {
  emitSessionModelSelected,
  sessionConfigOwner,
  sessionMode,
  sessionPlanEnabled,
  sessionSelection,
  sessionThought,
  sessionThoughtLevels,
  setSessionFollowupMode,
  setSessionMode,
  setSessionModel,
  setSessionThought,
} from "../../../picode-protocol/session-config.js";
import { legacyApp, sessionIdOf } from "../../../picode-protocol/session-owner.js";
import { hasUnfinishedOrQueuedGoal } from "../../../picode-protocol/session-goal.js";
// 模型配置命令组：switchModelConfig（自旧 server-operations.switchModelConfig 语义搬运）
// + switchCollaborationMode（additive，UI 模式选择器）
// + applyRequestedSessionConfig（createSession.config 消费共用件）。
// 每个命令组一个文件：handler 纯函数 (host, envelope) → CommandResult|undefined，
// 决策逻辑直驱 core（app.setModel / app.setMode / runtime.emit*），不经旧协议 op。
import type { CollaborationMode, ModelSelection } from "@picode/contracts";
import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@picode/shared/picode-protocol-v4";
import { V4CommandNoopError } from "../../v4-gateway.js";
import { runSessionModelConfigMutation } from "../../model-config-mutation.js";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "../types.js";

const CONFIG_UNCHANGED = "config.unchanged";
const GOAL_MODE_GUARD = "guard.goalModeActive";

class V4GoalModeGuardError extends Error {
  readonly reasonCode = GOAL_MODE_GUARD;
  constructor() {
    super("Goal mode is active or queued");
    this.name = "V4GoalModeGuardError";
  }
}

/**
 * 目标 Provider 不在当前 Environment Registry。Gateway 将其映射为 failed ACK；
 * 调用方需要刷新当前 Environment 的 Provider Config，而不是向 Worker 重推 Host Snapshot。
 */
class V4ProviderNotInRegistryError extends Error {
  readonly reasonCode = "provider.notInRegistry";
  constructor(providerId: string) {
    super(`provider "${providerId}" is not in the workspace model registry`);
  }
}

/**
 * setModel 结束了但 runtime 仍是旧模型（目标模型不在 ModelRuntime / 开关被静默吞掉）。
 * 必须以 failed ACK 上行：否则 UI 停在“已切换”，用户看到的却是旧模型在答题。
 */
class V4ModelNotAppliedError extends Error {
  readonly reasonCode = "model.notApplied";
  constructor(providerId: string, modelId: string) {
    super(`model switch not applied: ${providerId}/${modelId}`);
  }
}

/**
 * 切模型前确认目标 Provider 已存在于当前 Environment Registry。`applied:false` 转换为
 * 结构化领域错误（gateway → failed ACK）。Host 未注入能力时保持旧 Entry 行为。
 */
async function ensureProviderClientReady(
  host: V4CommandCoreHost,
  sessionId: string,
  providerId: string,
): Promise<void> {
  if (!host.ensureProviderAvailable) return;
  const outcome = await host.ensureProviderAvailable(sessionId, providerId);
  if (!outcome.available && outcome.reason === "provider_not_in_registry") {
    throw new V4ProviderNotInRegistryError(providerId);
  }
  // session_not_found 等其余原因：requireRecord 已在 handler 侧先行校验，理论不达；
  // 兜底不抛（让后续 setModel 走既有路径/报错），避免吞掉真实定位。
}

function createModelSelection(provider: string, model: string, thought: string | undefined) {
  return {
    providerId: provider,
    modelId: model,
    ...(thought ? { options: { reasoningLevel: thought } } : {}),
  };
}

function readActualThought(
  record: V4SessionRecordView,
  fallbackSelection?: ModelSelection,
): string {
  const thought = sessionThought(record);
  if (thought !== undefined) return thought;
  return fallbackSelection?.options?.reasoningLevel ?? "";
}

/** switchCollaborationMode 命令值域（command.ts z.enum 同源；auto 非用户可切不在内）。 */
const SWITCHABLE_MODES: ReadonlySet<string> = new Set(["build", "edit", "plan", "yolo"]);

/**
 * switchModelConfig：切换会话模型选型。跨模型时 app.setModel 换 provider client + 模型，
 * 同模型时 thought 才是显式思考深度切换，随后补发 ModelSelected——v4 投影的 config 区
 * 更新与中途切换的 modelChange marker 都靠这条事件（reducer onModelSelected）。
 *
 * 行为等价说明：旧协议路径无 active turn guard（运行中也允许切换），这里保持一致不加。
 */
async function switchModelConfig(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["switchModelConfig"];
  const record = requireRecord(host, envelope.sessionId);
  return runSessionModelConfigMutation(sessionConfigOwner(record), async () => {
    // previous 必须在串行化临界区内、setModel 之前快照。registry fallback 可能排在本命令
    // 前面，若在排队前读取会拿到过期 previous，并让 noop/事件顺序与 runtime 真值分裂。
    const previousSelection = sessionSelection(record);
    const previousModelSelection =
      previousSelection &&
      createModelSelection(
        previousSelection.providerId,
        previousSelection.modelId,
        previousSelection.options?.reasoningLevel,
      );
    const previousThought = readActualThought(record, previousSelection);
    const modelIdentityChanged =
      previousSelection?.providerId !== payload.provider ||
      previousSelection?.modelId !== payload.model;
    const requestedThought = payload.thought.trim();
    const thoughtChanged =
      Boolean(requestedThought) && requestedThought !== previousSelection?.options?.reasoningLevel;
    // 同值切换收口：命中 runtime 当前值 → noop ACK（config.unchanged），
    // 不得以 accepted 静默吞掉——种子对齐后「UI 显示值 = runtime 真值」成立，
    // 客户端据此区分「已生效」与「本来就是这个值」。
    if (!modelIdentityChanged && !thoughtChanged) {
      throw new V4CommandNoopError(CONFIG_UNCHANGED);
    }
    // setModel 前由当前 Environment Registry 确认目标 Provider 可用。
    await ensureProviderClientReady(host, sessionIdOf(record), payload.provider);
    let actualThought = previousThought;
    let nextModelSelection: ModelSelection;
    if (modelIdentityChanged) {
      const result = await setSessionModel(record, `${payload.provider}/${payload.model}`);
      actualThought = result.thoughtLevel ?? readActualThought(record);
      // 以结果为准：runtime 未真正切到目标时不得以 accepted 结束（见
      // docs/specs/model-switch-runtime-ownership.md）。noop/投影闩锁都在这一层暴露。
      const appliedSelection = sessionSelection(record);
      if (
        appliedSelection?.providerId !== payload.provider ||
        appliedSelection.modelId !== payload.model
      ) {
        throw new V4ModelNotAppliedError(payload.provider, payload.model);
      }
      if (requestedThought && sessionThoughtLevels(record).includes(requestedThought)) {
        // 用户即使显式选择了与默认值相同的档位，也是一项 pin。必须调用 setter 让
        // Session Selection 保存这个显式叶子，不能因为 effective 值相同而吞掉意图。
        const thoughtResult = await setSessionThought(record, requestedThought);
        actualThought = thoughtResult.thoughtLevel;
      }
      nextModelSelection = createModelSelection(
        payload.provider,
        payload.model,
        requestedThought && sessionThoughtLevels(record).includes(requestedThought)
          ? requestedThought
          : undefined,
      );
    } else {
      // provider/model 相同才表示用户显式切 thought；非法值在任何模型变更前失败。
      const result = await setSessionThought(record, requestedThought);
      actualThought = result.thoughtLevel;
      nextModelSelection = createModelSelection(payload.provider, payload.model, actualThought);
    }
    await emitSessionModelSelected(record, {
      modelSelection: nextModelSelection,
      ...(actualThought ? { effectiveReasoningLevel: actualThought } : {}),
      previousModelSelection,
      supportedThoughtLevels: sessionThoughtLevels(record),
      // trace 链路结构透传自 record（会话根 trace），不在命令层另起无关联 traceId。
      traceContext: record.traceContext,
    });
    return undefined;
  });
}

/**
 * switchCollaborationMode：切换 agent 协作模式（plan/build/edit/yolo）。
 * app.setMode 统一更新独立执行状态、持久化并发布 SessionModeChanged，
 * 命令层不再补发第二次事件，
 * v4 投影 reducer onSessionModeChanged 据此更新 config.mode。
 * 同值切换 → noop ACK：静默 return undefined 会被当 accepted，若投影种子缺失
 * 会叠加成「点完全访问没反应」的用户可见问题——CLI 认为已是 yolo
 * 提前返回，投影却还停在种子 build，且客户端无从判别。因此必须显式 ACK。
 */
async function switchCollaborationMode(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["switchCollaborationMode"];
  const record = requireRecord(host, envelope.sessionId);
  const mode = payload.mode as CollaborationMode;
  if (mode === "plan" && (await hasUnfinishedOrQueuedGoal(host, record))) {
    throw new V4GoalModeGuardError();
  }
  const previousMode = sessionMode(record);
  if (previousMode === mode && !sessionPlanEnabled(record)) {
    throw new V4CommandNoopError(CONFIG_UNCHANGED);
  }
  await setSessionMode(record, mode);
  return undefined;
}

/** 勾选只翻宿主里的 UI 设计模式，不开新回合。 */
async function setUiDesignMode(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["setUiDesignMode"];
  const record = requireRecord(host, envelope.sessionId);
  const hosted = record.hosted;
  if (!hosted?.setUiDesignMode) {
    throw new Error("UI design mode is unavailable");
  }
  if (payload.enabled && (await hasUnfinishedOrQueuedGoal(host, record))) {
    throw new V4GoalModeGuardError();
  }
  if ((hosted.isUiDesignMode?.() ?? false) === payload.enabled) {
    throw new V4CommandNoopError(CONFIG_UNCHANGED);
  }
  hosted.setUiDesignMode(payload.enabled);
  return Promise.resolve(undefined);
}

/** 切换通用插件会话模式；宿主单点校验互斥、策略与同包扩展同步，不产生用户消息。 */
async function setPluginSessionMode(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["setPluginSessionMode"];
  const record = requireRecord(host, envelope.sessionId);
  const hosted = record.hosted;
  if (!hosted?.setPluginSessionMode) {
    throw new Error("Plugin session mode is unavailable");
  }
  const current = hosted.getPluginSessionMode?.() ?? null;
  const same =
    current === null && payload.mode === null
      ? true
      : current !== null &&
        payload.mode !== null &&
        current.pluginId === payload.mode.pluginId &&
        current.modeId === payload.mode.modeId;
  if (same) {
    throw new V4CommandNoopError(CONFIG_UNCHANGED);
  }
  // 互斥判定由 hosted.setPluginSessionMode 按模式声明的 exclusive 与 goal.blocksModes 统一裁决，
  // 避免在此把 exclusive: false 的模式误判为与 Goal 冲突。
  await hosted.setPluginSessionMode(payload.mode);
  return undefined;
}

/**
 * createSession.config 消费共用件（「createSession.config 必须被消费」）：
 * 以「请求 config 覆盖 runtime 缺省」归并，只对与 runtime 当前值不同的部分生效，
 * 并补发与 switch 命令同源的事件（ModelSelected / SessionModeChanged）——日志自足，
 * 投影经既有 reducer 收口，不依赖第二条写路径。
 *
 * 为什么走事件而不是直改种子：publisher 在 createSessionRecord 事件接线期间已创建，
 * 种子读的是应用请求 config 之前的 runtime 缺省；事件补发既修正投影，又让
 * 「首发用什么模型」这个事实进日志（冷恢复重放可复原）。首次选型 prev 为空时
 * reducer 不产 modelChange marker（onModelSelected「首次选型不算切换」），无噪音行。
 *
 * 部分失败语义：会话已创建成功，config 应用失败不应连坐 createSession（record 泄漏
 * 换一个 failed ACK 不值当）——调用方捕获后降级为 warn，会话保持 runtime 缺省。
 */
export async function applyRequestedSessionConfig(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  config: NonNullable<CommandPayloadMap["createSession"]["config"]>,
): Promise<void> {
  await runSessionModelConfigMutation(sessionConfigOwner(record), async () => {
    const previousSelection = sessionSelection(record);
    const previousModelSelection =
      previousSelection &&
      createModelSelection(
        previousSelection.providerId,
        previousSelection.modelId,
        previousSelection.options?.reasoningLevel,
      );
    const previousThought = readActualThought(record, previousSelection);
    const requestedSelection = config.modelSelection;
    const targetProvider =
      requestedSelection?.providerId ?? config.provider?.trim() ?? previousSelection?.providerId;
    const targetModel =
      requestedSelection?.modelId ?? config.model?.trim() ?? previousSelection?.modelId;
    const targetThought =
      requestedSelection?.options?.reasoningLevel ?? config.thought?.trim() ?? "";
    const modelIdentityChanged =
      targetProvider !== previousSelection?.providerId ||
      targetModel !== previousSelection?.modelId;
    const thoughtChanged =
      Boolean(targetThought) &&
      targetThought !==
        (requestedSelection ? previousSelection?.options?.reasoningLevel : previousThought);
    if (targetProvider && targetModel && (modelIdentityChanged || thoughtChanged)) {
      // 首发 Provider 不在 Registry 时抛 provider.notInRegistry，createSession 处捕获降级为
      // warn（会话保持 runtime 缺省，不连坐创建），语义与既有 config 应用失败一致。
      await ensureProviderClientReady(host, sessionIdOf(record), targetProvider);
      let actualThought = previousThought;
      if (modelIdentityChanged) {
        const result = await setSessionModel(record, `${targetProvider}/${targetModel}`);
        actualThought = result.thoughtLevel ?? readActualThought(record);
      }
      if (targetThought && sessionThoughtLevels(record).includes(targetThought)) {
        const result = await setSessionThought(record, targetThought);
        actualThought = result.thoughtLevel;
      } else if (requestedSelection?.options?.reasoningLevel) {
        // 正式结构化 Selection 的显式 option 必须 fail-closed；只有旧 flat config
        // 保留“目标不支持则使用默认值”的已发布兼容行为。
        await setSessionThought(record, targetThought);
      }
      if (modelIdentityChanged || actualThought !== previousThought) {
        // 草稿预热 config 可能携带上一模型的 thought。目标模型不支持时保留
        // setModel 已解析出的兼容档位，仍发布目标模型事件，避免创建出 runtime/投影分裂的 session。
        await emitSessionModelSelected(record, {
          modelSelection: createModelSelection(
            targetProvider,
            targetModel,
            targetThought && sessionThoughtLevels(record).includes(targetThought)
              ? targetThought
              : undefined,
          ),
          ...(actualThought ? { effectiveReasoningLevel: actualThought } : {}),
          previousModelSelection,
          supportedThoughtLevels: sessionThoughtLevels(record),
          traceContext: record.traceContext,
        });
      }
    }
  });

  // mode：payload.config.mode 是宽 string（schema default 兼容），值域在此收口。
  const mode = config.mode;
  if ((mode && SWITCHABLE_MODES.has(mode)) || config.planEnabled !== undefined) {
    if (record.hosted) {
      if (config.planEnabled === true)
        throw Object.assign(new Error("Core plan execution is unavailable for Pi sessions"), {
          reasonCode: "fault.command.capabilityUnsupported",
        });
      // 只有 planEnabled 的兼容配置不能把 undefined 当 mode，关闭已有的完全访问。
      if (mode && SWITCHABLE_MODES.has(mode))
        await setSessionMode(record, mode as CollaborationMode);
    } else
      await legacyApp(record).runtime.setExecutionState(
        {
          ...(mode && SWITCHABLE_MODES.has(mode) ? { mode } : {}),
          ...(config.planEnabled !== undefined ? { planEnabled: config.planEnabled } : {}),
        },
        record.traceContext,
      );
  }

  // followupMode：runtime 缺省即 queue（投影初值同），仅非缺省值需要显式写——
  // runtime.setFollowupMode 无同值守卫（无条件追加事件），显式传 "queue" 会产空转 delta。
  if (config.followupMode && config.followupMode !== "queue") {
    await setSessionFollowupMode(record, config.followupMode);
  }
}

/** 独立应用新建会话请求的插件模式（fail-closed，与非关键模型配置解耦，防止被前面异常跳过）。 */
export async function applyRequestedPluginSessionMode(
  record: V4SessionRecordView,
  config: NonNullable<CommandPayloadMap["createSession"]["config"]>,
): Promise<void> {
  if (!config.activePluginMode) return;
  if (!record.hosted?.setPluginSessionMode) {
    throw new Error("Plugin session mode is unavailable");
  }
  await record.hosted.setPluginSessionMode(config.activePluginMode);
}

export const modelConfigHandlers = {
  switchModelConfig,
  switchCollaborationMode,
  setUiDesignMode,
  setPluginSessionMode,
};
