import { createHash, randomUUID } from "node:crypto";
import { createReadStream, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

/**
 * 规范化安装树摘要：按相对路径排序，逐文件累加「相对路径 + 内容 sha256」。
 * 用于把能力授权绑定到实际安装内容，而不只是下载包。
 *
 * 拒绝符号链接与逃出根目录的路径：真实安装树里出现它们时无法保证后续读取的是同一份内容。
 */
export function computePluginInstallDigest(rootPath: string): string {
  const root = resolve(rootPath);
  const realRoot = realpathSync(root);
  const entries: PluginInstallTreeEntry[] = [];
  collectSync(realRoot, realRoot, entries);
  return digestEntries(entries);
}

/** 同一规范算法的异步版本：安装流程（staging 目录可能很大）用它，避免阻塞事件循环。 */
export async function computePluginInstallDigestAsync(rootPath: string): Promise<string> {
  const root = resolve(rootPath);
  const realRoot = await realpath(root);
  const entries: PluginInstallTreeEntry[] = [];
  await collectAsync(realRoot, realRoot, entries);
  return digestEntries(entries);
}

/**
 * 一份安装树的规范化条目。`size` 只用于资源视图的大小上限与一致性核对，
 * 不进入摘要累加：加入它会让已保存的授权摘要全部失效。
 */
export interface PluginInstallTreeEntry {
  relativePath: string;
  sha256: string;
  size: number;
}

/** 两条采集路径共用同一份累加规则，摘要必须逐字节一致。 */
export function digestPluginInstallEntries(entries: readonly PluginInstallTreeEntry[]): string {
  const sorted = [...entries].sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );
  const hash = createHash("sha256");
  for (const entry of sorted) {
    hash.update(`${entry.relativePath}\u0000${entry.sha256}\n`);
  }
  return hash.digest("hex");
}

function digestEntries(entries: readonly PluginInstallTreeEntry[]): string {
  return digestPluginInstallEntries(entries);
}

function toEntry(
  root: string,
  realPath: string,
  content: Buffer,
  size: number,
): PluginInstallTreeEntry {
  return {
    relativePath: relative(root, realPath).split(sep).join("/"),
    sha256: createHash("sha256").update(content).digest("hex"),
    size,
  };
}

function collectSync(root: string, dir: string, out: PluginInstallTreeEntry[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      throw new Error(`Plugin install contains a symbolic link: ${relative(root, full)}`);
    }
    if (stat.isDirectory()) {
      collectSync(root, full, out);
      continue;
    }
    if (!stat.isFile()) continue;
    // realpath 再校验一次：目录联结或挂载点不能把读取带出根外。
    const real = realpathSync(full);
    if (escapesRoot(root, real)) {
      throw new Error(`Plugin install escapes its root: ${relative(root, full)}`);
    }
    out.push(toEntry(root, real, readFileSync(real), stat.size));
  }
}

async function collectAsync(
  root: string,
  dir: string,
  out: PluginInstallTreeEntry[],
): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const stat = await lstat(full);
    if (stat.isSymbolicLink()) {
      throw new Error(`Plugin install contains a symbolic link: ${relative(root, full)}`);
    }
    if (stat.isDirectory()) {
      await collectAsync(root, full, out);
      continue;
    }
    if (!stat.isFile()) continue;
    const real = await realpath(full);
    if (escapesRoot(root, real)) {
      throw new Error(`Plugin install escapes its root: ${relative(root, full)}`);
    }
    out.push(toEntry(root, real, await readFile(real), stat.size));
  }
}

function escapesRoot(root: string, realPath: string): boolean {
  const rel = relative(root, realPath);
  return rel.startsWith("..") || resolve(root, rel) !== realPath;
}

/**
 * 构建执行副本时的硬边界：条目数、单文件字节与总字节。调用方只能收紧，不能放宽。
 * 三项都按实际读到的字节累计，不信任目录项里声明的大小。
 */
export interface PluginInstallCopyLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

/** 采集 / 复制失败的归类：安全拒绝、超限与「这份安装读不到」分开诊断。 */
type PluginInstallTreeErrorReason = "limit" | "unavailable" | "unsafe_entry";

interface PluginInstallTreeError extends Error {
  reason: PluginInstallTreeErrorReason;
}

function treeError(reason: PluginInstallTreeErrorReason, message: string): PluginInstallTreeError {
  return Object.assign(new Error(message), { name: "PluginInstallTreeError", reason });
}

interface ScanInput {
  limits: PluginInstallCopyLimits;
  signal?: AbortSignal;
}

/**
 * 有界采集：先按目录项与 stat 大小判定上限，再流式读取并核对实际字节。
 * 链接、特殊文件与逃出根外的路径在读取前拒绝；摘要沿用既有累加规则。
 */
export async function scanPluginInstallTree(input: {
  limits: PluginInstallCopyLimits;
  rootPath: string;
  signal?: AbortSignal;
}): Promise<{
  digest: string;
  entries: PluginInstallTreeEntry[];
  realRootPath: string;
  totalEntries: number;
  totalBytes: number;
}> {
  const realRootPath = await realpath(input.rootPath);
  const entries: PluginInstallTreeEntry[] = [];
  const budget = { bytes: 0, entries: 0 };
  await scanDirectory(realRootPath, realRootPath, "", entries, budget, input);
  return {
    digest: digestPluginInstallEntries(entries),
    entries,
    realRootPath,
    totalEntries: budget.entries,
    totalBytes: budget.bytes,
  };
}

async function scanDirectory(
  root: string,
  dir: string,
  prefix: string,
  out: PluginInstallTreeEntry[],
  budget: { bytes: number; entries: number },
  input: ScanInput,
): Promise<void> {
  for (const dirent of await readdir(dir, { withFileTypes: true })) {
    throwIfAborted(input.signal);
    const full = join(dir, dirent.name);
    const relativePath = prefix === "" ? dirent.name : `${prefix}/${dirent.name}`;
    budget.entries += 1;
    if (budget.entries > input.limits.maxEntries) {
      throw treeError("limit", `Plugin install exceeds the entry limit: ${relativePath}`);
    }
    const stat = await lstat(full);
    if (stat.isSymbolicLink()) {
      throw treeError("unsafe_entry", `Plugin install contains a symbolic link: ${relativePath}`);
    }
    if (stat.isDirectory()) {
      await scanDirectory(root, full, relativePath, out, budget, input);
      continue;
    }
    if (!stat.isFile()) {
      throw treeError("unsafe_entry", `Plugin install contains a special file: ${relativePath}`);
    }
    if (stat.size > input.limits.maxEntryBytes) {
      throw treeError("limit", `Plugin install file exceeds the file size limit: ${relativePath}`);
    }
    const remainingBytes = input.limits.maxTotalBytes - budget.bytes;
    if (stat.size > remainingBytes) {
      throw treeError("limit", `Plugin install exceeds the size limit: ${relativePath}`);
    }
    // realpath 再校验一次：目录联结或挂载点不能把读取带出根外。
    const real = await realpath(full);
    if (escapesRoot(root, real)) {
      throw treeError("unsafe_entry", `Plugin install escapes its root: ${relativePath}`);
    }
    const hashed = await hashBoundedFile(real, remainingBytes, input.signal);
    if (hashed.size !== stat.size) {
      throw treeError(
        "unavailable",
        `Plugin install file changed while being read: ${relativePath}`,
      );
    }
    budget.bytes += hashed.size;
    out.push({ relativePath, sha256: hashed.sha256, size: hashed.size });
  }
}

/**
 * 把已校验的安装树复制成独立副本：只写新文件（`wx`），不建链接、不引用源字节。
 * 逐文件回读副本核对 sha256，完成后按副本实际字节重算摘要并与源摘要比对。
 */
export async function materializePluginInstallCopy(input: {
  entries: readonly PluginInstallTreeEntry[];
  expectedDigest: string;
  limits: PluginInstallCopyLimits;
  signal?: AbortSignal;
  sourceRoot: string;
  targetRoot: string;
}): Promise<void> {
  const stagedRoot = `${input.targetRoot}.staging-${randomUUID()}`;
  try {
    await mkdir(stagedRoot, { recursive: true });
    const copied: PluginInstallTreeEntry[] = [];
    let copiedBytes = 0;
    for (const entry of input.entries) {
      throwIfAborted(input.signal);
      const sourcePath = join(input.sourceRoot, ...entry.relativePath.split("/"));
      const stat = await lstat(sourcePath).catch(() => undefined);
      if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
        throw treeError(
          stat ? "unsafe_entry" : "unavailable",
          `Plugin install file is no longer a regular file: ${entry.relativePath}`,
        );
      }
      if (stat.size !== entry.size) {
        throw treeError(
          "unavailable",
          `Plugin install file changed while being copied: ${entry.relativePath}`,
        );
      }
      const targetPath = join(stagedRoot, ...entry.relativePath.split("/"));
      await mkdir(dirname(targetPath), { recursive: true });
      const verified = await copyFileVerified({
        entry,
        maxBytes: input.limits.maxTotalBytes - copiedBytes,
        signal: input.signal,
        sourcePath,
        targetPath,
      });
      copiedBytes += verified.size;
      copied.push({
        relativePath: entry.relativePath,
        sha256: verified.sha256,
        size: verified.size,
      });
    }
    if (digestPluginInstallEntries(copied) !== input.expectedDigest) {
      throw treeError(
        "unavailable",
        "Plugin install copy digest does not match the verified install tree",
      );
    }
    await mkdir(dirname(input.targetRoot), { recursive: true });
    await rename(stagedRoot, input.targetRoot);
  } catch (error) {
    await removePluginInstallCopy(stagedRoot);
    throw error;
  }
}

async function copyFileVerified(input: {
  entry: PluginInstallTreeEntry;
  maxBytes: number;
  signal?: AbortSignal;
  sourcePath: string;
  targetPath: string;
}): Promise<{ sha256: string; size: number }> {
  const source = createReadStream(input.sourcePath, { highWaterMark: 64 * 1024 });
  // `wx` 保证副本是新建文件：既不覆盖既有文件，也不与源安装树共享 inode。
  const target = await open(input.targetPath, "wx", 0o600);
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of source) {
      throwIfAborted(input.signal);
      const buffer = chunk as Buffer;
      size += buffer.byteLength;
      if (size > input.entry.size) {
        throw treeError(
          "unavailable",
          `Plugin install file changed while being copied: ${input.sourcePath}`,
        );
      }
      if (size > input.maxBytes) {
        throw treeError("limit", `Plugin install copy exceeds the size limit: ${input.sourcePath}`);
      }
      hash.update(buffer);
      await target.write(buffer);
    }
  } finally {
    source.destroy();
    await target.close();
  }
  const sha256 = hash.digest("hex");
  if (size !== input.entry.size || sha256 !== input.entry.sha256) {
    throw treeError(
      "unavailable",
      `Plugin install file changed while being copied: ${input.sourcePath}`,
    );
  }
  // 回读刚写入的副本：交付的是副本自己的字节，摘要也从副本重新计算。
  const verified = await hashBoundedFile(input.targetPath, input.entry.size, input.signal);
  if (verified.size !== input.entry.size || verified.sha256 !== sha256) {
    throw treeError("unavailable", `Plugin install copy digest mismatch: ${input.targetPath}`);
  }
  return verified;
}

/**
 * 从已验证副本读取单个包内文件：路径必须在副本根内、是常规文件，大小与 sha256 都要对上。
 */
export async function readVerifiedPluginInstallCopyFile(input: {
  contentRoot: string;
  entry: Pick<PluginInstallTreeEntry, "sha256" | "size">;
  relativePath: string;
  signal?: AbortSignal;
  bounded?: boolean;
}): Promise<{ content: Buffer; path: string }> {
  const filePath = join(input.contentRoot, ...input.relativePath.split("/"));
  const stat = await lstat(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw treeError(
      "unsafe_entry",
      `Plugin install copy file is not a regular file: ${input.relativePath}`,
    );
  }
  const real = await realpath(filePath);
  if (escapesRoot(input.contentRoot, real)) {
    throw treeError(
      "unsafe_entry",
      `Plugin install copy file escapes its root: ${input.relativePath}`,
    );
  }
  if (stat.size !== input.entry.size) {
    throw treeError("unavailable", `Plugin install copy file changed: ${input.relativePath}`);
  }
  throwIfAborted(input.signal);
  const content = input.bounded
    ? await readInstallCopyUpToSize(real, input.entry.size, input.signal)
    : await readFile(real);
  const sha256 = createHash("sha256").update(content).digest("hex");
  if (content.byteLength !== input.entry.size || sha256 !== input.entry.sha256) {
    throw treeError("unavailable", `Plugin install copy digest mismatch: ${input.relativePath}`);
  }
  return { content, path: filePath };
}

// 读一个额外字节来检测 lstat 之后的增长；不能让变化中的文件突破已验证尺寸。
async function readInstallCopyUpToSize(path: string, size: number, signal?: AbortSignal) {
  const content = Buffer.allocUnsafe(size + 1);
  const handle = await open(path, "r");
  try {
    let offset = 0;
    while (offset < content.length) {
      throwIfAborted(signal);
      const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return content.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

/** 删除一份副本目录；删除失败不覆盖调用方的原始错误。 */
export async function removePluginInstallCopy(copyRoot: string): Promise<void> {
  await rm(copyRoot, { force: true, maxRetries: 5, recursive: true, retryDelay: 25 }).catch(
    () => undefined,
  );
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw Object.assign(new Error("Plugin install copy cancelled"), { name: "AbortError" });
  }
}

async function hashBoundedFile(
  path: string,
  maxBytes: number,
  signal: AbortSignal | undefined,
): Promise<{ sha256: string; size: number }> {
  const handle = await open(path, "r");
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let size = 0;
  try {
    while (true) {
      throwIfAborted(signal);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > maxBytes) {
        throw treeError("limit", `Plugin install exceeds the size limit: ${path}`);
      }
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return { sha256: hash.digest("hex"), size };
}
