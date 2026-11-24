import type { Dir } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  createWorkspaceFilesAccess,
  parseWorkspaceRelativePath,
  readUtf8Range,
  WorkspaceFilesAccessError,
  type WorkspaceFilesAccess,
  type WorkspaceFilesFileSystem,
} from "./nativePluginWorkspaceFilesAccess.js";
import {
  PLUGIN_WORKSPACE_FILES_READ_LIMITS,
  parseCursor,
  parseReadRequest,
  signCursor,
  type PageCursor,
  type PluginWorkspaceFilesReadEntry,
  type PluginWorkspaceFilesReadFailure,
  type PluginWorkspaceFilesReadPage,
  type PluginWorkspaceFilesReadRange,
  type PluginWorkspaceFilesReadResult,
} from "./nativePluginWorkspaceFilesRead.js";

/**
 * 有界本地工作区文件读取适配器的实现侧。
 *
 * 契约、上限与载荷校验在 `nativePluginWorkspaceFilesRead.ts`；这里只做三件事：
 * 把已校验的选择器交给文件系统边界、按页/按范围收集有界结果、把错误折成稳定代码。
 * 工作区根由本模块从宿主传入的路径锚定一次，请求里任何工作区字段都已被契约层拒绝。
 */

/** 搜索时固定跳过的目录：VCS 元数据与依赖树，避免一次查询被它们吃满扫描预算。 */
const SEARCH_SKIPPED_DIRECTORIES = new Set([".git", ".hg", ".svn", "node_modules"]);

export interface PluginWorkspaceFilesReadAdapterOptions {
  /** 用户选中的工作区路径，由宿主推导；不进入任何 DTO。 */
  workspacePath: string;
  /** 宿主已有的工作区身份；缺省回落到路径。 */
  workspaceIdentity?: string;
  /** 诊断与竞态测试注入点；生产使用默认 node:fs/promises 实现。 */
  fileSystem?: WorkspaceFilesFileSystem;
}

export interface PluginWorkspaceFilesReadAdapter {
  /** 宿主侧工作区 key：`workspaceIdentity?.trim() || workspacePath`。不随 DTO 下发。 */
  readonly workspaceKey: string;
  read(rawRequest: unknown): Promise<PluginWorkspaceFilesReadResult>;
}

function resolveSegments(path: string): string[] {
  const segments = parseWorkspaceRelativePath(
    path,
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxPathChars,
    PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxDepth,
  );
  if (!segments) throw new WorkspaceFilesAccessError("invalid_path", "path is not allowed");
  return segments;
}

async function openDirectory(access: WorkspaceFilesAccess, absolutePath: string): Promise<Dir> {
  try {
    return await access.readDirectory(absolutePath);
  } catch (error) {
    if (error instanceof WorkspaceFilesAccessError) throw error;
    // 目录在 lstat 与 opendir 之间消失或被替换：按不可继续读取结算。
    throw new WorkspaceFilesAccessError("not_found", "directory is unavailable");
  }
}

function toEntry(
  snapshot: NonNullable<Awaited<ReturnType<WorkspaceFilesAccess["describeEntry"]>>>,
): PluginWorkspaceFilesReadEntry {
  return {
    path: snapshot.relativePath,
    name: snapshot.name,
    type: snapshot.type,
    sizeBytes: snapshot.sizeBytes,
  };
}

async function readListPage(
  access: WorkspaceFilesAccess,
  secret: Buffer,
  cursor: PageCursor,
): Promise<PluginWorkspaceFilesReadPage> {
  const segments = resolveSegments(cursor.path);
  const directory = await access.resolveDirectory(segments);
  const relativeDirectory = segments.join("/");
  const dir = await openDirectory(access, directory);
  const entries: PluginWorkspaceFilesReadEntry[] = [];
  let scanned = 0;
  let accepted = 0;
  let more = false;
  let budgetExhausted = false;
  try {
    for await (const dirent of dir) {
      if (scanned >= PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxScanEntries) {
        budgetExhausted = true;
        break;
      }
      scanned += 1;
      const snapshot = await access.describeEntry(directory, relativeDirectory, dirent.name);
      if (!snapshot) continue;
      accepted += 1;
      if (accepted <= cursor.offset) continue;
      if (entries.length >= cursor.limit) {
        more = true;
        break;
      }
      entries.push(toEntry(snapshot));
    }
  } finally {
    await dir.close().catch(() => undefined);
  }
  const nextOffset = cursor.offset + entries.length;
  const canContinue = more && nextOffset < PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxScanEntries;
  return {
    kind: "list",
    path: relativeDirectory,
    query: null,
    entries,
    scanned,
    truncated: more || budgetExhausted,
    nextCursor: canContinue
      ? signCursor(secret, { ...cursor, offset: nextOffset, path: relativeDirectory })
      : null,
  };
}

/** 一个目录的子项先收集再排序：广度优先 + 名称序让同一份目录在两次读取里给出同样顺序。 */
async function readDirectoryNames(
  access: WorkspaceFilesAccess,
  absolutePath: string,
  budget: number,
): Promise<{ names: string[]; budgetExhausted: boolean }> {
  if (budget <= 0) return { names: [], budgetExhausted: true };
  const names: string[] = [];
  const dir = await openDirectory(access, absolutePath);
  try {
    for await (const dirent of dir) {
      names.push(dirent.name);
      if (names.length >= budget) return { names, budgetExhausted: true };
    }
  } finally {
    await dir.close().catch(() => undefined);
  }
  return { names, budgetExhausted: false };
}

async function readSearchPage(
  access: WorkspaceFilesAccess,
  secret: Buffer,
  cursor: PageCursor,
): Promise<PluginWorkspaceFilesReadPage> {
  const needle = (cursor.query ?? "").toLowerCase();
  const entries: PluginWorkspaceFilesReadEntry[] = [];
  const pending: string[][] = [[]];
  let queueIndex = 0;
  let scanned = 0;
  let matched = 0;
  let more = false;
  let budgetExhausted = false;
  let depthPruned = false;
  while (queueIndex < pending.length && !more && !budgetExhausted) {
    const segments = pending[queueIndex] ?? [];
    queueIndex += 1;
    const directory = await access.resolveDirectory(segments);
    const relativeDirectory = segments.join("/");
    const { names, budgetExhausted: namesTruncated } = await readDirectoryNames(
      access,
      directory,
      PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxScanEntries - scanned,
    );
    budgetExhausted = namesTruncated;
    names.sort();
    for (const name of names) {
      if (scanned >= PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxScanEntries) {
        budgetExhausted = true;
        break;
      }
      scanned += 1;
      const snapshot = await access.describeEntry(directory, relativeDirectory, name);
      if (!snapshot) continue;
      if (snapshot.type === "directory") {
        if (SEARCH_SKIPPED_DIRECTORIES.has(name)) continue;
        if (segments.length + 1 > PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxDepth) {
          depthPruned = true;
          continue;
        }
        pending.push([...segments, name]);
        continue;
      }
      if (!name.toLowerCase().includes(needle)) continue;
      matched += 1;
      if (matched <= cursor.offset) continue;
      if (entries.length >= cursor.limit) {
        more = true;
        break;
      }
      entries.push(toEntry(snapshot));
    }
  }
  const nextOffset = cursor.offset + entries.length;
  const canContinue = more && nextOffset < PLUGIN_WORKSPACE_FILES_READ_LIMITS.maxSearchMatches;
  return {
    kind: "search",
    path: null,
    query: cursor.query,
    entries,
    scanned,
    truncated: more || budgetExhausted || depthPruned,
    nextCursor: canContinue ? signCursor(secret, { ...cursor, offset: nextOffset }) : null,
  };
}

async function readRangeView(
  access: WorkspaceFilesAccess,
  request: { path: string; offset: number; length: number },
): Promise<PluginWorkspaceFilesReadRange> {
  const segments = resolveSegments(request.path);
  const file = await access.openRegularFile(segments);
  try {
    const snapshot = await readUtf8Range(file, { offset: request.offset, length: request.length });
    return { kind: "range", path: segments.join("/"), ...snapshot };
  } finally {
    await file.close().catch(() => undefined);
  }
}

function toFailure(error: unknown): PluginWorkspaceFilesReadFailure {
  if (error instanceof WorkspaceFilesAccessError) {
    return { code: error.code, message: error.message };
  }
  return { code: "unreadable", message: "workspace read failed" };
}

export async function createWorkspaceFilesReadAdapter(
  options: PluginWorkspaceFilesReadAdapterOptions,
): Promise<PluginWorkspaceFilesReadAdapter> {
  const workspaceKey = options.workspaceIdentity?.trim() || options.workspacePath;
  // 根只在这里锚定一次：之后所有路径都相对这个真实目录解析，插件无法换根。
  const access = await createWorkspaceFilesAccess({
    workspacePath: options.workspacePath,
    fileSystem: options.fileSystem,
  });
  const secret = randomBytes(32);
  return {
    workspaceKey,
    async read(rawRequest) {
      const parsed = parseReadRequest(rawRequest);
      if ("code" in parsed) return { ok: false, error: parsed };
      try {
        if (parsed.view === "range") {
          return { ok: true, view: await readRangeView(access, parsed) };
        }
        let cursor: PageCursor;
        if (parsed.view === "page") {
          const decoded = parseCursor(secret, parsed.cursor);
          if (!decoded) {
            return { ok: false, error: { code: "cursor_invalid", message: "cursor is not valid" } };
          }
          cursor = decoded;
        } else if (parsed.view === "list") {
          cursor = { kind: "list", path: parsed.path, query: null, offset: 0, limit: parsed.limit };
        } else {
          cursor = {
            kind: "search",
            path: "",
            query: parsed.query,
            offset: 0,
            limit: parsed.limit,
          };
        }
        const page =
          cursor.kind === "list"
            ? await readListPage(access, secret, cursor)
            : await readSearchPage(access, secret, cursor);
        return { ok: true, view: page };
      } catch (error) {
        return { ok: false, error: toFailure(error) };
      }
    },
  };
}
