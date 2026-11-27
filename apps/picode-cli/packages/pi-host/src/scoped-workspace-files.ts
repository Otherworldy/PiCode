import { createHash } from "node:crypto";
import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { atomicWritePrivateTextFile, ensureAppDataDir, withFileLock } from "@picode/shared/node";
import {
  assertMatchesAllowedPrefixes,
  ensureTrustedParentDirectory,
  inspectScopedPath,
  normalizeScopedRelativePath,
  parseScopedReadOp,
  parseScopedWriteBatchRequest,
  readTrustedFileSnapshot,
  resolveTrustedWorkspaceAnchor,
  SCOPED_WORKSPACE_FILE_LIMITS,
  ScopedWorkspaceFileError,
  type ScopedWorkspaceTarget,
  type ScopedWorkspaceWriteItem,
} from "./scoped-workspace-files-path.js";

export {
  SCOPED_WORKSPACE_FILE_LIMITS,
  ScopedWorkspaceFileError,
  assertMatchesAllowedPrefixes,
  normalizeScopedRelativePath,
  type ScopedWorkspaceFileErrorCode,
  type ScopedWorkspaceTarget,
} from "./scoped-workspace-files-path.js";

export interface ScopedWorkspaceListEntry {
  path: string;
  name: string;
  type: "file" | "directory";
  sizeBytes: number | null;
  mtimeMs: number | null;
}

export interface ScopedWorkspaceReadFile {
  path: string;
  content: string;
  bytes: number;
  mtimeMs: number;
  sha256: string;
}

export interface ScopedWorkspaceWriteConflict {
  path: string;
  reason: "sha256_mismatch" | "expected_file_missing" | "expected_missing_but_exists";
  actualSha256?: string;
}

export type ScopedWorkspaceWriteResult =
  | {
      status: "ok";
      applied: Array<
        { op: "write"; path: string; bytes: number; sha256: string } | { op: "delete"; path: string }
      >;
    }
  | {
      status: "conflict";
      conflicts: ScopedWorkspaceWriteConflict[];
    };

async function resolveWorkspaceFileLockPath(input: {
  storageRoot?: string;
  workspacePath: string;
}): Promise<string> {
  const rootReal = await realpath(input.workspacePath).catch(() => resolve(input.workspacePath));
  const canonical =
    process.platform === "win32" ? rootReal.replaceAll("\\", "/").toLowerCase() : rootReal;
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 24);
  return input.storageRoot
    ? join(input.storageRoot, "workspace-locks", hash)
    : join(ensureAppDataDir(rootReal), "workspace-files");
}

/** 跨 runner `workspace.files.write` 与会话内 `pi.gui` 共用的工作区文件锁。 */
export async function withScopedWorkspaceFileLock<T>(
  input: { storageRoot?: string; workspacePath: string; signal?: AbortSignal },
  fn: () => Promise<T>,
): Promise<T> {
  input.signal?.throwIfAborted();
  const lockPath = await resolveWorkspaceFileLockPath(input);
  return withFileLock(lockPath, async () => {
    input.signal?.throwIfAborted();
    return fn();
  });
}

async function collectDirectoryEntries(input: {
  dirAbs: string;
  dirRel: string;
  recursive: boolean;
  limit: number;
  entries: ScopedWorkspaceListEntry[];
  signal?: AbortSignal;
}): Promise<{ truncated: boolean }> {
  input.signal?.throwIfAborted();
  const dirents = await readdir(input.dirAbs, { withFileTypes: true });
  dirents.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  for (const dirent of dirents) {
    input.signal?.throwIfAborted();
    if (dirent.isSymbolicLink() || dirent.name.toLowerCase() === ".git") continue;
    const childRel = `${input.dirRel}/${dirent.name}`;
    try {
      normalizeScopedRelativePath(childRel);
    } catch {
      continue;
    }
    const childAbs = join(input.dirAbs, dirent.name);
    const childStat = await lstat(childAbs).catch(() => undefined);
    if (!childStat || childStat.isSymbolicLink()) continue;
    if (childStat.isFile()) {
      if (input.entries.length >= input.limit) return { truncated: true };
      input.entries.push({
        path: childRel,
        name: dirent.name,
        type: "file",
        sizeBytes: childStat.size,
        mtimeMs: childStat.mtimeMs,
      });
    } else if (childStat.isDirectory()) {
      if (input.entries.length >= input.limit) return { truncated: true };
      input.entries.push({
        path: childRel,
        name: dirent.name,
        type: "directory",
        sizeBytes: null,
        mtimeMs: childStat.mtimeMs,
      });
      if (input.recursive) {
        const sub = await collectDirectoryEntries({
          dirAbs: childAbs,
          dirRel: childRel,
          recursive: true,
          limit: input.limit,
          entries: input.entries,
          signal: input.signal,
        });
        if (sub.truncated) return { truncated: true };
      }
    }
  }
  return { truncated: false };
}

export async function executeScopedWorkspaceRead(input: {
  target: ScopedWorkspaceTarget;
  allowedPrefixes?: readonly string[];
  request: unknown;
  signal?: AbortSignal;
}): Promise<unknown> {
  input.signal?.throwIfAborted();
  const parsed = parseScopedReadOp(input.request);
  const workspaceRoot = await resolveTrustedWorkspaceAnchor(input.target);

  if (parsed.op === "list") {
    assertMatchesAllowedPrefixes(parsed.prefix, input.allowedPrefixes);
    const inspected = await inspectScopedPath(workspaceRoot, parsed.prefix.split("/"));
    if (!inspected.exists) {
      return { status: "ok", exists: false, prefix: parsed.prefix, entries: [], truncated: false };
    }
    if (inspected.stat.isFile()) {
      return {
        status: "ok",
        exists: true,
        prefix: parsed.prefix,
        entries: [
          {
            path: parsed.prefix,
            name: parsed.prefix.split("/").at(-1) ?? parsed.prefix,
            type: "file",
            sizeBytes: inspected.stat.size,
            mtimeMs: inspected.stat.mtimeMs,
          },
        ],
        truncated: false,
      };
    }
    if (!inspected.stat.isDirectory()) {
      throw new ScopedWorkspaceFileError("not_directory", "Target prefix is not a directory");
    }
    const entries: ScopedWorkspaceListEntry[] = [];
    const { truncated } = await collectDirectoryEntries({
      dirAbs: inspected.absPath,
      dirRel: parsed.prefix,
      recursive: parsed.recursive,
      limit: parsed.limit,
      entries,
      signal: input.signal,
    });
    return { status: "ok", exists: true, prefix: parsed.prefix, entries, truncated };
  }

  let candidatePaths: string[];
  let truncated = false;
  if (parsed.paths !== undefined) {
    for (const rel of parsed.paths) {
      assertMatchesAllowedPrefixes(rel, input.allowedPrefixes);
    }
    candidatePaths = parsed.paths;
  } else {
    assertMatchesAllowedPrefixes(parsed.prefix, input.allowedPrefixes);
    const inspected = await inspectScopedPath(workspaceRoot, parsed.prefix.split("/"));
    if (!inspected.exists) {
      return { status: "ok", files: [], missing: [], skipped: [], truncated: false };
    }
    if (inspected.stat.isFile()) {
      candidatePaths = [parsed.prefix];
    } else if (inspected.stat.isDirectory()) {
      const listed: ScopedWorkspaceListEntry[] = [];
      const collected = await collectDirectoryEntries({
        dirAbs: inspected.absPath,
        dirRel: parsed.prefix,
        recursive: parsed.recursive,
        limit: SCOPED_WORKSPACE_FILE_LIMITS.maxBatchFiles,
        entries: listed,
        signal: input.signal,
      });
      truncated = collected.truncated;
      candidatePaths = listed.filter((e) => e.type === "file").map((e) => e.path);
    } else {
      throw new ScopedWorkspaceFileError("not_regular_file", "Target is not a file or directory");
    }
  }

  const files: ScopedWorkspaceReadFile[] = [];
  const missing: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  let totalBytes = 0;

  for (const rel of candidatePaths) {
    input.signal?.throwIfAborted();
    if (files.length >= SCOPED_WORKSPACE_FILE_LIMITS.maxBatchFiles) {
      truncated = true;
      break;
    }
    const inspected = await inspectScopedPath(workspaceRoot, rel.split("/"));
    if (!inspected.exists) {
      missing.push(rel);
      continue;
    }
    try {
      const snap = await readTrustedFileSnapshot(inspected.absPath, inspected.stat);
      if (totalBytes + snap.bytes > SCOPED_WORKSPACE_FILE_LIMITS.maxBatchTotalBytes) {
        truncated = true;
        break;
      }
      totalBytes += snap.bytes;
      files.push({ path: rel, ...snap });
    } catch (error) {
      if (
        error instanceof ScopedWorkspaceFileError &&
        (error.code === "symlink" || error.code === "outside_workspace")
      ) {
        throw error;
      }
      skipped.push({
        path: rel,
        reason: error instanceof ScopedWorkspaceFileError ? error.code : "unreadable",
      });
    }
  }
  return { status: "ok", files, missing, skipped, truncated };
}

async function checkWritePreconditions(
  workspaceRoot: string,
  ops: readonly ScopedWorkspaceWriteItem[],
): Promise<ScopedWorkspaceWriteConflict[]> {
  const conflicts: ScopedWorkspaceWriteConflict[] = [];
  for (const op of ops) {
    const inspected = await inspectScopedPath(workspaceRoot, op.path.split("/"));
    if (inspected.exists) {
      if (inspected.stat.isSymbolicLink()) {
        throw new ScopedWorkspaceFileError("symlink", "Symbolic links are not allowed");
      }
      if (!inspected.stat.isFile()) {
        throw new ScopedWorkspaceFileError("not_regular_file", "Target path is not a regular file");
      }
      if (op.expectedMissing) {
        conflicts.push({ path: op.path, reason: "expected_missing_but_exists" });
        continue;
      }
      if (op.expectedSha256 !== undefined) {
        const snap = await readTrustedFileSnapshot(inspected.absPath, inspected.stat);
        if (snap.sha256 !== op.expectedSha256) {
          conflicts.push({
            path: op.path,
            reason: "sha256_mismatch",
            actualSha256: snap.sha256,
          });
        }
      }
    } else if (op.expectedSha256 !== undefined) {
      conflicts.push({ path: op.path, reason: "expected_file_missing" });
    }
  }
  return conflicts;
}

export async function executeScopedWorkspaceWrite(input: {
  storageRoot?: string;
  target: ScopedWorkspaceTarget;
  allowedPrefixes: readonly string[];
  request: unknown;
  signal?: AbortSignal;
  onBeforeCommit?: () => void | Promise<void>;
}): Promise<ScopedWorkspaceWriteResult> {
  if (input.allowedPrefixes.length === 0) {
    throw new ScopedWorkspaceFileError("prefix_denied", "Write requires non-empty pathPrefixes");
  }
  const parsed = parseScopedWriteBatchRequest(input.request);
  for (const op of parsed.ops) {
    assertMatchesAllowedPrefixes(op.path, input.allowedPrefixes);
  }
  const workspaceRoot = await resolveTrustedWorkspaceAnchor(input.target);

  return withScopedWorkspaceFileLock(
    {
      ...(input.storageRoot ? { storageRoot: input.storageRoot } : {}),
      workspacePath: workspaceRoot,
      signal: input.signal,
    },
    async () => {
      const conflicts = await checkWritePreconditions(workspaceRoot, parsed.ops);
      if (conflicts.length > 0) {
        return { status: "conflict", conflicts };
      }
      await input.onBeforeCommit?.();

      const applied: Extract<ScopedWorkspaceWriteResult, { status: "ok" }>["applied"] = [];
      for (const op of parsed.ops) {
        input.signal?.throwIfAborted();
        const segments = op.path.split("/");
        const fileName = segments.at(-1)!;
        const parentSegments = segments.slice(0, -1);
        if (op.op === "write") {
          const parentDir = await ensureTrustedParentDirectory(workspaceRoot, parentSegments);
          const absPath = join(parentDir, fileName);
          const existing = await lstat(absPath).catch(() => undefined);
          if (existing?.isSymbolicLink()) {
            throw new ScopedWorkspaceFileError("symlink", "Symbolic links are not allowed");
          }
          if (existing && !existing.isFile()) {
            throw new ScopedWorkspaceFileError("not_regular_file", "Target is not a regular file");
          }
          await atomicWritePrivateTextFile(absPath, op.content);
          const buf = Buffer.from(op.content, "utf8");
          applied.push({
            op: "write",
            path: op.path,
            bytes: buf.byteLength,
            sha256: createHash("sha256").update(buf).digest("hex"),
          });
        } else {
          const inspected = await inspectScopedPath(workspaceRoot, segments);
          if (inspected.exists) {
            if (!inspected.stat.isFile()) {
              throw new ScopedWorkspaceFileError("not_regular_file", "Cannot delete non-file path");
            }
            await rm(inspected.absPath);
          }
          applied.push({ op: "delete", path: op.path });
        }
      }
      return { status: "ok", applied };
    },
  );
}
