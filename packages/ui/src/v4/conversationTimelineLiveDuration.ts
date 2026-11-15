import type { ConversationTurnRenderUnit } from "@/v4/conversationTurnRenderUnits.js";
import { resolveConversationTurnWorkDurationMs } from "@/v4/conversationTurnWorkSegments.js";

function hasLiveRowStepDuration(unit: ConversationTurnRenderUnit): boolean {
  return unit.assistantWorkRows.some((row) => {
    if (row.kind === "assistantText" || row.kind === "reasoning") {
      return row.state === "streaming" && row.assistantResponseStartedAt !== undefined;
    }
    if (row.kind === "toolCall") {
      return (
        row.assistantResponseStartedAt !== undefined ||
        (row.status === "running" && row.executionStartedAt !== undefined)
      );
    }
    return false;
  });
}

/** 只让 live tail 的总工时和确有起点的行计时随时钟变化；历史 unit 保持引用稳定。 */
export function applyLiveWorkDuration(
  unit: ConversationTurnRenderUnit,
  nowMs: number,
): ConversationTurnRenderUnit {
  if (!unit.isRunning) return unit;

  const durationMs = resolveConversationTurnWorkDurationMs(unit.header, { nowMs }, true);
  const durationChanged =
    durationMs !== undefined &&
    unit.workStatus !== undefined &&
    durationMs !== unit.workStatus.durationMs;
  const stepDurationNowMs = hasLiveRowStepDuration(unit)
    ? Math.floor(nowMs / 1_000) * 1_000
    : undefined;
  const stepClockChanged = stepDurationNowMs !== unit.stepDurationNowMs;

  if (!durationChanged && !stepClockChanged) return unit;
  return {
    ...unit,
    ...(durationChanged && durationMs !== undefined && unit.workStatus
      ? { workStatus: { ...unit.workStatus, durationMs } }
      : {}),
    ...(stepDurationNowMs !== undefined ? { stepDurationNowMs } : { stepDurationNowMs: undefined }),
  };
}
