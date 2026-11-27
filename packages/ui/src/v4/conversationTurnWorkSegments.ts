import type {
  AssistantTextRow,
  ConversationRow,
  TurnHeaderRow,
  UserInputRow,
} from "@picode/shared/picode-protocol-v4";
import {
  ENABLE_CUA_TOOL_CALL_GROUPING,
  prepareCuaGroupFlowItems,
} from "@/v4/conversationCuaGroups.js";
import { isPluginUiPinnedToolRow, type PluginUiRowPinResolver } from "@/plugin-ui/index.js";
import { buildConversationFlowItems } from "@/v4/conversationTurnFlowItems.js";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "@/v4/conversationTurnFlowItems.js";
import { isAssistantBodyTextRow } from "@/v4/processEventText.js";

export interface ConversationTurnWorkStatus {
  state: "running" | "completed" | "interrupted";
  durationMs?: number;
}

export interface ConversationTurnWorkSegment {
  key: string;
  triggerRow?: UserInputRow;
  flowItems: ConversationTurnFlowItem[];
  assistantWorkRows: AssistantWorkRow[];
  assistantHistoryRows: AssistantWorkRow[];
  assistantFollowingRows: AssistantWorkRow[];
  assistantHistoryDefaultOpen: boolean;
  workStatus?: ConversationTurnWorkStatus;
}

/** 这一段还在跑时，最后一块正在工作的工具区可以展开。中断、失败、做完都不再展开。 */
export function assistantHistoryDefaultsOpen(input: {
  timelineOnly: boolean;
  running: boolean;
}): boolean {
  return !input.timelineOnly && input.running;
}

export function resolveConversationTurnWorkStatus(
  header: TurnHeaderRow | undefined,
  workRows: readonly AssistantWorkRow[],
  isRunning: boolean,
  durationMs: number | undefined,
  isInterrupted = false,
): ConversationTurnWorkStatus | undefined {
  if (header?.executionKind === "controlOnly") return undefined;
  const hasWork =
    isRunning ||
    workRows.length > 0 ||
    (header?.executionKind === "agent" ? durationMs !== undefined : (durationMs ?? 0) > 0);
  if (!hasWork) return undefined;
  return {
    state: isRunning ? "running" : isInterrupted ? "interrupted" : "completed",
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

export interface WorkChunkStatusFacts {
  /** 这一块就是整轮当前正在工作的块：只有它走运行态文案和会递进的秒数。 */
  running: boolean;
  /** 中断轮的最后一块：显示「已停止」，不再报工时。 */
  interrupted: boolean;
  durationMs?: number;
  toolCount: number;
}

/**
 * 折叠标题的时长口径。
 *
 * 还在工作的那一块标题只报当前动作，工时和次数不渲染；`running` 供调用方切成
 * 动作文案，`durationMs` 仍取整段，方便其他地方复用工时。已经结束的块只报自己的
 * 跨度，否则第一块会顶着整轮累计工时一直走秒，看起来像计时器停不下来。
 */
export function resolveWorkChunkStatusFacts(options: {
  segmentState?: ConversationTurnWorkStatus["state"];
  segmentDurationMs?: number;
  isWorkingChunk: boolean;
  isTailChunk: boolean;
  toolCount: number;
  chunkDurationMs?: number;
  plain?: boolean;
}): WorkChunkStatusFacts {
  const running = options.isWorkingChunk && options.segmentState === "running";
  const interrupted = !running && options.isTailChunk && options.segmentState === "interrupted";
  // 没有可折叠块的状态行只报整轮时长；其余块用自己这一段的跨度。
  const durationMs = running || options.plain ? options.segmentDurationMs : options.chunkDurationMs;
  return {
    running,
    interrupted,
    ...(durationMs === undefined ? {} : { durationMs }),
    toolCount: running || (!interrupted && !options.plain) ? options.toolCount : 0,
  };
}

/**
 * 净工时的等待部分：已结束的 `waitedMs` 加上进行中那段。
 * 客户端不判断谁在等，只按 CLI 下发的事实扣：等待期间秒数不走。
 */
function waitedMsAt(fact: { waitedMs?: number; waitingSince?: number }, nowMs: number): number {
  const running = fact.waitingSince === undefined ? 0 : Math.max(0, nowMs - fact.waitingSince);
  return (fact.waitedMs ?? 0) + running;
}

export function resolveConversationTurnWorkDurationMs(
  header: TurnHeaderRow | undefined,
  options: { nowMs?: number },
  isRunning: boolean,
): number | undefined {
  if (!header) return undefined;
  if (header.activeMs !== undefined) return header.activeMs;
  if (header.endedAt !== undefined) {
    // 缺 activeMs 的旧快照 / 中断轮：这里拿到的 endedAt-startedAt 是墙钟，
    // 同样要扣等待，否则审批中被打断的轮会把盯弹窗的时间报成干活。
    return Math.max(header.endedAt - header.startedAt - (header.waitedMs ?? 0), 0);
  }
  // UI 每秒传入 nowMs 只用于运行中“工作中 N 秒”；完成态缺少
  // activeMs/endedAt 时不能继续吃当前时钟，否则历史“已工作”会随时间增长。
  // 运行中也要扣等待：审批和提问不是干活，秒数不能跟着走。
  if (isRunning && options.nowMs !== undefined) {
    return Math.max(options.nowMs - header.startedAt - waitedMsAt(header, options.nowMs), 0);
  }
  return undefined;
}

interface DraftVisualWorkSegment {
  orderedRows: ConversationRow[];
  triggerRow?: UserInputRow;
}

function isUserInputRow(row: ConversationRow): row is UserInputRow {
  return row.kind === "userInput";
}

function isAssistantWorkRow(row: ConversationRow): row is AssistantWorkRow {
  return row.kind !== "turnHeader" && row.kind !== "userInput";
}

function splitVisualWorkSegments(rows: readonly ConversationRow[]): DraftVisualWorkSegment[] {
  const segments: DraftVisualWorkSegment[] = [];
  let current: DraftVisualWorkSegment = { orderedRows: [] };
  for (const row of rows) {
    if (isUserInputRow(row) && row.guided === true) {
      // 窗口首行就是 guided 输入（前一段已被尾窗截掉）时也必须记 triggerRow：
      // 否则该段会回退到 workSegments[0]，工时和状态全错到第一段。
      if (current.orderedRows.length === 0) {
        current.triggerRow = row;
      } else {
        segments.push(current);
        current = { orderedRows: [], triggerRow: row };
      }
    }
    current.orderedRows.push(row);
  }
  if (current.orderedRows.length > 0) segments.push(current);
  return segments;
}

function resolveSegmentDurationMs(options: {
  header?: TurnHeaderRow;
  segmentIndex: number;
  triggerRow?: UserInputRow;
  nextTriggerRow?: UserInputRow;
  segmentRunning: boolean;
  segmentCount: number;
  nowMs?: number;
}): number | undefined {
  const fact =
    (options.triggerRow?.entityId
      ? options.header?.workSegments?.find(
          (candidate) => candidate.triggerEntityId === options.triggerRow?.entityId,
        )
      : undefined) ?? options.header?.workSegments?.[options.segmentIndex];
  if (fact?.activeMs !== undefined) return fact.activeMs;
  if (fact?.endedAt !== undefined) return Math.max(0, fact.endedAt - fact.startedAt);
  if (fact && options.segmentRunning && options.nowMs !== undefined) {
    return Math.max(0, options.nowMs - fact.startedAt - waitedMsAt(fact, options.nowMs));
  }
  if (options.segmentCount === 1) {
    return resolveConversationTurnWorkDurationMs(
      options.header,
      { nowMs: options.nowMs },
      options.segmentRunning,
    );
  }
  // 兼容旧 guide snapshot：新 CLI 会下发 workSegments；仅旧数据缺事实时才按
  // guided row 的稳定时间边界恢复，避免刷新后又退回整个 turn 的单一工时。
  const startedAt = options.triggerRow?.createdAt ?? options.header?.startedAt;
  const endedAt = options.nextTriggerRow?.createdAt ?? options.header?.endedAt;
  if (startedAt !== undefined && endedAt !== undefined) return Math.max(0, endedAt - startedAt);
  if (startedAt !== undefined && options.segmentRunning && options.nowMs !== undefined) {
    return Math.max(0, options.nowMs - startedAt);
  }
  return undefined;
}

export function buildConversationTurnWorkSegments(options: {
  key: string;
  header?: TurnHeaderRow;
  orderedRows: readonly ConversationRow[];
  assistantTailRows: readonly AssistantWorkRow[];
  latestAssistantTextRow?: AssistantTextRow;
  isRunning: boolean;
  isLastTurn: boolean;
  isInterrupted: boolean;
  timelineOnly: boolean;
  nowMs?: number;
  /** 插件卡片进不进折叠区的裁决；缺省沿用"全部常驻"。 */
  pluginUiPinResolver?: PluginUiRowPinResolver;
}): ConversationTurnWorkSegment[] {
  const visualDrafts = splitVisualWorkSegments(options.orderedRows);
  const tailRowIds = new Set(options.assistantTailRows.map((row) => row.rowId));
  return visualDrafts.map((segment, segmentIndex) => {
    const segmentAssistantRows = segment.orderedRows.filter(isAssistantWorkRow);
    const segmentTailRows = segmentAssistantRows.filter((row) => tailRowIds.has(row.rowId));
    const segmentFlowRows = segmentAssistantRows.filter((row) => !tailRowIds.has(row.rowId));
    const lastSegmentFlowRow = segmentFlowRows.at(-1);
    const segmentCompleted = segmentIndex < visualDrafts.length - 1 || !options.isRunning;
    const productLatestAssistantTextRow = options.latestAssistantTextRow
      ? segmentFlowRows.find((row) => row.rowId === options.latestAssistantTextRow?.rowId)
      : undefined;
    // 能当「这一段的最终正文」提溜出折叠的只能是真正文；process 通知跟在工具后面时
    // 不能把前面的工具块顶出去，否则一轮工作被通知切成好几段。
    const visibleAssistantTextRow =
      productLatestAssistantTextRow && isAssistantBodyTextRow(productLatestAssistantTextRow)
        ? productLatestAssistantTextRow
        : segmentCompleted && lastSegmentFlowRow && isAssistantBodyTextRow(lastSegmentFlowRow)
          ? lastSegmentFlowRow
          : undefined;
    const visibleAssistantIndex = visibleAssistantTextRow
      ? segmentFlowRows.findIndex((row) => row.rowId === visibleAssistantTextRow.rowId)
      : -1;
    // 插件 UI 工具行留在折叠区外（与 assistantText 同级），过程行照常折叠；见 isPluginUiPinnedToolRow。
    const segmentHistoryRows = (
      options.timelineOnly
        ? []
        : visibleAssistantIndex < 0
          ? segmentFlowRows
          : segmentFlowRows.slice(0, visibleAssistantIndex)
    ).filter((row) => !isPluginUiPinnedToolRow(row, options.pluginUiPinResolver));
    const segmentFollowingRows =
      visibleAssistantIndex < 0 ? [] : segmentFlowRows.slice(visibleAssistantIndex + 1);
    const segmentRunning = segmentIndex === visualDrafts.length - 1 && options.isRunning;
    const segmentDurationMs = resolveSegmentDurationMs({
      header: options.header,
      segmentIndex,
      triggerRow: segment.triggerRow,
      nextTriggerRow: visualDrafts[segmentIndex + 1]?.triggerRow,
      segmentRunning,
      segmentCount: visualDrafts.length,
      nowMs: options.nowMs,
    });
    const segmentWorkStatus = resolveConversationTurnWorkStatus(
      options.header,
      segmentFlowRows,
      segmentRunning,
      segmentDurationMs,
      options.isInterrupted && segmentIndex === visualDrafts.length - 1,
    );
    const segmentKey =
      segmentIndex === 0
        ? options.key
        : `${options.key}:guide:${segment.triggerRow?.entityId ?? segment.triggerRow?.rowId ?? segmentIndex}`;
    const flowItems = buildConversationFlowItems({
      orderedRows: segment.orderedRows,
      assistantHistoryRows: segmentHistoryRows,
      assistantFollowingRows: segmentFollowingRows,
      assistantTailRows: segmentTailRows,
      ...(options.latestAssistantTextRow
        ? { latestAssistantTextRow: options.latestAssistantTextRow }
        : {}),
      timelineOnly: options.timelineOnly,
    });
    return {
      key: segmentKey,
      ...(segment.triggerRow ? { triggerRow: segment.triggerRow } : {}),
      flowItems: prepareCuaGroupFlowItems(flowItems, {
        enabled: ENABLE_CUA_TOOL_CALL_GROUPING,
        stageTailIsRunning: segmentRunning,
      }),
      assistantWorkRows: segmentAssistantRows,
      assistantHistoryRows: segmentHistoryRows,
      assistantFollowingRows: segmentFollowingRows,
      assistantHistoryDefaultOpen: assistantHistoryDefaultsOpen({
        timelineOnly: options.timelineOnly,
        running: options.isLastTurn && segmentWorkStatus?.state === "running",
      }),
      ...(segmentWorkStatus ? { workStatus: segmentWorkStatus } : {}),
    };
  });
}
