import type {
  ZCodeNativePluginPanelOperation,
  ZCodeNativePluginPanelResult,
  ZCodeNativePluginPanelTarget,
} from "@picode/shared";
import type {
  NativePluginUiFormValues,
  NativePluginUiInvokeResult,
} from "@/native-plugin-ui/index.js";
import type { NativePluginPanelSnapshot } from "../contract.js";

/**
 * 按需 runner 面板的一次调用。
 *
 * 这里只做纯决策：哪些动作可以交给渲染器、一次手势对应哪个命令、回执怎么归成稳定状态。
 * 身份（附件、安装副本、owner 租约）由 Host 在打开时签发，客户端只持有 `instanceId`，
 * 不补齐也不覆盖任何身份字段；写动作没有自动重放，句柄失效就按稳定错误码结束。
 */

/** 端口上唯一需要的入口：句柄失效后端口本身可能已换代。 */
export interface NativePluginPanelRunnerPort {
  zcodeAgentService: {
    requestNativePluginSessionPanel(
      target: ZCodeNativePluginPanelTarget,
    ): Promise<ZCodeNativePluginPanelResult>;
  };
}

/** 有效句柄连同打开它的端口和固定目标：调用与关闭都不重算作用域。 */
export interface NativePluginPanelRunnerInstance {
  instanceId: string;
  /** 打开该实例时的目标（工作区 + 会话）；续帧只替换 operation。 */
  target: ZCodeNativePluginPanelTarget;
  port: NativePluginPanelRunnerPort;
}

/** 句柄已失效（卸载、换代、换会话）或回执对不上本次命令：不重放。 */
export const NATIVE_PLUGIN_PANEL_STALE_INVOKE: NativePluginUiInvokeResult = Object.freeze({
  code: "native_panel_invoke_stale",
  retryable: false,
  status: "error",
});

/** 端口没有交付回执（附件断开、换代或宿主拒绝）：同样不重放。 */
export const NATIVE_PLUGIN_PANEL_FAILED_INVOKE: NativePluginUiInvokeResult = Object.freeze({
  code: "native_panel_invoke_failed",
  retryable: false,
  status: "error",
});

let commandSequence = 0;

/**
 * 每次手势一个命令 ID：同一 `commandId` 在 Host 侧永不重跑，
 * 因此既不能跨手势复用，也不能在失败后拿来重试。
 */
export function createNativePluginPanelCommandId(): string {
  commandSequence += 1;
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid
    ? `panel-invoke-${uuid}`
    : `panel-invoke-${Date.now().toString(36)}-${commandSequence.toString(36)}`;
}

/** 渲染器只拿到「声明过且本次授权」的动作子集；空句柄等于零授权。 */
export function selectNativePluginPanelAllowedActions(
  snapshot: Pick<NativePluginPanelSnapshot, "actionIds" | "runner">,
): readonly string[] {
  const runner = snapshot.runner;
  if (!runner) return [];
  const declared = new Set(snapshot.actionIds);
  return runner.enabledActionIds.filter((actionId) => declared.has(actionId));
}

export function withNativePluginPanelOperation(
  instance: NativePluginPanelRunnerInstance,
  operation: ZCodeNativePluginPanelOperation,
): ZCodeNativePluginPanelTarget {
  return { ...instance.target, operation };
}

/** 关闭是尽力而为：句柄所属端口已换代或断开时忽略失败，不重试、不重建实例。 */
export function closeNativePluginPanelRunner(instance: NativePluginPanelRunnerInstance): void {
  void instance.port.zcodeAgentService
    .requestNativePluginSessionPanel(
      withNativePluginPanelOperation(instance, {
        instanceId: instance.instanceId,
        kind: "close",
      }),
    )
    .catch(() => undefined);
}

export interface NativePluginPanelInvokeRequest {
  instance: NativePluginPanelRunnerInstance;
  actionId: string;
  input?: NativePluginUiFormValues;
  /** 句柄是否仍是当前视图的实例；不成立就不交付回执。 */
  isCurrent(instanceId: string): boolean;
}

/**
 * 一次显式调用：命令 ID 本次生成，传输失败与句柄失效都收敛成稳定错误码。
 * 不排队、不重试，也绝不把同一 `commandId` 再发一次。
 */
export async function invokeNativePluginPanelRunner(
  input: NativePluginPanelInvokeRequest,
): Promise<NativePluginUiInvokeResult> {
  const commandId = createNativePluginPanelCommandId();
  const target = withNativePluginPanelOperation(input.instance, {
    actionId: input.actionId,
    commandId,
    instanceId: input.instance.instanceId,
    ...(input.input === undefined ? {} : { input: input.input }),
    kind: "invoke",
  });
  let result: ZCodeNativePluginPanelResult;
  try {
    result = await input.instance.port.zcodeAgentService.requestNativePluginSessionPanel(target);
  } catch {
    return NATIVE_PLUGIN_PANEL_FAILED_INVOKE;
  }
  // 回执到达前句柄已被替换：这次调用的结果对当前视图不再有意义。
  if (!input.isCurrent(input.instance.instanceId)) return NATIVE_PLUGIN_PANEL_STALE_INVOKE;
  if (result.status !== "invoked" || result.commandId !== commandId) {
    return NATIVE_PLUGIN_PANEL_STALE_INVOKE;
  }
  return {
    ...(result.code === undefined ? {} : { code: result.code }),
    // 写动作在目录中标为不可重试。
    retryable: false,
    status: result.outcome,
  };
}
