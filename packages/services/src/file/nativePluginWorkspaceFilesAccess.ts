import type { Dir, Stats } from "node:fs";
import { constants as fsConstants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

/**
 * 原生插件有界工作区读取的文件系统边界。
 *
 * 只读：这里不写文件、不建目录、不改权限，也不拼命令。工作区根由宿主传入并在此锚定
 * （`realpath` 一次），插件载荷只能给工作区相对 POSIX 路径，逐段 `lstat` 拒绝符号链接，
 * 打开后再次 `fstat` 比对身份，避免「验证的是普通文件、打开的却是链接目标」的竞态。
 */

/** 从中间截断时最多回看/前瞻的字节数：一个 UTF-8 字符最多 4 字节。 */
const UTF8_MAX_SEQUENCE_BYTES = 4;
const OPEN_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

export type WorkspaceFilesAccessErrorCode =
  | "invalid_path"
  | "not_found"
  | "not_directory"
  | "symlink"
  | "not_regular_file"
  | "path_changed"
  | "outside_workspace"
  | "unreadable";

export class WorkspaceFilesAccessError extends Error {
  readonly code: WorkspaceFilesAccessErrorCode;

  constructor(code: WorkspaceFilesAccessErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "WorkspaceFilesAccessError";
  }
}

/** 注入点仅用于诊断与竞态测试；生产使用 node:fs/promises 默认实现。 */
export interface WorkspaceFilesFileSystem {
  lstat(path: string): Promise<Stats>;
  open(path: string, flags: number): Promise<FileHandle>;
  opendir(path: string): Promise<Dir>;
}

const DEFAULT_FILE_SYSTEM: WorkspaceFilesFileSystem = {
  lstat: (path) => lstat(path),
  open: (path, flags) => open(path, flags),
  opendir: (path) => opendir(path),
};

/** 控制字符按码位判断：名称可移植性与路径校验共用这一个口径。 */
export function containsControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** 只接受可移植名称：无分隔符、盘符/数据流冒号、控制字符与首尾空白。 */
export function isPortableEntryName(name: unknown): name is string {
  if (typeof name !== "string") return false;
  if (name.length === 0 || name === "." || name === "..") return false;
  if (name.trim() !== name) return false;
  if (name.includes("/") || name.includes("\\") || name.includes(":")) return false;
  return !containsControlCharacters(name);
}

/**
 * 把插件给的路径解析成段。空串是工作区根；其余必须是工作区相对 POSIX 路径。
 * 返回 null 表示形态不合法（绝对、上跳、盘符、反斜杠、控制字符、空段、超长、超深等）。
 */
export function parseWorkspaceRelativePath(
  value: unknown,
  maxChars: number,
  maxSegments: number,
): string[] | null {
  if (typeof value !== "string") return null;
  if (value === "") return [];
  if (value.length > maxChars) return null;
  if (value.trim() !== value) return null;
  if (value.includes("\\")) return null;
  if (value.startsWith("/") || value.endsWith("/")) return null;
  const segments = value.split("/");
  if (segments.length > maxSegments) return null;
  for (const segment of segments) {
    if (!isPortableEntryName(segment)) return null;
  }
  return segments;
}

export interface WorkspaceFilesEntrySnapshot {
  readonly name: string;
  readonly relativePath: string;
  readonly type: "file" | "directory";
  readonly sizeBytes: number | null;
}

export interface OpenedRegularFile {
  /** 实际打开的锚定绝对路径。 */
  readonly path: string;
  readonly size: number;
  /** 打开后的文件身份：用于确认「验证的普通文件」与「真正打开的文件」是同一份。 */
  readonly dev: number;
  readonly ino: number;
  read(offset: number, length: number): Promise<Buffer>;
  close(): Promise<void>;
}

export interface ResolvedRegularFile {
  /** 锚定根下的绝对路径；只交给系统默认应用，不进插件帧。 */
  readonly path: string;
  readonly dev: number;
  readonly ino: number;
}

export interface WorkspaceUtf8RangeSnapshot {
  /** 实际起点：请求起点不在字符边界时向后对齐。 */
  readonly offset: number;
  readonly text: string;
  /** 交付正文的字节数（≤ 请求长度，且停在完整字符上）。 */
  readonly bytes: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
  readonly nextOffset: number | null;
  readonly binary: boolean;
}

export interface WorkspaceFilesAccess {
  readonly rootRealPath: string;
  resolveDirectory(segments: string[]): Promise<string>;
  readDirectory(absolutePath: string): Promise<Dir>;
  describeEntry(
    absoluteDirectory: string,
    relativeDirectory: string,
    name: string,
  ): Promise<WorkspaceFilesEntrySnapshot | null>;
  openRegularFile(segments: string[]): Promise<OpenedRegularFile>;
  /** 打开前的解析：复用同一套边界与身份复核，只返回路径与身份，不返回句柄。 */
  resolveRegularFile(segments: string[]): Promise<ResolvedRegularFile>;
}

export interface WorkspaceFilesAccessOptions {
  /** 用户选中的工作区路径（宿主推导，插件不可见）。 */
  workspacePath: string;
  fileSystem?: WorkspaceFilesFileSystem;
}

export async function createWorkspaceFilesAccess(
  options: WorkspaceFilesAccessOptions,
): Promise<WorkspaceFilesAccess> {
  const fileSystem = options.fileSystem ?? DEFAULT_FILE_SYSTEM;
  const rootRealPath = await resolveWorkspaceRoot(options.workspacePath, fileSystem);

  async function resolveDirectory(segments: string[]): Promise<string> {
    let current = rootRealPath;
    for (const segment of segments) {
      current = join(current, segment);
      assertInsideWorkspace(rootRealPath, current);
      const stats = await readEntryStats(fileSystem, current);
      if (!stats.isDirectory()) {
        throw new WorkspaceFilesAccessError("not_directory", "path is not a directory");
      }
    }
    return current;
  }

  async function openRegularFile(segments: string[]): Promise<OpenedRegularFile> {
    if (segments.length === 0) {
      throw new WorkspaceFilesAccessError("invalid_path", "path is required");
    }
    const parent = await resolveDirectory(segments.slice(0, -1));
    const absolutePath = join(parent, segments.at(-1) ?? "");
    assertInsideWorkspace(rootRealPath, absolutePath);
    const validated = await readEntryStats(fileSystem, absolutePath);
    if (!validated.isFile()) {
      throw new WorkspaceFilesAccessError("not_regular_file", "path is not a regular file");
    }
    let handle: FileHandle | null = null;
    try {
      handle = await fileSystem.open(absolutePath, OPEN_FLAGS);
      const openedHandle = handle;
      const opened = await openedHandle.stat();
      if (!opened.isFile()) {
        throw new WorkspaceFilesAccessError("not_regular_file", "path is not a regular file");
      }
      assertSameFile(validated, opened);
      const file: OpenedRegularFile = {
        dev: opened.dev,
        ino: opened.ino,
        path: absolutePath,
        size: opened.size,
        read: (offset, length) => readBytes(openedHandle, offset, length),
        close: () => openedHandle.close(),
      };
      handle = null;
      return file;
    } catch (error) {
      throw toAccessError(error, "file could not be opened");
    } finally {
      if (handle) await handle.close().catch(() => undefined);
    }
  }

  /**
   * 执行期解析：与 `openRegularFile()` 同一套边界（锚定根、逐段拒绝链接、普通文件、
   * 打开后比对 inode），只是把句柄关掉并返回路径与身份。调用方用它把路径交给系统默认应用，
   * 因此“验证的”与“打开的”必须是同一个 inode。
   */
  async function resolveRegularFile(segments: string[]): Promise<ResolvedRegularFile> {
    const file = await openRegularFile(segments);
    try {
      return { path: file.path, dev: file.dev, ino: file.ino };
    } finally {
      await file.close().catch(() => undefined);
    }
  }

  return {
    rootRealPath,
    resolveDirectory,
    readDirectory: (absolutePath) => fileSystem.opendir(absolutePath),
    describeEntry: (absoluteDirectory, relativeDirectory, name) =>
      describeDirectoryEntry(fileSystem, absoluteDirectory, relativeDirectory, name),
    openRegularFile,
    resolveRegularFile,
  };
}

async function resolveWorkspaceRoot(
  workspacePath: string,
  fileSystem: WorkspaceFilesFileSystem,
): Promise<string> {
  try {
    const rootRealPath = await realpath(workspacePath);
    const stats = await fileSystem.lstat(rootRealPath);
    if (!stats.isDirectory()) {
      throw new WorkspaceFilesAccessError("not_directory", "workspace root is not a directory");
    }
    return rootRealPath;
  } catch (error) {
    throw toAccessError(error, "workspace root is unavailable");
  }
}

async function describeDirectoryEntry(
  fileSystem: WorkspaceFilesFileSystem,
  absoluteDirectory: string,
  relativeDirectory: string,
  name: string,
): Promise<WorkspaceFilesEntrySnapshot | null> {
  // 名称不可移植、符号链接与特殊文件都不进列表：返回的路径必须能再次被读取。
  if (!isPortableEntryName(name)) return null;
  let stats: Stats;
  try {
    stats = await fileSystem.lstat(join(absoluteDirectory, name));
  } catch {
    return null;
  }
  if (stats.isSymbolicLink()) return null;
  const type = stats.isDirectory() ? "directory" : stats.isFile() ? "file" : null;
  if (!type) return null;
  return {
    name,
    relativePath: relativeDirectory === "" ? name : `${relativeDirectory}/${name}`,
    type,
    sizeBytes: type === "file" ? stats.size : null,
  };
}

async function readEntryStats(
  fileSystem: WorkspaceFilesFileSystem,
  absolutePath: string,
): Promise<Stats> {
  let stats: Stats;
  try {
    stats = await fileSystem.lstat(absolutePath);
  } catch (error) {
    throw toAccessError(error, "path is missing");
  }
  if (stats.isSymbolicLink()) {
    throw new WorkspaceFilesAccessError("symlink", "path component is a symbolic link");
  }
  return stats;
}

/** 验证过的普通文件与真正打开的句柄必须是同一个 inode；不支持 inode 的文件系统跳过比对。 */
function assertSameFile(validated: Stats, opened: Stats): void {
  if (validated.ino === 0 || opened.ino === 0) return;
  if (validated.ino !== opened.ino || validated.dev !== opened.dev) {
    throw new WorkspaceFilesAccessError("path_changed", "path changed while it was being opened");
  }
}

function assertInsideWorkspace(rootRealPath: string, absolutePath: string): void {
  const relativePath = relative(rootRealPath, absolutePath);
  const escapes =
    relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath);
  if (escapes) {
    throw new WorkspaceFilesAccessError("outside_workspace", "path is outside the workspace");
  }
}

function toAccessError(error: unknown, message: string): WorkspaceFilesAccessError {
  if (error instanceof WorkspaceFilesAccessError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") {
    return new WorkspaceFilesAccessError("not_found", message);
  }
  if (code === "ELOOP") return new WorkspaceFilesAccessError("symlink", message);
  if (code === "EISDIR") return new WorkspaceFilesAccessError("not_regular_file", message);
  // 其它错误（权限、IO）只给稳定文案：错误原文里常带绝对路径。
  return new WorkspaceFilesAccessError("unreadable", message);
}

async function readBytes(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, total, length - total, offset + total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  // 复制成独立 buffer，避免 allocUnsafe 共享内存池的无关字节被带出去。
  return Buffer.from(buffer.subarray(0, total));
}

function isContinuationByte(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

/** 前导字节声明的完整长度；非法前导字节返回 0。 */
function utf8SequenceLength(byte: number): number {
  if (byte < 0x80) return 1;
  if (byte >= 0xc2 && byte <= 0xdf) return 2;
  if (byte >= 0xe0 && byte <= 0xef) return 3;
  if (byte >= 0xf0 && byte <= 0xf4) return 4;
  return 0;
}

/**
 * 解析请求起点所属的字符：落在合法多字节序列中间时向后对齐到该字符末尾；
 * 游离续字节或前面不是合法前导字节时说明数据不是 UTF-8，按 binary 结算。
 */
function resolveRangeStart(buffer: Buffer, index: number): { index: number; valid: boolean } {
  if (!isContinuationByte(buffer[index] ?? 0)) return { index, valid: true };
  let lead = index - 1;
  let steps = 0;
  while (
    lead >= 0 &&
    steps < UTF8_MAX_SEQUENCE_BYTES - 1 &&
    isContinuationByte(buffer[lead] ?? 0)
  ) {
    lead -= 1;
    steps += 1;
  }
  if (lead < 0) return { index, valid: false };
  const needed = utf8SequenceLength(buffer[lead] ?? 0);
  if (needed === 0 || lead + needed <= index) return { index, valid: false };
  return { index: lead + needed, valid: true };
}

/** 只丢掉末尾不足一个字符的字节；非法 UTF-8 交给解码器判定 binary。 */
function trimIncompleteSequence(buffer: Buffer, start: number, end: number): number {
  for (let index = end - 1; index >= start && index >= end - UTF8_MAX_SEQUENCE_BYTES; index -= 1) {
    const byte = buffer[index] ?? 0;
    if (isContinuationByte(byte)) continue;
    const needed = utf8SequenceLength(byte);
    if (needed === 0) return end;
    return index + needed <= end ? end : index;
  }
  return end;
}

/**
 * 按 UTF-8 字符边界读取有界范围：起点不在边界时向后对齐，末尾半个字符不交付，
 * 因此 text 永远不会出现因截断产生的替换符。含 NUL 或非 UTF-8 字节时标记 binary。
 */
export async function readUtf8Range(
  file: OpenedRegularFile,
  request: { offset: number; length: number },
): Promise<WorkspaceUtf8RangeSnapshot> {
  const totalBytes = file.size;
  const empty: WorkspaceUtf8RangeSnapshot = {
    offset: request.offset,
    text: "",
    bytes: 0,
    totalBytes,
    truncated: false,
    nextOffset: null,
    binary: false,
  };
  if (request.offset >= totalBytes) return empty;

  const windowStart = Math.max(0, request.offset - UTF8_MAX_SEQUENCE_BYTES);
  const windowEnd = Math.min(totalBytes, request.offset + request.length + UTF8_MAX_SEQUENCE_BYTES);
  const window = await file.read(windowStart, windowEnd - windowStart);
  if (window.byteLength === 0) return empty;
  const start = resolveRangeStart(window, request.offset - windowStart);
  // 起点不是 UTF-8 字符边界（游续字节/非法前导）：这一段内容不能当作文本交付。
  if (!start.valid) return { ...empty, binary: true };
  const leadIndex = start.index;
  const offset = windowStart + leadIndex;
  const available = window.byteLength - leadIndex;
  const reachedEof = windowStart + window.byteLength >= totalBytes;
  // 窗口内可解码的完整字符边界，以及本次请求预算内的边界（两者都要停在完整字符上）。
  const completeEnd = trimIncompleteSequence(window, leadIndex, leadIndex + available);
  const end = trimIncompleteSequence(
    window,
    leadIndex,
    Math.min(leadIndex + Math.min(request.length, available), completeEnd),
  );
  const bytes = Math.max(0, end - leadIndex);
  const slice = window.subarray(leadIndex, end);

  // 文件末尾不足一个字符的字节无法作为文本交付：按非 UTF-8 结算，避免假装读到了尾部。
  let binary = reachedEof && completeEnd < leadIndex + available;
  let text = "";
  if (!binary) {
    if (slice.includes(0)) {
      binary = true;
    } else {
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(slice);
      } catch {
        binary = true;
      }
    }
  }
  const truncated = !reachedEof || end < completeEnd;
  return {
    offset,
    text,
    bytes,
    totalBytes,
    truncated,
    nextOffset: truncated && bytes > 0 ? offset + bytes : null,
    binary,
  };
}
