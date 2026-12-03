import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import process from "node:process";

const require = createRequire(import.meta.url);
const asar = require("@electron/asar");

const INITIAL_READ_BUFFER_BYTES = 1024 * 1024;
const DEV_UNMINIFIED_SRC_COMMENT_RE = /(?:^|\r?\n)\/\/ src\/[^\r\n]+\.(?:ts|tsx|js|mjs)\r?(?:\n|$)/;
const STATIC_CHUNK_IMPORT_RE = /\b(?:from|import)\s*["']\.\/(chunk-[A-Za-z0-9_-]+\.js)["']/g;

const DEFAULT_REQUIRED_ENTRIES = [
  "out/main/index.js",
  "out/host/index.js",
  "out/preload/index.cjs",
  "out/scheduler/index.js",
];

const DEFAULT_ESM_CHUNK_CHECKED_ENTRIES = [
  "out/main/index.js",
  "out/host/index.js",
  "out/scheduler/index.js",
];

function normalizeRelativeAsarPath(rawPath) {
  return String(rawPath).replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function collectAsarEntries(rootNode) {
  const packedFiles = [];
  const packedFileMap = new Map();
  const allFilePaths = new Set();

  function walk(node, prefix) {
    if (!node || typeof node !== "object" || !node.files) {
      return;
    }
    for (const [name, child] of Object.entries(node.files)) {
      const fullPath = prefix ? `${prefix}/${name}` : name;
      if (child && typeof child === "object" && child.files) {
        walk(child, fullPath);
        continue;
      }

      allFilePaths.add(fullPath);
      if (child && !child.unpacked && child.link === undefined && child.offset !== undefined) {
        const entry = {
          path: fullPath,
          size: Number(child.size),
          offset: Number(child.offset),
          integrity: child.integrity ?? null,
        };
        packedFiles.push(entry);
        packedFileMap.set(fullPath, entry);
      }
    }
  }

  walk(rootNode, "");
  packedFiles.sort((left, right) => left.offset - right.offset);
  return { packedFiles, packedFileMap, allFilePaths };
}

function readPackedEntryUtf8(fd, payloadStart, entry) {
  const buffer = Buffer.allocUnsafe(entry.size);
  const bytesRead = readSync(fd, buffer, 0, entry.size, payloadStart + entry.offset);
  if (bytesRead !== entry.size) {
    throw new Error(
      `app.asar 读取截断: ${entry.path} 期望 ${entry.size} 字节，实际读取 ${bytesRead} 字节`,
    );
  }
  return buffer.toString("utf8");
}

/**
 * 机械校验 app.asar 的物理长度、偏移连续性、全量 SHA256 与关键入口语义。
 *
 * 原因：当 dev:desktop（tsup --watch）与 electron-builder 并发写 packages/desktop/out 时，
 * electron-builder 会按旧 stat.size 写 header 但流式写出更大文件，导致后续数千文件偏移错位。
 * 随后的 afterPack（asar extract → asar pack）会按错位偏移重建并重算自洽 SHA256，掩盖损坏。
 * 本校验在 afterPack 首步与 bundle 末尾双阶段执行，阻断损坏安装包流出。
 */
export function verifyAppAsarIntegrity(appAsarPath, options = {}) {
  const {
    expectedPackageName = "@picode/desktop",
    env = process.env,
    requiredEntries = DEFAULT_REQUIRED_ENTRIES,
    esmChunkCheckedEntries = DEFAULT_ESM_CHUNK_CHECKED_ENTRIES,
  } = options;

  if (!existsSync(appAsarPath)) {
    throw new Error(`app.asar 不存在: ${appAsarPath}`);
  }

  const actualFileSize = statSync(appAsarPath).size;
  const rawHeader = asar.getRawHeader(appAsarPath);
  const payloadStart = 8 + rawHeader.headerSize;
  const { packedFiles, packedFileMap, allFilePaths } = collectAsarEntries(rawHeader.header);

  let expectedOffset = 0;
  for (const entry of packedFiles) {
    if (!Number.isSafeInteger(entry.offset) || entry.offset < 0) {
      throw new Error(`app.asar header 偏移非法: ${entry.path} offset=${entry.offset}`);
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new Error(`app.asar header 文件大小非法: ${entry.path} size=${entry.size}`);
    }
    if (entry.offset !== expectedOffset) {
      throw new Error(
        `app.asar 文件偏移不连续: ${entry.path} 期望 offset=${expectedOffset}，实际 offset=${entry.offset}`,
      );
    }
    expectedOffset += entry.size;
  }

  const expectedFileSize = payloadStart + expectedOffset;
  if (actualFileSize !== expectedFileSize) {
    const diffBytes = actualFileSize - expectedFileSize;
    throw new Error(
      `app.asar 物理大小与 header 记录不一致（疑似打包期间 packages/desktop/out 被并发覆写导致偏移错位）: actual=${actualFileSize}, expected=${expectedFileSize}, diff=${diffBytes} bytes (${appAsarPath})`,
    );
  }

  const fd = openSync(appAsarPath, "r");
  try {
    let readBuffer = Buffer.allocUnsafe(INITIAL_READ_BUFFER_BYTES);
    for (const entry of packedFiles) {
      if (entry.size > readBuffer.length) {
        readBuffer = Buffer.allocUnsafe(entry.size);
      }
      const bytesRead =
        entry.size === 0 ? 0 : readSync(fd, readBuffer, 0, entry.size, payloadStart + entry.offset);
      if (bytesRead !== entry.size) {
        throw new Error(
          `app.asar 内容读取截断: ${entry.path} 期望 ${entry.size} 字节，实际读取 ${bytesRead} 字节`,
        );
      }

      if (
        entry.integrity &&
        String(entry.integrity.algorithm).toUpperCase() === "SHA256" &&
        typeof entry.integrity.hash === "string"
      ) {
        const actualHash = createHash("sha256")
          .update(readBuffer.subarray(0, entry.size))
          .digest("hex");
        if (actualHash !== entry.integrity.hash) {
          throw new Error(
            `app.asar 文件 SHA256 校验失败（内容已损坏或偏移错位）: ${entry.path} expected=${entry.integrity.hash} actual=${actualHash}`,
          );
        }
      }
    }

    const packageJsonEntry = packedFileMap.get("package.json");
    if (!packageJsonEntry) {
      throw new Error(`app.asar 缺少 package.json: ${appAsarPath}`);
    }

    let packageJson;
    try {
      packageJson = JSON.parse(readPackedEntryUtf8(fd, payloadStart, packageJsonEntry));
    } catch (error) {
      throw new Error(
        `app.asar 内 package.json 无法解析为合法 JSON（归档内容已损坏）: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (expectedPackageName && packageJson?.name !== expectedPackageName) {
      throw new Error(
        `app.asar 内 package.json name 异常: expected=${expectedPackageName}, actual=${String(packageJson?.name)}`,
      );
    }

    if (typeof packageJson?.main !== "string" || packageJson.main.trim().length === 0) {
      throw new Error(`app.asar 内 package.json 缺少有效的 main 入口字段`);
    }

    const mainEntry = normalizeRelativeAsarPath(packageJson.main);
    if (!allFilePaths.has(mainEntry)) {
      throw new Error(`app.asar 内缺少 package.json 声明的 main 入口文件: ${mainEntry}`);
    }

    const buildMetaEntry = packedFileMap.get("out/metadata/build-meta.json");
    if (buildMetaEntry) {
      let buildMeta;
      try {
        buildMeta = JSON.parse(readPackedEntryUtf8(fd, payloadStart, buildMetaEntry));
      } catch (error) {
        throw new Error(
          `app.asar 内 out/metadata/build-meta.json 无法解析为合法 JSON: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (typeof buildMeta?.appVersion !== "string" || buildMeta.appVersion.trim().length === 0) {
        throw new Error(`app.asar 内 out/metadata/build-meta.json 缺少 appVersion`);
      }
    }

    const allowUnminifiedCoverageBuild = env?.ZCODE_E2E_COVERAGE === "1";
    const esmChunkEntrySet = new Set(esmChunkCheckedEntries);

    for (const entryPath of requiredEntries) {
      const normalizedPath = normalizeRelativeAsarPath(entryPath);
      const entry = packedFileMap.get(normalizedPath);
      if (!entry) {
        throw new Error(`app.asar 缺少关键运行入口: ${normalizedPath}`);
      }
      if (entry.size === 0) {
        throw new Error(`app.asar 关键运行入口为空文件: ${normalizedPath}`);
      }

      const source = readPackedEntryUtf8(fd, payloadStart, entry);
      if (!allowUnminifiedCoverageBuild && DEV_UNMINIFIED_SRC_COMMENT_RE.test(source)) {
        throw new Error(
          `app.asar 关键入口混入未压缩的开发态产物（// src/... 注释）: ${normalizedPath}，请确认没有并发运行 pnpm dev:desktop`,
        );
      }

      if (esmChunkEntrySet.has(normalizedPath)) {
        const entryDir = normalizedPath.includes("/")
          ? normalizedPath.slice(0, normalizedPath.lastIndexOf("/"))
          : "";
        const missingChunks = [];
        const seenChunks = new Set();
        for (const match of source.matchAll(STATIC_CHUNK_IMPORT_RE)) {
          const chunkFile = match[1];
          if (seenChunks.has(chunkFile)) {
            continue;
          }
          seenChunks.add(chunkFile);
          const resolvedChunkPath = entryDir ? `${entryDir}/${chunkFile}` : chunkFile;
          if (!allFilePaths.has(resolvedChunkPath)) {
            missingChunks.push(resolvedChunkPath);
          }
        }
        if (missingChunks.length > 0) {
          throw new Error(
            `app.asar 入口 ${normalizedPath} 引用了缺失的 chunk（产物版本不一致或混入开发态入口）: ${missingChunks.join(", ")}`,
          );
        }
      }
    }

    return {
      fileCount: packedFiles.length,
      fileSize: actualFileSize,
      packageName: packageJson.name,
      mainEntry,
    };
  } finally {
    closeSync(fd);
  }
}
