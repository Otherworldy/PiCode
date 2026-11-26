import type {
  CommandAck,
  CommandPayloadMap,
  ConversationSnapshot,
} from "@picode/shared/picode-protocol-v4";
import { decodePluginModeSwitch } from "./pluginSessionMode.js";

export function hasUnfinishedGoalMode(
  snapshot: Pick<ConversationSnapshot, "goal" | "queue"> | null | undefined,
): boolean {
  return (
    Boolean(snapshot?.goal && snapshot.goal.status !== "verified") ||
    Boolean(snapshot?.queue.items.some((item) => item.kind === "sendGoalCommand"))
  );
}

export function goalModeSelected(
  snapshot: Pick<ConversationSnapshot, "goal" | "queue"> | null | undefined,
  draftSelected: boolean,
): boolean {
  return hasUnfinishedGoalMode(snapshot) || draftSelected;
}

/** 只派发一次；结果未知交给原 command 的 pending replay 对账，不创建替代命令。 */
export async function dispatchGoalSubmission(
  dispatch: (
    type: "sendGoalCommand",
    payload: CommandPayloadMap["sendGoalCommand"],
    sessionId: string,
  ) => Promise<CommandAck>,
  sessionId: string,
  objective: string,
  initialInputText: string,
  input: Omit<CommandPayloadMap["sendGoalCommand"], "text" | "initialInputText">,
): Promise<void> {
  const text = objective.trim();
  if (!text) throw new Error("Goal objective is required");
  const ack = await dispatch("sendGoalCommand", { ...input, text, initialInputText }, sessionId);
  if (ack.status !== "accepted") throw new Error(ack.reasonCode ?? "sendGoalCommand 被拒绝");
}

/** Host 退出确认前只保留本地意图；迟到 ACK 不能写入另一个 Composer scope。 */
export async function exitGoalMode(options: {
  snapshot: Pick<ConversationSnapshot, "goal" | "queue" | "revision"> | null | undefined;
  clearHostGoal: (
    payload: CommandPayloadMap["clearGoal"],
    baseRevision: number,
  ) => Promise<CommandAck | null>;
  isCurrentScope: () => boolean;
  clearDraftSelection: () => void;
}): Promise<void> {
  const { snapshot } = options;
  if (snapshot && hasUnfinishedGoalMode(snapshot)) {
    const ack = await options.clearHostGoal(
      {
        expectedTargetId: snapshot.goal?.targetId ?? null,
        expectedQueuedGoalItemIds: snapshot.queue.items
          .filter((item) => item.kind === "sendGoalCommand")
          .map((item) => item.queueItemId),
      },
      snapshot.revision,
    );
    // 重放 noop/rejected 也可能得到 duplicate，但原因码仍在；不能当作退出成功清草稿。
    if (
      !ack ||
      (ack.status !== "accepted" && ack.status !== "duplicate") ||
      ack.reasonCode !== undefined
    ) {
      throw new Error(ack?.reasonCode ?? `clearGoal ${ack?.status ?? "missing-ack"}`);
    }
  }
  if (!options.isCurrentScope()) throw new Error("Goal exit scope changed");
  options.clearDraftSelection();
}

/** 退出失败时保留原选择；只有所有退出命令确认成功才允许选中 Goal。 */
export async function selectGoalAfterModeExit(options: {
  exitUiDesign?: () => Promise<void>;
  exitPlan?: () => Promise<void>;
  selectGoal: () => void;
}): Promise<void> {
  await options.exitUiDesign?.();
  await options.exitPlan?.();
  options.selectGoal();
}

export function goalModeSwitchBlocked(
  snapshot: Pick<ConversationSnapshot, "goal" | "queue"> | null | undefined,
  mode: string,
): boolean {
  return (
    hasUnfinishedGoalMode(snapshot) &&
    (mode === "plan" || mode === "ui-design" || decodePluginModeSwitch(mode)?.kind === "set")
  );
}
