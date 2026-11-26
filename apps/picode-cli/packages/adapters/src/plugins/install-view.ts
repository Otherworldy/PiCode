import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  materializePluginInstallCopy,
  readVerifiedPluginInstallCopyFile,
  removePluginInstallCopy,
  scanPluginInstallTree,
  type PluginInstallCopyLimits,
} from "./install-digest.js";
import { sanitizePluginId } from "./helpers.js";
import { listInstalledPluginRecords, resolveInstalledPluginRoot } from "./marketplace.js";
import { readLocalPluginInstallDigest } from "./local-source.js";
import { resolvePluginInstallIdentity } from "./capability-grants.js";
import { withPluginStorageLock } from "./plugin-storage-lock.js";
import { ZIP_EXTRACT_MAX_BYTES, ZIP_MAX_ENTRIES, ZIP_MAX_SINGLE_FILE_BYTES } from "./zip-source.js";

/**
 * 针对一份持久安装代次的不可变执行 / 资源视图。
 *
 * 存在的理由：安装缓存按 `<marketplace>/<name>/<version>` 复用，同版本重导入会就地替换，
 * 于是「先校验旧包、再读新包」是真实竞态。视图在创建时把整棵安装树复制成 Host 私有副本
 * （`<storageRoot>/plugin-runtime/install-views/<pluginId>/<copyId>/content`），复制前后各复核
 * 一次持久安装代次，逐文件回读副本核对 sha256，最后按副本字节重算摘要并与安装摘要比对。
 * 之后执行入口、相对依赖与页面资源都只从副本交付：同版本重装不会覆盖已取得的入口。
 *
 * Host 私有 = 属于该 Host 存储根，按（存储根，插件 ID）隔离；同一安装路径被两个 Host
 * 引用时各建各的副本，互不复用，也不共享租约。
 *
 * 捕获与安装写入共用同一把已安装插件事务锁（见 `plugin-storage-lock.ts`）：安装是
 * 「激活缓存 → 提交安装记录」的一次事务，中间状态是「旧记录 + 新内容」，而市场记录
 * 没有来源摘要标记，只有代次能区分同一路径上的另一份内容。因此捕获绝不在这条事务
 * 中间建立或复用副本；跨进程写入由原子目录事务标记兜底。
 *
 * ## API 约定（Host 内部适配层）
 *
 * - `getPluginInstallView({storageRoot, pluginId, signal?, limits?})`：取得当前代次的一个租约。
 *   同一（存储根，插件 ID）的缓存副本会被复用；并发取得共享同一次构建与同一份副本，
 *   调用方各自 `release()`。代次或内容摘要变化时先退休旧副本，再为当前安装建立新副本。
 *   取得过程在事务锁内完成：调用方不得自己先持有该锁再取得视图。
 * - `invalidatePluginInstallView(storageRoot, pluginId)`：撤销、卸载、重导入或会话重载后调用。
 *   缓存的当前副本被退休，此后取得新租约一律重建副本；已持有租约的消费者仍可完成在途加载，
 *   最后一个租约释放后才删除旧副本。
 * - `resetPluginInstallViews()`：仅测试使用，退休全部副本并清空缓存。
 * - 取得的视图必须 `release()`（幂等）。取得时已核对整份副本摘要；`assertCurrent()` 复核
 *   持久安装代次；`readAsset` / `resolveEntry` 在读取前、读取后与交付前还会再复核一次。
 * - `readAsset` 与 `resolveEntry` 只接受快照内的相对路径，绝不按请求路径读盘；`resolveEntry`
 *   返回副本内的绝对路径，Node 解析的 `./x.mjs` 相对依赖因此仍落在同一代副本里。
 *
 * 失败分类（`PluginInstallViewError.code`）：`plugin_install_unsafe_entry` 表示链接、特殊文件
 * 或越界路径；`plugin_install_limit_exceeded` 表示超出条目 / 字节上限；`plugin_install_stale`
 * 表示代次、摘要或副本内容已变化；`plugin_install_unavailable` 表示这份安装当前读不到；
 * `plugin_install_unknown_asset` 表示请求不在快照内。
 *
 * 这里不持有授权：授权仍只有 `plugin_capability_grants.json` 一份权威，视图只回答
 * 「这份安装代次现在还能不能读」。副本隔离不构成 OS 沙箱。
 */

export type PluginInstallViewErrorCode =
  | "plugin_install_limit_exceeded"
  | "plugin_install_unavailable"
  | "plugin_install_unsafe_entry"
  | "plugin_install_stale"
  | "plugin_install_unknown_asset";

export type PluginInstallViewError = Error & { code: PluginInstallViewErrorCode };

export interface PluginInstallView {
  /** 由持久安装代次推导；重装（含同内容重导入）后变化。 */
  readonly installIdentity: string;
  /** 既有安装树摘要：条目 + 内容 sha256 的规范累加，与授权绑定使用同一算法。 */
  readonly installDigest: string;
  /** `installIdentity:installDigest`，绑定与资源引用用它判断是否同一代次。 */
  readonly viewId: string;
  /** 本次副本的唯一 id；失效后重新取得必换新值，副本目录不复用。 */
  readonly copyId: string;
  /** Host 私有副本内容根：执行入口与资源只从这里交付，不会被重装就地覆盖。 */
  readonly rootPath: string;
  /** 读取包内资源；可收紧单次读取预算，不会使健康副本失效。 */
  readAsset(relativePath: string, options?: { signal?: AbortSignal; maxBytes?: number }): Promise<Uint8Array>;
  /** 解析可执行入口：必须是快照里的常规 `.mjs`，返回副本内的绝对路径。 */
  resolveEntry(relativePath: string): Promise<string>;
  /** 解析同包 Pi Extension 入口：必须是快照里的常规 `.ts`/`.mts`/`.mjs`/`.js` 文件。 */
  resolveExtensionEntry(relativePath: string): Promise<string>;
  /** 只核对持久安装代次与本视图身份（同步、不读副本）。 */
  assertCurrent(): void;
  /** 释放本次取得；最后一个租约释放后，已失效的副本才会被删除。 */
  release(): Promise<void>;
}

interface InstallCopyState {
  contentRoot: string;
  copyId: string;
  copyRoot: string;
  digest: string;
  entries: Map<string, { sha256: string; size: number }>;
  installIdentity: string;
  installRootPath: string;
  key: string;
  leases: number;
  pluginId: string;
  removal?: Promise<void>;
  retired: boolean;
  storageRoot: string;
  totalEntries: number;
  totalBytes: number;
}

interface ViewAcquireInput {
  limits?: Partial<PluginInstallCopyLimits>;
  pluginId: string;
  signal?: AbortSignal;
  storageRoot: string;
}

const EXECUTION_VIEW_ROOT = "plugin-runtime/install-views";
const cachedViews = new Map<string, InstallCopyState>();
const liveCopies = new Set<InstallCopyState>();
const invalidationEpochs = new Map<string, number>();
const viewLocks = new Map<string, Promise<void>>();

function viewError(code: PluginInstallViewErrorCode, message: string): PluginInstallViewError {
  return Object.assign(new Error(message), { code });
}

/** 把采集 / 复制错误映射成视图错误；已经带视图错误码的原样抛出。 */
function classifyInstallError(error: unknown): PluginInstallViewError {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && code.startsWith("plugin_install_")) {
    return error as PluginInstallViewError;
  }
  const reason = (error as { reason?: unknown } | undefined)?.reason;
  const mappedCode: PluginInstallViewErrorCode =
    reason === "limit"
      ? "plugin_install_limit_exceeded"
      : reason === "unsafe_entry"
        ? "plugin_install_unsafe_entry"
        : "plugin_install_unavailable";
  return viewError(mappedCode, error instanceof Error ? error.message : String(error));
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw Object.assign(new Error("Plugin install view aborted"), { name: "AbortError" });
  }
}

function resolveCopyLimits(requested?: Partial<PluginInstallCopyLimits>): PluginInstallCopyLimits {
  const clamp = (value: number | undefined, max: number): number =>
    Math.max(1, Math.min(value !== undefined && Number.isFinite(value) ? Math.floor(value) : max, max));
  return {
    maxEntries: clamp(requested?.maxEntries, ZIP_MAX_ENTRIES),
    maxEntryBytes: clamp(requested?.maxEntryBytes, ZIP_MAX_SINGLE_FILE_BYTES),
    maxTotalBytes: clamp(requested?.maxTotalBytes, ZIP_EXTRACT_MAX_BYTES),
  };
}

function assertCopyLimits(state: InstallCopyState, limits: PluginInstallCopyLimits): void {
  if (state.totalEntries <= limits.maxEntries && state.totalBytes <= limits.maxTotalBytes) {
    for (const { size } of state.entries.values()) {
      if (size > limits.maxEntryBytes) {
        throw viewError("plugin_install_limit_exceeded", "Plugin install copy exceeds the entry byte budget");
      }
    }
    return;
  }
  throw viewError("plugin_install_limit_exceeded", "Plugin install copy exceeds the request budget");
}

function viewKey(storageRoot: string, pluginId: string): string {
  return `${resolve(storageRoot)}\u0000${pluginId}`;
}

/**
 * 归一包内相对路径：只接受以 `/` 分隔、留在安装根内的路径。
 * `..`、绝对路径与盘符路径直接判为未知资源，不参与后续读盘。
 */
export function normalizePluginAssetPath(relativePath: string): string | undefined {
  const input = relativePath.replaceAll("\\", "/").trim();
  if (input.length === 0 || input.startsWith("/") || /^[A-Za-z]:\//.test(input)) return undefined;
  if (input.includes("\u0000")) return undefined;
  const segments: string[] = [];
  for (const segment of input.split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") return undefined;
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join("/") : undefined;
}

function readInstalledState(
  storageRoot: string,
  pluginId: string,
): { installDigestMarker?: string; installIdentity: string; installPath: string } | undefined {
  const record = listInstalledPluginRecords(storageRoot).find((item) => item.id === pluginId);
  if (!record) return undefined;
  return {
    installDigestMarker: readLocalPluginInstallDigest(record.source),
    installIdentity: resolvePluginInstallIdentity(record),
    installPath: resolveInstalledPluginRoot(storageRoot, record),
  };
}

/**
 * 复核持久安装代次仍是取得副本时的那一代：记录存在、安装身份相同、安装根 realpath 未变。
 * 本机导入沿用同一条记录与代次，只有来源标记里的摘要能区分「同身份新内容」。
 */
function assertPersistedGeneration(input: {
  expectedDigest?: string;
  expectedIdentity: string;
  expectedRootPath: string;
  pluginId: string;
  storageRoot: string;
}): void {
  const current = readInstalledState(input.storageRoot, input.pluginId);
  let currentRoot = "";
  try {
    if (current && lstatSync(current.installPath).isDirectory()) {
      currentRoot = realpathSync(current.installPath);
    }
  } catch {
    // 安装根消失时 currentRoot 保持空值，按代次变化处理。
  }
  const problem = !current
    ? "record was removed"
    : current.installIdentity !== input.expectedIdentity
      ? "generation changed"
      : currentRoot !== input.expectedRootPath
        ? "root changed"
        : input.expectedDigest !== undefined &&
            current.installDigestMarker !== undefined &&
            current.installDigestMarker !== input.expectedDigest
          ? "content changed"
          : undefined;
  if (problem) {
    throw viewError("plugin_install_stale", `Installed plugin ${problem}: ${input.pluginId}`);
  }
}

function removeCopy(state: InstallCopyState): Promise<void> {
  state.removal ??= removePluginInstallCopy(state.copyRoot).finally(() => {
    liveCopies.delete(state);
  });
  return state.removal;
}

/** 退休即拒绝新租约；仍有租约时旧副本保留到最后一个消费者释放。 */
function retireCopy(state: InstallCopyState): void {
  state.retired = true;
  if (cachedViews.get(state.key) === state) cachedViews.delete(state.key);
  if (state.leases === 0) void removeCopy(state);
}

async function withViewLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = viewLocks.get(key) ?? Promise.resolve();
  let releaseNext!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    releaseNext = resolveGate;
  });
  const chained = previous.catch(() => undefined).then(() => gate);
  viewLocks.set(key, chained);
  await previous.catch(() => undefined);
  try {
    return await run();
  } finally {
    releaseNext();
    if (viewLocks.get(key) === chained) viewLocks.delete(key);
  }
}

/**
 * 建立一份 Host 私有副本。顺序不可交换：
 * 有界采集源树 → 核对代次 → 逐文件复制并回读校验 → 再核对代次。
 * 取消、超限、代次变化或复制失败都删除半成品目录，不留下可被误用的副本。
 */
async function buildCopy(input: ViewAcquireInput): Promise<InstallCopyState> {
  const storageRoot = resolve(input.storageRoot);
  const { pluginId } = input;
  throwIfAborted(input.signal);
  const initial = readInstalledState(storageRoot, pluginId);
  if (!initial) {
    throw viewError(
      "plugin_install_unavailable",
      `Installed plugin record is missing: ${pluginId}`,
    );
  }
  // 先查原始目录项：realpath 会消掉根上的符号链接或 junction，防止把目标当受管安装树。
  const sourceStat = await lstat(initial.installPath).catch(() => undefined);
  if (sourceStat && !sourceStat.isDirectory()) {
    throw viewError("plugin_install_unsafe_entry", `Unsafe installed plugin root: ${pluginId}`);
  }
  const installRootPath = sourceStat
    ? await realpath(initial.installPath).catch(() => undefined)
    : undefined;
  if (!installRootPath) {
    throw viewError("plugin_install_unavailable", `Installed plugin root is missing: ${pluginId}`);
  }
  const limits = resolveCopyLimits(input.limits);
  const key = viewKey(storageRoot, pluginId);
  const epoch = invalidationEpochs.get(key) ?? 0;
  const generation = (digest: string): void =>
    assertPersistedGeneration({
      expectedDigest: digest,
      expectedIdentity: initial.installIdentity,
      expectedRootPath: installRootPath,
      pluginId,
      storageRoot,
    });
  const assertEpoch = (): void => {
    if (epoch !== (invalidationEpochs.get(key) ?? 0)) {
      throw viewError("plugin_install_stale", `Plugin install view was invalidated: ${pluginId}`);
    }
  };
  const scan = await scanPluginInstallTree({
    limits,
    rootPath: installRootPath,
    signal: input.signal,
  }).catch((error: unknown) => {
    throw (error as { name?: unknown } | undefined)?.name === "AbortError"
      ? error
      : classifyInstallError(error);
  });
  assertEpoch();
  generation(scan.digest);
  const copyId = randomUUID();
  const copyRoot = join(storageRoot, EXECUTION_VIEW_ROOT, sanitizePluginId(pluginId), copyId);
  const contentRoot = join(copyRoot, "content");
  try {
    await materializePluginInstallCopy({
      entries: scan.entries,
      expectedDigest: scan.digest,
      limits,
      signal: input.signal,
      sourceRoot: scan.realRootPath,
      targetRoot: contentRoot,
    });
    // 副本构建期间安装被换掉：这份副本不属于当前代次，丢弃而不是交付。
    assertEpoch();
    generation(scan.digest);
    const state: InstallCopyState = {
      contentRoot,
      copyId,
      copyRoot,
      digest: scan.digest,
      entries: new Map(scan.entries.map((entry) => [entry.relativePath, entry])),
      installIdentity: initial.installIdentity,
      installRootPath,
      key,
      leases: 0,
      pluginId,
      retired: false,
      storageRoot,
      totalEntries: scan.totalEntries,
      totalBytes: scan.totalBytes,
    };
    liveCopies.add(state);
    return state;
  } catch (error) {
    await removePluginInstallCopy(copyRoot);
    if ((error as { name?: unknown } | undefined)?.name === "AbortError") throw error;
    throw classifyInstallError(error);
  }
}

function createView(state: InstallCopyState): PluginInstallView {
  if (state.retired || state.removal) {
    throw viewError("plugin_install_stale", `Plugin install view is gone: ${state.pluginId}`);
  }
  state.leases += 1;
  let released = false;

  const assertCurrent = (): void => {
    if (released || state.retired || state.removal) {
      throw viewError(
        "plugin_install_stale",
        `Plugin install view is not usable: ${state.pluginId}`,
      );
    }
    try {
      assertPersistedGeneration({
        expectedDigest: state.digest,
        expectedIdentity: state.installIdentity,
        expectedRootPath: state.installRootPath,
        pluginId: state.pluginId,
        storageRoot: state.storageRoot,
      });
    } catch (error) {
      retireCopy(state);
      throw error;
    }
  };
  const lookup = (relativePath: string) => {
    const normalized = normalizePluginAssetPath(relativePath);
    const entry = normalized === undefined ? undefined : state.entries.get(normalized);
    return { entry, normalized };
  };
  const readCopyFile = async (
    normalized: string,
    entry: { sha256: string; size: number },
    options?: { signal?: AbortSignal; maxBytes?: number },
  ): Promise<{ content: Buffer; path: string }> => {
    assertCurrent();
    throwIfAborted(options?.signal);
    if (options?.maxBytes !== undefined &&
        (!Number.isSafeInteger(options.maxBytes) || entry.size > options.maxBytes)) {
      // 这是调用方的交付限制，不是副本损坏；不能影响同代次的其他消费者。
      throw viewError("plugin_install_limit_exceeded", "Plugin asset exceeds the read budget");
    }
    try {
      return await readVerifiedPluginInstallCopyFile({
        contentRoot: state.contentRoot,
        entry,
        relativePath: normalized,
        signal: options?.signal,
        bounded: options?.maxBytes !== undefined,
      });
    } catch (error) {
      const failure = error as { name?: string; code?: string; reason?: string } | undefined;
      if (failure?.name === "AbortError") throw error;
      throwIfAborted(options?.signal);
      // 只有已证实的缺失、内容变化或不安全条目才退休共享副本；不把瞬时 I/O 错误当作安装变化。
      if (failure?.reason !== undefined || failure?.code === "ENOENT" || failure?.code === "ENOTDIR") {
        retireCopy(state);
      }
      throw classifyInstallError(error);
    }
  };

  return {
    assertCurrent,
    copyId: state.copyId,
    installDigest: state.digest,
    installIdentity: state.installIdentity,
    async readAsset(relativePath, options) {
      const { entry, normalized } = lookup(relativePath);
      if (!normalized || !entry) {
        throw viewError("plugin_install_unknown_asset", `Unknown plugin asset: ${relativePath}`);
      }
      const read = await readCopyFile(normalized, entry, options);
      throwIfAborted(options?.signal);
      assertCurrent();
      return read.content;
    },
    async release() {
      if (released) return;
      released = true;
      state.leases = Math.max(0, state.leases - 1);
      if (state.leases === 0 && state.retired) await removeCopy(state);
    },
    async resolveEntry(relativePath) {
      const { entry, normalized } = lookup(relativePath);
      if (!normalized || !entry) {
        throw viewError("plugin_install_unknown_asset", `Unknown plugin entry: ${relativePath}`);
      }
      if (!normalized.toLowerCase().endsWith(".mjs")) {
        throw viewError("plugin_install_unsafe_entry", `Plugin entry must be .mjs: ${normalized}`);
      }
      const read = await readCopyFile(normalized, entry);
      assertCurrent();
      return read.path;
    },
    async resolveExtensionEntry(relativePath) {
      const { entry, normalized } = lookup(relativePath);
      if (!normalized || !entry) {
        throw viewError("plugin_install_unknown_asset", `Unknown plugin Pi extension: ${relativePath}`);
      }
      if (!/\.(?:ts|mts|mjs|js)$/i.test(normalized)) {
        throw viewError(
          "plugin_install_unsafe_entry",
          `Plugin Pi extension must be .ts/.mts/.mjs/.js: ${normalized}`,
        );
      }
      const read = await readCopyFile(normalized, entry);
      assertCurrent();
      return read.path;
    },
    rootPath: state.contentRoot,
    viewId: `${state.installIdentity}:${state.digest}`,
  };
}

/**
 * 取当前代次的一个视图租约。同一（Host 存储根，插件 ID）只有一份缓存副本：
 * 并发取得共享同一次构建与同一份已验证副本，调用方各自 `release()`。
 *
 * 整个取得过程与安装写入共用同一把已安装插件事务锁：市场和本机安装都是
 * 「先激活同路径缓存、再写安装记录」，夹在中间读到的是「旧记录 + 新内容」。
 * 市场记录没有来源摘要标记，只有代次能区分同一路径上的另一份内容，因此在事务
 * 中间建立副本会把新内容标成旧安装身份（或把热副本当成当前代次交付）。
 * 锁顺序固定为 事务锁 → 视图锁；本函数内部不再取事务锁。
 */
export async function getPluginInstallView(input: ViewAcquireInput): Promise<PluginInstallView> {
  const storageRoot = resolve(input.storageRoot);
  const { pluginId } = input;
  const key = viewKey(storageRoot, pluginId);
  return withPluginStorageLock(storageRoot, () =>
    withViewLock(key, async () => {
      const installed = readInstalledState(storageRoot, pluginId);
      if (!installed) {
        throw viewError(
          "plugin_install_unavailable",
          `Installed plugin record is missing: ${pluginId}`,
        );
      }
      const cached = cachedViews.get(key);
      const reusable =
        cached !== undefined &&
        !cached.retired &&
        !cached.removal &&
        cached.installIdentity === installed.installIdentity &&
        (installed.installDigestMarker === undefined ||
          installed.installDigestMarker === cached.digest);
      if (cached && !reusable) retireCopy(cached);
      if (reusable) {
        throwIfAborted(input.signal);
        if (input.limits) assertCopyLimits(cached, resolveCopyLimits(input.limits));
        try {
          assertPersistedGeneration({
            expectedDigest: cached.digest,
            expectedIdentity: cached.installIdentity,
            expectedRootPath: cached.installRootPath,
            pluginId,
            storageRoot,
          });
          return createView(cached);
        } catch {
          // 轻量复核失败：旧副本退休，下面按当前持久代次重建。
          retireCopy(cached);
        }
      }
      const state = await buildCopy({ ...input, storageRoot });
      cachedViews.set(key, state);
      return createView(state);
    }),
  );
}

/**
 * 撤销、卸载、重导入、会话重载后调用：当前缓存副本退休，新取得一律重建副本。
 * 已持有租约的消费者仍可完成在途加载；最后一个租约释放后才删除旧副本。
 *
 * 只动内存缓存与副本目录，不取已安装插件事务锁：卸载与重装在锁内提交后就会失效，
 * 再取一次会与在途捕获互相等待；失效靠代次 epoch 生效，不需要读安装记录。
 */
export async function invalidatePluginInstallView(
  storageRoot: string,
  pluginId: string,
): Promise<void> {
  const key = viewKey(resolve(storageRoot), pluginId);
  invalidationEpochs.set(key, (invalidationEpochs.get(key) ?? 0) + 1);
  const cached = cachedViews.get(key);
  if (!cached) return;
  retireCopy(cached);
  if (cached.leases === 0) await removeCopy(cached);
}

/** 仅测试使用：退休全部副本、清空缓存与失效代次。仍有租约的副本在释放时删除。 */
export async function resetPluginInstallViews(): Promise<void> {
  const copies = [...liveCopies];
  cachedViews.clear();
  invalidationEpochs.clear();
  await Promise.all(
    copies.map(async (copy) => {
      copy.retired = true;
      if (copy.leases === 0) await removeCopy(copy);
    }),
  );
}
