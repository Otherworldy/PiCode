// SessionEvent payload → ConversationRow 的构造纯函数。
// row 自包含原则：这里产出的每一行都必须不依赖其它行即可渲染。
import type {
  CompactTimelineStatus,
  CompactTrigger,
  SyntheticUserMessageSource,
  ToolResultPayload,
  TurnResultType,
  TurnStartedPayload,
} from "@picode/contracts";
import type {
  ConversationRow,
  TimelineMarkerPayload,
  ToolOutput,
  TurnHeaderRow,
  UserInputRow,
} from "@picode/shared/picode-protocol-v4";
import { PROTOCOL_V4_LIMITS } from "@picode/shared/picode-protocol-v4";

interface RowBaseInput {
  rowId: number;
  turnId: string;
  createdAt: number;
  createdAtSeq: number;
}

// inputSource → turnHeader.origin。
function mapTurnHeaderOrigin(
  source: SyntheticUserMessageSource | undefined,
): TurnHeaderRow["origin"] {
  switch (source) {
    case "background_task":
      return "backgroundResult";
    case "rewind":
      return "editRerun";
    default:
      return "userInput";
  }
}

// inputSource → userInput.origin。
function mapUserInputOrigin(
  source: SyntheticUserMessageSource | undefined,
): UserInputRow["origin"] {
  switch (source) {
    case "background_task":
      return "backgroundResult";
    case "subagent":
    case "subagent_message":
      return "mailbox";
    case "fork":
    case "goal-continuation":
    case "goal_state_change":
    case "plugin_reference":
    case "rewind":
    case "todo_reminder":
      return "synthetic";
    default:
      return "realUser";
  }
}

export function buildTurnHeaderRow(base: RowBaseInput, payload: TurnStartedPayload): TurnHeaderRow {
  return {
    ...base,
    kind: "turnHeader",
    origin: mapTurnHeaderOrigin(payload.inputSource),
    executionKind: payload.executionKind ?? "agent",
    ...(payload.originMeta ? { originMeta: payload.originMeta } : {}),
    state: "running",
    startedAt: base.createdAt,
  };
}

export function buildUserInputRow(base: RowBaseInput, payload: TurnStartedPayload): UserInputRow {
  // 附件渲染：TurnStarted 携带的展示元信息 → row.attachments。
  // ref 是内容引用占位（本地路径/artifact URI）；无稳定引用时以行内序号占位，
  // 展示层只用 fileName/mime/bytes，不据 ref 取内容（attachment/get query 属后续）。
  const attachments =
    payload.intent?.attachmentRefs ??
    payload.attachments?.map((meta, index) => ({
      ref: meta.ref ?? `turn-attachment/${base.rowId}/${index}`,
      fileName: meta.fileName,
      mime: meta.mime,
      bytes: meta.bytes,
    }));
  const sourceCommandId = payload.intent?.sourceCommandId ?? payload.inputId;
  const rootSourceCommandId = payload.intent?.provenance?.sourceCommandId ?? sourceCommandId;
  return {
    ...base,
    kind: "userInput",
    text: payload.input,
    origin: mapUserInputOrigin(payload.inputSource),
    ...(sourceCommandId ? { sourceCommandId } : {}),
    ...(rootSourceCommandId ? { rootSourceCommandId } : {}),
    ...(payload.intent?.clientId ? { clientId: payload.intent.clientId } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  };
}

export function mapTurnResultToHeaderState(
  resultType: TurnResultType,
): Exclude<TurnHeaderRow["state"], "running"> {
  switch (resultType) {
    case "success":
      return "completedSuccess";
    case "cancelled":
      return "completedInterrupted";
    default:
      return "failed";
  }
}

// CompactTimelineStatus → compact marker.status。
// 语义映射：retrying 仍是运行中；skipped = 无事发生（noop）；interrupted = 被 stop（cancelled）。
export function mapCompactMarkerStatus(
  status: CompactTimelineStatus,
): Extract<TimelineMarkerPayload, { type: "compact" }>["status"] {
  switch (status) {
    case "started":
    case "retrying":
      return "running";
    case "completed":
      return "success";
    case "skipped":
      return "noop";
    case "interrupted":
      return "cancelled";
    default:
      return "failed";
  }
}

// CompactTrigger → marker.origin：manual 之外（auto/partial/reactive/session_memory）
// 一律归 auto —— UI 只区分「用户点的」与「系统触发的」。
export function mapCompactMarkerOrigin(
  trigger: CompactTrigger,
): Extract<TimelineMarkerPayload, { type: "compact" }>["origin"] {
  return trigger === "manual" ? "manual" : "auto";
}

// 终态截断全档统一：head+tail 各 32K，超出部分以 truncated.ref 按需拉取。
// 阶段 ref 先用 toolCallId 占位（artifact 存取属传输外壳期）。
function capUtf8Text(text: string): { text: string; totalBytes: number; truncated: boolean } {
  const headBytes = PROTOCOL_V4_LIMITS.toolOutputFinalHeadBytes;
  const tailBytes = PROTOCOL_V4_LIMITS.toolOutputFinalTailBytes;
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= headBytes + tailBytes) return { text, totalBytes, truncated: false };
  const buffer = Buffer.from(text, "utf8");
  const head = buffer.subarray(0, headBytes).toString("utf8");
  const tail = buffer.subarray(buffer.length - tailBytes).toString("utf8");
  return { text: `${head}\n…\n${tail}`, totalBytes, truncated: true };
}

export function buildToolOutput(result: ToolResultPayload, toolCallId: string): ToolOutput {
  const text = result.content;
  // 模型可见文本只保留图片占位符，若 V4 output 不独立携带 display，
  // 实时投影和冷恢复都会丢失 CUA 截图。Node REPL 图片仍走 ToolCallRow.display 专用通道。
  const display = result.display?.kind === "node_repl_images" ? undefined : result.display;
  const capped = capUtf8Text(text);
  if (!capped.truncated) return { text, ...(display ? { display } : {}) };
  return {
    text: capped.text,
    ...(display ? { display } : {}),
    truncated: { totalBytes: capped.totalBytes, ref: `tool-output/${toolCallId}` },
  };
}

/**
 * 下发尾窗的唯一定义：严格连续的最后 N 行。
 *
 * 原因：以前把更早的 turnHeader / userInput 硬塞到 rows.window 头部会导致轮次内部出现
 * 不可通过 rows/range 补拉的 rowId 空洞（尤其在含中途 GUIDE 或尾部压缩标记的长轮次里）。
 * 窗外 turnHeader 改为通过 rows.leadingTurnHeader 旁路字段单独携带，保证 rows.window
 * 始终严格连续，游标分页（beforeRowId = window[0].rowId）无损。
 */
export function wireTailRows(
  rows: readonly ConversationRow[],
  limit: number = PROTOCOL_V4_LIMITS.snapshotTailWindowRows,
): ConversationRow[] {
  return rows.length <= limit ? [...rows] : rows.slice(-limit);
}

/**
 * 提取窗外前导轮次的 turnHeader（仅当 window[0] 所属 turnId 的 turnHeader 落在 window[0] 之前）。
 *
 * 作用域覆盖 window[0].turnId 而不仅限最后一轮：
 * - 单轮 > limit 行时，window[0].turnId === 最后一轮，首帧即带完整 running/工时/用量/文件变更；
 * - 新轮开启后、旧截断轮仍位于窗口顶部时，旧轮的 usage/fileChanges/workSegments 也不会丢失。
 */
export function extractLeadingTurnHeader(
  visibleRows: readonly ConversationRow[],
  window: readonly ConversationRow[],
): TurnHeaderRow | undefined {
  const firstWindowRow = window[0];
  if (!firstWindowRow) return undefined;
  const leadingTurnId = firstWindowRow.turnId;
  for (const row of window) {
    if (row.turnId !== leadingTurnId) break;
    if (row.kind === "turnHeader") return undefined;
  }
  for (let index = visibleRows.length - 1; index >= 0; index -= 1) {
    const row = visibleRows[index]!;
    if (row.rowId >= firstWindowRow.rowId) continue;
    if (row.turnId === leadingTurnId && row.kind === "turnHeader") {
      return row;
    }
  }
  return undefined;
}

/**
 * 下发到页面的工具行只留 head+tail。宿主投影仍保留全文，文件回滚继续读原文。
 * 长会话尾窗里若带上完整工具输出，订阅帧会超过 16MB，会话打不开。
 */
export function capRowForWire(row: ConversationRow): ConversationRow {
  if (row.kind !== "toolCall") return row;
  let next = row;
  const input = capUtf8Text(row.inputText);
  if (input.truncated) next = { ...next, inputText: input.text };
  const output = row.output;
  if (output?.text && !output.truncated) {
    const capped = capUtf8Text(output.text);
    if (capped.truncated) {
      next = {
        ...next,
        output: {
          ...output,
          text: capped.text,
          truncated: { totalBytes: capped.totalBytes, ref: `tool-output/${row.toolCallId}` },
        },
      };
    }
  }
  const error = row.error;
  if (error?.message) {
    const message = capUtf8Text(error.message);
    if (message.truncated) next = { ...next, error: { ...error, message: message.text } };
  }
  return next;
}
