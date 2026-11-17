import type { ConversationRow, ReasoningRow, ToolCallRow } from "@picode/shared/picode-protocol-v4";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { formatConversationWorkDuration } from "@/v4/conversationWorkDuration.js";

type TimedConversationRow = ReasoningRow | ToolCallRow;

function resolveResponseDurationMs(row: TimedConversationRow, nowMs?: number): number | undefined {
  if (row.assistantResponseDurationMs !== undefined) {
    return row.assistantResponseDurationMs > 0 ? row.assistantResponseDurationMs : undefined;
  }
  const isActive =
    row.kind === "toolCall"
      ? row.status === "inputStreaming" ||
        row.status === "pendingApproval" ||
        row.status === "running"
      : row.assistantResponseStartedAt !== undefined;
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
  const totalMs =
    row.kind === "toolCall"
      ? resolveCompactToolDurationMs(row, nowMs)
      : resolveResponseDurationMs(row, nowMs);
  return totalMs !== undefined || row.assistantResponseTtftMs !== undefined;
}

export function hasVisibleOwnedConversationStepDuration(
  row: TimedConversationRow,
  ownerRowIds?: ReadonlySet<number>,
  nowMs?: number,
): boolean {
  const ownsResponseDuration = ownerRowIds?.has(row.rowId) ?? true;
  const ownsExecutionDuration = row.kind === "toolCall" && row.executionStartedAt !== undefined;
  return (
    (ownsResponseDuration || ownsExecutionDuration) &&
    hasVisibleConversationStepDuration(row, nowMs)
  );
}

// 正文不承载步骤耗时，避免收起工作块后仍留下重复标签。
export function resolveAssistantResponseDurationOwnerRowIds(
  rows: readonly ConversationRow[],
  isReasoningRowVisible: (rowId: number) => boolean,
  nowMs?: number,
): ReadonlySet<number> {
  const responseOwners = new Map<
    string,
    {
      reasoningRowId?: number;
      toolRowId?: number;
    }
  >();
  const ownerRowIds = new Set<number>();

  for (const row of rows) {
    if (row.kind === "reasoning") {
      if (!isReasoningRowVisible(row.rowId) || !hasVisibleConversationStepDuration(row, nowMs)) {
        continue;
      }
    } else if (row.kind === "toolCall") {
      if (
        resolveToolCallIdentity({ toolName: row.toolName, kind: row.toolName }).family === "todo" ||
        (resolveResponseDurationMs(row, nowMs) === undefined &&
          row.assistantResponseTtftMs === undefined)
      ) {
        continue;
      }
    } else {
      continue;
    }

    if (row.assistantResponseId === undefined) {
      ownerRowIds.add(row.rowId);
      continue;
    }
    const owners = responseOwners.get(row.assistantResponseId) ?? {};
    if (row.kind === "reasoning") owners.reasoningRowId = row.rowId;
    else if (row.kind === "toolCall") owners.toolRowId = row.rowId;
    responseOwners.set(row.assistantResponseId, owners);
  }

  for (const owners of responseOwners.values()) {
    // 后续工具不能抢走已结束思考的展示归属；没有可见思考时才回退。
    const ownerRowId = owners.reasoningRowId ?? owners.toolRowId;
    if (ownerRowId !== undefined) ownerRowIds.add(ownerRowId);
  }
  return ownerRowIds;
}

export function ConversationStepDuration({
  row,
  nowMs,
}: {
  row: TimedConversationRow;
  nowMs?: number;
}) {
  const { intl, locale } = useZCodeIntl();
  const totalMs =
    row.kind === "toolCall"
      ? resolveCompactToolDurationMs(row, nowMs)
      : resolveResponseDurationMs(row, nowMs);
  const total = formatConversationWorkDuration(totalMs, intl, locale);
  const first = formatConversationWorkDuration(row.assistantResponseTtftMs, intl, locale);
  if (first === null && total === null) return null;
  const values = { first: first ?? "", duration: total ?? "" };
  const isExecution = row.kind === "toolCall" && row.executionStartedAt !== undefined;
  // 缺测项整项省略；以 null 判断保留实测为 0 的首字耗时。
  const displayId =
    first === null
      ? "chat.stepDuration.total"
      : total === null
        ? "chat.stepDuration.first"
        : "chat.stepDuration.firstAndTotal";
  const labelId =
    first === null
      ? isExecution
        ? "chat.stepDuration.executionTotal"
        : "chat.stepDuration.responseTotal"
      : total === null
        ? "chat.stepDuration.firstAccessible"
        : isExecution
          ? "chat.stepDuration.execution"
          : "chat.stepDuration.response";
  return (
    <span
      className="whitespace-nowrap text-ui-base text-foreground-subtlest"
      aria-label={intl.formatMessage({ id: labelId }, values)}
      data-testid={`conversation-row-duration-${row.rowId}`}
    >
      {intl.formatMessage({ id: displayId }, values)}
    </span>
  );
}

export function ConversationGroupedToolDurations({
  rows,
  nowMs,
  durationOwnerRowIds,
}: {
  rows: readonly ToolCallRow[];
  nowMs?: number;
  durationOwnerRowIds?: ReadonlySet<number>;
}) {
  const visibleRows = rows.filter((row) =>
    hasVisibleOwnedConversationStepDuration(row, durationOwnerRowIds, nowMs),
  );
  if (visibleRows.length === 0) return null;
  return (
    <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-base">
      {visibleRows.map((row) => (
        <span key={row.rowId} className="inline-flex items-center gap-1 whitespace-nowrap">
          <span className="text-foreground-subtlest">{row.toolName}</span>
          <ConversationStepDuration row={row} nowMs={nowMs} />
        </span>
      ))}
    </span>
  );
}
