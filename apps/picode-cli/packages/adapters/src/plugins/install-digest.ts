import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

/**
 * 规范化安装树摘要：按相对路径排序，逐文件累加「相对路径 + 内容 sha256」。
 * 用于把能力授权绑定到实际安装内容，而不只是下载包。
 *
 * 拒绝符号链接与逃出根目录的路径：真实安装树里出现它们时无法保证后续读取的是同一份内容。
 */
export function computePluginInstallDigest(rootPath: string): string {
  const root = resolve(rootPath);
  const realRoot = realpathSync(root);
  const entries: InstallTreeEntry[] = [];
  collectSync(realRoot, realRoot, entries);
  return digestEntries(entries);
}

/** 同一规范算法的异步版本：安装流程（staging 目录可能很大）用它，避免阻塞事件循环。 */
export async function computePluginInstallDigestAsync(rootPath: string): Promise<string> {
  const root = resolve(rootPath);
  const realRoot = await realpath(root);
  const entries: InstallTreeEntry[] = [];
  await collectAsync(realRoot, realRoot, entries);
  return digestEntries(entries);
}

interface InstallTreeEntry {
  relativePath: string;
  sha256: string;
}

/** 两条采集路径共用同一份累加规则，摘要必须逐字节一致。 */
function digestEntries(entries: readonly InstallTreeEntry[]): string {
  const sorted = [...entries].sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );
  const hash = createHash("sha256");
  for (const entry of sorted) {
    hash.update(`${entry.relativePath}\u0000${entry.sha256}\n`);
  }
  return hash.digest("hex");
}

function toEntry(root: string, realPath: string, content: Buffer): InstallTreeEntry {
  return {
    relativePath: relative(root, realPath).split(sep).join("/"),
    sha256: createHash("sha256").update(content).digest("hex"),
  };
}

function collectSync(root: string, dir: string, out: InstallTreeEntry[]): void {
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
    out.push(toEntry(root, real, readFileSync(real)));
  }
}

async function collectAsync(root: string, dir: string, out: InstallTreeEntry[]): Promise<void> {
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
    out.push(toEntry(root, real, await readFile(real)));
  }
}

function escapesRoot(root: string, realPath: string): boolean {
  const rel = relative(root, realPath);
  return rel.startsWith("..") || resolve(root, rel) !== realPath;
}