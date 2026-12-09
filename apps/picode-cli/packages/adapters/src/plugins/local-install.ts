import {createHash} from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { PLUGIN_NAME_PATTERN } from "@picode/shared";
import { activateDirectoryAtomically } from "./atomic-directory.js";
import {
  cleanupPluginSourceBestEffort,
  findPluginManifestPath,
  isRecord,
  throwIfAborted,
} from "./helpers.js";
import {
  assertNoVersionPathAlias,
  getPluginCacheDir,
  INSTALLED_PLUGINS_FILE,
  listInstalledPluginRecords,
  upsertInstalledPluginRecord,
  type InstalledPluginRecord,
} from "./marketplace.js";
import { PICODE_LOCAL_PLUGIN_MARKETPLACE, type LocalPluginSourceKind } from "./local-source.js";
import { computePluginInstallDigestAsync } from "./install-digest.js";
import {
  assertPluginInstallReviewClosure,
  assertPluginInstallReviewDigest,
  reviewPluginInstallTree,
  type PluginInstallReview,
} from "./install-review.js";
import {
  extractLocalZipPluginSource,
  ZIP_EXTRACT_MAX_BYTES,
  ZIP_MAX_ENTRIES,
  ZIP_MAX_SINGLE_FILE_BYTES,
} from "./zip-source.js";

export {
  isLocalPluginSource,
  PICODE_LOCAL_PLUGIN_MARKETPLACE,
  readLocalPluginInstallDigest,
  type LocalPluginSource,
  type LocalPluginSourceKind,
} from "./local-source.js";

const DEFAULT_VERSION = "0.0.0";
/** 版本会当作缓存路径段使用：先按路径段约束收紧，再交给 sanitizePluginId。 */
const PLUGIN_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,127}$/u;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;

// Windows 会忽略目录名末尾的点，并将设备名解释为特殊路径，不能用它们作库存身份。
function isPortableCacheSegment(value: string): boolean {
  return !value.endsWith(".") && !WINDOWS_DEVICE_NAME.test(value);
}

export interface InstallLocalPluginInput {
  path: string;
  signal?: AbortSignal;
  storageRoot: string;
  /** 用户在安装权限确认里提交的预览摘要；缺失时保持既有直接安装语义。 */
  expectedReview?: readonly PluginInstallReview[];
}

/** 与市场安装结果同形：调用方（协议/CLI）不需要区分安装入口。 */
export interface InstallLocalPluginResult {
  closure: string[];
  installed: InstalledPluginRecord[];
}

interface LocalPluginPackage {
  name: string;
  version: string;
}

/**
 * 从本机 ZIP 或目录安装插件到 `<storageRoot>/cache/picode-local/<name>/<version>`。
 *
 * - 内容先用同一条 staging + 原子激活路径落盘，安装记录随后提交；两步任一失败都回滚，
 *   之前可用的安装保持可用。
 * - 安装记录里的 `source` 固定写本地来源标记，并带上 staging 目录的安装树摘要；
 *   重导入沿用同一条记录，只有摘要能区分「同版本、新内容」。
 * - 用户数据目录（`data/<plugin-id>`）按插件 id 复用，重装不会清空用户数据；
 *   启用状态由 user config 的 `enabledPlugins` 持有，本流程不写。
 */
export async function installLocalPlugin(
  input: InstallLocalPluginInput,
): Promise<InstallLocalPluginResult> {
  throwIfAborted(input);
  const sourcePath = resolve(input.path);
  const installCacheRoot = join(input.storageRoot, "cache", PICODE_LOCAL_PLUGIN_MARKETPLACE);
  await assertSourceOutsideInstallCache({ installCacheRoot, sourcePath });

  const prepared = await prepareLocalPluginSource(input);
  try {
    // ZIP 已由解包链路做过条目校验；目录仍可能在扫描后变化，所以复制时按 lstat 逐个判定。
    const { contentRoot, pluginPackage } = prepared;
    const pluginId = `${pluginPackage.name}@${PICODE_LOCAL_PLUGIN_MARKETPLACE}`;
    const expectedReview = input.expectedReview;
    if (expectedReview) {
      // 本机导入的闭包只有包自身：多一个或少一个都说明确认已失效。
      assertPluginInstallReviewClosure({ expected: expectedReview, pluginIds: [pluginId] });
    }
    const targetPath = getPluginCacheDir(
      input.storageRoot,
      PICODE_LOCAL_PLUGIN_MARKETPLACE,
      pluginPackage.name,
      pluginPackage.version,
    );
    throwIfAborted(input);
    // 版本是缓存路径段：大小写不同的同版本重导入会覆盖上一份内容，只能拒绝。
    assertNoVersionPathAlias({
      existing: listInstalledPluginRecords(input.storageRoot).find(
        (record) => record.id === pluginId,
      ),
      marketplace: PICODE_LOCAL_PLUGIN_MARKETPLACE,
      name: pluginPackage.name,
      version: pluginPackage.version,
    });

    const staged: { installDigest?: string } = {};
    const activation = await activateDirectoryAtomically({
      authorityPath: join(input.storageRoot, INSTALLED_PLUGINS_FILE),
      prepare: async (stagedPath) => {
        await copyLocalPluginTree({
          budget: { bytes: 0, entries: 0 },
          signal: input.signal,
          sourcePath: contentRoot,
          targetPath: stagedPath,
        });
        // 复制后的树才是被激活的内容：必须还是同一个插件，避免源在复制期间被替换。
        await assertLocalPluginPackage(stagedPath, pluginPackage);
        // 摘要在 staging 目录上算：相对路径与内容与激活后一致，摘要因此对两者都成立。
        staged.installDigest = await computePluginInstallDigestAsync(stagedPath);
        // 激活前逐包核对预览摘要：内容变化时拒绝旧确认，回滚后不提交安装记录。
        if (expectedReview) {
          assertPluginInstallReviewDigest({
            expected: expectedReview,
            installDigest: staged.installDigest,
            pluginId,
          });
        }
      },
      signal: input.signal,
      targetPath,
    });
    const now = new Date().toISOString();
    let record!: InstalledPluginRecord;
    try {
      const installDigest = staged.installDigest;
      // prepare 必然在 activation 返回前跑完；缺摘要说明 staging 被绕过，回滚后拒绝提交。
      if (installDigest === undefined) {
        throw new Error(`Local plugin install produced no install digest: ${pluginPackage.name}`);
      }
      record = {
        cacheTransactionId: activation.transactionId,
        id: `${pluginPackage.name}@${PICODE_LOCAL_PLUGIN_MARKETPLACE}`,
        installPath: targetPath,
        installedAt: now,
        marketplace: PICODE_LOCAL_PLUGIN_MARKETPLACE,
        name: pluginPackage.name,
        scope: "user",
        commandOrigin:createHash("sha256").update(await realpath(sourcePath)).digest("hex"),
        source: { installDigest, kind: prepared.kind, source: "local" },
        updatedAt: now,
        version: pluginPackage.version,
      };
      // 安装代次由写入 helper 生成，返回值就是落盘的那一代：返回值不得与安装记录不一致。
      record = await upsertInstalledPluginRecord({ record, storageRoot: input.storageRoot });
    } catch (error) {
      let rollbackError: unknown;
      try {
        await activation.rollback();
      } catch (currentRollbackError) {
        rollbackError = currentRollbackError;
      }
      if (rollbackError !== undefined && error instanceof Error) {
        const rollbackMessage =
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        error.message = `${error.message}; local plugin install rollback also failed: ${rollbackMessage}`;
      }
      throw error;
    }
    await activation.finalize();
    return { closure: [record.id], installed: [record] };
  } finally {
    await cleanupPluginSourceBestEffort(prepared.cleanup);
  }
}

function resolveLocalSourceKind(
  sourcePath: string,
  isDirectory: boolean,
  isFile: boolean,
): LocalPluginSourceKind {
  if (isDirectory) return "directory";
  if (isFile && sourcePath.toLowerCase().endsWith(".zip")) return "zip";
  throw new Error(`Local plugin source must be a plugin directory or a .zip file: ${sourcePath}`);
}

/**
 * 源目录包含安装缓存时（例如选中 storage 根或它的上级），递归复制会把自己写进目标；
 * 直接选中已安装缓存则会把上一次安装当成新内容。两种情况都必须在复制前拒绝。
 */
async function assertSourceOutsideInstallCache(input: {
  installCacheRoot: string;
  sourcePath: string;
}): Promise<void> {
  const source = await realpathOrSelf(input.sourcePath);
  const cacheRoot = await realpathOrSelf(input.installCacheRoot);
  if (isPathWithin(source, cacheRoot) || isPathWithin(cacheRoot, source)) {
    throw new Error(`Local plugin source overlaps the plugin install cache: ${input.sourcePath}`);
  }
}

function isPathWithin(parentPath: string, candidatePath: string): boolean {
  const rel = relative(parentPath, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

interface PreparedLocalPluginSource {
  cleanup: () => Promise<void>;
  contentRoot: string;
  kind: LocalPluginSourceKind;
  pluginPackage: LocalPluginPackage;
}

/**
 * 解析本机来源（目录或 ZIP）并读出包身份。安装与预览共用同一份准备逻辑，
 * 保证预览的安装树就是随后会被激活的那一份。
 */
async function prepareLocalPluginSource(input: {
  path: string;
  signal?: AbortSignal;
}): Promise<PreparedLocalPluginSource> {
  throwIfAborted(input);
  const sourcePath = resolve(input.path);
  const sourceStat = await statOrNull(sourcePath);
  if (!sourceStat) {
    throw new Error(`Local plugin path does not exist: ${sourcePath}`);
  }
  if (sourceStat.isSymbolicLink()) {
    throw new Error(`Local plugin source must not be a symbolic link: ${sourcePath}`);
  }
  const kind = resolveLocalSourceKind(sourcePath, sourceStat.isDirectory(), sourceStat.isFile());
  let zipSource: { cleanup: () => Promise<void>; path: string } | undefined;
  try {
    if (kind === "zip") {
      zipSource = await extractLocalZipPluginSource({
        archivePath: sourcePath,
        signal: input.signal,
      });
    }
    const contentRoot = zipSource?.path ?? sourcePath;
    const pluginPackage = await readLocalPluginPackage(contentRoot);
    return {
      cleanup: async () => {
        await cleanupPluginSourceBestEffort(zipSource?.cleanup);
      },
      contentRoot,
      kind,
      pluginPackage,
    };
  } catch (error) {
    await cleanupPluginSourceBestEffort(zipSource?.cleanup);
    throw error;
  }
}

/**
 * 安装权限确认的预览：把本机来源快照复制到临时目录后在候选树上算摘要与能力声明。
 * 不写安装缓存、安装记录、启用状态或授权，也不执行包内代码。
 */
export async function previewLocalPluginInstall(input: {
  path: string;
  signal?: AbortSignal;
}): Promise<PluginInstallReview[]> {
  const prepared = await prepareLocalPluginSource(input);
  const reviewRoot = await mkdtemp(join(tmpdir(), "picode-plugin-review-"));
  try {
    const contentRoot = join(reviewRoot, "content");
    await copyLocalPluginTree({
      budget: { bytes: 0, entries: 0 },
      signal: input.signal,
      sourcePath: prepared.contentRoot,
      targetPath: contentRoot,
    });
    await assertLocalPluginPackage(contentRoot, prepared.pluginPackage);
    const pluginId = `${prepared.pluginPackage.name}@${PICODE_LOCAL_PLUGIN_MARKETPLACE}`;
    return [
      await reviewPluginInstallTree({
        // 本地导入是受管快照来源，按既有来源策略可申请宿主能力。
        canAuthorize: true,
        pluginId,
        rootPath: contentRoot,
      }),
    ];
  } finally {
    await cleanupPluginSourceBestEffort(prepared.cleanup);
    await cleanupPluginSourceBestEffort(async () => {
      await rm(reviewRoot, { force: true, recursive: true });
    });
  }
}

async function readLocalPluginPackage(rootPath: string): Promise<LocalPluginPackage> {
  const manifestPath = findPluginManifestPath(rootPath);
  if (!manifestPath) {
    throw new Error(`Plugin manifest not found: ${rootPath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `Invalid plugin manifest: ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed)) {
    throw new Error(`Plugin manifest must be a JSON object: ${manifestPath}`);
  }
  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  if (!PLUGIN_NAME_PATTERN.test(name) || !isPortableCacheSegment(name)) {
    throw new Error(`Invalid plugin name in manifest: ${name || manifestPath}`);
  }
  const rawVersion = typeof parsed.version === "string" ? parsed.version.trim() : "";
  const version = rawVersion === "" ? DEFAULT_VERSION : rawVersion;
  if (!PLUGIN_VERSION_PATTERN.test(version) || !isPortableCacheSegment(version)) {
    throw new Error(`Invalid plugin version in manifest: ${version}`);
  }
  return { name, version };
}

async function assertLocalPluginPackage(
  rootPath: string,
  expected: LocalPluginPackage,
): Promise<void> {
  const actual = await readLocalPluginPackage(rootPath);
  if (actual.name !== expected.name || actual.version !== expected.version) {
    throw new Error(
      `Local plugin manifest changed during install: expected ${expected.name}@${expected.version}, received ${actual.name}@${actual.version}`,
    );
  }
}

/**
 * 目录快照：只复制普通文件和目录。符号链接、目录联接和特殊文件一律拒绝——
 * 它们能把安装树的内容引出快照范围，之后授权摘要与实际运行内容就不再是同一份。
 */
async function copyLocalPluginTree(input: {
  budget: { bytes: number; entries: number };
  signal?: AbortSignal;
  sourcePath: string;
  targetPath: string;
}): Promise<void> {
  await mkdir(input.targetPath, { recursive: true });
  for (const entry of await readdir(input.sourcePath, { withFileTypes: true })) {
    throwIfAborted({ signal: input.signal });
    if (++input.budget.entries > ZIP_MAX_ENTRIES) {
      throw new Error("Local plugin directory exceeds the entry limit");
    }
    const sourceEntryPath = join(input.sourcePath, entry.name);
    const targetEntryPath = join(input.targetPath, entry.name);
    const entryStat = await lstat(sourceEntryPath);
    if (entryStat.isSymbolicLink()) {
      throw new Error(`Local plugin source contains a symbolic link: ${sourceEntryPath}`);
    }
    if (entryStat.isDirectory()) {
      await copyLocalPluginTree({
        budget: input.budget,
        signal: input.signal,
        sourcePath: sourceEntryPath,
        targetPath: targetEntryPath,
      });
      continue;
    }
    if (!entryStat.isFile()) {
      throw new Error(`Local plugin source contains a special file: ${sourceEntryPath}`);
    }
    input.budget.bytes += entryStat.size;
    if (entryStat.size > ZIP_MAX_SINGLE_FILE_BYTES || input.budget.bytes > ZIP_EXTRACT_MAX_BYTES) {
      throw new Error(`Local plugin directory exceeds the size limit: ${sourceEntryPath}`);
    }
    await copyFile(sourceEntryPath, targetEntryPath);
  }
}

async function statOrNull(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

async function realpathOrSelf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}
