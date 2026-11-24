import { createHmac, timingSafeEqual } from "node:crypto";
import {
  containsControlCharacters,
  parseWorkspaceRelativePath,
  type WorkspaceFilesAccessErrorCode,
} from "./nativePluginWorkspaceFilesAccess.js";

/**
 * 原生插件有界工作区文件读取的公开契约（OpenSpec `add-native-plugin-platform` 4.3）。
 *
 * 一条能力 `workspace.files.read` 覆盖列举、搜索、翻页与有界 UTF-8 文本范围：
 * - 载荷里没有工作区字段。根由宿主按当前附件的用户选区绑定，插件既不能指定也不能覆盖；
 *   出现 `workspacePath`、`workspaceIdentity`、`workspaceKey`、`rootPath` 等字段一律拒绝。
 * - 没有写入、删除、改名、执行命令或子进程字段；这里只有读取。
 * - 路径只能是工作区相对 POSIX 路径，符号链接与特殊文件由文件系统边界拒绝。
 */

export const PLUGIN_WORKSPACE_FILES_READ_CAPABILITY = "workspace.files.read";
export const PLUGIN_WORKSPACE_FILES_READ_CONTRACT_VERSION = 1;

export const PLUGIN_WORKSPACE_FILES_READ_LIMITS = {
  /** 工作区相对路径的字符上限。 */
  maxPathChars: 400,
  /** 搜索查询串的字符上限。 */
  maxQueryChars: 200,
  /** 一次列举交付的条目上限（默认与上限相同）。 */
  maxListEntries: 200,
  /** 一次搜索交付的匹配上限（默认与上限相同）。 */
  maxSearchResults: 100,
  /** 单次读取最多检查的目录条目数：列举与搜索共用这个扫描预算。 */
  maxScanEntries: 1_000,
  /** 一次搜索最多可翻到的匹配数（游标上界）。 */
  maxSearchMatches: 1_000,
  /** 目录递归深度上限，同时也是路径段数上限。 */
  maxDepth: 16,
  /** 单次文本范围交付的字节上限。 */
  maxRangeBytes: 65_536,
  /** 未指定长度时的文本范围字节数。 */
  defaultRangeBytes: 4_096,
  /** UTF-8 一个字符最多 4 字节：低于这个长度的范围无法稳定前进，按 4 计。 */
  minRangeBytes: 4,
  /** 游标字符串上限（含签名）。 */
  maxCursorChars: 512,
} as const;

export interface PluginWorkspaceFilesReadEntry {
  /** 工作区相对 POSIX 路径。 */
  path: string;
  name: string;
  type: "file" | "directory";
  /** 目录没有大小语义，恒为 null。 */
  sizeBytes: number | null;
}

export interface PluginWorkspaceFilesReadPage {
  kind: "list" | "search";
  /** 列举页：被列举目录的工作区相对路径（根为 ""）；搜索页：null。 */
  path: string | null;
  /** 搜索页：回显查询串；列举页：null。 */
  query: string | null;
  entries: PluginWorkspaceFilesReadEntry[];
  /** 本页实际检查的目录条目数。 */
  scanned: number;
  /** 本次读取没有覆盖完整个允许空间（条目上限、扫描预算或深度上限）。 */
  truncated: boolean;
  /** 可继续读取下一页的游标；无法继续时为 null。 */
  nextCursor: string | null;
}

export interface PluginWorkspaceFilesReadRange {
  kind: "range";
  path: string;
  /** 实际起点：请求起点不在 UTF-8 字符边界时向后对齐。 */
  offset: number;
  /** 有界 UTF-8 文本；binary 时为空串。 */
  text: string;
  /** text 的字节数，≤ 请求长度且停在完整字符上。 */
  bytes: number;
  totalBytes: number;
  /** 当前位置之后还有内容。 */
  truncated: boolean;
  /** 继续读取的起点；没有更多内容时为 null。 */
  nextOffset: number | null;
  /** 内容不是 UTF-8 文本（含 NUL 或非法编码），正文不交付。 */
  binary: boolean;
}

export type PluginWorkspaceFilesReadView =
  | PluginWorkspaceFilesReadPage
  | PluginWorkspaceFilesReadRange;

export type PluginWorkspaceFilesReadErrorCode =
  | WorkspaceFilesAccessErrorCode
  | "invalid_request"
  | "cursor_invalid";

export interface PluginWorkspaceFilesReadFailure {
  code: PluginWorkspaceFilesReadErrorCode;
  /** 稳定文案：不含绝对路径，也不含文件系统错误原文。 */
  message: string;
}

export type PluginWorkspaceFilesReadResult =
  | { ok: true; view: PluginWorkspaceFilesReadView }
  | { ok: false; error: PluginWorkspaceFilesReadFailure };

export type ParsedReadRequest =
  | { view: "list"; path: string; limit: number }
  | { view: "search"; query: string; limit: number }
  | { view: "page"; cursor: string }
  | { view: "range"; path: string; offset: number; length: number };

/** 游标只承载「同一个列举/搜索继续到哪」，签名后作为不透明串下发。 */
export interface PageCursor {
  kind: "list" | "search";
  path: string;
  query: string | null;
  offset: number;
  limit: number;
}

const REQUEST_FIELDS: Record<ParsedReadRequest["view"], readonly string[]> = {
  list: ["view", "path", "limit"],
  search: ["view", "query", "limit"],
  page: ["view", "cursor"],
  range: ["view", "path", "offset", "length"],
};

function invalidRequest(message: string): PluginWorkspaceFilesReadFailure {
  return { code: "invalid_request", message };
}

function invalidPath(): PluginWorkspaceFilesReadFailure {
  return { code: "invalid_path", message: "path must be a workspace-relative POSIX path" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readBoundedInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) return null;
  // 越界按上限钳制：少给一点比整次拒绝有用；非整数/负数/NaN 才算协议错误。
  return Math.min(value, max);
}

function readQuery(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxQueryChars) {
    return null;
  }
  if (value.trim() !== value) return null;
  return containsControlCharacters(value) ? null : value;
}

/** 字段白名单 + 数值范围；工作区、命令、写操作字段因此到不了文件系统。 */
export function parseReadRequest(
  raw: unknown,
): ParsedReadRequest | PluginWorkspaceFilesReadFailure {
  if (!isRecord(raw)) return invalidRequest("request must be an object");
  const view = raw.view;
  if (typeof view !== "string" || !Object.hasOwn(REQUEST_FIELDS, view)) {
    return invalidRequest("request view is not supported");
  }
  for (const key of Object.keys(raw)) {
    if (!REQUEST_FIELDS[view as ParsedReadRequest["view"]].includes(key)) {
      return invalidRequest(`request field ${JSON.stringify(key)} is not allowed`);
    }
  }
  if (view === "page") {
    if (typeof raw.cursor !== "string") return invalidRequest("page cursor must be a string");
    return { view: "page", cursor: raw.cursor };
  }
  // 缺省 path 是工作区根（""）；显式给别的类型是协议错误，不能静默当成根。
  if (raw.path !== undefined && typeof raw.path !== "string") {
    return invalidRequest("path must be a string");
  }
  const rawPath = view === "list" ? ((raw.path ?? "") as string) : (raw.path as string | undefined);
  const path = parseWorkspaceRelativePath(
    rawPath ?? "",
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxPathChars,
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxDepth,
  );
  if (view === "list") {
    if (!path) return invalidPath();
    const limit = readBoundedInteger(
      raw.limit,
      PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxListEntries,
      1,
      PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxListEntries,
    );
    if (limit === null) return invalidRequest("list limit is out of range");
    return { view: "list", path: rawPath as string, limit };
  }
  if (view === "search") {
    const query = readQuery(raw.query);
    if (query === null) return invalidRequest("search query is invalid");
    const limit = readBoundedInteger(
      raw.limit,
      PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxSearchResults,
      1,
      PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxSearchResults,
    );
    if (limit === null) return invalidRequest("search limit is out of range");
    return { view: "search", query, limit };
  }
  if (!path || path.length === 0) return invalidPath();
  const offset = readBoundedInteger(raw.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  if (offset === null) return invalidRequest("range offset is invalid");
  const length = readBoundedInteger(
    raw.length,
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.defaultRangeBytes,
    1,
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxRangeBytes,
  );
  if (length === null) return invalidRequest("range length is invalid");
  return {
    view: "range",
    path: rawPath as string,
    offset,
    length: Math.max(length, PLUGIN_WORKSPACE_FILES_READ_LIMITS.minRangeBytes),
  };
}

export function signCursor(secret: Buffer, cursor: PageCursor): string | null {
  const body = Buffer.from(JSON.stringify({ v: 1, ...cursor }), "utf8");
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  const encoded = `${body.toString("base64url")}.${signature}`;
  // 长路径可能超出游标预算。保留当前截断页，不签发下一次无法使用的游标。
  return encoded.length <= PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxCursorChars ? encoded : null;
}

/** 游标签名绑定工作区适配器实例：既不能伪造路径，也不能拿到另一个工作区继续翻页。 */
export function parseCursor(secret: Buffer, raw: string): PageCursor | null {
  if (raw.length === 0 || raw.length > PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxCursorChars) {
    return null;
  }
  const separator = raw.indexOf(".");
  if (separator <= 0 || separator === raw.length - 1) return null;
  const body = Buffer.from(raw.slice(0, separator), "base64url");
  const signature = Buffer.from(raw.slice(separator + 1), "base64url");
  const expected = createHmac("sha256", secret).update(body).digest();
  if (signature.byteLength !== expected.byteLength || !timingSafeEqual(signature, expected)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== 1) return null;
  const kind = parsed.kind === "list" || parsed.kind === "search" ? parsed.kind : null;
  if (!kind) return null;
  const path = parseWorkspaceRelativePath(
    parsed.path,
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxPathChars,
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxDepth,
  );
  if (!path) return null;
  const query = parsed.query === null ? null : readQuery(parsed.query);
  if (parsed.query !== null && query === null) return null;
  const offset = readBoundedInteger(
    parsed.offset,
    0,
    0,
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxSearchMatches,
  );
  const maxLimit =
    kind === "list"
      ? PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxListEntries
      : PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxSearchResults;
  const limit = readBoundedInteger(parsed.limit, maxLimit, 1, maxLimit);
  if (offset === null || limit === null) return null;
  return { kind, path: path.join("/"), query, offset, limit };
}
