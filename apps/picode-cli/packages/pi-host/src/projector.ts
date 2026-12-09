import type { ZCodeContextUsageBreakdownItem } from "@picode/shared";
import {
  addTurnUsage,
  assistantTranscriptMessageIdSchema,
  applyConversationDeltas,
  applyConversationDeltasMutable,
  DELIVERY_PROFILES,
  type ConversationDelta,
  type ConversationRow,
  type ConversationSnapshot,
  type DeliveryProfileName,
  type PendingInteraction,
  type QueueState,
  type StatePatch,
  type SessionUsageState,
  type SubagentSettlement,
  type ToolCallRow,
  type TurnHeaderRow,
  type TurnUsage,
  type TurnWorkSegment,
} from "@picode/shared/picode-protocol-v4";
import { summarizeTurnFileChanges } from "./file-rewind.js";
import {
  ASK_TOOL_PRESENTATION,
  bashDisplay,
  editDisplay,
  mapPiToolName,
  toolInputPath,
  toolResultText,
} from "./presentation.js";
import { createEmptySnapshot, emptyAvailability, emptyCumulativeUsage } from "./snapshot.js";
import { isControlCommandTitle, toolCallsOf, visibleUserText } from "./jsonl-history.js";
import type { PiAssistantDelta, PiHostEvent, PiInputIdentity, PiMessageUsage } from "./types.js";

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
        return part.text;
      }
      return "";
    })
    .join("");
}

function hasAssistantOutput(content: unknown): boolean {
  if (typeof content === "string") return content.length > 0;
  return (
    Array.isArray(content) &&
    content.some((part: unknown) => {
      if (!part || typeof part !== "object") return false;
      const block = part as Record<string, unknown>;
      return (
        (typeof block.text === "string" && block.text.length > 0) ||
        (typeof block.thinking === "string" && block.thinking.length > 0) ||
        (block.type === "toolCall" &&
          ((typeof block.id === "string" && block.id.trim().length > 0) ||
            (typeof block.name === "string" && block.name.trim().length > 0)))
      );
    })
  );
}

/** 工具自报的后台派发：`details.backgrounded === true`。 */
function isBackgroundToolResult(details: unknown): boolean {
  return (
    typeof details === "object" &&
    details !== null &&
    (details as { backgrounded?: unknown }).backgrounded === true
  );
}

/**
 * 后台子代理结算的结构化事实。字段不全就当普通 custom message：
 * 一张只剩角色名的卡片比一段完整正文更糟。
 */
function parseSubagentSettlement(details: unknown): SubagentSettlement | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const record = details as Record<string, unknown>;
  const agent = typeof record.agent === "string" ? record.agent.trim() : "";
  const status = record.status;
  const text = typeof record.text === "string" ? record.text : "";
  const childSessionId =
    typeof record.childSessionId === "string" ? record.childSessionId.trim() : "";
  if (!agent) return undefined;
  if (status !== "success" && status !== "failed" && status !== "cancelled") return undefined;
  return {
    agent,
    status,
    text,
    ...(childSessionId ? { childSessionId } : {}),
  };
}

function clipError(text: string | undefined): string | undefined {
  const flat = text?.replace(/\s+/g, " ").trim();
  if (!flat) return undefined;
  return flat.length > 4000 ? `${flat.slice(0, 3999)}…` : flat;
}

function errorMessageOf(value: unknown, depth = 0): string | undefined {
  if (!value || typeof value !== "object" || depth > 4) return undefined;
  if ("message" in value && typeof value.message === "string" && value.message.trim()) {
    return value.message.trim();
  }
  return "error" in value ? errorMessageOf(value.error, depth + 1) : undefined;
}

/** 横幅只留一句人话；原始 JSON 进 detail，避免整段网关响应铺在对话里。 */
function presentModelError(raw: string): { message: string; detail?: string } {
  if (/^(?:Provider is not configured:|OAuth (?:refresh|auth derivation) failed for )/.test(raw)) {
    return { message: "模型供应商认证不可用。请在设置 → 模型供应商中重新登录或检查 API Key 配置。" };
  }
  const status = /^(\d{3})\b/.exec(raw)?.[1];
  const jsonAt = raw.indexOf("{");
  let summary = raw;
  if (jsonAt >= 0) {
    try {
      const parsed = errorMessageOf(JSON.parse(raw.slice(jsonAt)));
      if (parsed) summary = status ? `${status} ${parsed}` : parsed;
    } catch {
      summary = raw;
    }
  }
  const message = summary.length > 240 ? `${summary.slice(0, 239)}…` : summary;
  return message === raw ? { message } : { message, detail: raw };
}

export interface ProjectorOptions {
  profile?: DeliveryProfileName;
  viaRegistry?: boolean;
  workId?: string;
}

function sameBreakdown(
  left: ZCodeContextUsageBreakdownItem[] | undefined,
  right: ZCodeContextUsageBreakdownItem[] | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every(
    (item, index) =>
      item.source === right[index]?.source &&
      item.chars === right[index]?.chars &&
      item.tokens === right[index]?.tokens,
  );
}

export class PiToV4Projector {
  private snapshot: ConversationSnapshot;
  private nextRowId = 1;
  private turnId = "";
  private productTurnId = "";
  /** 本轮用量累计。开轮清空，每次模型调用结束累加。 */
  private turnUsage: TurnUsage | undefined;
  /** 本次模型请求的开始时刻（Pi 的 AssistantMessage.timestamp）。 */
  private requestStartedAt: number | undefined;
  /** 逐行展示用的请求起点，与 usage/TTFT 打点分开管理。 */
  private assistantResponseStartedAt: number | undefined;
  private completedAssistantResponse: { id: string; durationMs: number } | undefined;
  /** SDK 可不提供消息 ID；这个请求键仅供行级关联，不是持久化树节点。 */
  private assistantResponseId: string | undefined;
  /** 有些工具直到执行事件才建行，仅保留当前已提交消息的调用集合。 */
  private persistedAssistantTools: { entryId: string; callIds: ReadonlySet<string> } | undefined;
  /** 步骤按有效内容冻结；旧聚合 firstTokenAt 的判定保持独立。 */
  private responseTtftMs: number | undefined;
  /** 本次请求首个文字/思考增量的到达时刻，用来算首 token 等待。Pi 不提供这个数。 */
  private firstTokenAt: number | undefined;
  private assistantResponseOpen = false;
  private readonly assistantResponseRowIds = new Set<number>();
  private streamingTextRowId: number | null = null;
  private streamingReasoningRowId: number | null = null;
  private streamingToolId: string | null = null;
  /** 每条响应重新建索引，SDK 可以在下一条响应复用相同的调用 ID。 */
  private readonly toolRowId = new Map<string, number>();
  private readonly toolArgs = new Map<string, string>();
  private finalizedToolIds: ReadonlySet<string> | undefined;
  /** 只为尚未结束的执行保留跨响应的精确路由。 */
  private readonly executingToolRowId = new Map<string, number>();
  private readonly rowIndexById = new Map<number, number>();
  private turnHasUserInput = false;
  private aborted = false;
  private stopRequested = false;
  /** jsonl 重放中。历史 tool end 不能清掉当前还在等的问卷。 */
  private replaying = false;
  private branchSummaryRowId: number | null = null;
  /** 通用插件非阻塞审查挂起：键为 `${pluginId}\u0000${holdId}`。 */
  private readonly activeReviewHolds = new Map<
    string,
    { pluginId: string; modeId?: string; turnId: string }
  >();
  private seq = 0;
  private assistantMessageId?: string;
  private pendingError?: string;
  private pendingUserAttachments?: Extract<ConversationRow, { kind: "userInput" }>["attachments"];
  private retryFailures: { attempt: number; message: string }[] = [];
  private publishQueue: ((deltas: ConversationDelta[]) => void) | null = null;
  readonly profile: DeliveryProfileName;
  private readonly viaRegistry: boolean;
  private readonly workId?: string;

  constructor(sessionId: string, logEpoch: string, options: ProjectorOptions = {}) {
    this.snapshot = createEmptySnapshot(sessionId, logEpoch);
    this.profile = options.profile ?? "continuous";
    this.viaRegistry = options.viaRegistry ?? false;
    this.workId = options.workId;
  }

  getSnapshot(): ConversationSnapshot {
    return this.snapshot;
  }

  markAborted(): void {
    this.aborted = true;
    this.stopRequested = true;
  }

  wantsStop(): boolean {
    return this.stopRequested;
  }

  apply(event: PiHostEvent): ConversationDelta[] {
    const reduced = this.reduce(event);
    if (reduced.length === 0) return [];
    const withSeq = this.commit(reduced);
    const actions = this.syncActions();
    return actions.length === 0 ? withSeq : [...withSeq, ...this.commit(actions)];
  }

  /**
   * 历史重放。每条事件都 syncActions 会扫整窗，3 万行的会话打开时主线程一直不回来。
   * 行先按事件落完，actions 只在最后算一次。
   */
  replay(events: readonly PiHostEvent[]): ConversationDelta[] {
    const deltas: ConversationDelta[] = [];
    // 重放历史 tool_execution_end 不能清掉此刻还开着的问卷。
    this.replaying = true;
    try {
      for (const event of events) {
        const reduced = this.reduce(this.replayToolPresentation(event));
        for (const delta of this.commit(reduced)) deltas.push(delta);
        if (event.type === "message_end" && event.message.role === "assistant" && event.message.id) {
          const callIds = toolCallsOf(event.message.content).map((call) => call.id);
          if (callIds.length > 0) {
            for (const delta of this.bindPersistedEntry(event.message.id, callIds)) deltas.push(delta);
          }
        }
      }
      for (const delta of this.commit(this.syncActions())) deltas.push(delta);
    } finally {
      this.replaying = false;
    }
    return deltas;
  }

  private replayToolPresentation(event: PiHostEvent): PiHostEvent {
    if (event.type !== "tool_execution_start" && event.type !== "tool_execution_end") return event;
    const legacyAsk = event.toolName?.trim().toLowerCase() === "ask_user_question";
    return legacyAsk ? { ...event, toolName: ASK_TOOL_PRESENTATION } : event;
  }

  /**
   * 只删尾部行，不碰会话累计量，也不重放事件。
   * 它只能用在拿不到活跃分支事件流的降级路径上：累计量是从事件流累加出来的，
   * 被删掉那几轮的 token、步数、工具耗时拆不回来，要重算只能整份 reload。
   */
  truncateFrom(entityId: string): ConversationDelta[] {
    const row = this.snapshot.rows.window.find((item) => item.entityId === entityId);
    if (!row) return [];
    const header = this.snapshot.rows.window.find(
      (item) => item.kind === "turnHeader" && item.turnId === row.turnId,
    );
    const fromRowId = Math.min(header?.rowId ?? row.rowId, row.rowId);
    const removed = this.commit([{ op: "row.removed", fromRowId }]);
    this.dropPlanReviewIfGone();
    const actions = this.syncActions();
    return actions.length === 0 ? removed : [...removed, ...this.commit(actions)];
  }

  /** 用 jsonl 事件换掉当前行。编辑失败时把画面恢复回来，避免停在空白。 */
  reload(events: PiHostEvent[]): ConversationDelta[] {
    this.nextRowId = 1;
    this.turnId = "";
    this.productTurnId = "";
    this.turnHasUserInput = false;
    this.streamingTextRowId = null;
    this.streamingReasoningRowId = null;
    this.resetToolResponse();
    this.executingToolRowId.clear();
    this.assistantMessageId = undefined;
    this.assistantResponseId = undefined;
    this.responseTtftMs = undefined;
    this.turnUsage = undefined;
    this.requestStartedAt = undefined;
    this.assistantResponseStartedAt = undefined;
    this.completedAssistantResponse = undefined;
    this.firstTokenAt = undefined;
    this.assistantResponseOpen = false;
    this.assistantResponseRowIds.clear();
    this.pendingError = undefined;
    this.aborted = false;
    this.branchSummaryRowId = null;
    this.activeReviewHolds.clear();
    // 累计量不属于行，replay 不会清它。先归零再重放，否则同一份 jsonl 会被
    // 再累加一遍：切分支、编辑重发、子代理 historyWatch 重画都会让统计翻倍。
    const resetUsage = this.applyState({
      usage: {
        ...this.snapshot.usage,
        cumulative: emptyCumulativeUsage(),
      },
    });
    const cleared = this.commit([{ op: "row.removed", fromRowId: 1 }]);
    return [...resetUsage, ...cleared, ...this.replay(events)];
  }

  markTurnFilesReverted(turnId: string): ConversationDelta[] {
    const header = this.snapshot.rows.window.find(
      (item) => item.kind === "turnHeader" && item.turnId === turnId,
    );
    if (!header || header.kind !== "turnHeader" || !header.fileChanges) return [];
    const actions = { ...header.actions };
    delete actions.canRewindFiles;
    const next: Extract<ConversationRow, { kind: "turnHeader" }> = {
      ...header,
      fileChanges: { ...header.fileChanges, state: "reverted" },
      ...(Object.keys(actions).length > 0 ? { actions } : {}),
    };
    if (Object.keys(actions).length === 0) delete next.actions;
    return this.commit([{ op: "row.upserted", row: next }]);
  }

  /**
   * Pi 把 message_end 交给监听者之后才 appendMessage。
   * 正文分叉与工具附页都需要真实树节点。工具行保留原来的响应分组键，
   * 只为写入这条助手消息且 ID 完全相符的工具调用补上转录归属。
   */
  bindPersistedEntry(entryId: string, toolCallIds?: readonly string[]): ConversationDelta[] {
    if (!entryId) return [];
    const deltas: ConversationDelta[] = [];
    const textIndex = this.streamingTextRowId === null
      ? undefined
      : this.rowIndexById.get(this.streamingTextRowId);
    const text = textIndex === undefined ? undefined : this.snapshot.rows.window[textIndex];
    if (text?.kind === "assistantText" && text.entityId !== entryId) {
      deltas.push({ op: "row.upserted", row: { ...text, entityId: entryId } });
    }
    if (toolCallIds?.length && assistantTranscriptMessageIdSchema.safeParse(entryId).success) {
      const callIds = new Set(toolCallIds);
      this.finalizedToolIds = callIds;
      this.persistedAssistantTools = { entryId, callIds };
      for (const callId of callIds) {
        const row = this.findToolRow(this.toolRowId.get(callId)) ?? this.normalizeToolRow(callId);
        if (row && row.assistantTranscriptMessageId === undefined) {
          deltas.push({ op: "row.upserted", row: { ...row, assistantTranscriptMessageId: entryId } });
        }
      }
    }
    return this.commit(deltas);
  }

  setFeedback(entityId: string, feedback: "like" | "dislike" | null): ConversationDelta[] {
    const row = this.snapshot.rows.window.find(
      (item) => item.kind === "assistantText" && item.entityId === entityId,
    );
    if (!row || row.kind !== "assistantText") return [];
    const next = { ...row, ...(feedback ? { feedback } : {}) };
    if (!feedback) delete next.feedback;
    return this.commit([{ op: "row.upserted", row: next }]);
  }

  private commit(deltas: ConversationDelta[]): ConversationDelta[] {
    if (deltas.length === 0) return [];
    this.seq += 1;
    const withSeq = this.attachRevision(deltas);
    // 原地写入。按条复制 window 的话，长历史重放是 O(n²)，会话打不开。
    applyConversationDeltasMutable(
      { snapshot: this.snapshot, rowIndexById: this.rowIndexById },
      withSeq,
    );
    this.snapshot.seq = this.seq;
    return withSeq;
  }

  /** 消费事件早于 Pi 落盘；只有真实 entryId 才能让账本把输入标记为 promoted。 */
  bindPersistedUserEntry(identity: PiInputIdentity, entryId: string): ConversationDelta[] {
    const row = this.snapshot.rows.window.find(
      (row) =>
        row.kind === "userInput" &&
        row.sourceCommandId === identity.sourceCommandId &&
        row.clientId === identity.clientId,
    );
    if (!row || row.entityId === entryId) return [];
    const previousEntityId = row.entityId;
    const deltas: ConversationDelta[] = [{ op: "row.upserted", row: { ...row, entityId: entryId } }];
    // 同步更新同轮 turnHeader.workSegments 里的 triggerEntityId（此前使用 provisional row:N），
    // 否则截断尾窗或刷新后 UI 按 triggerEntityId 查不到对应工作段工时。
    if (previousEntityId) {
      const header = this.snapshot.rows.window.find(
        (candidate): candidate is TurnHeaderRow =>
          candidate.kind === "turnHeader" &&
          candidate.turnId === row.turnId &&
          candidate.workSegments !== undefined,
      );
      if (header?.workSegments) {
        let changed = false;
        const nextSegments = header.workSegments.map((segment) => {
          if (segment.triggerEntityId !== previousEntityId) return segment;
          changed = true;
          return {
            ...segment,
            segmentId: segment.segmentId === previousEntityId ? entryId : segment.segmentId,
            triggerEntityId: entryId,
          };
        });
        if (changed) {
          deltas.push({ op: "row.upserted", row: { ...header, workSegments: nextSegments } });
        }
      }
    }
    return this.commit(deltas);
  }

  bindQueuePublish(publish: (deltas: ConversationDelta[]) => void): void {
    this.publishQueue = publish;
  }

  replaceQueue(queue: QueueState): ConversationDelta[] {
    const deltas = this.applyState({ queue, inputRouting: this.routing(queue) });
    this.publishQueue?.(deltas);
    return deltas;
  }

  replaceInteractions(pendingInteractions: PendingInteraction[]): ConversationDelta[] {
    const previousIds = new Set(this.snapshot.pendingInteractions.map((item) => item.interactionId));
    const deltas: ConversationDelta[] = [];
    const presented = new Set<number>();
    for (const { interactionId, payload } of pendingInteractions) {
      // 重发的待答快照不能把复用调用 ID 的新工具行误标成问卷。
      if (
        previousIds.has(interactionId) ||
        payload.kind !== "userInput" ||
        payload.toolName !== ASK_TOOL_PRESENTATION ||
        !payload.toolCallId ||
        !payload.questions?.length
      ) continue;
      const row = this.executingAskToolRow(payload.toolCallId);
      if (!row || row.status !== "running" || presented.has(row.rowId)) continue;
      deltas.push({
        op: "row.upserted",
        row: { ...row, toolName: ASK_TOOL_PRESENTATION, input: { questions: payload.questions } },
      });
      presented.add(row.rowId);
    }
    if (deltas.length === 0) return this.applyState({ pendingInteractions });
    deltas.push({ op: "state.updated", patch: { pendingInteractions } });
    return this.commit(deltas);
  }

  replaceWidgets(
    widgets: NonNullable<ConversationSnapshot["extensionWidgets"]>,
  ): ConversationDelta[] {
    return this.applyState({ extensionWidgets: widgets });
  }

  setExtensionNotice(
    notice: NonNullable<ConversationSnapshot["extensionNotice"]> | null,
  ): ConversationDelta[] {
    return this.applyState({ extensionNotice: notice });
  }

  setExtensionCommandActive(active: boolean): ConversationDelta[] {
    return this.applyState({ extensionCommandActive: active });
  }

  replaceStatuses(
    statuses: NonNullable<ConversationSnapshot["extensionStatuses"]>,
  ): ConversationDelta[] {
    return this.applyState({ extensionStatuses: statuses });
  }

  /** 通用插件审查挂起：当前轮在模型输出结束后仍保持 running，直至显式结算或中断。 */
  beginReviewHold(
    pluginId: string,
    holdId: string,
    options?: { modeId?: string },
  ): ConversationDelta[] {
    if (!this.turnId) return [];
    this.activeReviewHolds.set(`${pluginId}\u0000${holdId}`, {
      pluginId,
      ...(options?.modeId ? { modeId: options.modeId } : {}),
      turnId: this.turnId,
    });
    return [];
  }

  settleReviewHold(pluginId: string, holdId: string, at?: number): ConversationDelta[] {
    const key = `${pluginId}\u0000${holdId}`;
    const entry = this.activeReviewHolds.get(key);
    if (!entry) return [];
    this.activeReviewHolds.delete(key);
    return this.commit(this.settleHeldTurnsIfClear([entry.turnId], at));
  }

  settleReviewHoldsForMode(pluginId: string, modeId: string, at?: number): ConversationDelta[] {
    const affected: string[] = [];
    for (const [key, entry] of [...this.activeReviewHolds.entries()]) {
      if (entry.pluginId === pluginId && entry.modeId === modeId) {
        this.activeReviewHolds.delete(key);
        affected.push(entry.turnId);
      }
    }
    return affected.length > 0 ? this.commit(this.settleHeldTurnsIfClear(affected, at)) : [];
  }

  settleReviewHoldsForPlugin(pluginId: string, at?: number): ConversationDelta[] {
    const affected: string[] = [];
    for (const [key, entry] of [...this.activeReviewHolds.entries()]) {
      if (entry.pluginId === pluginId) {
        this.activeReviewHolds.delete(key);
        affected.push(entry.turnId);
      }
    }
    return affected.length > 0 ? this.commit(this.settleHeldTurnsIfClear(affected, at)) : [];
  }

  settleAllReviewHolds(at?: number): ConversationDelta[] {
    if (this.activeReviewHolds.size === 0) return [];
    const affected = [...this.activeReviewHolds.values()].map((entry) => entry.turnId);
    this.activeReviewHolds.clear();
    return this.commit(this.settleHeldTurnsIfClear(affected, at));
  }

  setConfig(patch: Partial<ConversationSnapshot["config"]>): ConversationDelta[] {
    return this.applyState({ config: { ...this.snapshot.config, ...patch } });
  }

  /** 分支总结不是一轮对话。清掉上一轮的停止，避免总结请求被当成重试再 abort。 */
  releaseStop(): void {
    this.stopRequested = false;
    this.aborted = false;
  }

  /** 进行中的分支总结还没写完。行在快照里，结束时才能对上并撤掉。 */
  isBranchSummaryRunning(): boolean {
    return this.branchSummaryRowId !== null;
  }

  // ponytail: stopTargetKind 复用 compact，只为让停止键出现。进行中的摘要是单独一行。
  noteBranchSummary(active: boolean): ConversationDelta[] {
    const control = this.snapshot.control;
    const controlDeltas = this.applyState({
      control: active
        ? {
            ...control,
            canStop: true,
            stopState: "stoppable",
            stopTargetKind: "compact",
          }
        : {
            ...control,
            canStop: control.phase === "running",
            stopState: control.phase === "running" ? control.stopState : "idle",
            stopTargetKind: control.phase === "running" ? control.stopTargetKind : "unknown",
          },
    });
    if (active) {
      if (this.branchSummaryRowId !== null) return controlDeltas;
      const row: ConversationRow = {
        ...this.base("branch"),
        kind: "timelineMarker",
        lane: "turnTailBoundary",
        marker: { type: "branchSummary", summary: "", status: "running" },
      };
      this.branchSummaryRowId = row.rowId;
      // 不写进快照的话，结束时对不上这一行，界面会一直停在「正在总结」。
      return [...controlDeltas, ...this.commit([{ op: "row.appended", row }])];
    }
    const rowId = this.branchSummaryRowId;
    this.branchSummaryRowId = null;
    const row =
      rowId === null ? undefined : this.snapshot.rows.window.find((item) => item.rowId === rowId);
    if (
      rowId === null ||
      !row ||
      row.kind !== "timelineMarker" ||
      row.marker.type !== "branchSummary" ||
      row.marker.status !== "running"
    ) {
      return controlDeltas;
    }
    return [...controlDeltas, ...this.commit([{ op: "row.removed", fromRowId: rowId }])];
  }

  appendBranchSummary(summary: string): ConversationDelta[] {
    const row: ConversationRow = {
      ...this.base("branch"),
      kind: "timelineMarker",
      lane: "turnTailBoundary",
      marker: { type: "branchSummary", summary, status: "done" },
    };
    return this.commit([{ op: "row.appended", row }]);
  }

  replaceSubagents(subagents: ConversationSnapshot["subagents"]): ConversationDelta[] {
    return this.applyState({ subagents });
  }

  replaceSubagentWorks(works: ConversationSnapshot["backgroundWorks"]): ConversationDelta[] {
    return this.replaceBackgroundWorks(works, (work) => work.kind === "subagent");
  }

  replaceSubagentState(
    subagents: ConversationSnapshot["subagents"],
    works: ConversationSnapshot["backgroundWorks"],
  ): ConversationDelta[] {
    return this.replaceBackgroundWorks(works, (work) => work.kind === "subagent", subagents);
  }

  /** 按位替换一类后台任务。两路刷新若各自重排整表，停止按钮会在终端和子会话之间跳位。 */
  private replaceBackgroundWorks(
    works: ConversationSnapshot["backgroundWorks"],
    replaced: (work: ConversationSnapshot["backgroundWorks"][number]) => boolean,
    subagents?: ConversationSnapshot["subagents"],
  ): ConversationDelta[] {
    const prev = this.snapshot.backgroundWorks;
    const incoming = new Map(works.map((work) => [work.workId, work]));
    const next: ConversationSnapshot["backgroundWorks"] = [];
    const seen = new Set<string>();
    for (const work of prev) {
      if (!replaced(work)) {
        next.push(work);
        continue;
      }
      const replacement = incoming.get(work.workId);
      if (!replacement) continue;
      next.push(replacement);
      seen.add(work.workId);
    }
    for (const work of works) {
      if (!seen.has(work.workId)) next.push(work);
    }
    const unchanged = JSON.stringify(prev) === JSON.stringify(next);
    if (subagents) {
      return this.applyState({ subagents, ...(unchanged ? {} : { backgroundWorks: next }) });
    }
    if (unchanged) return [];
    return this.applyState({ backgroundWorks: next });
  }

  setTitle(
    title: string,
    titleSource: ConversationSnapshot["meta"]["titleSource"] = "custom",
  ): ConversationDelta[] {
    // 手改标题之后，jsonl 重放和自动总结都只能再写 custom。否则侧栏会闪回生成标题。
    if (titleSource !== "custom" && this.snapshot.meta.titleSource === "custom") return [];
    if (titleSource !== "custom" && isControlCommandTitle(title)) return [];
    return this.applyState({ meta: { title, titleSource } });
  }

  setCompactionModel(model: SessionUsageState["compactionModel"]): ConversationDelta[] {
    const current = this.snapshot.usage.compactionModel;
    if (
      current?.providerId === model?.providerId &&
      current?.modelId === model?.modelId &&
      current?.source === model?.source
    ) return [];
    return this.applyState({ usage: { ...this.snapshot.usage, compactionModel: model } });
  }

  setContextUsage(
    usedTokens: number,
    maxTokens: number,
    breakdown?: ZCodeContextUsageBreakdownItem[],
  ): ConversationDelta[] {
    const current = this.snapshot.usage.contextWindow;
    const nextBreakdown = breakdown && breakdown.length > 0 ? breakdown : undefined;
    if (
      current?.usedTokens === usedTokens &&
      current.maxTokens === maxTokens &&
      sameBreakdown(current.breakdown, nextBreakdown)
    ) {
      return [];
    }
    return this.applyState({
      usage: {
        ...this.snapshot.usage,
        contextWindow: {
          usedTokens,
          maxTokens,
          autoCompactThresholdTokens: current?.autoCompactThresholdTokens ?? null,
          ...(current?.cache ? { cache: current.cache } : {}),
          ...(nextBreakdown ? { breakdown: nextBreakdown } : {}),
        },
      },
    });
  }

  private applyState(patch: StatePatch): ConversationDelta[] {
    const deltas: ConversationDelta[] = [{ op: "state.updated", patch }];
    this.seq += 1;
    const withSeq = this.attachRevision(deltas);
    this.snapshot = { ...applyConversationDeltas(this.snapshot, withSeq), seq: this.seq };
    return withSeq;
  }

  private attachRevision(deltas: ConversationDelta[]): ConversationDelta[] {
    const bump = deltas.some((delta) => delta.op !== "row.delta");
    if (!bump) return deltas;
    const revision = this.snapshot.revision + 1;
    const hasState = deltas.some((delta) => delta.op === "state.updated");
    const mapped = deltas.map((delta) => {
      if (delta.op !== "state.updated") return delta;
      return { ...delta, patch: { ...delta.patch, revision } };
    });
    return hasState ? mapped : [...mapped, { op: "state.updated", patch: { revision } }];
  }

  private routing(
    queue: QueueState,
    running = this.snapshot.control.phase === "running",
  ): ConversationSnapshot["inputRouting"] {
    const followup = this.snapshot.config.followupMode;
    if (running) return { mode: followup === "guide" ? "guide" : "enqueue" };
    if (queue.items.length > 0 && !queue.autoDrain) return { mode: "choice" };
    return { mode: "startNow" };
  }

  /** 重放时用 jsonl 上的原时间。缺省才用当前墙钟，避免一段工具被收成「工作 1 秒」。 */
  private stamp: number | undefined;

  private reduce(event: PiHostEvent): ConversationDelta[] {
    this.stamp = "at" in event && typeof event.at === "number" ? event.at : undefined;
    switch (event.type) {
      case "agent_start":
        return this.startTurn(event.at);
      case "model_request_started": {
        const row = this.snapshot.rows.window.find(
          (candidate) => candidate.kind === "turnHeader" && candidate.turnId === this.turnId,
        );
        if (row?.kind !== "turnHeader" || row.state !== "running") return [];
        const { providerId, modelId, thinkingLevel } = event;
        const previous = row.lastRequestModel;
        if (previous?.providerId === providerId && previous.modelId === modelId &&
          previous.thinkingLevel === thinkingLevel) {
          return [];
        }
        const lastRequestModel = { providerId, modelId, ...(thinkingLevel ? { thinkingLevel } : {}) };
        return [{ op: "row.upserted", row: { ...row, lastRequestModel } }];
      }
      case "agent_end": {
        // 在结算后的同一行版本上收口计时，避免旧 snapshot 把活动起点覆盖回来。
        const stopped = this.stopActiveAssistantResponse(
          this.stamp ?? Date.now(),
          event.willRetry ? [] : this.settleTurn(),
        );
        if (event.willRetry) {
          this.pendingError = undefined;
          this.completedAssistantResponse = undefined;
          this.assistantResponseOpen = false;
          this.assistantResponseRowIds.clear();
          return stopped;
        }
        this.assistantResponseOpen = false;
        this.assistantResponseRowIds.clear();
        return stopped;
      }

      case "auto_retry_start": {
        const stopped = this.stopActiveAssistantResponse(this.stamp ?? Date.now());
        this.completedAssistantResponse = undefined;
        this.assistantResponseOpen = false;
        this.assistantResponseRowIds.clear();
        return [...stopped, ...this.noteRetry(event)];
      }
      case "auto_retry_end":
        if (!event.success) return [];
        this.retryFailures = [];
        return this.clearRetryStatus();
      case "agent_settled": {
        const stopped = this.stopActiveAssistantResponse(
          this.stamp ?? Date.now(),
          this.settleTurn(event.at),
        );
        this.assistantResponseOpen = false;
        this.assistantResponseRowIds.clear();
        return stopped;
      }
      case "message_end": {
        if (event.message.role !== "assistant") return [];
        this.pendingError = clipError(
          event.message.stopReason === "error" ? event.message.errorMessage : undefined,
        );
        const responseStartedAt = this.assistantResponseStartedAt ?? this.requestStartedAt;
        this.finalizedToolIds = new Set(toolCallsOf(event.message.content).map((call) => call.id));
        // 无流式增量时，结束事件是 live 内容的首次可观察边界；重放仍不打点。
        if (hasAssistantOutput(event.message.content)) {
          this.freezeAssistantResponseTtft(this.stamp ?? Date.now());
        }
        const ttftMs = this.responseTtftMs;
        const usage = this.recordTurnUsage(event.message);
        const flushed = this.flushAssistant(event.message.content, responseStartedAt);
        const recordedDurationMs = this.replaying
          ? event.message.recordedDurationMs
          : event.message.durationMs;
        const responseDurationMs =
          recordedDurationMs !== undefined
            ? Math.max(0, recordedDurationMs)
            : !this.replaying && responseStartedAt !== undefined
              ? Math.max(0, (this.stamp ?? Date.now()) - responseStartedAt)
              : undefined;
        const responseRows = this.finishAssistantResponse(
          [...flushed],
          this.assistantResponseId ?? event.message.id,
          new Set(
            [
              ...this.assistantResponseRowIds,
              this.streamingTextRowId,
              this.streamingReasoningRowId,
            ].filter((id): id is number => id !== null),
          ),
          responseDurationMs,
          ttftMs,
        );
        this.assistantResponseStartedAt = undefined;
        this.assistantResponseOpen = false;
        this.assistantResponseRowIds.clear();
        const responseId = this.assistantResponseId ?? event.message.id;
        this.completedAssistantResponse =
          responseId !== undefined && responseDurationMs !== undefined
            ? { id: responseId, durationMs: responseDurationMs }
            : undefined;
        const succeeded =
          event.message.stopReason !== "error" && event.message.stopReason !== "aborted";
        if (succeeded) this.retryFailures = [];
        return [...responseRows, ...usage, ...(succeeded ? this.clearRetryStatus() : [])];
      }
      case "message_start":
        if (event.message.role === "assistant") {
          this.resetToolResponse();
          const stopped =
            !event.message.id || event.message.id !== this.assistantMessageId
              ? this.stopActiveAssistantResponse(
                  this.assistantResponseStartedAt !== undefined
                    ? (event.message.timestamp ?? Date.now())
                    : undefined,
                )
              : [];
          // 同一轮里 Pi 会连续写多条 assistant（工具来回、插件 custom_message）。
          // 上一条正文留下的 streaming 行会让 flushAssistant 把后面的正文全部丢掉。
          if (!event.message.id || event.message.id !== this.assistantMessageId) {
            this.streamingTextRowId = null;
            this.streamingReasoningRowId = null;
            this.assistantResponseRowIds.clear();
          }
          this.assistantMessageId = event.message.id;
          this.assistantResponseId =
            event.message.id ??
            (this.replaying ? undefined : `response:${this.turnId}:${this.nextRowId}`);
          this.responseTtftMs = undefined;
          this.completedAssistantResponse = undefined;
          // 一次模型调用的开始：首 token 等待从这里起算。Pi 的 timestamp 是请求
          // 发出时刻；legacy 消息没有它，退回收到事件的本机时钟。重放不打点：
          // jsonl 里的 message_start 是合成的，拿重放时刻起算会和后面的 live 增量错配。
          this.assistantResponseOpen = true;
          if (!this.replaying) {
            this.requestStartedAt = event.message.timestamp ?? Date.now();
            this.firstTokenAt = undefined;
            this.assistantResponseStartedAt = this.requestStartedAt;
          } else {
            this.assistantResponseStartedAt = undefined;
          }
          return stopped;
        }
        return event.message.role === "user"
          ? this.appendUser(
              messageText(event.message.content),
              event.message.id,
              event.message.picodeInput,
            )
          : this.appendCustomMessageEvent(event);
      case "message_update": {
        const delta = event.assistantMessageEvent;
        const hasOutput =
          ((delta.type === "text_delta" ||
            delta.type === "thinking_delta" ||
            delta.type === "toolcall_delta") &&
            delta.delta.length > 0) ||
          ((delta.type === "toolcall_start" || delta.type === "toolcall_delta") &&
            Boolean(delta.id?.trim() || delta.toolName?.trim())) ||
          (delta.type === "toolcall_end" &&
            Boolean(delta.toolCall?.id.trim() || delta.toolCall?.name.trim()));
        // 保留既有聚合的事件打点，步骤展示单独等待首个有效内容。
        if (
          !this.replaying &&
          this.firstTokenAt === undefined &&
          (delta.type === "text_delta" ||
            delta.type === "thinking_delta" ||
            delta.type === "toolcall_start" ||
            delta.type === "toolcall_delta")
        ) {
          this.firstTokenAt = Date.now();
        }
        const firstOutput = hasOutput && this.freezeAssistantResponseTtft(this.stamp ?? Date.now());
        const streamed = this.stream(delta);
        // 已创建的空行也须立即收到同一测量，且 upsert 不能覆盖本次内容增量。
        const output = firstOutput ? this.projectAssistantResponseTtft(streamed) : streamed;
        // Pi 到 message_end 才通知重试成功；首个真实输出就应恢复运行提示，失败记录仍留到请求成功。
        return [...output, ...(hasOutput ? this.clearRetryStatus() : [])];
      }
      case "tool_execution_start":
        return this.toolStart(event);
      case "tool_execution_update":
        return this.toolUpdate(event);
      case "tool_interaction_accepted": {
        const row=this.findToolRow(this.executingToolRowId.get(event.toolCallId) ?? this.toolRowId.get(this.canonicalToolId(event.toolCallId)));
        if(!row||row.interactionSummary||row.status!=="running")return [];
        return [{op:"row.upserted",row:{...row,interactionSummary:event.summary}}];
      }
      case "tool_execution_end":
        return this.toolEnd(event);
      case "compaction_start":
        return this.compactStart();
      case "compaction_end":
        return this.compactEnd(event);
      case "branch_summary":
        return [
          {
            op: "row.appended",
            row: {
              ...this.base(this.turnId || "branch"),
              kind: "timelineMarker",
              lane: "turnTailBoundary",
              marker: { type: "branchSummary", summary: event.summary, status: "done" },
            },
          },
        ];
      case "extension_output":
        if (!event.text.trim()) return [];
        return [
          {
            op: "row.appended",
            row: {
              ...this.base(this.turnId || "extension"),
              kind: "timelineMarker",
              lane: "turnTailBoundary",
              marker: { type: "extensionOutput", command: event.command, text: event.text },
            },
          },
        ];
      case "extension_error":
        return this.applyState({
          control: {
            ...this.snapshot.control,
            lastError: {
              code: "fault.extension",
              message: event.error,
              recoverable: true,
              at: Date.now(),
              source: "runtime" as const,
            },
          },
        });
      default:
        return [];
    }
  }

  private base(turnId = this.turnId || "turn") {
    const rowId = this.nextRowId++;
    return {
      rowId,
      turnId,
      entityId: `row:${rowId}`,
      productTurnId: this.productTurnId || turnId,
      createdAt: this.stamp ?? Date.now(),
      createdAtSeq: rowId,
    };
  }

  private clearRetryStatus(): ConversationDelta[] {
    return this.snapshot.control.apiRetry
      ? [{ op: "state.updated", patch: { control: { ...this.snapshot.control, apiRetry: null } } }]
      : [];
  }

  private noteRetry(
    event: Extract<PiHostEvent, { type: "auto_retry_start" }>,
  ): ConversationDelta[] {
    const presented = presentModelError(event.errorMessage);
    this.retryFailures = [
      ...this.retryFailures,
      { attempt: event.attempt, message: presented.message },
    ].slice(-20);
    return [
      {
        op: "state.updated",
        patch: {
          control: {
            ...this.snapshot.control,
            // 展示层把 maxAttempts 当成「含首次请求」。Pi 这里给的是重试上限。
            apiRetry: {
              attempt: event.attempt,
              maxAttempts: event.maxAttempts + 1,
              nextRetryAt: Date.now() + Math.max(0, event.delayMs),
              reasonCode: presented.message,
              failures: this.retryFailures,
            },
          },
        },
      },
    ];
  }

  private startTurn(at?: number): ConversationDelta[] {
    this.resetToolResponse();
    // Pi 重试会再发 agent_start。上一轮还在跑时不能再开一条「工作中」。
    if (this.snapshot.control.phase === "running" && this.turnId) {
      // 重试的下一次请求不能把用户已经按过的停止清掉。
      if (!this.stopRequested) this.aborted = false;
      this.streamingTextRowId = null;
      this.streamingReasoningRowId = null;
      this.assistantMessageId = undefined;
      this.assistantResponseId = undefined;
      this.responseTtftMs = undefined;
      return [];
    }
    this.pendingError = undefined;
    this.retryFailures = [];
    this.stopRequested = false;
    this.aborted = false;
    this.turnId = `turn:${this.nextRowId}`;
    this.productTurnId = this.turnId;
    this.turnHasUserInput = false;
    this.streamingTextRowId = null;
    this.streamingReasoningRowId = null;
    this.assistantMessageId = undefined;
    this.assistantResponseId = undefined;
    this.responseTtftMs = undefined;
    this.turnUsage = undefined;
    this.requestStartedAt = undefined;
    this.assistantResponseStartedAt = undefined;
    this.completedAssistantResponse = undefined;
    this.firstTokenAt = undefined;
    this.assistantResponseOpen = false;
    this.assistantResponseRowIds.clear();
    const startedAt = at ?? Date.now();
    const header: ConversationRow = {
      ...this.base(this.turnId),
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state: "running",
      startedAt,
    };
    return [
      { op: "row.appended", row: header },
      {
        op: "state.updated",
        patch: {
          // 开轮就计一轮。重试再发的 agent_start 在上面已早退，不会重复计。
          usage: {
            ...this.snapshot.usage,
            cumulative: {
              ...this.snapshot.usage.cumulative,
              turns: this.snapshot.usage.cumulative.turns + 1,
            },
          },
          control: {
            phase: "running",
            sessionEnded: false,
            canStop: true,
            stopState: "stoppable",
            stopTargetKind: "assistant",
            activeWorks: [
              {
                kind: "primaryTurn",
                startedAt,
                ...(this.workId ? { foregroundExecutionId: this.workId } : {}),
              },
            ],
            lastError: null,
            apiRetry: null,
          },
          availability: emptyAvailability(true),
          // control 尚未提交；路由按这一批的新相位派生，避免实时和冷恢复落后一拍。
          inputRouting: this.routing(this.snapshot.queue, true),
        },
      },
    ];
  }

  noteUserAttachments(
    attachments: Extract<ConversationRow, { kind: "userInput" }>["attachments"],
  ): void {
    this.pendingUserAttachments = attachments?.length ? attachments : undefined;
  }

  private completeWorkSegments(
    segments: readonly TurnWorkSegment[],
    endedAt: number,
  ): TurnWorkSegment[] {
    return segments.map((segment, index) =>
      index === segments.length - 1 && segment.endedAt === undefined
        ? {
            ...segment,
            endedAt,
            activeMs: Math.max(0, endedAt - segment.startedAt),
          }
        : segment,
    );
  }

  private openGuidedWorkSegment(
    turnId: string,
    triggerEntityId: string,
    startedAt: number,
  ): ConversationDelta[] {
    const header = this.snapshot.rows.window.find(
      (candidate): candidate is TurnHeaderRow =>
        candidate.kind === "turnHeader" && candidate.turnId === turnId,
    );
    if (!header || header.executionKind === "controlOnly") return [];
    const existingSegments: TurnWorkSegment[] = header.workSegments ?? [
      {
        segmentId: `${header.turnId}:initial`,
        startedAt: header.startedAt,
      },
    ];
    const workSegments: TurnWorkSegment[] = [
      ...this.completeWorkSegments(existingSegments, startedAt),
      {
        segmentId: triggerEntityId,
        triggerEntityId,
        startedAt,
      },
    ];
    return [{ op: "row.upserted", row: { ...header, workSegments } }];
  }

  private appendUser(
    text: string,
    messageId?: string,
    identity?: PiInputIdentity,
  ): ConversationDelta[] {
    const attachments = identity ? identity.attachments : this.pendingUserAttachments;
    this.pendingUserAttachments = undefined;
    text = visibleUserText(text);
    if (!text && !attachments?.length && this.snapshot.control.phase === "draft") return [];
    // 只有当前轮已开启且消费过首条用户输入后再次消费的 user 消息才是中途引导；
    // 这样既对齐 live 与 JSONL 冷重放语义，又避免新开轮被误标 guided。
    const guided = Boolean(this.turnId && this.turnHasUserInput);
    const turnId = this.turnId || `turn:${this.nextRowId}`;
    const row: ConversationRow = {
      ...this.base(turnId),
      kind: "userInput",
      text,
      origin: "realUser",
      ...(guided ? { guided: true as const } : {}),
      ...(identity
        ? { sourceCommandId: identity.sourceCommandId, clientId: identity.clientId }
        : {}),
      ...(attachments?.length ? { attachments } : {}),
    };
    if (messageId) row.entityId = messageId;
    if (this.turnId) this.turnHasUserInput = true;
    const deltas: ConversationDelta[] = [];
    if (guided) {
      deltas.push(
        ...this.openGuidedWorkSegment(
          turnId,
          row.entityId ?? `row:${row.rowId}`,
          this.stamp ?? row.createdAt,
        ),
      );
    }
    deltas.push({ op: "row.appended", row });
    const queue = this.snapshot.queue;
    const remaining = identity
      ? queue.items.filter(
          (item) =>
            item.sourceCommandId !== identity.sourceCommandId ||
            item.clientId !== identity.clientId,
        )
      : queue.items;
    // pending 与正式正文必须同批交接；单独发布 queue 会让已接受输入短暂消失。
    if (remaining.length !== queue.items.length) {
      const nextQueue = { ...queue, items: remaining };
      deltas.push({
        op: "state.updated",
        patch: { queue: nextQueue, inputRouting: this.routing(nextQueue) },
      });
    }
    // 历史重放不能先把首条原文推进侧栏。这一帧会把已经总结好的标题闪回原文，
    // 随后的 session_info 名字再改回来。重放结束后由 jsonl 摘要一次写入。
    if (this.replaying) return deltas;
    const compact = text.trim().replace(/\s+/gu, " ");
    const current = this.snapshot.meta;
    const replaceCommandTitle =
      current.titleSource === "generated" && isControlCommandTitle(current.title);
    if (
      compact &&
      !isControlCommandTitle(compact) &&
      (current.titleSource === "default" || !current.title || replaceCommandTitle)
    ) {
      deltas.push({
        op: "state.updated",
        patch: {
          meta: {
            title: compact.length > 60 ? `${compact.slice(0, 59)}…` : compact,
            titleSource: "generated",
          },
        },
      });
    }
    return deltas;
  }

  private stream(delta: PiAssistantDelta): ConversationDelta[] {
    const paths = DELIVERY_PROFILES[this.profile].streamPaths;
    if (delta.type === "text_delta") {
      return this.appendStream("text", delta.delta ?? "", paths.text, "assistantText");
    }
    if (delta.type === "thinking_delta") {
      return this.appendStream("text", delta.delta ?? "", paths.text, "reasoning");
    }
    if (delta.type === "text_end" || delta.type === "thinking_end") {
      const rowId =
        delta.type === "text_end" ? this.streamingTextRowId : this.streamingReasoningRowId;
      if (rowId == null) return [];
      const row = this.snapshot.rows.window.find((item) => item.rowId === rowId);
      if (!row || (row.kind !== "assistantText" && row.kind !== "reasoning")) return [];
      const durationMs =
        delta.type === "thinking_end" && row.kind === "reasoning"
          ? Math.max(0, (this.stamp ?? Date.now()) - row.createdAt)
          : undefined;
      return [
        {
          op: "row.upserted",
          row: {
            ...row,
            state: "complete",
            ...(durationMs !== undefined && durationMs > 0 ? { durationMs } : {}),
          },
        },
      ];
    }
    if (delta.type === "toolcall_start") {
      if (!delta.id) return [];
      this.streamingToolId = delta.id;
      this.toolArgs.set(delta.id, "");
      if (!delta.toolName) return [];
      return this.ensureToolRow(delta.id, delta.toolName, "inputStreaming", "");
    }
    if (delta.type === "toolcall_delta") {
      // 片段没有 id。追加到最后一个 key 会把这次 edit 拼进上一个工具。
      const id = this.streamingToolId;
      if (!id) return [];
      const next = (this.toolArgs.get(id) ?? "") + (delta.delta ?? "");
      this.toolArgs.set(id, next);
      const rowId = this.toolRowId.get(id);
      if (rowId == null) return [];
      if (DELIVERY_PROFILES[this.profile].streamPaths.inputText) {
        return [{ op: "row.delta", rowId, path: "inputText", append: delta.delta ?? "" }];
      }
      return [];
    }
    if (delta.type === "toolcall_end" && delta.toolCall) {
      const inputText =
        typeof delta.toolCall.arguments === "string"
          ? delta.toolCall.arguments
          : JSON.stringify(delta.toolCall.arguments ?? {});
      this.streamingToolId = null;
      this.toolArgs.set(delta.toolCall.id, inputText);
      return this.ensureToolRow(
        delta.toolCall.id,
        delta.toolCall.name,
        "inputStreaming",
        inputText,
        true,
      );
    }
    return [];
  }

  private appendStream(
    path: "text",
    append: string,
    stream: boolean,
    kind: "assistantText" | "reasoning",
  ): ConversationDelta[] {
    const currentId =
      kind === "assistantText" ? this.streamingTextRowId : this.streamingReasoningRowId;
    if (currentId == null) {
      const ttftMs = this.responseTtftMs;
      const responseFields = {
        ...(ttftMs !== undefined ? { assistantResponseTtftMs: ttftMs } : {}),
        ...(this.assistantResponseId ? { assistantResponseId: this.assistantResponseId } : {}),
        ...(this.assistantResponseStartedAt !== undefined
          ? { assistantResponseStartedAt: this.assistantResponseStartedAt }
          : {}),
      };
      const row: ConversationRow =
        kind === "assistantText"
          ? {
              ...this.base(),
              kind,
              text: stream ? append : "",
              state: "streaming",
              ...responseFields,
            }
          : {
              ...this.base(),
              kind,
              text: stream ? append : "",
              state: "streaming",
              ...responseFields,
            };
      if (kind === "assistantText" && this.assistantMessageId)
        row.entityId = this.assistantMessageId;
      this.trackAssistantResponseRow(row);
      if (kind === "assistantText") this.streamingTextRowId = row.rowId;
      else this.streamingReasoningRowId = row.rowId;
      if (!stream) {
        return [{ op: "row.appended", row: { ...row, text: append, state: "streaming" } }];
      }
      return [{ op: "row.appended", row }];
    }
    if (stream) return [{ op: "row.delta", rowId: currentId, path, append }];
    const row = this.snapshot.rows.window.find((item) => item.rowId === currentId);
    if (!row || (row.kind !== "assistantText" && row.kind !== "reasoning")) return [];
    return [{ op: "row.upserted", row: { ...row, text: row.text + append } }];
  }

  private trackAssistantResponseRow(row: ConversationRow): void {
    if (
      this.assistantResponseOpen &&
      (row.kind === "assistantText" || row.kind === "reasoning" || row.kind === "toolCall") &&
      row.assistantResponseId === this.assistantResponseId
    ) {
      this.assistantResponseRowIds.add(row.rowId);
    }
  }

  private freezeAssistantResponseTtft(at: number): boolean {
    if (
      this.replaying ||
      !this.assistantResponseOpen ||
      this.assistantResponseStartedAt === undefined ||
      this.responseTtftMs !== undefined
    ) {
      return false;
    }
    this.responseTtftMs = Math.max(0, at - this.assistantResponseStartedAt);
    return true;
  }

  private projectAssistantResponseTtft(deltas: ConversationDelta[]): ConversationDelta[] {
    const ttftMs = this.responseTtftMs;
    if (ttftMs === undefined) return deltas;
    const updated = new Set<number>();
    const result: ConversationDelta[] = [];
    // 先 upsert 旧行，再应用 row.delta，避免将刚到的内容覆盖回旧值。
    for (const delta of deltas) {
      if (delta.op === "row.appended" || delta.op === "row.upserted") {
        updated.add(delta.row.rowId);
      }
    }
    for (const rowId of this.assistantResponseRowIds) {
      if (updated.has(rowId)) continue;
      const index = this.rowIndexById.get(rowId);
      const row = index === undefined ? undefined : this.snapshot.rows.window[index];
      if (
        row &&
        (row.kind === "assistantText" || row.kind === "reasoning" || row.kind === "toolCall")
      ) {
        result.push({ op: "row.upserted", row: { ...row, assistantResponseTtftMs: ttftMs } });
      }
    }
    return [
      ...result,
      ...deltas.map((delta): ConversationDelta => {
        if (
          (delta.op === "row.appended" || delta.op === "row.upserted") &&
          (delta.row.kind === "assistantText" ||
            delta.row.kind === "reasoning" ||
            delta.row.kind === "toolCall")
        ) {
          return { ...delta, row: { ...delta.row, assistantResponseTtftMs: ttftMs } };
        }
        return delta;
      }),
    ];
  }

  private finishAssistantResponse(
    deltas: ConversationDelta[],
    responseId: string | undefined,
    activeRowIds: ReadonlySet<number>,
    durationMs: number | undefined,
    ttftMs = this.responseTtftMs,
  ): ConversationDelta[] {
    const candidateIds = new Set(activeRowIds);
    const isTarget = (
      row: ConversationRow,
    ): row is Extract<ConversationRow, { kind: "assistantText" | "reasoning" | "toolCall" }> =>
      (row.kind === "assistantText" || row.kind === "reasoning" || row.kind === "toolCall") &&
      (responseId === undefined
        ? candidateIds.has(row.rowId)
        : row.assistantResponseId === responseId ||
          (row.assistantResponseId === undefined && candidateIds.has(row.rowId)));
    const finish = (
      row: Extract<ConversationRow, { kind: "assistantText" | "reasoning" | "toolCall" }>,
    ) => {
      if (
        row.assistantResponseStartedAt === undefined &&
        (durationMs === undefined || row.assistantResponseDurationMs === durationMs) &&
        (ttftMs === undefined || row.assistantResponseTtftMs === ttftMs)
      ) {
        return row;
      }
      const next = { ...row };
      delete next.assistantResponseStartedAt;
      if (durationMs !== undefined) next.assistantResponseDurationMs = durationMs;
      if (ttftMs !== undefined) next.assistantResponseTtftMs = ttftMs;
      return next;
    };
    for (const delta of deltas) {
      if ((delta.op === "row.appended" || delta.op === "row.upserted") && isTarget(delta.row)) {
        candidateIds.add(delta.row.rowId);
      }
    }
    const updatedIds = new Set<number>();
    const result = deltas.map((delta) => {
      if ((delta.op !== "row.appended" && delta.op !== "row.upserted") || !isTarget(delta.row)) {
        return delta;
      }
      const next = finish(delta.row);
      updatedIds.add(delta.row.rowId);
      return next === delta.row ? delta : { ...delta, row: next };
    });
    for (const rowId of candidateIds) {
      if (updatedIds.has(rowId)) continue;
      const rowIndex = this.rowIndexById.get(rowId);
      const row = rowIndex === undefined ? undefined : this.snapshot.rows.window[rowIndex];
      if (!row || !isTarget(row)) continue;
      const next = finish(row);
      if (next !== row) result.push({ op: "row.upserted", row: next });
    }
    return result;
  }

  private stopActiveAssistantResponse(
    endedAt?: number,
    pendingDeltas: ConversationDelta[] = [],
  ): ConversationDelta[] {
    const activeRowIds = new Set(this.assistantResponseRowIds);
    if (this.streamingTextRowId !== null) activeRowIds.add(this.streamingTextRowId);
    if (this.streamingReasoningRowId !== null) activeRowIds.add(this.streamingReasoningRowId);
    const responseDurationMs =
      this.assistantResponseStartedAt !== undefined && endedAt !== undefined
        ? Math.max(0, endedAt - this.assistantResponseStartedAt)
        : undefined;
    const deltas = this.finishAssistantResponse(
      pendingDeltas,
      this.assistantResponseId,
      activeRowIds,
      responseDurationMs,
    );
    if (this.assistantResponseId && responseDurationMs !== undefined) {
      this.completedAssistantResponse = {
        id: this.assistantResponseId,
        durationMs: responseDurationMs,
      };
    }
    this.assistantResponseStartedAt = undefined;
    return deltas;
  }

  /**
   * 工具 / 扩展注入的 custom message（`pi.sendMessage`）。后台子代理的结果走这条路。
   *
   * 口径必须与 `jsonl-history.ts` 的回放一致：那里把 `display !== false` 的 custom_message
   * 带 customType 与 details 重放成同一事件，实时与重载后才会长得一样。
   * `display: false`（如 ui-design 的提醒）只进上下文，不占画面。
   *
   * 后台子代理的 details 带 `{agent, status, childSessionId, text}`，落成
   * `subagentSettlement` 让 UI 把这条通知画成工具卡；其它 custom message 照旧只是正文行。
   */
  private appendCustomMessageEvent(
    event: Extract<PiHostEvent, { type: "message_start" }>,
  ): ConversationDelta[] {
    // display:false 的历史隐藏消息（含已移除的 Goal 续轮）只进上下文，不占画面。
    if (event.message.role !== "custom" || event.message.display === false) return [];
    const text = messageText(event.message.content).trim();
    if (!text) return [];
    const settlement = parseSubagentSettlement(event.message.details);
    const row: ConversationRow = {
      ...this.base(),
      kind: "assistantText",
      text,
      state: "complete",
      ...(settlement ? { subagentSettlement: settlement } : {}),
    };
    if (event.message.id) row.entityId = event.message.id;
    return [{ op: "row.appended", row }];
  }

  private ensureToolRow(
    toolCallId: string,
    toolName: string,
    status: ToolCallRow["status"],
    inputText: string,
    replace = false,
    executionStartedAt?: number,
  ): ConversationDelta[] {
    const ttftMs = this.responseTtftMs;
    const previous = this.findToolRow(this.toolRowId.get(toolCallId));
    const existing = previous?.rowId;
    const row: ToolCallRow = {
      // startedAt 保持工具行初次创建时刻，供既有累计 toolMs 统计；执行起点另存。
      ...(previous ?? { ...this.base(), startedAt: this.stamp ?? Date.now() }),
      ...(executionStartedAt === undefined ? {} : { executionStartedAt }),
      // 已有工具可能晚于下一次模型请求执行，不能重绑当前 response。
      ...(existing == null
        ? {
            ...(ttftMs !== undefined ? { assistantResponseTtftMs: ttftMs } : {}),
            ...(this.assistantResponseId ? { assistantResponseId: this.assistantResponseId } : {}),
            ...(this.persistedAssistantTools?.callIds.has(toolCallId)
              ? { assistantTranscriptMessageId: this.persistedAssistantTools.entryId }
              : {}),
            ...(this.assistantResponseStartedAt !== undefined
              ? { assistantResponseStartedAt: this.assistantResponseStartedAt }
              : {}),
            ...(this.completedAssistantResponse &&
            this.completedAssistantResponse.id === this.assistantResponseId
              ? { assistantResponseDurationMs: this.completedAssistantResponse.durationMs }
              : {}),
          }
        : {}),
      kind: "toolCall",
      toolCallId,
      toolName: this.toolPresentationName(toolName, previous),
      status,
      inputText,
      ...(this.workId ? { workId: this.workId } : {}),
    };
    this.trackAssistantResponseRow(row);
    if (existing == null) {
      this.toolRowId.set(toolCallId, row.rowId);
      return [{ op: "row.appended", row }];
    }
    return replace || existing != null
      ? [{ op: "row.upserted", row: { ...row, rowId: existing } }]
      : [];
  }

  private resetToolResponse(): void {
    this.streamingToolId = null;
    this.toolRowId.clear();
    this.toolArgs.clear();
    this.finalizedToolIds = undefined;
    this.persistedAssistantTools = undefined;
  }

  private findToolRow(rowId: number | undefined): ToolCallRow | undefined {
    const index = rowId === undefined ? undefined : this.rowIndexById.get(rowId);
    const row = index === undefined ? undefined : this.snapshot.rows.window[index];
    return row?.kind === "toolCall" ? row : undefined;
  }

  private toolPresentationName(toolName: string, row?: ToolCallRow): string {
    return row?.toolName === ASK_TOOL_PRESENTATION
      ? ASK_TOOL_PRESENTATION
      : mapPiToolName(toolName, this.viaRegistry);
  }

  private executingAskToolRow(toolCallId: string): ToolCallRow | undefined {
    const exact = this.executingToolRowId.get(toolCallId);
    if (exact !== undefined) return this.findToolRow(exact);
    // 执行事件的原始 ID 和行上的规范 ID 可能不同，只补找唯一的在途行。
    // 当前响应的索引可能已有一个复用 ID 的流式行，不能用它推断实际执行归属。
    let match: ToolCallRow | undefined;
    for (const rowId of this.executingToolRowId.values()) {
      const row = this.findToolRow(rowId);
      if (row?.toolCallId !== toolCallId) continue;
      if (match && match.rowId !== row.rowId) return undefined;
      match = row;
    }
    return match;
  }

  /** 完整 ID 只允许匹配本响应中唯一的短 ID，不能将两个完整 ID 合并。 */
  private shortToolId(toolCallId: string): string | undefined {
    const separator = toolCallId.lastIndexOf("|");
    if (separator < 0) return undefined;
    const leaf = toolCallId.slice(separator + 1);
    if (!leaf || this.finalizedToolIds?.has(leaf)) return undefined;
    if (this.finalizedToolIds && [...this.finalizedToolIds].some(
      (id) => id !== toolCallId && id.endsWith(`|${leaf}`),
    )) return undefined;
    return leaf;
  }

  private normalizeToolRow(toolCallId: string): ToolCallRow | undefined {
    const shortId = this.shortToolId(toolCallId);
    if (!shortId) return undefined;
    const row = this.findToolRow(this.toolRowId.get(shortId));
    if (!row || row.toolCallId !== shortId) return undefined;
    this.toolRowId.set(toolCallId, row.rowId);
    const args = this.toolArgs.get(shortId);
    if (args !== undefined) this.toolArgs.set(toolCallId, args);
    this.toolArgs.delete(shortId);
    return { ...row, toolCallId };
  }

  private canonicalToolId(toolCallId: string): string {
    const exact = this.findToolRow(this.toolRowId.get(toolCallId));
    if (exact) return exact.toolCallId ?? toolCallId;
    const shortId = this.shortToolId(toolCallId);
    const short = shortId && this.findToolRow(this.toolRowId.get(shortId));
    return short && short.toolCallId === shortId ? shortId : toolCallId;
  }

  /** 执行事件的 args 可能比流式参数短。短的那份会把完整 edit 盖掉，底部就只剩最后一小段。 */
  private rememberArgs(id: string, incoming: unknown): string {
    const previous = this.toolArgs.get(id) ?? "";
    if (incoming === undefined) return previous;
    const next = typeof incoming === "string" ? incoming : JSON.stringify(incoming);
    const chosen = next.length >= previous.length ? next : previous;
    if (chosen) this.toolArgs.set(id, chosen);
    return this.toolArgs.get(id) ?? "";
  }

  private toolStart(
    event: Extract<PiHostEvent, { type: "tool_execution_start" }>,
  ): ConversationDelta[] {
    // 执行 id 常是 `call-…|fc_…`，流式 id 只是后半。对不上就会另起一行，完整 edit 留在还没 success 的那行里，汇总就只看到最后一小段。
    const id = this.canonicalToolId(event.toolCallId);
    const inputText = this.rememberArgs(id, event.args);
    const startedAt = this.stamp ?? Date.now();
    const deltas = this.ensureToolRow(id, event.toolName, "running", inputText, true, startedAt);
    const row = deltas[0];
    if (row?.op === "row.upserted" || row?.op === "row.appended") {
      this.executingToolRowId.set(event.toolCallId, row.row.rowId);
    }
    return deltas;
  }

  private toolUpdate(
    event: Extract<PiHostEvent, { type: "tool_execution_update" }>,
  ): ConversationDelta[] {
    const rowId = this.executingToolRowId.get(event.toolCallId) ??
      this.toolRowId.get(this.canonicalToolId(event.toolCallId));
    const row = this.findToolRow(rowId);
    if (!row) return [];
    const text = toolResultText(event.partialResult);
    const profile = DELIVERY_PROFILES[this.profile];
    const next: ToolCallRow = {
      ...row,
      outputPreview: text
        ? {
            text: text.slice(0, 4096),
            fullText: text.slice(0, 4096),
            totalLines: text.split("\n").length,
            totalBytes: text.length,
            linesEstimated: false,
          }
        : row.outputPreview,
      progress:
        profile.toolProgress && text
          ? { bytes: text.length, previewLine: text.slice(0, 200), updatedAt: Date.now() }
          : undefined,
    };
    return [{ op: "row.upserted", row: next }];
  }

  private toolEnd(
    event: Extract<PiHostEvent, { type: "tool_execution_end" }>,
  ): ConversationDelta[] {
    const executingRow = this.executingToolRowId.get(event.toolCallId);
    this.executingToolRowId.delete(event.toolCallId);
    const resolvedId = this.canonicalToolId(event.toolCallId);
    const rowId = executingRow ?? this.toolRowId.get(resolvedId);
    const row = this.findToolRow(rowId);
    const id = row?.toolCallId ?? resolvedId;
    const isCurrentResponse = rowId === undefined || this.toolRowId.get(id) === rowId;
    const inputText = (isCurrentResponse ? this.toolArgs.get(id) : undefined) || row?.inputText || "";
    const settled = this.settledInteractionDeltas(id, event.toolCallId);
    if (rowId == null) {
      return [
        ...this.ensureToolRow(id, event.toolName, event.isError ? "error" : "success", inputText),
        ...settled,
      ];
    }
    if (!row) return settled;
    const text = toolResultText(event.result);
    const details = event.result?.details;
    const mapped = event.askQuestions
      ? ASK_TOOL_PRESENTATION
      : this.toolPresentationName(event.toolName, row);
    const display =
      mapped === "Edit" || mapped === "Write"
        ? editDisplay(details, toolInputPath(inputText))
        : mapped === "Bash"
          ? bashDisplay(text, details)
          : undefined;
    const next: ToolCallRow = {
      ...row,
      toolName: mapped,
      ...(row.interactionSummary?{interactionSummary:{...row.interactionSummary,delivery:this.aborted||event.isError?"failed" as const:"returned" as const}}:{}),
      ...(event.askQuestions ? { input: { questions: event.askQuestions } } : {}),
      status: this.aborted ? "cancelled" : event.isError ? "error" : "success",
      output: {
        text,
        ...(display
          ? { display: display as NonNullable<NonNullable<ToolCallRow["output"]>["display"]> }
          : {}),
      },
      ...(event.isError ? { error: { code: "tool.error", message: text || "tool failed" } } : {}),
      // 工具自报的后台派发（`picode_subagent` 的 details）：UI 靠它显示角标，
      // 也靠它区分“这行还在阻塞 turn”与“已经交给后台了”。
      ...(isBackgroundToolResult(details) ? { backgrounded: true as const } : {}),
      outputPreview: undefined,
      progress: undefined,
      endedAt: this.stamp ?? Date.now(),
    };
    // 工具耗时只在两端都有可靠时间时累加：重放 jsonl 时 start/end 共用同一个
    // 落盘时间戳，相减为 0，历史会话的工具用时会偏低。宁可为 0 也不拿墙钟估。
    // 终态之后不会再需要完整参数：row.inputText 已经持有它。留着等于每次工具调用
    // （尤其 Write/Edit 的大文件）在会话里多存一份，且只随 reload 释放。
    if (isCurrentResponse) this.toolArgs.delete(id);
    const toolMs =
      row.startedAt === undefined ? 0 : Math.max(0, (this.stamp ?? Date.now()) - row.startedAt);
    return [
      { op: "row.upserted", row: next },
      ...settled,
      ...(toolMs === 0 ? [] : this.addCumulativeUsage({ toolMs })),
    ];
  }

  /** 工具终态只结算相同调用的交互。无调用 ID 的问卷由 ExtensionUiHost 独立结算。 */
  private settledInteractionDeltas(toolCallId: string, rawToolCallId: string): ConversationDelta[] {
    if (this.replaying) return [];
    const remaining = this.snapshot.pendingInteractions.filter(({ payload }) =>
      (payload.kind !== "permission" && payload.kind !== "userInput") ||
      (payload.toolCallId !== toolCallId && payload.toolCallId !== rawToolCallId),
    );
    if (remaining.length === this.snapshot.pendingInteractions.length) return [];
    return [{ op: "state.updated", patch: { pendingInteractions: remaining } }];
  }

  private hasReviewHoldForTurn(turnId: string): boolean {
    for (const entry of this.activeReviewHolds.values()) {
      if (entry.turnId === turnId) return true;
    }
    return false;
  }

  private hasAnyActiveReviewHold(): boolean {
    return this.activeReviewHolds.size > 0;
  }

  private settleHeldTurnsIfClear(turnIds: readonly string[], at?: number): ConversationDelta[] {
    const uniqueTurns = new Set(turnIds);
    const endedAt = at ?? this.stamp ?? Date.now();
    const deltas: ConversationDelta[] = [];
    for (const turnId of uniqueTurns) {
      if (this.hasReviewHoldForTurn(turnId)) continue;
      for (const row of this.snapshot.rows.window) {
        if (row.kind !== "turnHeader" || row.turnId !== turnId || row.state !== "running") continue;
        deltas.push({
          op: "row.upserted",
          row: {
            ...row,
            state: "completedSuccess",
            endedAt,
            activeMs: Math.max(0, endedAt - row.startedAt),
            ...(row.workSegments
              ? { workSegments: this.completeWorkSegments(row.workSegments, endedAt) }
              : {}),
          },
        });
      }
    }
    if (
      !this.hasAnyActiveReviewHold() &&
      this.snapshot.control.phase !== "running" &&
      this.snapshot.control.canStop
    ) {
      deltas.push({
        op: "state.updated",
        patch: {
          control: {
            ...this.snapshot.control,
            canStop: false,
            stopState: "idle",
            stopTargetKind: "unknown",
            activeWorks: [],
          },
          // 审查挂起结束后必须同步恢复空闲 inputRouting，否则 dismiss/Stop 后仍卡在 enqueue/guide。
          inputRouting: this.routing(this.snapshot.queue, false),
        },
      });
    }
    return deltas;
  }

  private dropPlanReviewIfGone(): void {
    const windowTurnIds = new Set(
      this.snapshot.rows.window
        .filter((row) => row.kind === "turnHeader")
        .map((row) => row.turnId),
    );
    for (const [key, entry] of [...this.activeReviewHolds.entries()]) {
      if (!windowTurnIds.has(entry.turnId)) this.activeReviewHolds.delete(key);
    }
  }

  private compactStart(): ConversationDelta[] {
    const row: ConversationRow = {
      ...this.base(this.turnId || "compact"),
      kind: "timelineMarker",
      // 轮尾，不进「已工作」折叠。否则空闲压缩时分隔线被收起，跑完也看不到。
      lane: "turnTailBoundary",
      marker: { type: "compact", origin: "manual", status: "running" },
    };
    const deltas: ConversationDelta[] = [{ op: "row.appended", row }];
    // 空闲时压缩没有 running 轮次。不打开 canStop，停止键不会出现。
    if (this.snapshot.control.phase !== "running") {
      deltas.push({
        op: "state.updated",
        patch: {
          control: {
            ...this.snapshot.control,
            canStop: true,
            stopState: "stoppable",
            stopTargetKind: "compact",
            activeWorks: [{ kind: "compact", startedAt: Date.now() }],
          },
        },
      });
    }
    return deltas;
  }

  private compactEnd(event: Extract<PiHostEvent, { type: "compaction_end" }>): ConversationDelta[] {
    const presented = event.errorMessage
      ? presentModelError(event.errorMessage.replace(/^Compaction failed:\s*/i, ""))
      : undefined;
    const status: "cancelled" | "success" | "failed" = event.aborted
      ? "cancelled"
      : event.result
        ? "success"
        : "failed";
    const marker = {
      type: "compact" as const,
      origin: "manual" as const,
      status,
      tokensBefore: event.result?.tokensBefore,
      tokensAfter: event.result?.estimatedTokensAfter,
      ...(event.result?.summary ? { summary: event.result.summary } : {}),
      ...(presented ? { error: presented.message } : {}),
    };
    // 只收口这次正在跑的压缩。倒序碰到的任意 marker 可能是模型切换，
    // 盖上去会让失败从时间线上消失。
    const existing = [...this.snapshot.rows.window]
      .reverse()
      .find(
        (item) =>
          item.kind === "timelineMarker" &&
          item.marker.type === "compact" &&
          item.marker.status === "running",
      );
    const deltas: ConversationDelta[] = [
      existing && existing.kind === "timelineMarker"
        ? { op: "row.upserted", row: { ...existing, marker } }
        : {
            op: "row.appended",
            row: {
              ...this.base(this.turnId || "compact"),
              kind: "timelineMarker",
              lane: "turnTailBoundary",
              marker,
            },
          },
    ];
    let control = this.snapshot.control;
    if (control.phase !== "running") {
      control = {
        ...control,
        canStop: false,
        stopState: "idle",
        stopTargetKind: "unknown",
        activeWorks: [],
      };
    }
    if (status === "failed" && presented) {
      control = {
        ...control,
        lastError: {
          code: "fault.compact",
          message: presented.message,
          ...(presented.detail ? { detail: presented.detail } : {}),
          recoverable: true,
          at: Date.now(),
          source: "runtime",
        },
      };
    } else if (
      (status === "success" || status === "cancelled") &&
      control.lastError?.code === "fault.compact"
    ) {
      control = { ...control, lastError: null };
    }
    if (control !== this.snapshot.control) {
      deltas.push({ op: "state.updated", patch: { control } });
    }
    return deltas;
  }

  /**
   * 累加本轮用量并回写到 turnHeader。Pi 的 usage 是原始字段：`input` 是未缓存
   * 输入，与 cacheRead/cacheWrite 互不相交，派生值交给 turn-usage 的纯函数去算。
   */
  private recordTurnUsage(message: {
    usage?: PiMessageUsage;
    durationMs?: number;
    provider?: string;
    model?: string;
  }): ConversationDelta[] {
    const usage = message.usage;
    if (usage === undefined) return [];
    const inputTokens = Math.max(0, usage.input ?? 0);
    const cacheReadTokens = Math.max(0, usage.cacheRead ?? 0);
    const cacheWriteTokens = Math.max(0, usage.cacheWrite ?? 0);
    const outputTokens = Math.max(0, usage.output ?? 0);
    // 失败、中断和 deferred 回填也会走 message_end，而 Pi 这时给的 usage 是全零
    // （仍有 timestamp，但没有 durationMs）。把它们当真实调用会白白拉长分母，
    // 还会让下面「缺一次首 token 就整体丢弃」连带废掉整轮的速度。
    if (inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens === 0) return [];
    const durationMs = message.durationMs;
    // 首 token 等待只能在这里取：下面会把两个打点清掉。
    const ttftMs =
      this.requestStartedAt === undefined || this.firstTokenAt === undefined
        ? undefined
        : Math.max(0, this.firstTokenAt - this.requestStartedAt);
    this.turnUsage = addTurnUsage(this.turnUsage, {
      ...(message.provider === undefined ? {} : { providerId: message.provider }),
      ...(message.model === undefined ? {} : { modelId: message.model }),
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      // legacy 消息和 deferred 结果没有 durationMs。缺了就不写时长，卡片只隐去
      // 吐字速度那一行，token 数和命中率照常显示。
      ...(durationMs === undefined ? {} : { llmDurationMs: Math.max(0, durationMs) }),
      ...(ttftMs === undefined ? {} : { ttftMs }),
    });
    this.requestStartedAt = undefined;
    this.firstTokenAt = undefined;
    return [
      ...this.upsertTurnUsage(),
      // 会话累计量与单轮用量同源同口径：一次产生用量的模型调用算一步。
      // 时间指标只累加真实可得的时长，缺数不拿墙钟估。
      ...this.addCumulativeUsage({
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        steps: 1,
        ...(durationMs === undefined ? {} : { llmMs: Math.max(0, durationMs) }),
        ...(ttftMs === undefined ? {} : { ttftMs, ttftSteps: 1 }),
        // 解码时长是首 token 之后的净输出时间；两个前提缺一不可。
        ...(durationMs === undefined || ttftMs === undefined
          ? {}
          : {
              decodeMs: Math.max(0, durationMs - ttftMs),
              decodeTokens: outputTokens,
            }),
      }),
    ];
  }

  /**
   * 会话累计量。与 turnHeader 的单轮用量分开：它是整个会话的单调累加。
   * 冷恢复不需要额外的种子——回放 jsonl 同样逐条走 message_end，累计自然补齐。
   */
  private addCumulativeUsage(delta: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    turns?: number;
    steps?: number;
    llmMs?: number;
    toolMs?: number;
    ttftMs?: number;
    ttftSteps?: number;
    decodeMs?: number;
    decodeTokens?: number;
  }): ConversationDelta[] {
    const current = this.snapshot.usage.cumulative;
    return this.applyState({
      usage: {
        ...this.snapshot.usage,
        cumulative: {
          inputTokens: current.inputTokens + (delta.inputTokens ?? 0),
          outputTokens: current.outputTokens + (delta.outputTokens ?? 0),
          cacheReadTokens: current.cacheReadTokens + (delta.cacheReadTokens ?? 0),
          cacheWriteTokens: current.cacheWriteTokens + (delta.cacheWriteTokens ?? 0),
          turns: current.turns + (delta.turns ?? 0),
          steps: current.steps + (delta.steps ?? 0),
          llmMs: current.llmMs + (delta.llmMs ?? 0),
          toolMs: current.toolMs + (delta.toolMs ?? 0),
          ttftMs: current.ttftMs + (delta.ttftMs ?? 0),
          ttftSteps: current.ttftSteps + (delta.ttftSteps ?? 0),
          decodeMs: current.decodeMs + (delta.decodeMs ?? 0),
          decodeTokens: current.decodeTokens + (delta.decodeTokens ?? 0),
        },
      },
    });
  }

  private upsertTurnUsage(): ConversationDelta[] {
    // turnId 为空说明还没开轮（message_end 早于 agent_start）；这时没有行可写。
    if (this.turnUsage === undefined || this.turnId === "") return [];
    const header = this.snapshot.rows.window.find(
      (row): row is Extract<ConversationRow, { kind: "turnHeader" }> =>
        row.kind === "turnHeader" && row.turnId === this.turnId,
    );
    if (header === undefined) return [];
    return [{ op: "row.upserted", row: { ...header, usage: this.turnUsage } }];
  }

  private flushAssistant(content: unknown, responseStartedAt?: number): ConversationDelta[] {
    if (this.streamingTextRowId != null || this.streamingReasoningRowId != null) return [];
    let thinking = "";
    let text = "";
    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        if ("thinking" in part && typeof part.thinking === "string") thinking += part.thinking;
        if ("text" in part && typeof part.text === "string") text += part.text;
      }
    }
    const deltas: ConversationDelta[] = [];
    if (thinking) {
      const at = this.stamp ?? Date.now();
      const previous = this.earlierActivityAt(at);
      const durationMs = previous === undefined ? undefined : Math.max(0, at - previous);
      const row: ConversationRow = {
        ...this.base(),
        kind: "reasoning",
        text: thinking,
        state: "complete",
        ...(durationMs !== undefined && durationMs > 0 ? { durationMs } : {}),
        ...(this.assistantResponseId ? { assistantResponseId: this.assistantResponseId } : {}),
        ...(responseStartedAt !== undefined
          ? { assistantResponseStartedAt: responseStartedAt }
          : {}),
      };
      this.streamingReasoningRowId = row.rowId;
      this.trackAssistantResponseRow(row);
      deltas.push({ op: "row.appended", row });
    }
    if (text) {
      const row: ConversationRow = {
        ...this.base(),
        kind: "assistantText",
        text,
        state: "complete",
        ...(this.assistantResponseId ? { assistantResponseId: this.assistantResponseId } : {}),
        ...(responseStartedAt !== undefined
          ? { assistantResponseStartedAt: responseStartedAt }
          : {}),
      };
      if (this.assistantMessageId) row.entityId = this.assistantMessageId;
      this.streamingTextRowId = row.rowId;
      this.trackAssistantResponseRow(row);
      deltas.push({ op: "row.appended", row });
    }
    return deltas;
  }

  /** 这条消息之前最近的活动时间。同一条消息上刚写入的工具不算。 */
  private earlierActivityAt(before: number): number | undefined {
    let best: number | undefined;
    for (const row of this.snapshot.rows.window) {
      if (row.turnId !== this.turnId) continue;
      const stamps: number[] = [];
      if (row.kind === "toolCall") {
        if (row.createdAt < before) stamps.push(row.createdAt);
        if (row.startedAt !== undefined && row.startedAt < before) stamps.push(row.startedAt);
        if (row.endedAt !== undefined && row.endedAt < before) stamps.push(row.endedAt);
      } else if (row.kind === "turnHeader") {
        if (row.startedAt < before) stamps.push(row.startedAt);
      } else if (row.createdAt < before) {
        stamps.push(row.createdAt);
      }
      for (const stamp of stamps) best = best === undefined ? stamp : Math.max(best, stamp);
    }
    return best;
  }

  private settleTurn(at?: number): ConversationDelta[] {
    // agent_end 已经收过口时，紧跟着的 agent_settled 不能把 interrupted 盖成 success。
    if (this.snapshot.control.phase !== "running") return [];
    const endedAt = at ?? Date.now();
    const errorText = this.pendingError;
    this.pendingError = undefined;
    const presented = errorText ? presentModelError(errorText) : undefined;
    if (presented) {
      const attempt = (this.retryFailures.at(-1)?.attempt ?? 0) + 1;
      this.retryFailures = [...this.retryFailures, { attempt, message: presented.message }].slice(
        -20,
      );
    }
    // 模型报错不能收成 completedSuccess。通知和任务列表只看 phase，
    // 收成成功会让失败也走完成提醒。用户中断仍算 interrupted。
    const failed = Boolean(presented) && !this.aborted;
    // 审查还开着。header 继续 running。停止键也留着，避免时间线在工作中、输入框却是发送。
    // 若同轮发生模型失败或用户中断，不再维持审查挂起，避免 control.phase="error" 与 turnHeader="running" 分裂。
    const holdPlanReview = this.hasReviewHoldForTurn(this.turnId) && !this.aborted && !failed;
    if (this.aborted || failed) {
      for (const [key, entry] of [...this.activeReviewHolds.entries()]) {
        if (entry.turnId === this.turnId) this.activeReviewHolds.delete(key);
      }
    }
    const state = this.aborted ? "completedInterrupted" : failed ? "failed" : "completedSuccess";
    const failureLines = this.retryFailures.map(
      (failure) => `${failure.attempt}. ${failure.message}`,
    );
    if (presented?.detail) failureLines.push(presented.detail);
    const detail =
      failureLines.length > 1 || presented?.detail ? failureLines.join("\n") : undefined;
    const deltas: ConversationDelta[] = [];
    for (const row of this.snapshot.rows.window) {
      if (
        !holdPlanReview &&
        row.kind === "turnHeader" &&
        row.turnId === this.turnId &&
        row.state === "running"
      ) {
        deltas.push({
          op: "row.upserted",
          row: {
            ...row,
            state,
            endedAt,
            activeMs: Math.max(0, endedAt - row.startedAt),
            ...(row.workSegments
              ? { workSegments: this.completeWorkSegments(row.workSegments, endedAt) }
              : {}),
          },
        });
      }
      if (row.kind === "assistantText" && row.state === "streaming") {
        deltas.push({
          op: "row.upserted",
          row: { ...row, state: this.aborted ? "interrupted" : "complete" },
        });
      }
      if (row.kind === "reasoning" && row.state === "streaming") {
        deltas.push({
          op: "row.upserted",
          row: { ...row, state: this.aborted ? "interrupted" : "complete" },
        });
      }
      if (
        row.kind === "toolCall" &&
        (row.status === "running" || row.status === "inputStreaming")
      ) {
        deltas.push({
          op: "row.upserted",
          row: { ...row, status: this.aborted ? "cancelled" : "error", endedAt: Date.now() },
        });
      }
    }
    this.streamingTextRowId = null;
    this.streamingReasoningRowId = null;
    deltas.push({
      op: "state.updated",
      patch: {
        control: {
          phase: this.aborted ? "completedInterrupted" : failed ? "error" : "completedSuccess",
          sessionEnded: false,
          canStop: holdPlanReview,
          stopState: holdPlanReview ? "stoppable" : "idle",
          stopTargetKind: holdPlanReview ? "assistant" : "unknown",
          activeWorks: holdPlanReview
            ? [
                {
                  kind: "primaryTurn" as const,
                  startedAt: this.snapshot.control.activeWorks[0]?.startedAt ?? endedAt,
                },
              ]
            : [],
          lastError: presented
            ? {
                code: "fault.model",
                message: presented.message,
                ...(detail ? { detail } : {}),
                recoverable: true,
                at: Date.now(),
                source: "runtime" as const,
              }
            : this.snapshot.control.phase === "running"
              ? null
              : this.snapshot.control.lastError,
          apiRetry: null,
        },
        availability: emptyAvailability(false),
        // 结束增量与 control 同步；仍在等审查时保留入队语义，其余按已结束处理。
        inputRouting: this.routing(this.snapshot.queue, holdPlanReview),
      },
    });
    this.aborted = false;
    this.stopRequested = false;
    this.turnHasUserInput = false;
    return deltas;
  }

  private syncActions(): ConversationDelta[] {
    const running = this.snapshot.control.phase === "running";
    // 子代理结算卡片不是答复：它既不能当分叉/重试的锚点，也不应挂上动作行。
    const assistants = this.snapshot.rows.window.filter(
      (row) => row.kind === "assistantText" && row.state === "complete" && !row.subagentSettlement,
    );
    const latestAssistant = assistants.at(-1);
    const forkRowByTurn = new Map<string, number>();
    for (const row of assistants) forkRowByTurn.set(row.turnId, row.rowId);
    const blocked = running || this.snapshot.pendingInteractions.length > 0;
    const deltas: ConversationDelta[] = [];
    for (const row of this.snapshot.rows.window) {
      if (row.kind === "turnHeader") {
        const next = this.turnHeaderWithFileChanges(row, blocked);
        if (next) deltas.push({ op: "row.upserted", row: next });
        continue;
      }
      if (row.kind !== "userInput" && row.kind !== "assistantText") continue;
      const forkable =
        !running &&
        row.kind === "assistantText" &&
        !row.subagentSettlement &&
        forkRowByTurn.get(row.turnId) === row.rowId;
      const nextActions =
        !running && row.kind === "userInput" && row.origin === "realUser"
          ? { canEdit: true as const, editDisposition: "rewind" as const }
          : forkable && row.rowId === latestAssistant?.rowId
            ? { canRetry: true as const, canFork: true as const }
            : forkable
              ? { canFork: true as const }
              : undefined;
      if (JSON.stringify(row.actions) === JSON.stringify(nextActions)) continue;
      const next = { ...row, actions: nextActions };
      if (!nextActions) delete next.actions;
      deltas.push({ op: "row.upserted", row: next });
    }
    return deltas;
  }

  private turnHeaderWithFileChanges(
    row: Extract<ConversationRow, { kind: "turnHeader" }>,
    blocked: boolean,
  ): ConversationRow | null {
    const summary = summarizeTurnFileChanges(this.snapshot.rows.window, row.turnId);
    const fileChanges = summary
      ? {
          additions: summary.additions,
          deletions: summary.deletions,
          files: summary.files,
          state:
            row.fileChanges?.state === "reverted" ? ("reverted" as const) : ("active" as const),
        }
      : undefined;
    const actions = { ...row.actions };
    if (fileChanges?.state === "active" && row.state !== "running" && !blocked) {
      actions.canRewindFiles = true;
    } else {
      delete actions.canRewindFiles;
    }
    const nextActions = Object.keys(actions).length > 0 ? actions : undefined;
    if (
      JSON.stringify(row.fileChanges) === JSON.stringify(fileChanges) &&
      JSON.stringify(row.actions) === JSON.stringify(nextActions)
    ) {
      return null;
    }
    const next: Extract<ConversationRow, { kind: "turnHeader" }> = {
      ...row,
      ...(nextActions ? { actions: nextActions } : {}),
    };
    if (!nextActions) delete next.actions;
    if (fileChanges) next.fileChanges = fileChanges;
    else delete next.fileChanges;
    return next;
  }
}
