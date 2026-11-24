import type { NativePluginUiInvokeResult } from "../contract.js";

/**
 * 视图级交互状态：只有一个在途调用（单飞），失败回执保留稳定错误码。
 * 这里是渲染器唯一的可变状态，不承载任何领域数据。
 */
export type NativePluginUiInteraction =
  | { phase: "idle" }
  | { phase: "pending"; actionId: string }
  | {
      phase: "failed";
      actionId: string;
      status: "error" | "rejected";
      code?: string;
      retryable: boolean;
    };

export const INITIAL_INTERACTION: NativePluginUiInteraction = { phase: "idle" };

export type NativePluginUiInteractionEvent =
  | { type: "begin"; actionId: string }
  | { type: "settle"; actionId: string; result: NativePluginUiInvokeResult };

export function reduceInteraction(
  state: NativePluginUiInteraction,
  event: NativePluginUiInteractionEvent,
): NativePluginUiInteraction {
  if (event.type === "begin") {
    // 已有在途调用时不接受第二次触发：重复提交不能变成两次写入。
    if (state.phase === "pending") return state;
    return { actionId: event.actionId, phase: "pending" };
  }
  // 迟到或错配的回执不能覆盖当前交互，只接受与在途动作一致的结算。
  if (state.phase !== "pending" || state.actionId !== event.actionId) return state;
  if (event.result.status === "ok") return INITIAL_INTERACTION;
  return {
    actionId: event.actionId,
    code: event.result.code,
    phase: "failed",
    retryable: event.result.retryable === true,
    status: event.result.status,
  };
}
