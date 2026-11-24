// OpenSpec `add-native-plugin-platform` 3.3「Session history and search」的作者可见历史面。
//
// 活投影、Pi JSONL 重放与持久消息共用可见正文过滤、分页/搜索和游标，正文不跨源拼接。
// 先校验会话归属再读正文；冷读不创建或恢复运行时。
import { type SessionId, type SessionInfo, type SessionStorePort } from "@picode/contracts";
import { PiToV4Projector, readPiJsonl } from "@picode/pi-host";
import {
  NATIVE_PLUGIN_HISTORY_MAX_PAGE_SIZE,
  NATIVE_PLUGIN_HISTORY_MAX_QUERY_CHARS,
} from "@picode/shared";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import {
  PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS,
  projectActiveVisibleTextRows,
  projectDurableVisibleTextRows,
  toHistoryEntries,
  truncateVisibleText,
  type PluginSessionHistoryEntry,
  type PluginSessionHistoryRole,
  type PluginSessionVisibleTextRow,
  type ProjectedHistoryEntries,
  type ProjectedVisibleTextRows,
} from "./plugin-session-history-entries.js";
import {
  decodeHistoryCursor,
  encodeHistoryCursor,
  fingerprintMessageIds,
  type PluginSessionHistoryCursorKind,
  type PluginSessionHistorySourceKind,
} from "./plugin-session-history-cursor.js";

export { PLUGIN_SESSION_HISTORY_MAX_ENTRY_TEXT_CHARS, truncateVisibleText };
export type { PluginSessionHistoryEntry, PluginSessionHistoryRole, PluginSessionVisibleTextRow };

export const PLUGIN_SESSION_HISTORY_DEFAULT_PAGE_SIZE = 20;
/** 单页上限：插件一次最多拿到的历史条目数。 */
export const PLUGIN_SESSION_HISTORY_MAX_PAGE_SIZE = NATIVE_PLUGIN_HISTORY_MAX_PAGE_SIZE;
/** 搜索词上限，避免把任意长串当查询。 */
export const PLUGIN_SESSION_HISTORY_MAX_QUERY_CHARS = NATIVE_PLUGIN_HISTORY_MAX_QUERY_CHARS;

/** 冷历史只依赖这两个读口；`SessionStorePort` 直接满足它。 */
export type PersistedSessionHistorySource = Pick<SessionStorePort, "getSession" | "messages">;

/**
 * 活跃会话的内容源：V4 投影行（调用方从已加载的 publisher/projection 取，已是内存事实）。
 * 投影内部快照保持全量行，所以这里拿到的是当前活跃分支的完整可见序列。
 */
export interface ActiveSessionHistoryContent {
  readonly kind: "active";
  readonly rows: readonly ConversationRow[];
}

/** 冷内容源：直接从持久层读，不重建投影、不启动 runtime。 */
export interface DurableSessionHistoryContent {
  readonly kind: "durable";
}

export type PluginSessionHistoryContentSource =
  | ActiveSessionHistoryContent
  | DurableSessionHistoryContent;

export interface PluginSessionHistoryBranch {
  /** rewind 提交次数；分支切换后递增，旧游标因此失效。 */
  generation: number;
  /** 活跃分支的 cut 游标消息 id；没有 rewind 时为 null。 */
  cutAfterMessageId: string | null;
  /** 活跃分支可见历史整体指纹：追加新消息不改写它，分支变化会改写它。 */
  version: string;
}

/** 发布范围自述：让调用方知道拿到的是什么、缺什么。 */
export interface PluginSessionHistoryAvailability {
  content: "visible-text-only";
  excludedContent: readonly ["reasoning", "tool", "attachment"];
  /** 被可见性策略或无正文过滤掉的消息条数（只有数量，没有内容）。 */
  omittedMessageCount: number;
}

export interface PluginSessionHistoryOverview {
  sessionId: string;
  title: string;
  updatedAt: number;
  branch: PluginSessionHistoryBranch;
  availability: PluginSessionHistoryAvailability;
  totalEntries: number;
  userEntries: number;
  assistantEntries: number;
}

export interface PluginSessionHistoryPage {
  sessionId: string;
  branch: PluginSessionHistoryBranch;
  availability: PluginSessionHistoryAvailability;
  /** 按活跃分支顺序升序排列（旧→新）。 */
  entries: PluginSessionHistoryEntry[];
  /** 活跃分支内已发布条目总数。 */
  totalEntries: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface PluginSessionHistorySearchPage {
  sessionId: string;
  branch: PluginSessionHistoryBranch;
  availability: PluginSessionHistoryAvailability;
  /** 规范化后的查询词，回显以便与游标绑定核对。 */
  query: string;
  matches: PluginSessionHistoryEntry[];
  totalMatches: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export type PluginSessionHistoryErrorCode =
  | "history_session_not_found"
  | "history_jsonl_unreadable"
  | "history_scope_denied"
  | "history_query_invalid"
  | "history_cursor_malformed"
  | "history_cursor_query_mismatch"
  | "history_cursor_branch_changed"
  | "history_cursor_history_changed";

export type PluginSessionHistoryErrorRecovery = {
  /** 游标已不可续用：丢弃它，从头部重新查询。 */
  requery: true;
  cursor: null;
};

export class PluginSessionHistoryError extends Error {
  readonly recovery: PluginSessionHistoryErrorRecovery | null;

  constructor(
    readonly code: PluginSessionHistoryErrorCode,
    message: string,
    recovery: PluginSessionHistoryErrorRecovery | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PluginSessionHistoryError";
    this.recovery = recovery;
  }
}

export interface PluginSessionHistoryReadOptions {
  source: PersistedSessionHistorySource;
  /**
   * 内容源；缺省 = `durable`（冷读，行为与既有冷路径一致）。
   * 会话已加载且调用方持有其投影行时传 `active`，不读持久消息。
   */
  content?:
    | PluginSessionHistoryContentSource
    | (() =>
        | PluginSessionHistoryContentSource
        | undefined
        | Promise<PluginSessionHistoryContentSource | undefined>);
  /** 已通过归属校验且没有独立持久转录时，读取绑定会话的 Pi 文件。 */
  readPiContent?: () => Promise<string | undefined>;
  /**
   * 授权门禁：由 Host 用既有 native-plugin authority 绑定实现。
   * 返回 false 时不读任何正文，直接以 `history_scope_denied` 结束。
   */
  authorizeSession: (session: SessionInfo) => boolean;
}

export interface PluginSessionHistoryPageInput extends PluginSessionHistoryReadOptions {
  sessionId: string;
  limit?: number;
  cursor?: string | null;
}

export interface PluginSessionHistorySearchInput extends PluginSessionHistoryPageInput {
  query: string;
}

interface HistoryView {
  session: SessionInfo;
  sourceKind: PluginSessionHistorySourceKind;
  entries: PluginSessionHistoryEntry[];
  /** 与 `entries` 同序的游标锚点：持久源 = messageId，活跃源 = rowId。 */
  anchors: string[];
  omittedMessageCount: number;
  branch: PluginSessionHistoryBranch;
}

export async function readPluginSessionHistoryOverview(
  input: PluginSessionHistoryReadOptions & { sessionId: string },
): Promise<PluginSessionHistoryOverview> {
  const view = await loadHistoryView(input);
  return {
    sessionId: view.session.id,
    title: view.session.title,
    updatedAt: view.session.time.updated,
    branch: view.branch,
    availability: availabilityOf(view),
    totalEntries: view.entries.length,
    userEntries: view.entries.filter((entry) => entry.role === "user").length,
    assistantEntries: view.entries.filter((entry) => entry.role === "assistant").length,
  };
}

export async function readPluginSessionHistoryPage(
  input: PluginSessionHistoryPageInput,
): Promise<PluginSessionHistoryPage> {
  const limit = normalizeLimit(input.limit);
  const view = await loadHistoryView(input);
  const start = resolveStartIndex(input.cursor, view, { kind: "page", query: "" });
  const entries = view.entries.slice(start, start + limit);
  const end = start + entries.length;
  const hasMore = end < view.entries.length;

  return {
    sessionId: view.session.id,
    branch: view.branch,
    availability: availabilityOf(view),
    entries,
    totalEntries: view.entries.length,
    hasMore,
    nextCursor: hasMore ? cursorFor(view, "page", "", end - 1) : null,
  };
}

export async function searchPluginSessionHistory(
  input: PluginSessionHistorySearchInput,
): Promise<PluginSessionHistorySearchPage> {
  const limit = normalizeLimit(input.limit);
  const query = normalizeQuery(input.query);
  const view = await loadHistoryView(input);

  const matchIndexes: number[] = [];
  for (const [index, entry] of view.entries.entries()) {
    if (entry.text.toLowerCase().includes(query)) {
      matchIndexes.push(index);
    }
  }

  // 续页只在通过前缀校验后再定位锚点，跨分支/跨源/跨查询的游标不会拼接出结果。
  const anchorIndex = input.cursor
    ? resolveAnchorIndex(input.cursor, view, { kind: "search", query })
    : -1;
  const nextMatch = anchorIndex < 0 ? 0 : matchIndexes.findIndex((index) => index > anchorIndex);
  // -1 = 锚点之后没有更多命中：按空页结束，不回退到头部。
  const startMatch = anchorIndex < 0 ? 0 : nextMatch < 0 ? matchIndexes.length : nextMatch;
  const hasMore = startMatch + limit < matchIndexes.length;
  const matchSlice = matchIndexes.slice(startMatch, startMatch + limit);
  const matches = matchSlice.map((index) => view.entries[index]!);

  return {
    sessionId: view.session.id,
    branch: view.branch,
    availability: availabilityOf(view),
    query,
    matches,
    totalMatches: matchIndexes.length,
    hasMore,
    nextCursor:
      hasMore && matchSlice.length > 0
        ? cursorFor(view, "search", query, matchSlice[matchSlice.length - 1]!)
        : null,
  };
}

/**
 * 可见正文原文视图：内容源选择（活跃投影 / 限定 Pi 转录 / 持久消息）、分支事实与可见性判据
 * 只有这一份。历史 DTO 与用户选区的证明链都从这里取，不各写一套来源选择。
 */
export interface PluginSessionVisibleText {
  sessionId: string;
  sourceKind: PluginSessionHistorySourceKind;
  branch: PluginSessionHistoryBranch;
  /** 活跃分支上按时间升序的可见用户/助手正文原文（未截断）。 */
  rows: PluginSessionVisibleTextRow[];
  omittedMessageCount: number;
}

/**
 * 已知会话下的可见正文原文读口（3.3 历史交付之外的第二个读者：用户选区证明链）。
 *
 * 与历史分页同一份授权门禁与来源选择：`authorizeSession` 先核对归属，取不到会话或越界都
 * 直接失败；这里不分页、不搜索、不发布，也不做发布截断——证明要在原文上做严格子串匹配。
 */
export async function readPluginSessionVisibleText(
  input: PluginSessionHistoryReadOptions & { sessionId: string },
): Promise<PluginSessionVisibleText> {
  const view = await loadVisibleTextView(input);
  return {
    sessionId: String(view.session.id),
    sourceKind: view.sourceKind,
    branch: view.branch,
    rows: view.visible.rows,
    omittedMessageCount: view.visible.omittedMessageCount,
  };
}

interface VisibleTextView {
  session: SessionInfo;
  sourceKind: PluginSessionHistorySourceKind;
  visible: ProjectedVisibleTextRows;
  branch: PluginSessionHistoryBranch;
}

async function loadHistoryView(
  input: PluginSessionHistoryReadOptions & { sessionId: string },
): Promise<HistoryView> {
  const view = await loadVisibleTextView(input);
  const entries = toHistoryEntries(view.visible);
  return {
    session: view.session,
    sourceKind: view.sourceKind,
    entries: entries.entries,
    anchors: entries.anchors,
    omittedMessageCount: entries.omittedMessageCount,
    branch: view.branch,
  };
}

async function loadVisibleTextView(
  input: PluginSessionHistoryReadOptions & { sessionId: string },
): Promise<VisibleTextView> {
  const session = await input.source.getSession(input.sessionId as SessionId);
  if (!session) {
    throw new PluginSessionHistoryError(
      "history_session_not_found",
      `Session is not persisted: ${input.sessionId}`,
    );
  }
  if (!input.authorizeSession(session)) {
    throw new PluginSessionHistoryError(
      "history_scope_denied",
      `Session is outside the authorized scope: ${input.sessionId}`,
    );
  }

  const content = typeof input.content === "function" ? await input.content() : input.content;
  let sourceKind: PluginSessionHistorySourceKind = content?.kind ?? "durable";
  let projected: ProjectedVisibleTextRows;
  let branchGeneration = session.revert?.branchGeneration ?? 0;
  if (content?.kind === "active") {
    projected = projectActiveVisibleTextRows(content.rows);
  } else {
    const messages = await input.source.messages({ sessionID: session.id });
    // 导入与旧运行时回退的权威正文在持久消息里，不能让 Pi 文件覆盖已提交的分支。
    const jsonl =
      !session.revert && !messages.some(({ info }) => info.metadata?.migrationSource)
        ? await input.readPiContent?.()
        : undefined;
    if (jsonl !== undefined) {
      sourceKind = "jsonl";
      const projector = new PiToV4Projector(session.id, "plugin-history");
      const parsed = readPiJsonl(jsonl, { settle: false });
      branchGeneration = parsed.branchGeneration;
      projector.replay(
        parsed.events.filter(
          (event) => event.type !== "message_start" || event.message.role !== "custom",
        ),
      );
      projected = projectActiveVisibleTextRows(projector.getSnapshot().rows.window, true);
    } else {
      projected = projectDurableVisibleTextRows(messages, session);
    }
  }

  return {
    session,
    sourceKind,
    visible: projected,
    branch: {
      generation: branchGeneration,
      cutAfterMessageId: session.revert?.branchCutAfterMessageID ?? null,
      version: fingerprintMessageIds(projected.anchors),
    },
  };
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return PLUGIN_SESSION_HISTORY_DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new PluginSessionHistoryError(
      "history_query_invalid",
      `limit must be a positive integer, received: ${limit}`,
    );
  }
  return Math.min(limit, PLUGIN_SESSION_HISTORY_MAX_PAGE_SIZE);
}

function normalizeQuery(query: string): string {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > PLUGIN_SESSION_HISTORY_MAX_QUERY_CHARS) {
    throw new PluginSessionHistoryError(
      "history_query_invalid",
      `query must be non-empty and at most ${PLUGIN_SESSION_HISTORY_MAX_QUERY_CHARS} characters`,
    );
  }
  return normalized;
}

interface CursorBinding {
  kind: PluginSessionHistoryCursorKind;
  query: string;
}

function resolveStartIndex(
  cursor: string | null | undefined,
  view: HistoryView,
  binding: CursorBinding,
): number {
  if (!cursor) return 0;
  return resolveAnchorIndex(cursor, view, binding) + 1;
}

/** 校验游标并返回锚点在当前活跃分支中的下标；任何不兼容都抛恢复错误。 */
function resolveAnchorIndex(cursor: string, view: HistoryView, binding: CursorBinding): number {
  const decoded = decodeHistoryCursor(cursor);
  if (!decoded) {
    throw new PluginSessionHistoryError(
      "history_cursor_malformed",
      "cursor is not a readable history cursor",
      { requery: true, cursor: null },
    );
  }
  if (
    decoded.kind !== binding.kind ||
    decoded.query !== binding.query ||
    decoded.sourceKind !== view.sourceKind ||
    decoded.sessionId !== String(view.session.id)
  ) {
    throw new PluginSessionHistoryError(
      "history_cursor_query_mismatch",
      "cursor belongs to another query or content source; restart the query instead of concatenating pages",
      { requery: true, cursor: null },
    );
  }
  if (decoded.branchGeneration !== view.branch.generation) {
    throw new PluginSessionHistoryError(
      "history_cursor_branch_changed",
      "cursor was issued on another conversation branch; restart the query",
      { requery: true, cursor: null },
    );
  }

  const anchorIndex = decoded.anchorIndex;
  if (anchorIndex >= view.anchors.length) {
    throw new PluginSessionHistoryError(
      "history_cursor_history_changed",
      "cursor anchor is no longer part of the active branch; restart the query",
      { requery: true, cursor: null },
    );
  }
  if (fingerprintMessageIds(view.anchors.slice(0, anchorIndex + 1)) !== decoded.prefixFingerprint) {
    throw new PluginSessionHistoryError(
      "history_cursor_history_changed",
      "already published history changed; restart the query",
      { requery: true, cursor: null },
    );
  }
  return anchorIndex;
}

/** `anchorIndex` 是页尾条目在 `view.anchors` 中的下标（0-based）。 */
function cursorFor(
  view: HistoryView,
  kind: PluginSessionHistoryCursorKind,
  query: string,
  anchorIndex: number,
): string | null {
  if (view.anchors[anchorIndex] === undefined) return null;
  return encodeHistoryCursor({
    kind,
    query,
    sourceKind: view.sourceKind,
    sessionId: String(view.session.id),
    branchGeneration: view.branch.generation,
    anchorIndex,
    prefixFingerprint: fingerprintMessageIds(view.anchors.slice(0, anchorIndex + 1)),
  });
}

function availabilityOf(view: HistoryView): PluginSessionHistoryAvailability {
  return {
    content: "visible-text-only",
    excludedContent: ["reasoning", "tool", "attachment"],
    omittedMessageCount: view.omittedMessageCount,
  };
}
