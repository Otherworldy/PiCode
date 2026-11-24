/**
 * 会话元数据动作的载荷校验（domain 层）。
 *
 * 插件载荷是外部输入：这里只做形状与上限校验，不把字段直接摊进领域调用。
 * 校验失败抛 `PluginTaskMetadataError("invalid-input")`，调用方转成拒绝回执。
 */
import type {
  PluginTaskMetadataArchiveInput,
  PluginTaskMetadataCreateInput,
  PluginTaskMetadataListInput,
  PluginTaskMetadataPinInput,
  PluginTaskMetadataRenameInput,
  PluginTaskMetadataUnreadInput,
} from "../contract.js";
import {
  PLUGIN_TASK_METADATA_DEFAULT_LIMIT,
  PLUGIN_TASK_METADATA_MAX_LIMIT,
  PLUGIN_TASK_METADATA_MAX_SCAN,
  PLUGIN_TASK_METADATA_MAX_SEARCH_LENGTH,
  PLUGIN_TASK_METADATA_MAX_TITLE_LENGTH,
  PluginTaskMetadataError,
} from "../contract.js";

const LIST_KINDS = ["timeline", "active", "pinned", "archived"] as const;
const LIST_SORT_BY = ["created", "updated"] as const;
const LIST_SELECTOR_KEYS = new Set(["kind", "sortBy", "search", "offset", "limit"]);
const TASK_MODES = ["yolo", "plan", "edit", "auto", "autoEdit", "build"] as const;

function invalid(message: string): never {
  throw new PluginTaskMetadataError("invalid-input", message);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid("Task metadata input must be an object");
  }
  return value as Record<string, unknown>;
}

function readText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") invalid(`${field} must be a string`);
  const text = value.trim();
  if (!text) invalid(`${field} must not be empty`);
  if (text.length > maxLength) invalid(`${field} is longer than ${maxLength} characters`);
  return text;
}

function readBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") invalid(`${field} must be a boolean`);
  return value;
}

function readPositiveInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    invalid(`${field} must be a positive integer`);
  }
  return value;
}

function readNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    invalid(`${field} must be a non-negative integer`);
  }
  return value;
}

function readEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    invalid(`${field} must be one of ${allowed.join(", ")}`);
  }
  return value as T;
}

export function parsePluginTaskMetadataListInput(input: unknown): PluginTaskMetadataListInput {
  const record = input === undefined ? {} : asRecord(input);
  // 选择器只能筛选已绑定工作区的列表。拒绝额外字段，避免误把忽略作用域参数当成查询成功。
  if (Object.keys(record).some((key) => !LIST_SELECTOR_KEYS.has(key))) {
    invalid("Session list selector contains unsupported fields");
  }
  const kind = record.kind === undefined ? undefined : readEnum(record.kind, "kind", LIST_KINDS);
  const sortBy =
    record.sortBy === undefined ? undefined : readEnum(record.sortBy, "sortBy", LIST_SORT_BY);
  const search =
    record.search === undefined
      ? undefined
      : readText(record.search, "search", PLUGIN_TASK_METADATA_MAX_SEARCH_LENGTH);
  // 未指定 limit 也必须给上限：仓库列表查询把 undefined 当成不设 limit（无界返回）。
  const limit =
    record.limit === undefined
      ? PLUGIN_TASK_METADATA_DEFAULT_LIMIT
      : Math.min(readPositiveInt(record.limit, "limit"), PLUGIN_TASK_METADATA_MAX_LIMIT);
  const offset = record.offset === undefined ? 0 : readNonNegativeInt(record.offset, "offset");
  // 领域查询没有 offset：桥只能按 offset + limit 有限扫描后切片，超限必须收窄过滤条件。
  if (offset + limit > PLUGIN_TASK_METADATA_MAX_SCAN) {
    invalid(`offset + limit must not exceed ${PLUGIN_TASK_METADATA_MAX_SCAN}`);
  }
  return {
    ...(kind ? { kind } : {}),
    ...(sortBy ? { sortBy } : {}),
    ...(search ? { search } : {}),
    limit,
    // 第一页不带 offset，保持既有归一化形状。
    ...(offset > 0 ? { offset } : {}),
  };
}

export function parsePluginTaskMetadataRenameInput(input: unknown): PluginTaskMetadataRenameInput {
  const record = asRecord(input);
  return { title: readText(record.title, "title", PLUGIN_TASK_METADATA_MAX_TITLE_LENGTH) };
}

export function parsePluginTaskMetadataPinInput(input: unknown): PluginTaskMetadataPinInput {
  const record = asRecord(input);
  return { pinned: readBoolean(record.pinned, "pinned") };
}

export function parsePluginTaskMetadataUnreadInput(input: unknown): PluginTaskMetadataUnreadInput {
  const record = asRecord(input);
  const unread = readBoolean(record.unread, "unread");
  const expectedUnreadAt =
    record.expectedUnreadAt === undefined
      ? undefined
      : readPositiveInt(record.expectedUnreadAt, "expectedUnreadAt");
  if (unread && expectedUnreadAt !== undefined) {
    // expectedUnreadAt 只用于已读 CAS：标记未读时带它没有意义，静默忽略会让调用方误判语义。
    invalid("expectedUnreadAt only applies when clearing unread");
  }
  return { unread, ...(expectedUnreadAt === undefined ? {} : { expectedUnreadAt }) };
}

export function parsePluginTaskMetadataArchiveInput(
  input: unknown,
): PluginTaskMetadataArchiveInput {
  const record = asRecord(input);
  return { archived: readBoolean(record.archived, "archived") };
}

export function parsePluginTaskMetadataCreateInput(input: unknown): PluginTaskMetadataCreateInput {
  if (input === undefined) return {};
  const record = asRecord(input);
  if (record.mode === undefined) return {};
  return { mode: readEnum(record.mode, "mode", TASK_MODES) };
}
