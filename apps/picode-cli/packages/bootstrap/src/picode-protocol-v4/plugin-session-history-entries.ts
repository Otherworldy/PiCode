// 作者可见历史条目的投影层：两种内容源 → 同一份 `PluginSessionHistoryEntry`。
//
// 只发布常规用户输入与助手可见正文，且只取正文 part/行；reasoning、tool、附件、
// timeline、compact summary 一律不进入 DTO。可见性判据按源分工：
// - 持久 transcript 走唯一权威策略 `getConversationMessageProjectionPolicy`；
// - 活跃 V4 投影行已被投影裁定过（`userInput.origin` / `assistantText`），这里不再重猜。
//
// 游标锚点单独返回（不与 `messageId` 混用）：持久源 = messageId，活跃源 = `rowId`
// （投影内单调、永不复用，正文流式追加时不变）。
import {
  selectActiveConversationBranch,
  type MessagePart,
  type MessageWithParts,
  type SessionInfo,
} from "@picode/contracts";
import {
  getConversationMessageProjectionPolicy,
  NATIVE_PLUGIN_HISTORY_MAX_ENTRY_TEXT_CHARS,
} from "@picode/shared";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";

/** 单条正文上限：超出截断并标记，保证单页输出有界。 */
export const PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS =
  NATIVE_PLUGIN_HISTORY_MAX_ENTRY_TEXT_CHARS;

export type PluginSessionHistoryRole = "user" | "assistant";

export interface PluginSessionHistoryEntry {
  /**
   * 条目身份，随内容源解释：
   * - 持久源 = transcript messageId（可与 3.4 内容 seam 的消息 id 对齐）；
   * - 活跃源 = 投影行的 `entityId`（持久实体身份，不是 transcript messageId；旧帧缺省时
   *   回落为 `row-<rowId>`）。投影行按设计不带 messageId，所以跨源不能拿它当同一把键。
   */
  messageId: string;
  role: PluginSessionHistoryRole;
  text: string;
  /** 命中单条正文上限：调用方据此提示只拿到可读文本的一段。 */
  truncated: boolean;
  createdAt: number;
}

export interface ProjectedHistoryEntries {
  entries: PluginSessionHistoryEntry[];
  /** 与 `entries` 同序的游标锚点。 */
  anchors: string[];
  omittedMessageCount: number;
}

/**
 * 可见正文原文行：与历史条目同一份可见性判据，但不做发布截断。
 *
 * 用户选区的证明链要在原文上做严格 `substring`，而发布出去的条目正文是截断后的副本；
 * 两者共用同一份可见性与身份表达式，只在发布时截断（`toHistoryEntries`）。
 */
export interface PluginSessionVisibleTextRow {
  /** 与历史条目 `messageId` 同一表达式。 */
  messageId: string;
  role: PluginSessionHistoryRole;
  /** 未截断的可见正文原文。 */
  text: string;
  createdAt: number;
}

export interface ProjectedVisibleTextRows {
  rows: PluginSessionVisibleTextRow[];
  /** 与 `rows` 同序的游标锚点。 */
  anchors: string[];
  omittedMessageCount: number;
}

/** 发布口径：只把原文按单条上限截断，不改变条数、顺序与身份。 */
export function toHistoryEntries(projected: ProjectedVisibleTextRows): ProjectedHistoryEntries {
  return {
    anchors: projected.anchors,
    omittedMessageCount: projected.omittedMessageCount,
    entries: projected.rows.map((row) => {
      const truncated = truncateVisibleText(row.text);
      return {
        createdAt: row.createdAt,
        messageId: row.messageId,
        role: row.role,
        text: truncated.text,
        truncated: truncated.truncated,
      };
    }),
  };
}

/**
 * 持久源：先按会话自身 rewind 事实选出活跃分支，再按可见性策略投影。
 * append-only store 里的旧分支因此不会出现。
 */
export function projectDurableVisibleTextRows(
  messages: readonly MessageWithParts[],
  session: SessionInfo,
): ProjectedVisibleTextRows {
  const active = selectActiveConversationBranch(messages, {
    branchCutAfterMessageId: session.revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: session.revert?.createdMessageID,
    rewindKeptMessageIds: session.revert?.keptMessageIDs,
    rewindTargetMessageId: session.revert?.targetMessageID,
  });
  return projectVisibleMessages(active);
}

export function projectDurableHistoryEntries(
  messages: readonly MessageWithParts[],
  session: SessionInfo,
): ProjectedHistoryEntries {
  return toHistoryEntries(projectDurableVisibleTextRows(messages, session));
}

function projectVisibleMessages(
  messages: readonly MessageWithParts[],
): ProjectedVisibleTextRows {
  const rows: PluginSessionVisibleTextRow[] = [];
  const anchors: string[] = [];
  let omittedMessageCount = 0;

  for (const message of messages) {
    const policy = getConversationMessageProjectionPolicy(message);
    const role: PluginSessionHistoryRole | null =
      policy === "realUserInput" ? "user" : policy === "visibleAssistant" ? "assistant" : null;
    if (!role) {
      // providerContextOnly / timelineOnly / hiddenSynthetic：runtime 注入与时间线事件不外发。
      omittedMessageCount += 1;
      continue;
    }

    const text = visibleTextFromParts(message.parts);
    if (text.length === 0) {
      // 只有工具/附件/思考的消息没有可发布正文，按未发布计数，不合成占位文本。
      omittedMessageCount += 1;
      continue;
    }

    const messageId = String(message.info.id);
    rows.push({
      messageId,
      role,
      text,
      createdAt: message.info.time.created,
    });
    anchors.push(messageId);
  }

  return { rows, anchors, omittedMessageCount };
}

function visibleTextFromParts(parts: readonly MessagePart[]): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.type !== "text") continue;
    if (part.ignored === true || part.synthetic === true) continue;
    chunks.push(part.text);
  }
  return chunks.join("\n\n").trim();
}

/**
 * 活跃源：投影已经把「这一行是什么」裁定完了，这里只做发布过滤。
 *
 * - `userInput.origin === "realUser"` = 真实用户输入（含 guide steer）；其余 origin
 *   （backgroundResult / goalContinuation / mailbox / synthetic）对应冷路径的
 *   providerContextOnly，不发布。
 * - `assistantText` 是助手可见正文；子代理结算通知在 UI 里也是工具卡，不算正文。
 * - 其余行（turnHeader / toolCall / reasoning / artifact / subagent / hookInvocation /
 *   timelineMarker）是结构行或 part 级事实，不是消息条目，不进 `omittedMessageCount`
 *   （与持久源「按消息计数」口径对齐：一个 reasoning part 不额外计一条）。
 */
export function projectActiveVisibleTextRows(
  rows: readonly ConversationRow[],
  stableIdentity = false,
): ProjectedVisibleTextRows {
  const visible: PluginSessionVisibleTextRow[] = [];
  const anchors: string[] = [];
  let omittedMessageCount = 0;

  for (const row of rows) {
    let role: PluginSessionHistoryRole | null;
    if (row.kind === "userInput") {
      role = row.origin === "realUser" ? "user" : null;
    } else if (row.kind === "assistantText") {
      role = row.subagentSettlement ? null : "assistant";
    } else {
      // 结构行 / part 级事实：不是消息条目，不计入 omittedMessageCount。
      continue;
    }
    // 冷重放没有跨请求稳定的行号，只统计被跳过的消息行，不统计结构行。
    if (!role || (stableIdentity && (!row.entityId || row.entityId === `row:${row.rowId}`))) {
      omittedMessageCount += 1;
      continue;
    }

    const text = row.text.trim();
    if (text.length === 0) {
      omittedMessageCount += 1;
      continue;
    }

    visible.push({
      // 投影行不带 transcript messageId（它是服务端内部锚点）；entityId 是行的持久实体身份。
      // 旧帧可能缺 entityId，用投影内单调的 rowId 兜底，保证作者总有一个可引用 id。
      messageId: row.entityId ?? `row-${row.rowId}`,
      role,
      text,
      createdAt: row.createdAt,
    });
    anchors.push(stableIdentity ? (row.entityId ?? "") : String(row.rowId));
  }

  return { rows: visible, anchors, omittedMessageCount };
}

export function projectActiveHistoryEntries(
  rows: readonly ConversationRow[],
  stableIdentity = false,
): ProjectedHistoryEntries {
  return toHistoryEntries(projectActiveVisibleTextRows(rows, stableIdentity));
}

export function truncateVisibleText(text: string): { text: string; truncated: boolean } {
  if (text.length <= PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS) {
    return { text, truncated: false };
  }
  let end = PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS;
  const lastCode = text.charCodeAt(end - 1);
  // 不把代理对切成半个字符。
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  return { text: text.slice(0, end), truncated: true };
}
