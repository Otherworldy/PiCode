/**
 * 原生插件受管文件引用的 Node 适配器（OpenSpec task 4.6 Host 半段）。
 *
 * 两个端口：
 * - 工作区读取：绝对路径只在这里出现。相对路径由既有 `nativePluginWorkspaceFilesAccess`
 *   按 realpath、逐段拒绝链接、普通文件与 inode 复核后读取，不在本文件重写边界判断。
 * - 字节存储：写到既有数据根下的 `tmp/plugin-file-references`，文件名用 Host 生成的 UUID，
 *   不使用展示名，也不把绝对路径或工作区 key 写进存储。
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { getZCodeDataRootDir } from "../paths.js";
import type {
  PluginFileReferenceFileIdentity,
  PluginFileReferenceStoragePort,
  PluginFileReferenceWorkspaceFilePort,
  PluginFileReferenceWorkspaceResolveOutcome,
} from "../picode-agent/nativePluginFileReferencesContract.js";
import {
  createWorkspaceFilesAccess,
  parseWorkspaceRelativePath,
  WorkspaceFilesAccessError,
  type OpenedRegularFile,
} from "./nativePluginWorkspaceFilesAccess.js";

const DEFAULT_MAX_PATH_CHARS = 1_024;
const DEFAULT_MAX_DEPTH = 64;
const BLOB_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;

export interface CreateNodePluginFileReferenceStorageOptions {
  /** 缺省 `{dataRoot}/tmp/plugin-file-references`。 */
  rootDir?: string;
  createBlobId?: () => string;
}

function blobPath(rootDir: string, blobId: string): string | null {
  if (!BLOB_ID_PATTERN.test(blobId)) return null;
  return join(rootDir, `${blobId}.bin`);
}

export function createNodePluginFileReferenceStorage(
  options: CreateNodePluginFileReferenceStorageOptions = {},
): PluginFileReferenceStoragePort {
  const rootDir = options.rootDir ?? join(getZCodeDataRootDir(), "tmp", "plugin-file-references");
  const createBlobId = options.createBlobId ?? randomUUID;

  return {
    async put(input) {
      await mkdir(rootDir, { recursive: true });
      const blobId = createBlobId();
      const path = blobPath(rootDir, blobId);
      if (!path) throw new Error("Plugin file reference blob id is not portable");
      await writeFile(path, input.bytes, { flag: "wx", mode: 0o600 });
      return { blobId };
    },
    async read(blobId) {
      const path = blobPath(rootDir, blobId);
      if (!path) return null;
      try {
        return await readFile(path);
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "ENOENT") return null;
        throw error;
      }
    },
    async remove(blobId) {
      const path = blobPath(rootDir, blobId);
      if (!path) return;
      try {
        await unlink(path);
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "ENOENT") return;
        throw error;
      }
    },
  };
}

export interface CreateNodePluginFileReferenceWorkspacePortOptions {
  maxPathChars?: number;
  maxDepth?: number;
}

/** 绝对路径 → 工作区相对 POSIX 路径；越界、非绝对与无法归一的路径都返回 null。 */
function toWorkspaceRelativePath(workspaceRoot: string, path: string): string | null {
  if (!isAbsolute(workspaceRoot) || !isAbsolute(path)) return null;
  const relativePath = relative(workspaceRoot, path);
  if (relativePath.length === 0 || relativePath === "..") return null;
  if (relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) return null;
  return relativePath.replaceAll("\\", "/");
}

function mapAccessError(error: unknown): {
  status: "rejected";
  reason:
    | "target-outside-workspace"
    | "target-not-regular-file"
    | "target-too-large"
    | "target-unreadable";
} {
  const code = error instanceof WorkspaceFilesAccessError ? error.code : undefined;
  switch (code) {
    case "outside_workspace":
    case "invalid_path":
      return { status: "rejected", reason: "target-outside-workspace" };
    case "not_found":
    case "not_directory":
    case "not_regular_file":
    case "symlink":
    case "path_changed":
      return { status: "rejected", reason: "target-not-regular-file" };
    default:
      return { status: "rejected", reason: "target-unreadable" };
  }
}

/** 文件身份：`dev`/`ino` 任一为 0 说明文件系统没给 inode，不能当作已验证。 */
function identityOf(file: { dev: number; ino: number }): PluginFileReferenceFileIdentity | null {
  if (file.dev === 0 || file.ino === 0) return null;
  return { dev: file.dev, ino: file.ino };
}

/** 解析不读字节：`target-too-large` 在这里没有意义，按不可读结算。 */
function mapResolveError(error: unknown): {
  status: "rejected";
  reason: "target-outside-workspace" | "target-not-regular-file" | "target-unreadable";
} {
  const { reason } = mapAccessError(error);
  switch (reason) {
    case "target-outside-workspace":
    case "target-not-regular-file":
      return { status: "rejected", reason };
    default:
      return { status: "rejected", reason: "target-unreadable" };
  }
}

export function createNodePluginFileReferenceWorkspacePort(
  options: CreateNodePluginFileReferenceWorkspacePortOptions = {},
): PluginFileReferenceWorkspaceFilePort {
  const maxPathChars = options.maxPathChars ?? DEFAULT_MAX_PATH_CHARS;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

  return {
    async read(input) {
      const relativePath = toWorkspaceRelativePath(input.workspaceRoot, input.path);
      if (!relativePath) {
        return { status: "rejected", reason: "target-outside-workspace" };
      }
      const segments = parseWorkspaceRelativePath(relativePath, maxPathChars, maxDepth);
      if (!segments) {
        return { status: "rejected", reason: "target-outside-workspace" };
      }

      let file: OpenedRegularFile | undefined;
      try {
        const access = await createWorkspaceFilesAccess({
          workspacePath: input.workspaceRoot,
        });
        file = await access.openRegularFile(segments);
        if (file.size > input.maxBytes) {
          return { status: "rejected", reason: "target-too-large" };
        }
        const bytes = await file.read(0, file.size);
        if (bytes.byteLength !== file.size) {
          return { status: "rejected", reason: "target-unreadable" };
        }
        return {
          status: "read",
          bytes,
          displayName: basename(input.path),
          // 受控打开的私有元数据：锚定根 + 相对路径 + 实际读到的文件身份。
          openTarget: {
            identity: identityOf(file),
            relativePath: segments.join("/"),
            workspaceRoot: access.rootRealPath,
          },
        };
      } catch (error) {
        return mapAccessError(error);
      } finally {
        await file?.close().catch(() => undefined);
      }
    },
    async resolveForOpen(input) {
      // 只接受工作区相对路径：绝对路径、`..`、盘符与反斜杠都交给既有解析器拒绝。
      const segments = parseWorkspaceRelativePath(input.relativePath, maxPathChars, maxDepth);
      if (!segments || segments.length === 0) {
        return { status: "rejected", reason: "target-outside-workspace" };
      }
      try {
        const access = await createWorkspaceFilesAccess({ workspacePath: input.workspaceRoot });
        const resolved = await access.resolveRegularFile(segments);
        const outcome: PluginFileReferenceWorkspaceResolveOutcome = {
          status: "resolved",
          identity: identityOf(resolved),
          path: resolved.path,
          workspaceRoot: access.rootRealPath,
        };
        return outcome;
      } catch (error) {
        return mapResolveError(error);
      }
    },
  };
}
