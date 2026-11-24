import type { ZCodeNativePluginPageControlResult } from "@picode/shared";

/** 区块动作结算里那一条有界回执（`sectionAction.receipt`）。 */
export type SectionActionReceipt = Extract<
  ZCodeNativePluginPageControlResult,
  { status: "sectionAction" }
>["receipt"];

/** 提示文案只按回执状态选固定键，不复述领域文案，也不带会话数据。 */
export type SectionActionReceiptMessageId =
  | "nativePluginSection.receipt.stale"
  | "nativePluginSection.receipt.unknown";

export interface SectionActionReceiptFeedback {
  /** `null` 表示这一次不需要提示（`ok` 由领域事件收敛）。 */
  messageId: SectionActionReceiptMessageId | null;
  /** 领域状态未确认：按既有列表所有者路径重读一次，不重试动作、不轮询。 */
  refresh: boolean;
}

/**
 * 有界回执 → 渲染器反馈。
 *
 * 回执只在领域确实派发过一次写时出现（见 `nativePlugin/writeSessionMetadata`）：`ok` 已经由领域的
 * 标题/未读事件收敛，渲染器既不提示也不刷新；`stale`（已读 CAS 未命中，或删除已归档的目标已退出
 * 归档）与 `unknown`（已派发、终态不明）都不能当成功，也不能当没跑，因此只给一条固定文案，并请
 * 列表所有者重读一次本工作区。两者都不重试动作：`unknown` 不自动重发。
 */
export function sectionActionReceiptFeedback(
  receipt: SectionActionReceipt,
): SectionActionReceiptFeedback | null {
  if (!receipt) return null;
  if (receipt.status === "ok") return { messageId: null, refresh: false };
  return {
    messageId:
      receipt.status === "stale"
        ? "nativePluginSection.receipt.stale"
        : "nativePluginSection.receipt.unknown",
    refresh: true,
  };
}
