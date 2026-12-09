import {
  userInputQuestionPayloadSchema,
  type UserInputQuestionPayload,
} from "@picode/shared/picode-protocol-v4";
import { readInteractionReceipt } from "./tool-interaction-history.js";
import { NATIVE_ASK_ENTRY } from "./presentation.js";
import type { PiHostEvent, PiMessageUsage } from "./types.js";
import { readPiInputIdentity } from "./pi-input-identity.js";

export type PiJsonlSummary = {
  title: string;
  /** session_info.name 写过的名字。false 时 title 只是首条用户原文的回退。 */
  named: boolean;
  createdAt: number;
  lastActivityAt: number;
  cwd?: string;
  lastAssistantPreview?: string;
  subagentSettlement?: { status: "success" | "failed" | "cancelled"; endedAt: number };
  sessionId?: string;
  /** 分叉来源。Pi 写入的是父会话 jsonl 的绝对路径，旧数据也可能直接是会话 id。 */
  parentSession?: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function linesOf(content: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of content.split(/\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const record = asRecord(parsed);
      if (record) out.push(record);
    } catch {
      // skip malformed jsonl line
    }
  }
  return out;
}

function timeMs(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      const record = asRecord(part);
      return record && typeof record.text === "string" ? record.text : "";
    })
    .join("");
}

/** 单独一条斜杠命令是控制动作，不是用户要办的事。 */
export function isControlCommandTitle(text: string): boolean {
  return /^\/\S+$/u.test(text.trim());
}

const PI_IMAGE_MODEL_HINT =
  /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+\.\d{2} to map to original image\.\]$|^\[Image converted from \S+ to \S+\.\]$/u;

/** 附件正文和 Pi 的图片缩放说明只给模型。气泡、标题、回退原文留用户自己写的字。 */
export function visibleUserText(text: string): string {
  const withoutFiles = text.replace(/\n*<zcode-file>[\s\S]*?<\/zcode-file>/gu, "");
  const kept = withoutFiles
    .split("\n")
    .filter((line) => !PI_IMAGE_MODEL_HINT.test(line.trim()))
    .join("\n")
    .trimEnd();
  return kept.trim().length === 0 ? "" : kept;
}

/**
 * 重放时把 jsonl 里 assistant 消息已经写下的用量和时长搬回去。缺了它们，
 * 重开会话就看不清上一轮的用量。只搬 Pi 已记录的字段，不重算 token。
 */
function replayedUsageFields(
  message: Record<string, unknown>,
  entryTimestamp: number,
): {
  usage?: PiMessageUsage;
  timestamp?: number;
  durationMs?: number;
  recordedDurationMs?: number;
  provider?: string;
  model?: string;
} {
  const numberField = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const usage = asRecord(message.usage);
  const startedAt = numberField(message.timestamp);
  const recordedDurationMs = numberField(message.durationMs);
  // legacy 消息没有 durationMs：用落盘时刻与请求开始时刻回退。这会略微高估
  // （含持久化开销），只用于历史聚合统计，不用于逐行步骤耗时展示。
  const durationMs =
    recordedDurationMs ??
    (startedAt !== undefined && entryTimestamp > 0
      ? Math.max(0, entryTimestamp - startedAt)
      : undefined);
  const input = numberField(usage?.input);
  const output = numberField(usage?.output);
  const cacheRead = numberField(usage?.cacheRead);
  const cacheWrite = numberField(usage?.cacheWrite);
  const totalTokens = numberField(usage?.totalTokens);
  return {
    ...(input === undefined &&
    output === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined
      ? {}
      : {
          usage: {
            ...(input === undefined ? {} : { input }),
            ...(output === undefined ? {} : { output }),
            ...(cacheRead === undefined ? {} : { cacheRead }),
            ...(cacheWrite === undefined ? {} : { cacheWrite }),
            ...(totalTokens === undefined ? {} : { totalTokens }),
          },
        }),
    ...(startedAt === undefined ? {} : { timestamp: startedAt }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(recordedDurationMs === undefined ? {} : { recordedDurationMs }),
    ...(typeof message.provider === "string" ? { provider: message.provider } : {}),
    ...(typeof message.model === "string" ? { model: message.model } : {}),
  };
}

export function clipJsonlText(text: string, max: number): string {
  const compact = text.trim().replace(/\s+/gu, " ");
  if (compact.length <= max) return compact;
  return `${compact.slice(0, max - 1)}…`;
}

function isUserRole(role: unknown): boolean {
  return role === "user";
}

function isAssistantRole(role: unknown): boolean {
  return role === "assistant";
}

function isToolResultRole(role: unknown): boolean {
  return role === "toolResult" || role === "tool";
}

export function toolCallsOf(content: unknown): Array<{ id: string; name: string; args?: unknown }> {
  if (!Array.isArray(content)) return [];
  const calls: Array<{ id: string; name: string; args?: unknown }> = [];
  for (const part of content) {
    const record = asRecord(part);
    if (!record) continue;
    if (record.type !== "toolCall" && record.type !== "tool_call") continue;
    const id = typeof record.id === "string" ? record.id : "";
    const name = typeof record.name === "string" ? record.name : "unknown";
    if (!id) continue;
    calls.push({ id, name, args: record.arguments });
  }
  return calls;
}

function activeEntries(entries: Record<string, unknown>[]) {
  const byId = new Map<string, Record<string, unknown>>();
  let leafId: string | undefined;
  let linked = false;
  let branchGeneration = 0;
  for (const entry of entries) {
    if (typeof entry.id !== "string" || entry.type === "session") continue;
    // 现代树条目显式记录 null 根；旧线性转录可能完全没有 parentId。
    if (entry.parentId === null || typeof entry.parentId === "string") {
      linked = true;
      if (leafId !== undefined && entry.parentId !== leafId) branchGeneration += 1;
    }
    byId.set(entry.id, entry);
    leafId = entry.id;
  }
  if (!leafId || !linked) return { entries, branchGeneration };
  const keep = new Set<string>();
  let current = byId.get(leafId);
  while (current && typeof current.id === "string" && !keep.has(current.id)) {
    keep.add(current.id);
    const parentId = current.parentId;
    current = typeof parentId === "string" ? byId.get(parentId) : undefined;
  }
  return {
    entries: entries.filter(
      (entry) => entry.type === "session" || (typeof entry.id === "string" && keep.has(entry.id)),
    ),
    branchGeneration,
  };
}

type VisibleEditEntry = {
  id?: string;
  type?: string;
  targetId?: string;
  replacement?: { content?: unknown } | null;
  message?: { content?: unknown };
};

/**
 * 非空的 context_edit 改的是画面也要看见的正文。空替换只让模型省略，失败助手仍留在画面上。
 *
 * 必须在 activeEntries() 完成 parentId 链解析之后调用：context_edit 本身是树上正式节点，
 * 后续消息的 parentId 可能指向它；若在 activeEntries() 之前删除它会导致父链断裂、截断更早历史。
 */
export function entriesWithVisibleContextEdits<T extends VisibleEditEntry>(
  entries: readonly T[],
): T[] {
  const edits = new Map<string, unknown>();
  for (const entry of entries) {
    if (entry.type !== "context_edit" || !entry.targetId) continue;
    const replacement = entry.replacement;
    if (!replacement || !("content" in replacement)) continue;
    edits.set(entry.targetId, replacement.content);
  }
  if (edits.size === 0) return [...entries];
  return entries.flatMap((entry) => {
    if (entry.type === "context_edit") return [];
    const content = entry.id ? edits.get(entry.id) : undefined;
    if (content === undefined || !entry.message) return [entry];
    return [{ ...entry, message: { ...entry.message, content } }];
  });
}

const nativeAskQuestionsSchema = userInputQuestionPayloadSchema.array().min(1).max(4);

export function readPiJsonl(
  content: string,
  options?: { settle?: boolean; sessionTitle?: string | null },
): {
  summary: PiJsonlSummary | null;
  events: PiHostEvent[];
  receipts: {interactionId:string;submissionKey:string;digest:string;proofHash:string}[];
  branchGeneration: number;
} {
  const { entries: activeBranchEntries, branchGeneration } = activeEntries(linesOf(content));
  // 紧跟在 activeEntries() 之后应用可见 context_edit：
  // 1) 不破坏 parentId 回溯链；2) 使冷 JSONL 恢复与 live 树重放表现完全一致。
  const entries = entriesWithVisibleContextEdits(
    activeBranchEntries as VisibleEditEntry[],
  ) as Record<string, unknown>[];
  const now = Date.now();
  let firstAt = 0;
  let headerAt = 0;
  let lastMessageAt = 0;
  let cwd: string | undefined;
  let namedTitle: string | undefined;
  let sessionId: string | undefined;
  let parentSession: string | undefined;
  let firstUser = "";
  let lastAssistant = "";
  let subagentSettlement: PiJsonlSummary["subagentSettlement"];
  let subagentTitle = "";
  const events: PiHostEvent[] = [];
  // 调用 ID 可跨响应复用。只在当前分支的本次响应内，将已发布题目交给相同工具结果。
  const toolQuestions = new Map<string, UserInputQuestionPayload[] | undefined>();
  const receipts:{interactionId:string;submissionKey:string;digest:string;proofHash:string}[]=[];
  const interactionTools=new Map<string,string|null>();
  let inTurn = false;
  let turnLastAt = 0;

  const noteAt = (at: number) => {
    if (at > 0) turnLastAt = Math.max(turnLastAt, at);
  };
  const beginTurn = (at: number) => {
    if (inTurn) return;
    turnLastAt = at > 0 ? at : 0;
    events.push(at > 0 ? { type: "agent_start", at } : { type: "agent_start" });
    inTurn = true;
  };
  const endTurn = () => {
    if (!inTurn) return;
    const at = turnLastAt;
    events.push(at > 0 ? { type: "agent_settled", at } : { type: "agent_settled" });
    inTurn = false;
  };

  for (const entry of entries) {
    const type = entry.type;
    const timestamp = timeMs(entry.timestamp, 0);
    if (timestamp > 0 && !firstAt) firstAt = timestamp;
    if (type === "session") {
      // 分叉文件的消息时间是原会话的。创建时间用 header，不能被旧消息盖回去。
      if (timestamp > 0) headerAt = timestamp;
      if (typeof entry.cwd === "string" && entry.cwd) cwd = entry.cwd;
      if (typeof entry.id === "string" && entry.id) sessionId = entry.id;
      // 分叉关系只写在 header。丢了它，分支图谱和父会话跳转就都没有边。
      if (typeof entry.parentSession === "string" && entry.parentSession) {
        parentSession = entry.parentSession;
      }
      continue;
    }
    if (type === "session_info" && typeof entry.name === "string" && entry.name.trim()) {
      if (!isControlCommandTitle(entry.name)) namedTitle = clipJsonlText(entry.name, 60);
      continue;
    }
    if (type === "branch_summary" && typeof entry.summary === "string" && entry.summary.trim()) {
      events.push({ type: "branch_summary", summary: entry.summary });
      continue;
    }
    if (type === "compaction" && typeof entry.summary === "string" && entry.summary.trim()) {
      noteAt(timestamp);
      endTurn();
      events.push({ type: "compaction_start", reason: "manual" });
      events.push({
        type: "compaction_end",
        reason: "manual",
        result: {
          summary: entry.summary,
          ...(typeof entry.tokensBefore === "number" ? { tokensBefore: entry.tokensBefore } : {}),
        },
      });
      continue;
    }
    if(type==="custom" && entry.customType==="picode-tool-interaction-accepted-v1"){
      const r=readInteractionReceipt(entry.data);
      if(r && toolQuestions.has(r.toolCallId) && interactionTools.get(r.toolCallId)===r.toolName){
        events.push({type:"tool_interaction_accepted",toolCallId:r.toolCallId,summary:r.summary});
        receipts.push({interactionId:r.interactionId,submissionKey:r.submissionKey,digest:r.digest,proofHash:r.proofHash});
        interactionTools.delete(r.toolCallId);
      }
      continue;
    }
    if (type === "custom" && entry.customType === NATIVE_ASK_ENTRY) {
      const data = asRecord(entry.data);
      if (typeof data?.toolCallId === "string" && toolQuestions.has(data.toolCallId)) {
        const questions = nativeAskQuestionsSchema.safeParse(data.questions);
        if (questions.success) toolQuestions.set(data.toolCallId, questions.data);
      }
      continue;
    }
    if (type === "custom" && entry.customType === "picode-subagent-settlement") {
      const data = asRecord(entry.data);
      const status = data?.status;
      if (
        (status === "success" || status === "failed" || status === "cancelled") &&
        timestamp > 0
      ) {
        subagentSettlement = { status, endedAt: timestamp };
        subagentTitle = typeof data?.title === "string" ? data.title.trim() : "";
      }
      continue;
    }
    if (type === "custom" && entry.customType === "zcode-extension-output") {
      const data = asRecord(entry.data);
      const text = typeof data?.text === "string" ? data.text : "";
      const command = typeof data?.command === "string" ? data.command : "";
      if (!text.trim()) continue;
      events.push({
        type: "extension_output",
        command,
        text,
        ...(timestamp > 0 ? { at: timestamp } : {}),
      });
      continue;
    }
    // display:false 的历史隐藏消息（含已移除的 Goal 状态/续轮）只进上下文，不重放上屏。
    if (type === "custom_message" && entry.display !== false) {
      const text = messageText(entry.content);
      if (!text.trim()) continue;
      beginTurn(timestamp);
      noteAt(timestamp);
      const id = typeof entry.id === "string" ? entry.id : undefined;
      const customType = typeof entry.customType === "string" ? entry.customType : undefined;
      // 重放带着 customType 与 details 走同一分支（见 `projector.appendCustomMessageEvent`）：
      // 后台子代理的结算通知靠 details 画卡片，只回放正文的话重载后就退化成一大段文本。
      events.push({
        type: "message_start",
        ...(timestamp > 0 ? { at: timestamp } : {}),
        message: {
          role: "custom",
          ...(id ? { id } : {}),
          ...(customType ? { customType } : {}),
          display: true,
          content: text,
          details: entry.details,
        },
      });
      continue;
    }
    if (type !== "message") continue;
    const message = asRecord(entry.message);
    if (!message) continue;
    const role = message.role;
    if (role === "bashExecution") {
      const id = typeof entry.id === "string" ? entry.id : "";
      if (!id) continue;
      beginTurn(timestamp);
      noteAt(timestamp);
      const command = typeof message.command === "string" ? message.command : "";
      const output = typeof message.output === "string" ? message.output : "";
      const failed =
        message.cancelled === true ||
        (typeof message.exitCode === "number" && message.exitCode !== 0);
      events.push({
        type: "tool_execution_start",
        ...(timestamp > 0 ? { at: timestamp } : {}),
        toolCallId: id,
        toolName: "bash",
        args: { command },
      });
      events.push({
        type: "tool_execution_end",
        ...(timestamp > 0 ? { at: timestamp } : {}),
        toolCallId: id,
        toolName: "bash",
        result: { content: [{ type: "text", text: output }] },
        isError: failed,
      });
      continue;
    }
    if (isUserRole(role) || isAssistantRole(role)) {
      if (timestamp > 0) lastMessageAt = Math.max(lastMessageAt, timestamp);
    }
    if (isUserRole(role)) {
      const text = messageText(message.content);
      const visible = visibleUserText(text);
      const titleText = visible.trim() ? visible : text;
      if (!firstUser && titleText.trim() && !isControlCommandTitle(titleText))
        firstUser = titleText;
      const picodeInput = readPiInputIdentity(message.picodeInput);
      // 仅当 JSONL 明确记录了真实中途消费的 picodeInput.guided === true 且当前处于活跃轮时，
      // 留在同一 turnId 中重放，与 live 投影的 turnId/guided/workSegments 完全一致；
      // 旧 JSONL（缺 guided）与新开轮保持原有分轮行为。
      if (inTurn && picodeInput?.guided === true) {
        noteAt(timestamp);
      } else {
        endTurn();
        beginTurn(timestamp);
        noteAt(timestamp);
      }
      events.push({
        type: "message_start",
        ...(timestamp > 0 ? { at: timestamp } : {}),
        message: {
          role: "user",
          content: text,
          id: typeof entry.id === "string" ? entry.id : undefined,
          picodeInput,
        },
      });
      continue;
    }
    if (isAssistantRole(role)) {
      beginTurn(timestamp);
      noteAt(timestamp);
      if (message.api !== "pi-virtual" && typeof message.provider === "string" && message.provider &&
          typeof message.model === "string" && message.model) {
        const thinkingLevel = typeof message.thinkingLevel === "string" ? message.thinkingLevel.trim() : "";
        events.push({
          type: "model_request_started",
          providerId: message.provider,
          modelId: message.model,
          ...(thinkingLevel ? { thinkingLevel } : {}),
        });
      }
      const id = typeof entry.id === "string" ? entry.id : undefined;
      events.push({
        type: "message_start",
        ...(timestamp > 0 ? { at: timestamp } : {}),
        message: { role: "assistant", id },
      });
      toolQuestions.clear();
      interactionTools.clear();
      for (const call of toolCallsOf(message.content)) {
        interactionTools.set(call.id,interactionTools.has(call.id)?null:call.name);
        toolQuestions.set(call.id, undefined);
        events.push({
          type: "tool_execution_start",
          ...(timestamp > 0 ? { at: timestamp } : {}),
          toolCallId: call.id,
          toolName: call.name,
          args: call.args,
        });
      }
      const text = messageText(message.content);
      if (text.trim()) lastAssistant = text;
      events.push({
        type: "message_end",
        ...(timestamp > 0 ? { at: timestamp } : {}),
        message: {
          role: "assistant",
          content: message.content,
          id,
          ...replayedUsageFields(message, timestamp),
        },
      });
      continue;
    }
    if (isToolResultRole(role)) {
      const toolCallId = typeof message.toolCallId === "string" ? message.toolCallId : "";
      const toolName = typeof message.toolName === "string" ? message.toolName : "unknown";
      if (!toolCallId) continue;
      const askQuestions = toolQuestions.get(toolCallId);
      toolQuestions.delete(toolCallId);
      noteAt(timestamp);
      events.push({
        type: "tool_execution_end",
        ...(timestamp > 0 ? { at: timestamp } : {}),
        toolCallId,
        toolName,
        result: { content: [{ type: "text", text: messageText(message.content) }] },
        isError: message.isError === true,
        ...(askQuestions ? { askQuestions } : {}),
      });
    }
  }
  // 还在跑的子会话文件没有轮次结束标记。提前 settle 会把工时收成重放墙钟（约 1 秒）并折叠工具。
  if (options?.settle !== false) endTurn();

  // 冷列表只解析文件头正文；名称由完整的有界元数据扫描给出，null 表示当前分支没有有效名称。
  if (options?.sessionTitle !== undefined) namedTitle = options.sessionTitle ?? undefined;
  // 只有扩展命令输出、还没有用户消息时也要重放这些输出。没有标题不等于没有事件。
  if (!firstUser && !namedTitle && !subagentTitle)
    return { summary: null, events, branchGeneration,receipts };
  const title = namedTitle ?? clipJsonlText(firstUser || subagentTitle, 60);
  const createdAt = headerAt || firstAt || now;
  return {
    summary: {
      title,
      named: namedTitle !== undefined,
      createdAt,
      // 打开会话时写入的 label/custom 不能把原会话抬成「刚刚」，否则新分叉会排到它下面。
      lastActivityAt: Math.max(headerAt, lastMessageAt) || createdAt,
      ...(cwd ? { cwd } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(parentSession ? { parentSession } : {}),
      ...(subagentSettlement ? { subagentSettlement } : {}),
      ...(lastAssistant ? { lastAssistantPreview: clipJsonlText(lastAssistant, 120) } : {}),
    },
    events,receipts,
    branchGeneration,
  };
}

export function summarizePiJsonl(content: string): PiJsonlSummary | null {
  return readPiJsonl(content).summary;
}

/**
 * jsonl 重放后是否用摘要标题覆盖当前标题。
 * 没有 session_info 名字时，title 只是首条原文。不能盖掉已经总结好的标题，
 * 否则侧栏会先闪回原文，等名字落盘后再闪回总结。
 */
export function shouldApplyStoredSessionTitle(input: {
  currentTitle: string;
  currentTitleSource: "default" | "generated" | "custom" | undefined;
  storedTitle: string;
  storedTitleNamed: boolean;
}): boolean {
  if (input.currentTitleSource === "custom") return false;
  const stored = input.storedTitle.trim();
  if (!stored) return false;
  const current = input.currentTitle.trim();
  if (current === stored) return false;
  if (!input.storedTitleNamed && current && input.currentTitleSource !== "default") return false;
  return true;
}

export function replayPiJsonl(content: string): PiHostEvent[] {
  return readPiJsonl(content).events;
}
