import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import type { Stats } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  pathMatchesAnyPrefix,
  validateWorkspaceRelativeSegment,
} from "@picode/contracts";
import { isRemoteWorkspaceIdentity } from "@picode/shared";

export const SCOPED_WORKSPACE_FILE_LIMITS = {
  maxPathChars: 400,
  maxDepth: 16,
  maxListEntries: 256,
  maxBatchFiles: 256,
  maxBatchOps: 64,
  maxFileBytes: 512 * 1024,
  maxBatchTotalBytes: 2 * 1024 * 1024,
} as const;

const FORBIDDEN_CHARS = /[<>:"\\|?*\p{Cc}]/u;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/u;
const OPEN_READ_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

export type ScopedWorkspaceFileErrorCode =
  | "invalid_request"
  | "invalid_path"
  | "prefix_denied"
  | "remote_unsupported"
  | "not_found"
  | "not_directory"
  | "not_regular_file"
  | "symlink"
  | "outside_workspace"
  | "path_changed"
  | "file_too_large";

export class ScopedWorkspaceFileError extends Error {
  readonly code: ScopedWorkspaceFileErrorCode;

  constructor(code: ScopedWorkspaceFileErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "ScopedWorkspaceFileError";
  }
}

export interface ScopedWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export type ScopedWorkspaceReadOp =
  | { op: "list"; prefix: string; recursive: boolean; limit: number }
  | { op: "readBatch"; paths: string[]; prefix?: undefined; recursive?: undefined }
  | { op: "readBatch"; paths?: undefined; prefix: string; recursive: boolean };

export type ScopedWorkspaceWriteItem =
  | {
      op: "write";
      path: string;
      content: string;
      expectedSha256?: string;
      expectedMissing?: boolean;
    }
  | {
      op: "delete";
      path: string;
      expectedSha256?: string;
      expectedMissing?: boolean;
    };

export interface ScopedWorkspaceWriteBatchRequest {
  op: "applyBatch";
  ops: ScopedWorkspaceWriteItem[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

export function isPathInsideRoot(rootPath: string, targetPath: string, allowEqual = false): boolean {
  const rel = relative(rootPath, targetPath);
  if (rel === "") return allowEqual;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function normalizeScopedRelativePath(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ScopedWorkspaceFileError("invalid_path", "Path must be a string");
  }
  if (raw.length === 0 || raw !== raw.trim()) {
    throw new ScopedWorkspaceFileError("invalid_path", "Path must be a non-empty trimmed relative path");
  }
  if (raw.length > SCOPED_WORKSPACE_FILE_LIMITS.maxPathChars) {
    throw new ScopedWorkspaceFileError("invalid_path", "Path exceeds character limit");
  }
  if (FORBIDDEN_CHARS.test(raw)) {
    throw new ScopedWorkspaceFileError("invalid_path", "Path contains forbidden characters");
  }
  if (raw.startsWith("/") || raw.endsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw new ScopedWorkspaceFileError("invalid_path", "Path must be workspace-relative without trailing slash");
  }
  const segments = raw.split("/");
  if (segments.length > SCOPED_WORKSPACE_FILE_LIMITS.maxDepth) {
    throw new ScopedWorkspaceFileError("invalid_path", "Path exceeds depth limit");
  }
  for (const segment of segments) {
    const problem = validateWorkspaceRelativeSegment(segment);
    if (problem) {
      throw new ScopedWorkspaceFileError("invalid_path", problem);
    }
  }
  return segments.join("/");
}

export function assertMatchesAllowedPrefixes(
  relativePath: string,
  allowedPrefixes: readonly string[] | undefined,
): void {
  if (!allowedPrefixes) return;
  if (allowedPrefixes.length === 0 || !pathMatchesAnyPrefix(relativePath, allowedPrefixes)) {
    throw new ScopedWorkspaceFileError(
      "prefix_denied",
      `Path "${relativePath}" is outside granted pathPrefixes`,
    );
  }
}

export async function resolveTrustedWorkspaceAnchor(
  target: ScopedWorkspaceTarget,
): Promise<string> {
  if (
    !target.workspacePath ||
    target.remoteSessionId ||
    isRemoteWorkspaceIdentity(target.workspaceIdentity ?? "")
  ) {
    throw new ScopedWorkspaceFileError(
      "remote_unsupported",
      "Scoped workspace file operations are only supported on local workspaces",
    );
  }
  let rootReal: string;
  try {
    rootReal = await realpath(target.workspacePath);
  } catch {
    throw new ScopedWorkspaceFileError("not_found", "Workspace directory does not exist");
  }
  const rootStat = await lstat(rootReal).catch(() => undefined);
  if (!rootStat?.isDirectory()) {
    throw new ScopedWorkspaceFileError("not_directory", "Workspace root is not a directory");
  }
  return rootReal;
}

export async function inspectScopedPath(
  workspaceRoot: string,
  segments: readonly string[],
): Promise<
  | { exists: false; lastExistingIndex: number }
  | { exists: true; absPath: string; stat: Stats }
> {
  let current = workspaceRoot;
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index]!);
    let entryStat: Stats;
    try {
      entryStat = await lstat(current);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return { exists: false, lastExistingIndex: index - 1 };
      }
      throw new ScopedWorkspaceFileError("invalid_path", "Unable to inspect path component");
    }
    if (entryStat.isSymbolicLink()) {
      throw new ScopedWorkspaceFileError("symlink", "Symbolic links are not allowed");
    }
    const isLast = index === segments.length - 1;
    if (!isLast && !entryStat.isDirectory()) {
      throw new ScopedWorkspaceFileError("not_directory", "Intermediate path component is not a directory");
    }
    if (isLast) {
      const targetReal = await realpath(current).catch(() => undefined);
      if (!targetReal || !isPathInsideRoot(workspaceRoot, targetReal, false)) {
        throw new ScopedWorkspaceFileError("outside_workspace", "Resolved path escapes workspace");
      }
      return { exists: true, absPath: current, stat: entryStat };
    }
  }
  throw new ScopedWorkspaceFileError("invalid_path", "Path cannot target workspace root");
}

export async function ensureTrustedParentDirectory(
  workspaceRoot: string,
  dirSegments: readonly string[],
): Promise<string> {
  let current = workspaceRoot;
  for (const segment of dirSegments) {
    current = join(current, segment);
    let existing: Stats | undefined;
    try {
      existing = await lstat(current);
    } catch (error) {
      if (!isNodeError(error) || error.code !== "ENOENT") {
        throw new ScopedWorkspaceFileError("invalid_path", "Unable to inspect parent directory");
      }
    }
    if (!existing) {
      try {
        await mkdir(current);
      } catch (error) {
        if (!isNodeError(error) || error.code !== "EEXIST") throw error;
      }
      existing = await lstat(current);
    }
    if (existing.isSymbolicLink()) {
      throw new ScopedWorkspaceFileError("symlink", "Symbolic link directories are not allowed");
    }
    if (!existing.isDirectory()) {
      throw new ScopedWorkspaceFileError("not_directory", "Parent path is not a directory");
    }
  }
  const realDir = await realpath(current);
  if (!isPathInsideRoot(workspaceRoot, realDir, false)) {
    throw new ScopedWorkspaceFileError("outside_workspace", "Parent directory escapes workspace");
  }
  return current;
}

export async function readTrustedFileSnapshot(
  absPath: string,
  expectedStat: Stats,
): Promise<{ content: string; bytes: number; mtimeMs: number; sha256: string }> {
  if (!expectedStat.isFile()) {
    throw new ScopedWorkspaceFileError("not_regular_file", "Target is not a regular file");
  }
  if (expectedStat.size > SCOPED_WORKSPACE_FILE_LIMITS.maxFileBytes) {
    throw new ScopedWorkspaceFileError("file_too_large", "File exceeds maximum allowed byte size");
  }
  let handle;
  try {
    handle = await open(absPath, OPEN_READ_FLAGS);
  } catch (error) {
    if (isNodeError(error) && (error.code === "ELOOP" || error.code === "ENOTDIR")) {
      throw new ScopedWorkspaceFileError("symlink", "Symbolic links cannot be opened");
    }
    throw error;
  }
  try {
    const fdStat = await handle.stat();
    if (!fdStat.isFile()) {
      throw new ScopedWorkspaceFileError("not_regular_file", "Opened target is not a regular file");
    }
    if (fdStat.dev !== expectedStat.dev || fdStat.ino !== expectedStat.ino) {
      throw new ScopedWorkspaceFileError("path_changed", "File changed while opening");
    }
    if (fdStat.size > SCOPED_WORKSPACE_FILE_LIMITS.maxFileBytes) {
      throw new ScopedWorkspaceFileError("file_too_large", "File exceeds maximum allowed byte size");
    }
    const buf = Buffer.allocUnsafe(fdStat.size);
    let offset = 0;
    while (offset < fdStat.size) {
      const readRes = await handle.read(buf, offset, fdStat.size - offset, offset);
      if (readRes.bytesRead === 0) break;
      offset += readRes.bytesRead;
    }
    const slice = buf.subarray(0, offset);
    if (slice.includes(0)) {
      throw new ScopedWorkspaceFileError("not_regular_file", "Binary files are not supported");
    }
    const content = new TextDecoder("utf-8", { fatal: true }).decode(slice);
    const sha256 = createHash("sha256").update(slice).digest("hex");
    return { content, bytes: slice.byteLength, mtimeMs: fdStat.mtimeMs, sha256 };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export function parseScopedReadOp(raw: unknown): ScopedWorkspaceReadOp {
  if (!isRecord(raw) || (raw.op !== "list" && raw.op !== "readBatch")) {
    throw new ScopedWorkspaceFileError("invalid_request", "Unsupported scoped file read op");
  }
  if (raw.op === "list") {
    for (const key of Object.keys(raw)) {
      if (key !== "op" && key !== "prefix" && key !== "recursive" && key !== "limit") {
        throw new ScopedWorkspaceFileError("invalid_request", `Unknown field "${key}"`);
      }
    }
    const prefix = normalizeScopedRelativePath(raw.prefix);
    const recursive = raw.recursive === true;
    if (raw.recursive !== undefined && typeof raw.recursive !== "boolean") {
      throw new ScopedWorkspaceFileError("invalid_request", "`recursive` must be boolean");
    }
    let limit: number = SCOPED_WORKSPACE_FILE_LIMITS.maxListEntries;
    if (raw.limit !== undefined) {
      if (typeof raw.limit !== "number" || !Number.isInteger(raw.limit) || raw.limit < 1) {
        throw new ScopedWorkspaceFileError("invalid_request", "`limit` must be a positive integer");
      }
      limit = Math.min(raw.limit, SCOPED_WORKSPACE_FILE_LIMITS.maxListEntries);
    }
    return { op: "list", prefix, recursive, limit };
  }
  for (const key of Object.keys(raw)) {
    if (key !== "op" && key !== "paths" && key !== "prefix" && key !== "recursive") {
      throw new ScopedWorkspaceFileError("invalid_request", `Unknown field "${key}"`);
    }
  }
  if (raw.paths !== undefined && raw.prefix !== undefined) {
    throw new ScopedWorkspaceFileError("invalid_request", "Specify either `paths` or `prefix`, not both");
  }
  if (raw.paths !== undefined) {
    if (!Array.isArray(raw.paths) || raw.paths.length > SCOPED_WORKSPACE_FILE_LIMITS.maxBatchFiles) {
      throw new ScopedWorkspaceFileError("invalid_request", "`paths` exceeds batch limit");
    }
    const paths = [...new Set(raw.paths.map((item) => normalizeScopedRelativePath(item)))];
    return { op: "readBatch", paths };
  }
  if (raw.prefix !== undefined) {
    const prefix = normalizeScopedRelativePath(raw.prefix);
    const recursive = raw.recursive === true;
    if (raw.recursive !== undefined && typeof raw.recursive !== "boolean") {
      throw new ScopedWorkspaceFileError("invalid_request", "`recursive` must be boolean");
    }
    return { op: "readBatch", prefix, recursive };
  }
  throw new ScopedWorkspaceFileError("invalid_request", "`readBatch` requires `paths` or `prefix`");
}

export function parseScopedWriteBatchRequest(raw: unknown): ScopedWorkspaceWriteBatchRequest {
  if (!isRecord(raw) || raw.op !== "applyBatch") {
    throw new ScopedWorkspaceFileError("invalid_request", "Unsupported scoped file write op");
  }
  for (const key of Object.keys(raw)) {
    if (key !== "op" && key !== "ops") {
      throw new ScopedWorkspaceFileError("invalid_request", `Unknown field "${key}"`);
    }
  }
  if (!Array.isArray(raw.ops) || raw.ops.length === 0 || raw.ops.length > SCOPED_WORKSPACE_FILE_LIMITS.maxBatchOps) {
    throw new ScopedWorkspaceFileError("invalid_request", "`ops` must contain 1..64 operations");
  }
  const seenPaths = new Set<string>();
  const ops: ScopedWorkspaceWriteItem[] = [];
  let totalWriteBytes = 0;
  for (const entry of raw.ops) {
    if (!isRecord(entry) || (entry.op !== "write" && entry.op !== "delete")) {
      throw new ScopedWorkspaceFileError("invalid_request", "Each op must be `write` or `delete`");
    }
    const allowedKeys =
      entry.op === "write"
        ? ["op", "path", "content", "expectedSha256", "expectedMissing"]
        : ["op", "path", "expectedSha256", "expectedMissing"];
    for (const key of Object.keys(entry)) {
      if (!allowedKeys.includes(key)) {
        throw new ScopedWorkspaceFileError("invalid_request", `Unknown op field "${key}"`);
      }
    }
    const path = normalizeScopedRelativePath(entry.path);
    if (seenPaths.has(path)) {
      throw new ScopedWorkspaceFileError("invalid_request", `Duplicate batch target "${path}"`);
    }
    seenPaths.add(path);
    if (entry.expectedSha256 !== undefined && entry.expectedMissing === true) {
      throw new ScopedWorkspaceFileError(
        "invalid_request",
        "Cannot specify both `expectedSha256` and `expectedMissing`",
      );
    }
    let expectedSha256: string | undefined;
    if (entry.expectedSha256 !== undefined) {
      if (typeof entry.expectedSha256 !== "string" || !SHA256_HEX_PATTERN.test(entry.expectedSha256)) {
        throw new ScopedWorkspaceFileError("invalid_request", "`expectedSha256` must be a 64-char hex digest");
      }
      expectedSha256 = entry.expectedSha256;
    }
    if (entry.expectedMissing !== undefined && typeof entry.expectedMissing !== "boolean") {
      throw new ScopedWorkspaceFileError("invalid_request", "`expectedMissing` must be a boolean");
    }
    const expectedMissing = entry.expectedMissing === true ? true : undefined;
    if (entry.op === "write") {
      if (typeof entry.content !== "string") {
        throw new ScopedWorkspaceFileError("invalid_request", "Write op requires string `content`");
      }
      const bytes = Buffer.byteLength(entry.content, "utf8");
      if (bytes > SCOPED_WORKSPACE_FILE_LIMITS.maxFileBytes) {
        throw new ScopedWorkspaceFileError("file_too_large", "File content exceeds byte limit");
      }
      totalWriteBytes += bytes;
      if (totalWriteBytes > SCOPED_WORKSPACE_FILE_LIMITS.maxBatchTotalBytes) {
        throw new ScopedWorkspaceFileError("file_too_large", "Batch write exceeds total byte limit");
      }
      ops.push({
        op: "write",
        path,
        content: entry.content,
        ...(expectedSha256 ? { expectedSha256 } : {}),
        ...(expectedMissing ? { expectedMissing } : {}),
      });
    } else {
      ops.push({
        op: "delete",
        path,
        ...(expectedSha256 ? { expectedSha256 } : {}),
        ...(expectedMissing ? { expectedMissing } : {}),
      });
    }
  }
  return { op: "applyBatch", ops };
}
