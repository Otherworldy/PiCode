import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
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
  const hash = createHash("sha256");
  const files: string[] = [];
  collect(realRoot, realRoot, files);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const filePath of files) {
    const relPath = relative(realRoot, filePath).split(sep).join("/");
    const fileHash = createHash("sha256").update(readFileSync(filePath)).digest("hex");
    hash.update(`${relPath}\u0000${fileHash}\n`);
  }
  return hash.digest("hex");
}

function collect(root: string, dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      throw new Error(`Plugin install contains a symbolic link: ${relative(root, full)}`);
    }
    if (stat.isDirectory()) {
      collect(root, full, out);
      continue;
    }
    if (!stat.isFile()) continue;
    // realpath 再校验一次：目录联结或挂载点不能把读取带出根外。
    const real = realpathSync(full);
    const rel = relative(root, real);
    if (rel.startsWith("..") || resolve(root, rel) !== real) {
      throw new Error(`Plugin install escapes its root: ${relative(root, full)}`);
    }
    out.push(real);
  }
}