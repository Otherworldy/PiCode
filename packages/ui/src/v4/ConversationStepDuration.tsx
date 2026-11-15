import type {
  AssistantTextRow,
  ReasoningRow,
  ToolCallRow,
} from "@picode/shared/picode-protocol-v4";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatConversationWorkDuration } from "@/v4/conversationWorkDuration.js";

type TimedConversationRow = AssistantTextRow | ReasoningRow | ToolCallRow;

function resolveResponseDurationMs(row: TimedConversationRow, nowMs?: number): number | undefined {
  if (row.assistantResponseDurationMs !== undefined) {
    return row.assistantResponseDurationMs > 0 ? row.assistantResponseDurationMs : undefined;
  }
  if (row.kind === "assistantText" && row.subagentSettlement) return undefined;
  const isActive =
    row.kind === "toolCall"
      ? row.status === "inputStreaming" ||
        row.status === "pendingApproval" ||
        row.status === "running"
      : row.state === "streaming";
  if (!isActive || row.assistantResponseStartedAt === undefined || nowMs === undefined) {
    return undefined;
  }
  const elapsedMs = nowMs - row.assistantResponseStartedAt;
  return elapsedMs > 0 ? elapsedMs : undefined;
}

function resolveToolExecutionDurationMs(row: ToolCallRow, nowMs?: number): number | undefined {
  if (row.executionStartedAt === undefined) return undefined;
  if (row.status === "running" && nowMs !== undefined) {
    const elapsedMs = nowMs - row.executionStartedAt;
    return elapsedMs > 0 ? elapsedMs : undefined;
  }
  if (row.endedAt !== undefined) {
    return row.endedAt > row.executionStartedAt ? row.endedAt - row.executionStartedAt : undefined;
  }
  return undefined;
}

function resolveCompactToolDurationMs(row: ToolCallRow, nowMs?: number): number | undefined {
  if (row.executionStartedAt !== undefined) return resolveToolExecutionDurationMs(row, nowMs);
  if (row.status === "inputStreaming" || row.status === "pendingApproval") {
    return resolveResponseDurationMs(row, nowMs);
  }
  return undefined;
}

export function hasVisibleConversationStepDuration(
  row: TimedConversationRow,
  nowMs?: number,
): boolean {
  return row.kind === "toolCall"
    ? resolveCompactToolDurationMs(row, nowMs) !== undefined
    : resolveResponseDurationMs(row, nowMs) !== undefined;
}

export function ConversationStepDuration({
  row,
  nowMs,
  compactToolDuration = false,
}: {
  row: TimedConversationRow;
  nowMs?: number;
  compactToolDuration?: boolean;
}) {
  const { intl, locale } = useZCodeIntl();
  if (compactToolDuration && row.kind === "toolCall") {
    const durationMs = resolveCompactToolDurationMs(row, nowMs);
    const duration = formatConversationWorkDuration(durationMs, intl, locale);
    if (duration === null) return null;
    const labelId =
      row.executionStartedAt === undefined
        ? "chat.stepDuration.response"
        : "chat.stepDuration.execution";
    return (
      <span
        className="whitespace-nowrap text-ui-base text-foreground-subtlest"
        aria-label={intl.formatMessage({ id: labelId }, { duration })}
        data-testid={`conversation-row-duration-${row.rowId}`}
      >
        {intl.formatMessage({ id: "chat.stepDuration.elapsed" }, { duration })}
      </span>
    );
  }
  const responseDurationMs = resolveResponseDurationMs(row, nowMs);
  const executionDurationMs =
    row.kind === "toolCall" ? resolveToolExecutionDurationMs(row, nowMs) : undefined;
  const responseDuration = formatConversationWorkDuration(responseDurationMs, intl, locale);
  const executionDuration = formatConversationWorkDuration(executionDurationMs, intl, locale);
  if (responseDuration === null && executionDuration === null) return null;

  return (
    <span
      className="inline-flex flex-wrap gap-x-2 text-ui-base text-foreground-subtlest"
      data-testid={`conversation-row-duration-${row.rowId}`}
    >
      {responseDuration !== null ? (
        <span>
          {intl.formatMessage({ id: "chat.stepDuration.elapsed" }, { duration: responseDuration })}
        </span>
      ) : null}
      {executionDuration !== null ? (
        <span>
          {intl.formatMessage({ id: "chat.stepDuration.elapsed" }, { duration: executionDuration })}
        </span>
      ) : null}
    </span>
  );
}

export function ConversationGroupedToolDurations({
  rows,
  nowMs,
}: {
  rows: readonly ToolCallRow[];
  nowMs?: number;
}) {
  const visibleRows = rows.filter((row) => resolveCompactToolDurationMs(row, nowMs) !== undefined);
  if (visibleRows.length === 0) return null;
  return (
    <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-base">
      {visibleRows.map((row) => (
        <span key={row.rowId} className="inline-flex items-center gap-1 whitespace-nowrap">
          <span className="text-foreground-subtlest">{row.toolName}</span>
          <ConversationStepDuration row={row} nowMs={nowMs} compactToolDuration />
        </span>
      ))}
    </span>
  );
}
