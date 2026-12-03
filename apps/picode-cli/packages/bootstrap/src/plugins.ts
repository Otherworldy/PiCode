import { ensureAppDataDir } from "@picode/shared/node";
import { createSharedZCodeCredentialStore } from "@picode/adapters/auth";
import { rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  addSuppressedBuiltinInFileConfig,
  createConfig,
  resolvePath,
  enablePluginsByDefaultInFileConfig,
  removePluginEnabledFromFileConfig,
  removePluginFromFileConfig,
  removeSuppressedBuiltinInFileConfig,
  updatePluginEnabledInFileConfig,
  updatePluginOptionsInFileConfig,
  type ConfigResult,
} from "@picode/adapters/config";
import {
  addMarketplace,
  assertPluginInstallReviewsMatch,
  comparePluginUpdate,
  describeMarketplacePlugin,
  ensureDefaultPluginMarketplaces,
  discoverNodePluginsSync,
  ensureMarketplaceManifestAvailable,
  forgetPluginCapabilityGrants,
  getPluginSourceDiagnosticCode,
  getPluginDataDir,
  installLocalPlugin,
  installMarketplacePlugin,
  isLocalPluginSource,
  assertMarketplaceSourceEnabled,
  isMarketplaceSourceDisabledError,
  listDisabledMarketplaceIdsSync,
  listInstalledPluginRecords,
  loadKnownMarketplacesSync,
  loadMarketplaceManifestSync,
  parseMarketplaceSourceInput,
  parseEntryStoreListing,
  PICODE_LOCAL_PLUGIN_MARKETPLACE,
  PLUGIN_INSTALL_REVIEW_MISMATCH_CODE,
  previewLocalPluginInstall,
  previewMarketplaceAdd,
  previewMarketplacePluginInstall,
  readPluginSourceIdentityPin,
  removeMarketplace,
  resolvePluginInstallIdentity,
  setMarketplaceSourceEnabled as writeMarketplaceSourceEnabled,
  uninstallMarketplacePlugin,
  updateMarketplace,
  validateLocalPluginPath,
  validateMarketplacePlugin,
  validateMarketplaceSource,
  type DescribeMarketplacePluginResult,
  type InstalledPluginRecord,
  type KnownMarketplaceRecord,
  type MarketplaceSource,
  type PluginInstallReview,
  type PluginMarketplaceEntry,
} from "@picode/adapters/plugins";
import {
  createFilePluginSettingsPersistence,
  createPluginMetadataSettingsSchemaSource,
  createPluginSettingsCredentialPort,
  createPluginSettingsOwner,
  type PluginSettingsCredentialStore,
  type PluginSettingsOwner,
  type PluginSettingsOwnerPort,
  type PluginSettingsScope,
  type PluginSettingsScopeRef,
} from "@picode/adapters/plugins";
import type {
  Logger,
  PluginDiagnostic,
  PluginHookDetail,
  PluginLoadOutcome,
  PluginMetadata,
  PluginOptionValues,
  PluginStoreListing,
  PluginUserConfigOption,
} from "@picode/contracts";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE, isOfficialMarketplaceId } from "@picode/contracts";
import { ZCODE_CUA_OFFICIAL_PLUGIN_ID, isZCodeCuaInternalFeatureEnabled } from "@picode/shared";
import { resolveOfficialPluginRoots } from "./app/bundled-plugins.js";
import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME,
  OFFICIAL_PLUGIN_DEFINITIONS,
  resolveOfficialPluginHostMcpServerNames,
} from "./app/official-plugin-definitions.js";
import { getCliStorageRoot, getPluginStorageRoot } from "./app/paths.js";
import { withPluginStorageLock } from "./lib/plugin-storage-lock.js";

export interface ResolveZCodePluginsOptions {
  configResult?: ConfigResult;
  env?: NodeJS.ProcessEnv;
  logger?: Logger;
  officialPluginRoots?: string[];
  pluginStorageRoot?: string;
  projectConfigPath?: string;
  skipUserConfig?: boolean;
  userConfigPath?: string;
  workingDirectory?: string;
}

export interface ListZCodePluginsOptions extends ResolveZCodePluginsOptions {}

export interface SetZCodePluginEnabledOptions extends ResolveZCodePluginsOptions {
  enabled: boolean;
  plugin: string;
  scope?: "user" | "workspace";
}

export interface SetZCodePluginEnabledResult {
  enabled: boolean;
  path: string;
  plugin: PluginMetadata;
}

export interface ZCodeMarketplaceSummaryData {
  id: string;
  name: string;
  source: Record<string, unknown>;
  description?: string;
  lastUpdated?: string;
  pluginCount: number;
  isOfficial: boolean;
  refreshFailure?: {
    code: string;
    failedAt: string;
    message: string;
  };
  // 目录顶层 featured 策展名单（商店「公开」分段 Featured 区），随 manifest 下发。
  featured?: string[];
}

export interface ZCodeAvailablePluginData {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  installed: boolean;
  componentTypes?: string[];
  hookDetails?: PluginHookDetail[];
  // 商店信息（显示名/icon/分类/作者/链接/hero/示例提示词），来自目录条目。
  listing?: PluginStoreListing;
}

export interface ZCodeInstalledPluginData {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  enabled: boolean;
  scope: "user" | "workspace";
  installPath?: string;
  installedAt?: string;
  /** 该安装记录当前代表的安装实例；只在下一次真实写入时才换代。 */
  installIdentity?: string;
  componentTypes?: string[];
  hookDetails?: PluginHookDetail[];
  updateStatus?: "none" | "update-available" | "version-changed";
  latestVersion?: string;
  // 已安装插件的商店信息由目录条目按 id join 得到（市场被移除时缺失，UI 走降级）。
  listing?: PluginStoreListing;
}

export interface ZCodeMarketplaceSourceStateData {
  enabled: boolean;
  id: string;
}

export interface ZCodePluginsOverviewWithSourcesData {
  marketplaceSources: ZCodeMarketplaceSourceStateData[];
  overview: ZCodePluginsOverviewData;
}

export interface ZCodePluginsOverviewData {
  marketplaces: ZCodeMarketplaceSummaryData[];
  availablePlugins: ZCodeAvailablePluginData[];
  installedPlugins: ZCodeInstalledPluginData[];
  restorableBuiltins: ZCodeAvailablePluginData[];
  diagnostics: PluginLoadOutcome["diagnostics"];
}

export interface ZCodeMarketplaceUpdateData {
  diagnostics: PluginLoadOutcome["diagnostics"];
  marketplaces: ZCodeMarketplaceSummaryData[];
}

export interface AddZCodeMarketplaceOptions extends ResolveZCodePluginsOptions {
  abortSignal?: AbortSignal;
  dryRun?: boolean;
  source: string;
  /** `marketplace add --sparse`：仅 git/github 源支持 sparse checkout 子目录。 */
  sparsePaths?: string[];
}

export interface RemoveZCodeMarketplaceOptions extends ResolveZCodePluginsOptions {
  marketplace: string;
}

export interface UpdateZCodeMarketplaceOptions extends ResolveZCodePluginsOptions {
  abortSignal?: AbortSignal;
  marketplace?: string;
}

interface PluginInventoryCommitOptions {
  /** 在提交后同步记录 ID，仍处于安装锁内，不在此执行运行时复核。 */
  onInventoryCommitted?: (pluginIds: readonly string[]) => void;
}

export interface InstallZCodeMarketplacePluginOptions
  extends ResolveZCodePluginsOptions, PluginInventoryCommitOptions {
  abortSignal?: AbortSignal;
  dryRun?: boolean;
  marketplace: string;
  pluginName: string;
  /** 安装权限确认：`preview` 只返回预览，摘要列表则在提交前核对。 */
  review?: "preview" | readonly PluginInstallReview[];
  scope?: "user" | "workspace";
}

export interface InstallZCodeLocalPluginOptions
  extends ResolveZCodePluginsOptions, PluginInventoryCommitOptions {
  abortSignal?: AbortSignal;
  /** 本机 ZIP 文件或插件目录路径；只由本地 Host 解析，不经远端传输。 */
  path: string;
  /** 安装权限确认：`preview` 只返回预览，摘要列表则在提交前核对。 */
  review?: "preview" | readonly PluginInstallReview[];
}

export interface UninstallZCodeMarketplacePluginOptions
  extends ResolveZCodePluginsOptions, PluginInventoryCommitOptions {
  pluginId?: string;
  pluginName?: string;
  marketplace?: string;
  removeCache?: boolean;
  /** 保留 data/<plugin-id> 用户数据目录（`picode plugins uninstall --keep-data`）。 */
  keepData?: boolean;
}

export interface UpdateZCodeMarketplacePluginOptions extends ResolveZCodePluginsOptions {
  abortSignal?: AbortSignal;
  pluginId: string;
}

export interface ValidateZCodePluginPathOptions extends ResolveZCodePluginsOptions {
  abortSignal?: AbortSignal;
  path: string;
}

export interface ZCodePluginUpdateData extends ZCodePluginInstallData {
  previousVersion: string;
}

interface RestoreBuiltinPluginOptions
  extends ResolveZCodePluginsOptions, PluginInventoryCommitOptions {
  pluginId: string;
}

interface ConfigureZCodePluginOptions extends ResolveZCodePluginsOptions {
  clearOptionKeys?: string[];
  dryRun?: boolean;
  options: Record<string, unknown>;
  pluginId: string;
  credentialOptionKeys?: string[];
  scope?: "user" | "workspace";
  /** 既有 shared credential store；缺省时按既有路径规则新建同一实例。仅敏感字段使用。 */
  credentialStore?: PluginSettingsCredentialStore;
  /** 认证附件的工作区身份（远端 workspace）；缺省回退 workspacePath。 */
  workspaceIdentity?: string;
  /** 设置页的人类提交在安装锁内复核已打开的实例。 */
  validateSettingsPage?: () => void;
}

interface ResetZCodePluginConfigOptions extends ResolveZCodePluginsOptions {
  pluginId: string;
  scope?: "user" | "workspace";
}

interface ValidateZCodePluginOptions extends ResolveZCodePluginsOptions {
  marketplace?: string;
  pluginName?: string;
  source?: string;
}

interface DescribeZCodePluginOptions extends ResolveZCodePluginsOptions {
  marketplace: string;
  pluginName: string;
}

export interface ZCodePluginInstallData {
  dependencyClosure: string[];
  installedPlugins: ZCodeInstalledPluginData[];
  diagnostics: PluginLoadOutcome["diagnostics"];
  /** 预览结果：覆盖依赖闭包内每个成员（含没有能力声明的成员）。 */
  reviewedPlugins?: PluginInstallReview[];
}

/**
 * 市场插件计数只数用户可见条目。
 *
 * node-repl-host 是 Browser Use 与 Computer Use 共用的运行时宿主：它必须留在官方 manifest 里
 * （否则不会被发现、安装、启用），但没有 skill、没有 listing，也不该出现在设置页。计进去会让
 * 显示的插件数比它能列出的条目多一个。
 *
 * 判据故意是「官方市场里的这个具名条目」，而不是「没有 listing 的条目」—— 后者会误伤第三方
 * 市场：自定义 manifest 里的条目本来就可以不带 listing，它们是真实可见的插件。
 */
function countVisibleMarketplacePlugins(
  marketplaceId: string,
  plugins: readonly { name: string }[] | undefined,
): number | undefined {
  if (!plugins) return undefined;
  if (marketplaceId !== ZCODE_OFFICIAL_PLUGIN_MARKETPLACE) return plugins.length;
  return plugins.filter((entry) => entry.name !== OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME).length;
}

export function resolveZCodePlugins(options: ResolveZCodePluginsOptions = {}): PluginLoadOutcome {
  const { configResult, pluginStorageRoot, workingDirectory } = resolvePluginContext(options);

  return discoverNodePluginsSync({
    config: configResult.config.plugins,
    env: options.env ?? process.env,
    officialPluginRoots: resolveOfficialPluginRoots({
      extraRoots: options.officialPluginRoots,
      // cache 锁冲突已从 fatal 改为 degraded，普通插件入口也必须保留诊断日志。
      logger: options.logger,
      storageRoot: pluginStorageRoot,
      suppressedBuiltins: new Set(configResult.config.plugins.suppressedBuiltins),
    }),
    officialPluginsEnabledByDefault: DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
    storageRoot: pluginStorageRoot,
    workingDirectory,
  });
}

export function getZCodePluginsOverview(
  options: ResolveZCodePluginsOptions = {},
): ZCodePluginsOverviewData {
  return buildZCodePluginsOverview(options).overview;
}

/**
 * 来源启停是新增读能力：既有 `plugins/overview` 的字段形状保持不变，旧客户端仍按原 schema
 * 解析；只有这个方法额外返回来源状态，不往 `.strict()` 的旧 schema 里加字段。
 */
export function getZCodePluginsOverviewWithSources(
  options: ResolveZCodePluginsOptions = {},
): ZCodePluginsOverviewWithSourcesData {
  return buildZCodePluginsOverview(options);
}

/** 同一份目录构造与门禁：overview 与 overviewWithSources 不产生第二份权威状态。 */
function buildZCodePluginsOverview(
  options: ResolveZCodePluginsOptions = {},
): ZCodePluginsOverviewWithSourcesData {
  const { configResult, pluginStorageRoot, workingDirectory } = resolvePluginContext(options);
  ensureDefaultPluginMarketplaces(pluginStorageRoot);
  const outcome = resolveZCodePlugins({
    ...options,
    configResult,
    pluginStorageRoot,
  });
  const known = loadKnownMarketplacesSync(pluginStorageRoot);
  const effectiveMarketplaces = resolveEffectiveMarketplaceRecords({
    configResult,
    known,
    workingDirectory,
  });
  const marketplaceDeclarationDiagnostics = resolveMarketplaceDeclarationDiagnostics({
    configResult,
    known,
    workingDirectory,
  });
  const installed = listInstalledPluginRecords(pluginStorageRoot);
  const installedIds = new Set(installed.map((record) => record.id));
  const disabledIds = new Set(listDisabledMarketplaceIdsSync(pluginStorageRoot));

  // 每个市场的 manifest 只读一次：同时取 entries（目录条目）与 featured（策展名单）。
  // zcode-plugins-official 的内置与 CDN 分片已在 adapter 层合并为唯一 canonical manifest。
  const catalogs: Array<{
    summary: ZCodeMarketplaceSummaryData;
    entries: PluginMarketplaceEntry[];
  }> = [];
  for (const { record, useCachedManifest } of effectiveMarketplaces) {
    // Marketplace source 只来自 User/Host 配置。只有目标 Host 已经通过显式 refresh/install
    // 物化了同一 source 时，才读取 Host cache；同 id 不同 source 必须 fail closed，避免
    // 不同 Host 或旧配置误用错误的全局 marketplace 快照。
    // 关闭的来源保留摘要（来源管理仍要渲染这一行），但并不读取其缓存清单：
    // 条目不进可安装目录，featured/计数/商店信息/刷新失败也不再取自关闭来源。
    const sourceEnabled = !disabledIds.has(record.id);
    const manifest =
      useCachedManifest && sourceEnabled
        ? loadMarketplaceManifestSync(pluginStorageRoot, record.id)
        : null;
    catalogs.push({
      summary: toMarketplaceSummaryData(
        record,
        manifest?.featured,
        countVisibleMarketplacePlugins(record.id, manifest?.plugins),
      ),
      entries: sourceEnabled ? (manifest?.plugins ?? []) : [],
    });
  }

  // 边遍历 marketplace catalog 边记录每个插件 id 的最新「版本 pin」用于更新检测。

  // 条目可能只有 version、只有 sha 或两者兼有，因此同时收集 version 与 sha
  // 两个轴，由 comparePluginUpdate 决定用哪条轴比对 installed 记录。
  const latestPinByPluginId = new Map<string, { version?: string; sha?: string }>();
  // 同时按 id 收集目录条目的商店信息，供已安装插件 join（详情/图标条/管理视图共用）。
  const listingByPluginId = new Map<string, PluginStoreListing>();
  const availablePlugins = catalogs.flatMap((catalog) =>
    catalog.entries.map((entry) => {
      const data = toAvailablePluginData(entry, catalog.summary.id, installedIds);
      latestPinByPluginId.set(data.id, {
        ...(entry.version ? { version: entry.version } : {}),
        ...(readPluginSourceIdentityPin(entry.source)
          ? { sha: readPluginSourceIdentityPin(entry.source) }
          : {}),
      });
      if (entry.listing) listingByPluginId.set(data.id, entry.listing);
      return data;
    }),
  );
  const loadedById = new Map(outcome.plugins.map((plugin) => [plugin.id, plugin]));

  // 被抑制（uninstall）的内置（官方）插件可一键恢复：从 OFFICIAL_PLUGIN_DEFINITIONS
  // 里挑出 id 落在 suppressedBuiltins 集合内的，映射成 available 形态供 UI 的「恢复」入口使用。
  // 完整 Catalog/cache 仍然保留，restorable 只是 Runtime 抑制态的投影，商店信息直接取定义里的 listing seed。
  const suppressed = new Set(configResult.config.plugins.suppressedBuiltins);
  const restorableBuiltins: ZCodeAvailablePluginData[] = OFFICIAL_PLUGIN_DEFINITIONS.filter(
    (def) =>
      suppressed.has(`${def.name}@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE}`) &&
      // computer-use 的恢复入口需要 internal 特性开启（与 restoreBuiltinPluginCore 同口径）。
      (def.name !== "computer-use" || isZCodeCuaInternalFeatureEnabled(options.env ?? process.env)),
  ).map((def) => {
    const listing = def.listing
      ? parseEntryStoreListing({ name: def.name, ...def.listing })
      : undefined;
    return {
      id: `${def.name}@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE}`,
      name: def.name,
      marketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      version: def.version,
      installed: false,
      ...(listing ? { listing } : {}),
    };
  });

  const overview: ZCodePluginsOverviewData = {
    marketplaces: catalogs.map((catalog) => catalog.summary),
    availablePlugins,
    installedPlugins: installed.map((record) => {
      const enabled = configResult.config.plugins.enabledPlugins[record.id] ?? false;
      const data = toInstalledPluginData(record, enabled, loadedById.get(record.id));
      const pin = latestPinByPluginId.get(record.id);
      const installedSha = readPluginSourceIdentityPin(record.source);
      const updateStatus = comparePluginUpdate({
        installedVersion: data.version,
        installedSha,
        latestVersion: pin?.version,
        latestSha: pin?.sha,
      });
      // latestVersion 展示：优先用 manifest 的 version；否则用最新 sha（短 7 位）让 UI 有可读提示。
      const latestLabel = pin?.version ?? (pin?.sha ? pin.sha.slice(0, 7) : undefined);
      const listing = listingByPluginId.get(record.id);
      return {
        ...data,
        updateStatus,
        ...(latestLabel ? { latestVersion: latestLabel } : {}),
        ...(listing ? { listing } : {}),
      };
    }),
    restorableBuiltins,
    diagnostics: [
      ...outcome.diagnostics,
      ...marketplaceDeclarationDiagnostics,
      // 关闭来源的过期刷新失败不再上报：它不是当前配置下的故障。
      ...known
        .filter((record) => !disabledIds.has(record.id))
        .flatMap((record): PluginLoadOutcome["diagnostics"] =>
          record.lastRefreshFailure
            ? [
                {
                  code: record.lastRefreshFailure.code,
                  message: record.lastRefreshFailure.message,
                  pluginId: record.id,
                  severity: "error",
                },
              ]
            : [],
        ),
    ],
  };
  return {
    marketplaceSources: effectiveMarketplaces.map(({ record }) => ({
      enabled: !disabledIds.has(record.id),
      id: record.id,
    })),
    overview,
  };
}

export function listZCodePlugins(options: ListZCodePluginsOptions = {}): PluginLoadOutcome {
  const outcome = resolveZCodePlugins(options);
  const { pluginStorageRoot } = resolvePluginContext(options);
  return {
    ...outcome,
    // 用户可见名称必须从 marketplace listing 解析；这里按完整 id 传递给 CLI，
    // 不把展示元数据混入 adapter 的运行时 PluginMetadata，也不按裸 name 猜测。
    pluginListingsById: loadPluginListingsById(pluginStorageRoot),
  };
}

function loadPluginListingsById(storageRoot: string): Record<string, PluginStoreListing> {
  const listings = new Map<string, PluginStoreListing>();

  // 没有 marketplace 快照时，bundled official definition 仍是内置插件 listing 的安全回退。
  for (const definition of OFFICIAL_PLUGIN_DEFINITIONS) {
    if (!definition.listing) continue;
    const listing = parseEntryStoreListing({ name: definition.name, ...definition.listing });
    if (listing) {
      listings.set(`${definition.name}@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE}`, listing);
    }
  }

  // 目录条目按完整 `${name}@${marketplace}` 关联；同名插件不会互相覆盖。
  const disabledIds = new Set(listDisabledMarketplaceIdsSync(storageRoot));
  for (const marketplace of loadKnownMarketplacesSync(storageRoot)) {
    // 关闭来源不贡献商店信息：不给已安装插件提供来自关闭来源的依据。
    if (disabledIds.has(marketplace.id)) continue;
    const manifest = loadMarketplaceManifestSync(storageRoot, marketplace.id);
    for (const entry of manifest?.plugins ?? []) {
      if (entry.listing) listings.set(`${entry.name}@${marketplace.id}`, entry.listing);
    }
  }

  return Object.fromEntries(listings);
}

export async function setZCodePluginEnabled(
  options: SetZCodePluginEnabledOptions,
): Promise<SetZCodePluginEnabledResult> {
  const workingDirectory = resolve(options.workingDirectory ?? process.cwd());
  const configResult =
    options.configResult ??
    createConfig({
      env: options.env,
      projectConfigPath: options.projectConfigPath,
      workingDirectory,
      skipUserConfig: options.skipUserConfig,
      userConfigPath: options.userConfigPath,
    });
  const outcome = resolveZCodePlugins({
    ...options,
    configResult,
    workingDirectory,
  });
  const plugin = resolvePluginSelector(options.plugin, outcome.plugins);
  const patch = await updatePluginEnabledInFileConfig(
    resolvePluginConfigPath(options, configResult, workingDirectory),
    plugin.id,
    options.enabled,
  );

  return {
    enabled: patch.enabled,
    path: patch.path,
    plugin: {
      ...plugin,
      enabled: patch.enabled,
    },
  };
}

export async function addZCodePluginMarketplace(
  options: AddZCodeMarketplaceOptions,
): Promise<ZCodeMarketplaceSummaryData> {
  const { configResult, pluginStorageRoot } = resolvePluginContext(options);
  // 记录添加前的存在性：只有“既不在 known、也不在声明里”的 id 才算真正的新来源。
  const knownIdsBeforeAdd = new Set(
    loadKnownMarketplacesSync(pluginStorageRoot).map((record) => record.id),
  );
  const declaredIds = new Set(resolveDeclaredMarketplaceSources({ configResult }).keys());
  const source = applySparsePaths(
    await parseMarketplaceSourceInput(options.source),
    options.sparsePaths,
  );
  if (options.dryRun === true) {
    // dryRun 只解析 manifest 并跑登记的同一份守卫：既受开关约束，又不会为了预览
    // 去解析每个插件的包来源（那会额外联网/读盘，也会把依赖市场的状态误判成本市场关闭）。
    await previewMarketplaceAdd({
      // 只声明未物化的来源也算既有来源；孤儿关闭记录（既不在 known 也不在声明）不参与判定。
      existingIds: new Set([...knownIdsBeforeAdd, ...declaredIds]),
      signal: options.abortSignal,
      source,
      storageRoot: pluginStorageRoot,
    });
    return {
      id: "dry-run",
      name: "dry-run",
      source: source as unknown as Record<string, unknown>,
      pluginCount: 0,
      isOfficial: false,
    };
  }
  const record = await addMarketplace({
    // 只声明未物化的来源也算既有来源：显式重复登记已关闭来源必须早拒。
    existingIds: new Set([...knownIdsBeforeAdd, ...declaredIds]),
    signal: options.abortSignal,
    source,
    storageRoot: pluginStorageRoot,
  });
  // 只清理真正新来源的残留关闭记录（移除时清理失败的兜底）。刷新、默认补齐、
  // 声明物化与重复添加都不走这里，因此不会重置用户已确认的关闭状态。
  if (!knownIdsBeforeAdd.has(record.id) && !declaredIds.has(record.id)) {
    await writeMarketplaceSourceEnabled({
      enabled: true,
      marketplace: record.id,
      storageRoot: pluginStorageRoot,
    });
  }
  return toMarketplaceSummaryData(record);
}

export async function removeZCodePluginMarketplace(
  options: RemoveZCodeMarketplaceOptions,
): Promise<void> {
  const { configResult, pluginStorageRoot } = resolvePluginContext(options);
  await removeMarketplace({
    marketplace: options.marketplace,
    storageRoot: pluginStorageRoot,
  });
  // “移除”只在来源真正消失时才算删除：声明仍在时它依旧有效存在，关闭状态必须保留。
  // 两次写入不是事务；清理失败由 addZCodePluginMarketplace 的新来源分支兜底，
  // 因此重新添加仍会默认开启。
  if (!resolveDeclaredMarketplaceSources({ configResult }).has(options.marketplace)) {
    await writeMarketplaceSourceEnabled({
      enabled: true,
      marketplace: options.marketplace,
      storageRoot: pluginStorageRoot,
    });
  }
}

export async function updateZCodePluginMarketplace(
  options: UpdateZCodeMarketplaceOptions,
): Promise<ZCodeMarketplaceUpdateData> {
  const { configResult, pluginStorageRoot, workingDirectory } = resolvePluginContext(options);
  ensureDefaultPluginMarketplaces(pluginStorageRoot);
  const declared = resolveDeclaredMarketplaceSources({
    configResult,
  });
  const known = loadKnownMarketplacesSync(pluginStorageRoot);
  const knownById = new Map(known.map((record) => [record.id, record]));
  const disabledIds = new Set(listDisabledMarketplaceIdsSync(pluginStorageRoot));
  // 显式单源：关闭即明确拒绝，不静默跳过；全量刷新：跳过关闭来源，其余沿用既有规则。
  if (options.marketplace && disabledIds.has(options.marketplace)) {
    return {
      diagnostics: [createMarketplaceSourceDisabledDiagnostic(options.marketplace)],
      marketplaces: [],
    };
  }
  const requestedTargetIds = resolveMarketplaceRefreshTargetIds({
    declaredIds: declared.keys(),
    knownIds: knownById.keys(),
    marketplace: options.marketplace,
  });
  const targetIds = requestedTargetIds.filter(
    (marketplaceId) => !disabledIds.has(marketplaceId),
  );
  if (
    options.marketplace &&
    !knownById.has(options.marketplace) &&
    !declared.has(options.marketplace)
  ) {
    throw new Error(`Marketplace not found: ${options.marketplace}`);
  }

  const updated: KnownMarketplaceRecord[] = [];
  const declarationDiagnostics: PluginLoadOutcome["diagnostics"] = [];
  for (const marketplaceId of targetIds) {
    const declarationSource = declared.get(marketplaceId);
    const knownRecord = knownById.get(marketplaceId);
    if (
      options.marketplace &&
      declarationSource &&
      knownRecord &&
      !isDeepStrictEqual(knownRecord.source, declarationSource)
    ) {
      declarationDiagnostics.push(createMarketplaceSourceRepointDiagnostic(marketplaceId));
      continue;
    }
    if (declarationSource && !knownRecord) {
      try {
        updated.push(
          await addMarketplace({
            expectedId: marketplaceId,
            signal: options.abortSignal,
            source: declarationSource,
            storageRoot: pluginStorageRoot,
          }),
        );
      } catch (error) {
        declarationDiagnostics.push(toMarketplaceRefreshDiagnostic(error, marketplaceId));
      }
      continue;
    }
    updated.push(
      ...(await updateMarketplace({
        marketplace: marketplaceId,
        signal: options.abortSignal,
        storageRoot: pluginStorageRoot,
      })),
    );
  }

  // map 回调只吃第一个参数：toMarketplaceSummaryData 的第二参是 featured，不能接 map 的 index。
  const records = loadKnownMarketplacesSync(pluginStorageRoot);
  const selectedFailures = records.flatMap((record): PluginLoadOutcome["diagnostics"] => {
    if (options.marketplace && record.id !== options.marketplace) return [];
    if (disabledIds.has(record.id) || !record.lastRefreshFailure) return [];
    return [
      {
        code: record.lastRefreshFailure.code,
        message: record.lastRefreshFailure.message,
        pluginId: record.id,
        severity: "error",
      },
    ];
  });
  return {
    marketplaces: updated.map((record) => toMarketplaceSummaryData(record)),
    diagnostics: [...declarationDiagnostics, ...selectedFailures],
  };
}

/**
 * 安装权限确认的预览入口：先像正式安装一样把声明式 Marketplace 物化（读穿缓存），
 * 再在候选安装树上生成闭包内每个成员的摘要与能力声明。不写安装记录/启用/授权。
 */
async function previewZCodeMarketplacePluginInstall(input: {
  abortSignal?: AbortSignal;
  configResult: ConfigResult;
  marketplace: string;
  pluginName: string;
  pluginStorageRoot: string;
  workingDirectory: string;
}): Promise<ZCodePluginInstallData> {
  const pluginId = `${input.pluginName}@${input.marketplace}`;
  try {
    await materializeDeclaredMarketplaceForExplicitAction({
      abortSignal: input.abortSignal,
      configResult: input.configResult,
      marketplaceId: input.marketplace,
      pluginStorageRoot: input.pluginStorageRoot,
      workingDirectory: input.workingDirectory,
    });
    const reviewedPlugins = await previewMarketplacePluginInstall({
      marketplace: input.marketplace,
      name: input.pluginName,
      ...(input.abortSignal ? { signal: input.abortSignal } : {}),
      storageRoot: input.pluginStorageRoot,
    });
    return {
      dependencyClosure: reviewedPlugins.map((review) => review.pluginId),
      installedPlugins: [],
      diagnostics: [],
      reviewedPlugins,
    };
  } catch (error) {
    return {
      dependencyClosure: [],
      installedPlugins: [],
      diagnostics: [toMarketplaceInstallDiagnostic(error, pluginId)],
    };
  }
}

export async function installZCodeMarketplacePlugin(
  options: InstallZCodeMarketplacePluginOptions,
): Promise<ZCodePluginInstallData> {
  const { configResult, pluginStorageRoot, workingDirectory } = resolvePluginContext(options);
  ensureDefaultPluginMarketplaces(pluginStorageRoot);
  // 关闭来源不接受任何市场安装路径（含预览、dryRun 与内置恢复式安装）：
  // 必须在读取缓存清单、物化声明或恢复内置之前判定；专用「恢复」入口不受影响。
  assertMarketplaceSourceEnabled({
    marketplace: options.marketplace,
    storageRoot: pluginStorageRoot,
  });
  const review = options.review;
  if (review === "preview") {
    return previewZCodeMarketplacePluginInstall({
      abortSignal: options.abortSignal,
      configResult,
      marketplace: options.marketplace,
      pluginName: options.pluginName,
      pluginStorageRoot,
      workingDirectory,
    });
  }
  if (options.dryRun === true) {
    const declarationSource = resolveDeclaredMarketplaceSources({
      configResult,
    }).get(options.marketplace);
    const known = loadKnownMarketplacesSync(pluginStorageRoot).find(
      (record) => record.id === options.marketplace,
    );
    if (declarationSource && known && !isDeepStrictEqual(known.source, declarationSource)) {
      return {
        dependencyClosure: [],
        installedPlugins: [],
        diagnostics: [createMarketplaceSourceRepointDiagnostic(options.marketplace)],
      };
    }
    if (
      declarationSource &&
      (!known || !loadMarketplaceManifestSync(pluginStorageRoot, options.marketplace))
    ) {
      return {
        dependencyClosure: [],
        installedPlugins: [],
        diagnostics: (
          await validateMarketplaceSource({
            expectedId: options.marketplace,
            pluginName: options.pluginName,
            signal: options.abortSignal,
            source: declarationSource,
            storageRoot: pluginStorageRoot,
          })
        ).map(toPluginDiagnostic),
      };
    }
    return {
      dependencyClosure: [],
      installedPlugins: [],
      diagnostics: (
        await validateMarketplacePlugin({
          marketplace: options.marketplace,
          name: options.pluginName,
          storageRoot: pluginStorageRoot,
        })
      ).map(toPluginDiagnostic),
    };
  }
  const pluginId = `${options.pluginName}@${options.marketplace}`;
  const bundledEntry = loadMarketplaceManifestSync(
    pluginStorageRoot,
    options.marketplace,
  )?.plugins.find((entry) => entry.name === options.pluginName);
  const isSuppressedBundledOfficial =
    options.marketplace === ZCODE_OFFICIAL_PLUGIN_MARKETPLACE &&
    configResult.config.plugins.suppressedBuiltins.includes(pluginId) &&
    (bundledEntry?.source === "filesystem" || bundledEntry?.source === "sea");
  if (isSuppressedBundledOfficial) {
    // 内置插件的 filesystem/SEA entry 只是 Catalog 指针，不是普通 Marketplace source。
    // 直接安装必须复用 restore，避免把同一份官方 cache 写进 installed_plugins.json，
    // 否则卸载/更新会把内置资产误判成用户安装并破坏恢复语义。
    // 当前调用由协议层的 storage lock 保护；这里必须调用不再加锁的核心，
    // 否则同一 storageRoot 的 promise-chain lock 会等待自身而永久阻塞。
    // 确认过的恢复也要先核对同一份预览：内容或闭包变了就不写配置文件。
    if (review) {
      try {
        const prepared = await previewMarketplacePluginInstall({
          marketplace: options.marketplace,
          name: options.pluginName,
          ...(options.abortSignal ? { signal: options.abortSignal } : {}),
          storageRoot: pluginStorageRoot,
        });
        assertPluginInstallReviewsMatch({ actual: prepared, expected: review });
      } catch (error) {
        return {
          dependencyClosure: [],
          installedPlugins: [],
          diagnostics: [toMarketplaceInstallDiagnostic(error, pluginId)],
        };
      }
    }
    await restoreBuiltinPluginCore({ ...options, configResult, pluginId });
    const fresh = resolvePluginContext({ ...options, configResult: undefined });
    const outcome = resolveZCodePlugins({
      ...options,
      configResult: fresh.configResult,
      pluginStorageRoot: fresh.pluginStorageRoot,
    });
    const restored = outcome.plugins.find((plugin) => plugin.id === pluginId);
    if (!restored) {
      return {
        dependencyClosure: [],
        installedPlugins: [],
        diagnostics: [
          toPluginDiagnostic({
            code: "plugin_not_found",
            message: `Bundled plugin could not be restored: ${pluginId}`,
            pluginId,
            severity: "error",
          }),
        ],
      };
    }
    const now = new Date().toISOString();
    return {
      dependencyClosure: [pluginId],
      installedPlugins: [
        toInstalledPluginData(
          {
            id: restored.id,
            name: restored.name,
            marketplace: restored.marketplace,
            version: restored.version ?? "",
            installPath: restored.rootPath,
            installedAt: now,
            updatedAt: now,
            scope: "user",
          },
          restored.enabled,
          restored,
        ),
      ],
      diagnostics: [],
    };
  }
  let installed: Awaited<ReturnType<typeof installMarketplacePlugin>>;
  try {
    await materializeDeclaredMarketplaceForExplicitAction({
      configResult,
      marketplaceId: options.marketplace,
      pluginStorageRoot,
      abortSignal: options.abortSignal,
      workingDirectory,
    });
    installed = await installMarketplacePlugin({
      ...(review ? { expectedReview: review } : {}),
      signal: options.abortSignal,
      marketplace: options.marketplace,
      name: options.pluginName,
      // package/cache/installed record 是目标 Host 的 User inventory；
      // 旧协议的 Workspace scope 仅为兼容保留，不能改变 Marketplace 默认启用写入 User config
      // 的语义。installed record 没有 workspace identity，不能让它参与 Workspace 配置归属。
      scope: "user",
      storageRoot: pluginStorageRoot,
    });
  } catch (error) {
    return {
      dependencyClosure: [],
      installedPlugins: [],
      diagnostics: [
        toMarketplaceInstallDiagnostic(error, `${options.pluginName}@${options.marketplace}`),
      ],
    };
  }
  // 安装库存已换代，后续配置失败也不能跳过旧租约的复核。
  const committedIds = installed.installed.map((record) => record.id);
  options.onInventoryCommitted?.(committedIds);
  if (options.marketplace === ZCODE_OFFICIAL_PLUGIN_MARKETPLACE) {
    // 官方 marketplace 复用内置插件的 id 空间。若同名 CDN 插件重新安装，
    // 清掉历史内置 suppression，否则 Runtime 仍会把已拥有的安装误判为 suppressed。
    for (const record of installed.installed) {
      await removeSuppressedBuiltinInFileConfig(configResult.sources.user.path, record.id);
    }
  }
  // Marketplace 只管理 Host User inventory；即使旧协议调用方传入 workspace scope，
  // 安装即默认启用也必须写入 User config，不能把 Marketplace 动作变成 Workspace override。
  // 仅作用于用户配置里尚未显式声明的 id（停用后重装等显式选择不被覆盖）。
  const { enabledIds } = await enablePluginsByDefaultInFileConfig(
    configResult.sources.user.path,
    committedIds,
  );
  const enabledIdSet = new Set(enabledIds);
  // 已有显式配置的，沿用其当前启用态；本次新置默认启用的标记为 true。
  const enabledById = (id: string): boolean =>
    enabledIdSet.has(id) || (configResult.config.plugins.enabledPlugins[id] ?? false);
  return {
    dependencyClosure: installed.closure,
    installedPlugins: installed.installed.map((record) =>
      toInstalledPluginData(record, enabledById(record.id)),
    ),
    diagnostics: [],
  };
}

/**
 * `picode plugins install-local <path>` 与 Desktop 本地选择器共用的入口。
 * 只读取本机文件，不经市场目录、HTTP 或公网；安装记录、缓存与失败回滚都由
 * adapters 的本地导入完成，这里只负责把结果投影成插件列表并补上默认启用。
 */
export async function installZCodeLocalPlugin(
  options: InstallZCodeLocalPluginOptions,
): Promise<ZCodePluginInstallData> {
  const { configResult, pluginStorageRoot, workingDirectory } = resolvePluginContext(options);
  if (options.review === "preview") {
    return withPluginStorageLock(pluginStorageRoot, async () => {
      try {
        const reviewedPlugins = await previewLocalPluginInstall({
          path: resolve(workingDirectory, options.path),
          ...(options.abortSignal ? { signal: options.abortSignal } : {}),
        });
        return {
          dependencyClosure: reviewedPlugins.map((review) => review.pluginId),
          installedPlugins: [],
          diagnostics: [],
          reviewedPlugins,
        };
      } catch (error) {
        return {
          dependencyClosure: [],
          installedPlugins: [],
          diagnostics: [toLocalInstallDiagnostic(error)],
        };
      }
    });
  }
  return withPluginStorageLock(pluginStorageRoot, async () => {
    let installed: Awaited<ReturnType<typeof installLocalPlugin>>;
    try {
      installed = await installLocalPlugin({
        ...(Array.isArray(options.review) ? { expectedReview: options.review } : {}),
        path: resolve(workingDirectory, options.path),
        signal: options.abortSignal,
        storageRoot: pluginStorageRoot,
      });
    } catch (error) {
      return {
        dependencyClosure: [],
        installedPlugins: [],
        diagnostics: [toLocalInstallDiagnostic(error)],
      };
    }
    const committedIds = installed.installed.map((record) => record.id);
    options.onInventoryCommitted?.(committedIds);
    // 重导入沿用显式启用设置，只有首装时为尚未配置的 ID 补默认值。
    const { enabledIds } = await enablePluginsByDefaultInFileConfig(
      configResult.sources.user.path,
      committedIds,
    );
    const enabledIdSet = new Set(enabledIds);
    const enabledById = (id: string): boolean =>
      enabledIdSet.has(id) || (configResult.config.plugins.enabledPlugins[id] ?? false);
    return {
      dependencyClosure: installed.closure,
      installedPlugins: installed.installed.map((record) =>
        toInstalledPluginData(record, enabledById(record.id)),
      ),
      diagnostics: [],
    };
  });
}

export async function uninstallZCodeMarketplacePlugin(
  options: UninstallZCodeMarketplacePluginOptions,
): Promise<ZCodeInstalledPluginData | null> {
  const { configResult, pluginStorageRoot, workingDirectory } = resolvePluginContext(options);
  return withPluginStorageLock(pluginStorageRoot, async () => {
    const pluginId = resolvePluginIdForMutation(options);
    // 保留数据时只清启用项，否则重装会失去用户明确选择保留的配置。
    const removeConfig =
      options.keepData === true ? removePluginEnabledFromFileConfig : removePluginFromFileConfig;

    // 官方 CDN marketplace 与内置插件共享 zcode-plugins-official id 空间，且其缓存
    // 也位于 official cache 下。若先看 runtime source="official"，会把已有
    // installed_plugins.json 记录的 CDN 插件误判成内置插件，只写 suppression 却不删安装记录，
    // 导致 UI 永远保持 installed、无法重装。持久化安装记录是 marketplace 所有权的权威证据，
    // 必须优先于运行时来源分类；同时清掉可能遗留的错误 suppression，让状态自愈。
    const installedRecord = listInstalledPluginRecords(pluginStorageRoot).find(
      (record) => record.id === pluginId,
    );
    if (installedRecord) {
      const removed = await uninstallMarketplacePlugin({
        pluginId,
        // 卸载语义即彻底清除：除非调用方显式传 removeCache=false，否则连缓存与 data 目录一起删。
        removeCache: options.removeCache ?? true,
        keepData: options.keepData,
        storageRoot: pluginStorageRoot,
      });
      if (!removed) return null;
      options.onInventoryCommitted?.([removed.id]);
      // CLI 和 Desktop 共用卸载入口，同 id 重装必须重新授权。
      await forgetPluginCapabilityGrants({ pluginId: removed.id, storageRoot: pluginStorageRoot });
      await removeConfig(configResult.sources.user.path, removed.id);
      await removeSuppressedBuiltinInFileConfig(configResult.sources.user.path, removed.id);
      return toInstalledPluginData(removed, false);
    }

    // 内置（官方）插件不在 installed_plugins.json 里，无法走 marketplace 卸载路径。
    // 卸载只改变 Runtime 抑制态并清理用户数据/config；Catalog 与不可变 cache 必须保留，
    // 这样详情页仍能离线读取组件，且恢复动作不依赖重新下载或重新构造目录。
    const outcome = resolveZCodePlugins({
      ...options,
      configResult,
      pluginStorageRoot,
      workingDirectory,
    });
    const builtin = outcome.plugins.find(
      (plugin) => plugin.id === pluginId && plugin.source === "official",
    );
    if (builtin) {
      // Windows 上的 MCP 文件锁可能阻止删除数据。先清理数据，失败时不隐藏卸载入口。
      // 不删除官方 cache：它与 Marketplace Catalog 同属详情/恢复所需的只读资产。
      if (options.keepData !== true) {
        await rm(getPluginDataDir(pluginStorageRoot, pluginId), { force: true, recursive: true });
      }
      await addSuppressedBuiltinInFileConfig(configResult.sources.user.path, pluginId);
      options.onInventoryCommitted?.([pluginId]);
      await forgetPluginCapabilityGrants({ pluginId, storageRoot: pluginStorageRoot });
      await removeConfig(configResult.sources.user.path, pluginId);
      const now = new Date().toISOString();
      return toInstalledPluginData(
        {
          id: builtin.id,
          name: builtin.name,
          marketplace: builtin.marketplace,
          version: builtin.version ?? "",
          installPath: builtin.rootPath,
          installedAt: now,
          updatedAt: now,
          scope: "user",
        },
        false,
      );
    }

    return null;
  });
}

/**
 * `picode plugins update <plugin>`：先刷新所属 marketplace 目录，再按同一条目重装。
 * cacheMarketplacePlugin 对已存在的安装记录做原地覆盖并保留 installedAt；启用态只会给
 * 用户配置里尚未显式声明的 id 补默认值，因此更新不会改变用户已经做过的开关选择。
 */
export async function updateZCodeMarketplacePlugin(
  options: UpdateZCodeMarketplacePluginOptions,
): Promise<ZCodePluginUpdateData> {
  const { pluginStorageRoot } = resolvePluginContext(options);
  const record = listInstalledPluginRecords(pluginStorageRoot).find(
    (installed) => installed.id === options.pluginId,
  );
  if (!record) throw new Error(`Plugin not installed: ${options.pluginId}`);
  const refreshed = await updateZCodePluginMarketplace({
    ...options,
    marketplace: record.marketplace,
  });
  const refreshErrors = refreshed.diagnostics.filter((item) => item.severity === "error");
  if (refreshErrors.length > 0) {
    return {
      dependencyClosure: [],
      installedPlugins: [],
      diagnostics: refreshErrors,
      previousVersion: record.version,
    };
  }
  const installed = await installZCodeMarketplacePlugin({
    ...options,
    marketplace: record.marketplace,
    pluginName: record.name,
    scope: record.scope,
  });
  return { ...installed, previousVersion: record.version };
}

/** `picode plugins validate <path>`：只读校验本地插件目录或 marketplace 目录。 */
export async function validateZCodePluginPath(
  options: ValidateZCodePluginPathOptions,
): Promise<PluginLoadOutcome["diagnostics"]> {
  const { pluginStorageRoot } = resolvePluginContext(options);
  return (
    await validateLocalPluginPath({
      path: options.path,
      signal: options.abortSignal,
      storageRoot: pluginStorageRoot,
    })
  ).map(toPluginDiagnostic);
}

function applySparsePaths(
  source: MarketplaceSource,
  sparsePaths: string[] | undefined,
): MarketplaceSource {
  const paths = (sparsePaths ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
  if (paths.length === 0) return source;
  if (source.source !== "git" && source.source !== "github") {
    throw new Error("--sparse only applies to git or GitHub marketplace sources");
  }
  return { ...source, sparsePaths: paths };
}

/**
 * 恢复一个被抑制（uninstall）的内置（官方）插件的无锁核心。
 *
 * 调用方可能已经持有同一 storageRoot 的 storage lock（例如协议 install handler），
 * 因此核心不能再次获取 promise-chain lock；公开入口再负责提供锁保护。
 */
async function restoreBuiltinPluginCore(options: RestoreBuiltinPluginOptions): Promise<void> {
  const zcodeCuaPluginId = ZCODE_CUA_OFFICIAL_PLUGIN_ID;
  if (
    options.pluginId === zcodeCuaPluginId &&
    !isZCodeCuaInternalFeatureEnabled(options.env ?? process.env)
  ) {
    // overview 虽然隐藏了恢复入口，但协议调用仍可绕过 UI 写用户配置。
    // 功能开关关闭时在写盘前失败，确保用户配置与插件缓存都保持零痕迹。
    throw new Error("computer-use built-in plugin requires ZCODE_CUA_PRODUCT_HELPER to be enabled");
  }
  const { configResult } = resolvePluginContext(options);
  await removeSuppressedBuiltinInFileConfig(configResult.sources.user.path, options.pluginId);
  options.onInventoryCommitted?.([options.pluginId]);
  // 重读磁盘上的最新 config（patch 后），确保抑制集合不再包含刚恢复的 id；
  // 不能复用 patch 前可能被传入的 configResult。
  const fresh = resolvePluginContext({ ...options, configResult: undefined });
  // 立即重新 seed，让插件即刻可用，无需等待下一次 resolve。
  resolveOfficialPluginRoots({
    storageRoot: fresh.pluginStorageRoot,
    suppressedBuiltins: new Set(fresh.configResult.config.plugins.suppressedBuiltins),
  });
}

export async function restoreBuiltinPlugin(options: RestoreBuiltinPluginOptions): Promise<void> {
  const { pluginStorageRoot } = resolvePluginContext(options);
  await withPluginStorageLock(pluginStorageRoot, () => restoreBuiltinPluginCore(options));
}

/** 原生设置接管需要看到的权威声明。MCP 判定只看声明，不看运行期解析出的连接。 */
export interface NativePluginSettingsEligibilityInput {
  diagnostics: readonly PluginDiagnostic[];
  /** 官方插件由 Host 注入的 MCP 连接名；注入即算有 MCP。 */
  hostMcpServerNames?: readonly string[];
  installRecords: readonly InstalledPluginRecord[];
  plugin: PluginMetadata;
}

/**
 * 是否由原生设置 owner 接管当前插件的配置（task 4.1 的显式声明切片）。
 *
 * 三个条件都来自权威元数据，不看成功解析的 MCP 连接数：
 * - 本机导入的安装包（安装记录 + `picode-local` 保留 id + 本地来源标记）；
 * - 清单显式声明了设置字段（`userConfig`），设置 schema 只来自这份声明；
 * - 没有任何 MCP 声明（清单 `mcpServers`、包内 `.mcp.json`、官方注入的连接名）。
 *
 * 载入错误 fail closed：`.mcp.json` 读不出来时声明集合会变空，旧形态贡献只留下 error 诊断。
 * 只要该插件还有 error 级诊断就不接管，宁可留在旧语义，也不把读不到的声明当成「没有 MCP」。
 * 未启用插件的 `mcpServerNames` 本来就是空的，因此那个字段永远不参与判定。
 */
function shouldUseNativePluginSettings(input: NativePluginSettingsEligibilityInput): boolean {
  const { plugin } = input;
  const record = input.installRecords.find((item) => item.id === plugin.id);
  if (!record) return false;
  if (plugin.source !== "cache") return false;
  if (record.marketplace !== PICODE_LOCAL_PLUGIN_MARKETPLACE) return false;
  if (!isLocalPluginSource(record.source)) return false;
  if (Object.keys(plugin.userConfig ?? {}).length === 0) return false;
  if (plugin.declaredMcpServerNames.length > 0) return false;
  if ((input.hostMcpServerNames ?? []).length > 0) return false;
  return !input.diagnostics.some(
    (diagnostic) => diagnostic.severity === "error" && diagnostic.pluginId === plugin.id,
  );
}

/**
 * 人类设置提交的 owner 端口：用户在设置界面发起，没有插件 principal，也没有可撤销的绑定。
 * 提交顺序与插件侧完全一致（prepare 无副作用，write 是唯一落盘点），不新增第二份授权状态。
 */
const humanPluginSettingsOwnerPort: PluginSettingsOwnerPort<void> = {
  authorize() {
    return undefined;
  },
  async commit<Prepared, Result>(
    _binding: void,
    input: {
      scope?: PluginSettingsScopeRef;
      prepare: () => Promise<Prepared>;
      write: (prepared: Prepared) => Promise<Result> | Result;
    },
  ): Promise<Result> {
    const prepared = await input.prepare();
    return input.write(prepared);
  },
  deliver<T>(_binding: void, input: { produce: () => Promise<T> }): Promise<T> {
    return input.produce();
  },
};

interface NativePluginSettingsOwnerOptions {
  configResult: ConfigResult;
  credentialStore?: PluginSettingsCredentialStore;
  env?: NodeJS.ProcessEnv;
  plugins: readonly PluginMetadata[];
  pluginStorageRoot: string;
  projectConfigPath?: string;
  workingDirectory: string;
}

/**
 * 用既有设置适配器装配 owner：持久化仍是 `plugins.options` 的两层配置文件，敏感值仍是
 * 既有 shared credential store（同一个 storageRoot 下的私有存储命名空间也不变）。
 */
function createNativePluginSettingsOwner(
  input: NativePluginSettingsOwnerOptions,
): PluginSettingsOwner<void> {
  const workspaceConfigPath = resolvePluginConfigPath(
    { projectConfigPath: input.projectConfigPath, scope: "workspace" },
    input.configResult,
    input.workingDirectory,
  );
  const credentialStore =
    input.credentialStore ??
    createSharedZCodeCredentialStore(input.env ? { env: input.env } : {});
  return createPluginSettingsOwner<void>({
    credentials: createPluginSettingsCredentialPort(credentialStore),
    owner: humanPluginSettingsOwnerPort,
    persistence: createFilePluginSettingsPersistence({
      ...(input.env ? { env: input.env } : {}),
      // 读与写必须看同一份工作区配置：写入目标同时作为显式项目配置读出。
      projectConfigPath: workspaceConfigPath,
      userConfigPath: input.configResult.sources.user.path,
      workingDirectory: input.workingDirectory,
      workspaceConfigPath,
    }),
    schema: createPluginMetadataSettingsSchemaSource(input.plugins),
    storageRoot: input.pluginStorageRoot,
  });
}

interface NativePluginSettingsWrite {
  clearKeys: string[];
  clearSensitiveKeys: string[];
  sensitive: Record<string, string>;
  values: PluginOptionValues;
}

/**
 * 把一次界面提交拆成 owner 的四个入口：声明为 sensitive 的字段只能走凭据，其余才是配置值。
 * 敏感字段的空字符串沿用既有口径「不修改已有值」（清除由 clearOptionKeys 表达）。
 */
function splitNativePluginSettingsWrite(input: {
  clearOptionKeys: readonly string[];
  options: PluginOptionValues;
  userConfig?: Record<string, PluginUserConfigOption>;
}): NativePluginSettingsWrite {
  const isSensitive = (key: string): boolean =>
    input.userConfig?.[key]?.sensitive === true;
  const write: NativePluginSettingsWrite = {
    clearKeys: [],
    clearSensitiveKeys: [],
    sensitive: {},
    values: {},
  };
  for (const [key, value] of Object.entries(input.options)) {
    if (!isSensitive(key)) {
      write.values[key] = value;
      continue;
    }
    const secret = String(value);
    if (secret.length > 0) write.sensitive[key] = secret;
  }
  for (const key of input.clearOptionKeys) {
    if (isSensitive(key)) write.clearSensitiveKeys.push(key);
    else write.clearKeys.push(key);
  }
  return write;
}

interface ZCodePluginSettingsProjectionOptions extends ResolveZCodePluginsOptions {
  configResult: ConfigResult;
  /** 既有凭据存储；只用来回答敏感字段由哪一层持有（不回读明文）。 */
  credentialStore?: PluginSettingsCredentialStore;
  diagnostics: readonly PluginDiagnostic[];
  installRecords: readonly InstalledPluginRecord[];
  plugin: PluginMetadata;
  plugins: readonly PluginMetadata[];
  pluginStorageRoot: string;
  scope: PluginSettingsScope;
  workspaceIdentity?: string;
  workspacePath: string;
}

/** 列表/设置抽屉 DTO 用的已保存值投影：值只含非敏感项，来源逐键给出。 */
export interface ZCodePluginSettingsProjection {
  configuredOptions: PluginOptionValues;
  optionSources: Record<string, "user" | "workspace">;
}

/**
 * 接管插件的读取投影。
 *
 * - 值：只交出已保存的非敏感值（来源 user/workspace）；敏感值永远不出现，清单默认值不当成
 *   已保存值，`$settingsVersion` 等宿主键也不出现在 DTO。
 * - 来源：逐个已配置键给出 user/workspace（含敏感字段），与既有列表遮蔽一致；设置抽屉靠它
 *   显示归属徽标并决定「清除」是否可用。凭据只回答「是否存在」，不回读明文。
 * - 视图未通过迁移校验（版本迁移失败、存量明文敏感值尚未迁移）时一个值都不交：配置里的明文
 *   不经过设置界面读出。
 * 未接管时返回 undefined，调用方回退到既有投影。
 */
export async function projectZCodePluginSettings(
  options: ZCodePluginSettingsProjectionOptions,
): Promise<ZCodePluginSettingsProjection | undefined> {
  if (
    !shouldUseNativePluginSettings({
      diagnostics: options.diagnostics,
      hostMcpServerNames: resolveOfficialPluginHostMcpServerNames(options.plugin.id),
      installRecords: options.installRecords,
      plugin: options.plugin,
    })
  ) {
    return undefined;
  }
  const owner = createNativePluginSettingsOwner({
    configResult: options.configResult,
    ...(options.credentialStore ? { credentialStore: options.credentialStore } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.projectConfigPath ? { projectConfigPath: options.projectConfigPath } : {}),
    plugins: options.plugins,
    pluginStorageRoot: options.pluginStorageRoot,
    workingDirectory: options.workingDirectory ?? options.workspacePath,
  });
  const view = await owner.read(undefined, {
    scope: options.scope,
    target: {
      pluginId: options.plugin.id,
      workspacePath: options.workspacePath,
      ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
    },
  });
  const projection: ZCodePluginSettingsProjection = { configuredOptions: {}, optionSources: {} };
  if (view.status !== "ok") return projection;
  for (const field of view.fields) {
    if (field.source !== "user" && field.source !== "workspace") continue;
    if (field.sensitive) {
      projection.optionSources[field.key] = field.source;
      continue;
    }
    if (field.value === undefined) continue;
    projection.configuredOptions[field.key] = field.value;
    projection.optionSources[field.key] = field.source;
  }
  return projection;
}

export async function configureZCodePlugin(options: ConfigureZCodePluginOptions): Promise<void> {
  const normalizedOptions = normalizePluginOptions(options.options);
  const clearOptionKeys = normalizePluginOptionKeys(options.clearOptionKeys);
  const { pluginStorageRoot } = resolvePluginContext(options);
  await withPluginStorageLock(pluginStorageRoot, async () => {
    // 配置旧快照不能跨过安装或卸载用来选择插件和写入目标。
    const { configResult, workingDirectory } = resolvePluginContext({
      ...options,
      configResult: undefined,
    });
    const outcome = resolveZCodePlugins({
      ...options,
      configResult,
      pluginStorageRoot,
      workingDirectory,
    });
    options.validateSettingsPage?.();
    const plugin = resolvePluginSelector(options.pluginId, outcome.plugins);
    if (options.validateSettingsPage) {
      const keys = [...Object.keys(normalizedOptions), ...clearOptionKeys];
      const credentials = new Set(options.credentialOptionKeys);
      // 停留在旧表单时字段声明可能已变化。仅接受当前安装声明的字段，敏感值不允许走明文路径。
      if (plugin.id !== options.pluginId || keys.some((key) => !Object.hasOwn(plugin.userConfig ?? {}, key)) ||
          Object.keys(normalizedOptions).some((key) => plugin.userConfig?.[key]?.sensitive && !credentials.has(key))) {
        throw new Error("Plugin settings no longer match the installed schema");
      }
    }
    if (options.dryRun === true) return;
    const settingsScope: PluginSettingsScope =
      options.scope === "workspace" ? "workspace" : "user";
    if (
      !shouldUseNativePluginSettings({
        diagnostics: outcome.diagnostics,
        hostMcpServerNames: resolveOfficialPluginHostMcpServerNames(plugin.id),
        installRecords: listInstalledPluginRecords(pluginStorageRoot),
        plugin,
      })
    ) {
      if (options.credentialOptionKeys?.length) {
        // 锁内安装判定才是权威；抽屉提交的凭据不能回退到旧明文路径。
        throw new Error("Plugin credential storage is unavailable");
      }
      // 不接管的插件（旧/UI_PLUGIN/MCP/混合/非本地来源）保持既有明文配置语义。
      await updatePluginOptionsInFileConfig(
        resolvePluginConfigPath(options, configResult, workingDirectory),
        plugin.id,
        normalizedOptions,
        clearOptionKeys,
      );
      return;
    }
    if (options.credentialOptionKeys?.some((key) =>
      !Object.hasOwn(normalizedOptions, key) || plugin.userConfig?.[key]?.sensitive !== true
    )) {
      throw new Error("Plugin credential fields no longer match the installed schema");
    }
    // 接管：一次保存（值、清除、敏感字段）在同一次授权提交里落盘。
    const settings = createNativePluginSettingsOwner({
      configResult,
      ...(options.credentialStore ? { credentialStore: options.credentialStore } : {}),
      ...(options.env ? { env: options.env } : {}),
      ...(options.projectConfigPath ? { projectConfigPath: options.projectConfigPath } : {}),
      plugins: outcome.plugins,
      pluginStorageRoot,
      workingDirectory,
    });
    const receipt = await settings.writeBatch(undefined, {
      ...splitNativePluginSettingsWrite({
        clearOptionKeys,
        options: normalizedOptions,
        userConfig: plugin.userConfig,
      }),
      scope: settingsScope,
      target: {
        pluginId: plugin.id,
        workspacePath: workingDirectory,
        ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
      },
    });
    if (receipt.status !== "ok") throw new Error("Plugin configuration save failed");
  });
}

/** 删除指定 scope 的 Plugin 配置键，使 Workspace scope 回退到 User。 */
export async function resetZCodePluginConfig(
  options: ResetZCodePluginConfigOptions,
): Promise<{ path: string; pluginId: string }> {
  const { pluginStorageRoot } = resolvePluginContext(options);
  return withPluginStorageLock(pluginStorageRoot, async () => {
    const { configResult, workingDirectory } = resolvePluginContext({
      ...options,
      configResult: undefined,
    });
    const path = resolvePluginConfigPath(options, configResult, workingDirectory);
    if (options.scope === "workspace") {
      // “恢复继承”只删除 Workspace 的 enable override。options 是独立配置维度，
      // 不能因为用户恢复开关继承而把 Workspace options/secret 一并抹掉。
      await removePluginEnabledFromFileConfig(path, options.pluginId);
    } else {
      await removePluginFromFileConfig(path, options.pluginId);
    }
    return { path, pluginId: options.pluginId };
  });
}

export async function validateZCodePlugin(
  options: ValidateZCodePluginOptions,
): Promise<PluginLoadOutcome["diagnostics"]> {
  const { pluginStorageRoot } = resolvePluginContext(options);
  ensureDefaultPluginMarketplaces(pluginStorageRoot);
  if (options.source) {
    try {
      const source = await parseMarketplaceSourceInput(options.source);
      return (
        await validateMarketplaceSource({
          source,
          storageRoot: pluginStorageRoot,
        })
      ).map(toPluginDiagnostic);
    } catch (error) {
      return [
        {
          code: "plugin_marketplace_invalid",
          message: error instanceof Error ? error.message : String(error),
          severity: "error",
        },
      ];
    }
  }
  if (options.marketplace && options.pluginName) {
    try {
      await ensureMarketplaceManifestAvailable({
        marketplace: options.marketplace,
        storageRoot: pluginStorageRoot,
      });
    } catch (error) {
      // 来源关闭是独立状态，不能被降级成“市场无效”：界面与调用方要能区分
      // “配置错了”与“这个来源被用户关掉了”。
      if (isMarketplaceSourceDisabledError(error)) {
        return [createMarketplaceSourceDisabledDiagnostic(options.marketplace)];
      }
      return [
        {
          code: "plugin_marketplace_invalid",
          message: error instanceof Error ? error.message : String(error),
          pluginId: `${options.pluginName}@${options.marketplace}`,
          severity: "error",
        },
      ];
    }
    return (
      await validateMarketplacePlugin({
        marketplace: options.marketplace,
        name: options.pluginName,
        storageRoot: pluginStorageRoot,
      })
    ).map(toPluginDiagnostic);
  }
  return [];
}

export async function describeZCodePlugin(
  options: DescribeZCodePluginOptions,
): Promise<DescribeMarketplacePluginResult> {
  const { pluginStorageRoot } = resolvePluginContext(options);
  ensureDefaultPluginMarketplaces(pluginStorageRoot);
  return describeMarketplacePlugin({
    marketplace: options.marketplace,
    name: options.pluginName,
    storageRoot: pluginStorageRoot,
  });
}

function resolvePluginContext(options: ResolveZCodePluginsOptions): {
  configResult: ConfigResult;
  pluginStorageRoot: string;
  workingDirectory: string;
} {
  const workingDirectory = resolve(options.workingDirectory ?? process.cwd());
  const configResult =
    options.configResult ??
    createConfig({
      env: options.env,
      projectConfigPath: options.projectConfigPath,
      workingDirectory,
      skipUserConfig: options.skipUserConfig,
      userConfigPath: options.userConfigPath,
    });
  const storageRoot = resolvePath(configResult.config.storage.dir);
  return {
    configResult,
    pluginStorageRoot:
      options.pluginStorageRoot ?? getPluginStorageRoot(getCliStorageRoot(storageRoot)),
    workingDirectory,
  };
}

function resolveDeclaredMarketplaceSources(input: {
  configResult: ConfigResult;
}): Map<string, MarketplaceSource> {
  return new Map(
    Object.entries(input.configResult.config.plugins.extraKnownMarketplaces ?? {}).map(
      ([marketplaceId, declaration]) => {
        const baseDirectory = dirname(input.configResult.sources.plugins.paths.user);
        return [marketplaceId, resolveDeclaredMarketplaceSource(declaration.source, baseDirectory)];
      },
    ),
  );
}

function resolveDeclaredMarketplaceSource(
  source: ConfigResult["config"]["plugins"]["extraKnownMarketplaces"][string]["source"],
  baseDirectory: string,
): MarketplaceSource {
  // User Marketplace 的相对路径按 User config 所在目录解析；配置读取不触碰 source，
  // 只有显式 refresh/install 才会真正读取、复制或联网。
  if (source.source === "file" || source.source === "directory") {
    return {
      ...source,
      path: isAbsolute(source.path) ? resolve(source.path) : resolve(baseDirectory, source.path),
    };
  }
  return source;
}

function resolveEffectiveMarketplaceRecords(input: {
  configResult: ConfigResult;
  known: KnownMarketplaceRecord[];
  workingDirectory: string;
}): Array<{ record: KnownMarketplaceRecord; useCachedManifest: boolean }> {
  const declared = resolveDeclaredMarketplaceSources(input);
  const knownIds = new Set(input.known.map((record) => record.id));
  const records = input.known.map((record) => {
    const declarationSource = declared.get(record.id);
    if (!declarationSource) return { record, useCachedManifest: true };
    if (isDeepStrictEqual(record.source, declarationSource)) {
      return { record, useCachedManifest: true };
    }
    // 官方 marketplace id 是 Host 保留身份。Workspace 声明同 id 异 source
    // 只能产生诊断，不能把官方缓存投影替换成 pluginCount=0 的空目录。
    if (isOfficialMarketplaceId(record.id)) {
      return { record, useCachedManifest: true };
    }
    return {
      record: createDeclaredMarketplaceRecord(record.id, declarationSource),
      useCachedManifest: false,
    };
  });
  for (const [marketplaceId, source] of declared) {
    if (knownIds.has(marketplaceId)) continue;
    if (isOfficialMarketplaceId(marketplaceId)) continue;
    records.push({
      record: createDeclaredMarketplaceRecord(marketplaceId, source),
      useCachedManifest: false,
    });
  }
  return records;
}

function resolveMarketplaceDeclarationDiagnostics(input: {
  configResult: ConfigResult;
  known: KnownMarketplaceRecord[];
  workingDirectory: string;
}): PluginLoadOutcome["diagnostics"] {
  const declared = resolveDeclaredMarketplaceSources(input);
  const knownById = new Map(input.known.map((record) => [record.id, record]));
  return [...declared.entries()].flatMap(([marketplaceId, source]) => {
    if (!isOfficialMarketplaceId(marketplaceId)) return [];
    const known = knownById.get(marketplaceId);
    if (known && isDeepStrictEqual(known.source, source)) return [];
    return [createReservedMarketplaceDeclarationDiagnostic(marketplaceId)];
  });
}

function createDeclaredMarketplaceRecord(
  marketplaceId: string,
  source: MarketplaceSource,
): KnownMarketplaceRecord {
  return {
    id: marketplaceId,
    source,
    name: marketplaceId,
    addedAt: "",
    pluginCount: 0,
  };
}

async function materializeDeclaredMarketplaceForExplicitAction(input: {
  abortSignal?: AbortSignal;
  configResult: ConfigResult;
  marketplaceId: string;
  pluginStorageRoot: string;
  workingDirectory: string;
}): Promise<void> {
  const source = resolveDeclaredMarketplaceSources(input).get(input.marketplaceId);
  if (!source) return;
  // 关闭的声明来源不因显式动作被拉取（安装/预览/校验的声明物化都走这里）。
  assertMarketplaceSourceEnabled({
    marketplace: input.marketplaceId,
    storageRoot: input.pluginStorageRoot,
  });
  const known = loadKnownMarketplacesSync(input.pluginStorageRoot).find(
    (record) => record.id === input.marketplaceId,
  );
  if (known && !isDeepStrictEqual(known.source, source)) {
    throw new MarketplaceSourceRepointError(
      createMarketplaceSourceRepointDiagnostic(input.marketplaceId).message,
    );
  }
  if (known && loadMarketplaceManifestSync(input.pluginStorageRoot, input.marketplaceId)) {
    return;
  }
  await addMarketplace({
    expectedId: input.marketplaceId,
    signal: input.abortSignal,
    source,
    storageRoot: input.pluginStorageRoot,
  });
}

function resolvePluginSelector(selector: string, plugins: PluginMetadata[]): PluginMetadata {
  const normalized = selector.trim();
  const exact = plugins.find((plugin) => plugin.id === normalized);
  if (exact) return exact;

  const nameMatches = plugins.filter((plugin) => plugin.name === normalized);
  if (nameMatches.length === 1 && nameMatches[0]) return nameMatches[0];
  if (nameMatches.length > 1) {
    throw new Error(`Plugin name is ambiguous, use full plugin id: ${normalized}`);
  }
  throw new Error(`Plugin not found: ${normalized}`);
}

function toMarketplaceSummaryData(
  record: KnownMarketplaceRecord,
  featured?: string[],
  pluginCount?: number,
): ZCodeMarketplaceSummaryData {
  return {
    id: record.id,
    name: record.name,
    source: record.source as unknown as Record<string, unknown>,
    ...(record.description ? { description: record.description } : {}),
    ...(record.lastUpdated ? { lastUpdated: record.lastUpdated } : {}),
    pluginCount: pluginCount ?? record.pluginCount,
    isOfficial: isOfficialMarketplaceId(record.id),
    ...(record.lastRefreshFailure
      ? {
          refreshFailure: {
            code: record.lastRefreshFailure.code,
            failedAt: record.lastRefreshFailure.failedAt,
            message: record.lastRefreshFailure.message,
          },
        }
      : {}),
    ...(featured && featured.length > 0 ? { featured } : {}),
  };
}

function toAvailablePluginData(
  entry: PluginMarketplaceEntry,
  marketplace: string,
  installedIds: ReadonlySet<string>,
): ZCodeAvailablePluginData {
  const id = `${entry.name}@${marketplace}`;
  return {
    id,
    name: entry.name,
    marketplace,
    ...(entry.description ? { description: entry.description } : {}),
    ...(entry.version ? { version: entry.version } : {}),
    installed: installedIds.has(id),
    componentTypes: inferComponentTypes(entry.raw),
    ...(entry.listing ? { listing: entry.listing } : {}),
  };
}

function toInstalledPluginData(
  record: InstalledPluginRecord,
  enabled: boolean,
  loaded?: PluginMetadata,
): ZCodeInstalledPluginData {
  return {
    id: record.id,
    name: record.name,
    marketplace: record.marketplace,
    ...((loaded?.description ?? undefined) ? { description: loaded?.description } : {}),
    version: loaded?.version ?? record.version,
    enabled,
    scope: record.scope,
    installPath: record.installPath,
    installedAt: record.installedAt,
    // 身份从实际落盘的记录推导，不重读、不缓存；授权回执按同一份记录比对。
    installIdentity: resolvePluginInstallIdentity(record),
    componentTypes: loaded ? inferComponentTypesFromMetadata(loaded) : undefined,
    ...(loaded ? { hookDetails: loaded.hookDetails } : {}),
  };
}

function inferComponentTypes(raw: Record<string, unknown>): string[] {
  const types: string[] = [];
  if ("agents" in raw) types.push("agent");
  if ("commands" in raw) types.push("command");
  if ("skills" in raw) types.push("skill");
  if ("hooks" in raw) types.push("hook");
  if ("mcpServers" in raw) types.push("mcp");
  if ("lspServers" in raw) types.push("lsp");
  return types;
}

function inferComponentTypesFromMetadata(plugin: PluginMetadata): string[] {
  const types: string[] = [];
  // agent 由约定目录枚举，不一定出现在 manifest；只看 manifest 会让已安装列表漏报子代理能力。
  if (plugin.components.some((group) => group.kind === "agent" && group.items.length > 0)) {
    types.push("agent");
  }
  if (plugin.commandRootCount > 0) types.push("command");
  if (plugin.skillRootCount > 0 || plugin.skillCount > 0) types.push("skill");
  if (plugin.declaredMcpServerNames.length > 0 || plugin.mcpServerNames.length > 0) {
    types.push("mcp");
  }
  if (plugin.hookDetails.length > 0) types.push("hook");
  return types;
}

function resolvePluginIdForMutation(options: UninstallZCodeMarketplacePluginOptions): string {
  if (options.pluginId) return options.pluginId;
  if (options.pluginName && options.marketplace) {
    return `${options.pluginName}@${options.marketplace}`;
  }
  throw new Error("pluginId or pluginName + marketplace is required");
}

function normalizePluginOptions(
  options: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(options)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
}

function normalizePluginOptionKeys(keys: string[] | undefined): string[] {
  return [...new Set((keys ?? []).map((key) => key.trim()).filter((key) => key.length > 0))];
}

function resolvePluginConfigPath(
  options: ResolveZCodePluginsOptions & { scope?: "user" | "workspace" },
  configResult: ConfigResult,
  workingDirectory: string,
): string {
  if (options.scope !== "workspace") {
    return configResult.sources.user.path;
  }

  // Workspace Plugin 配置固定落在当前 `<workspace>/.PiCode/config.json`。嵌套 workspace
  // 可能同时发现仓库根与自身的配置，读取端 innermost 优先；写入端也必须锁定当前
  // workspace，不能用 project discovery 的第一个 outermost 文件。
  const workspaceConfigPath = join(ensureAppDataDir(workingDirectory), "config.json");
  const projectConfigPaths = [
    ...(options.projectConfigPath ? [options.projectConfigPath] : []),
    ...configResult.sources.project.paths,
  ];
  const existingWorkspaceConfig = projectConfigPaths.find(
    (path) =>
      normalizePluginConfigPathForComparison(path) ===
      normalizePluginConfigPathForComparison(workspaceConfigPath),
  );
  if (existingWorkspaceConfig) return existingWorkspaceConfig;
  return workspaceConfigPath;
}

function normalizePluginConfigPathForComparison(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const resolvedPath = platform === "win32" ? win32.resolve(path) : resolve(path);
  return platform === "win32" ? resolvedPath.replaceAll("\\", "/").toLowerCase() : resolvedPath;
}

function resolveMarketplaceRefreshTargetIds(input: {
  declaredIds: Iterable<string>;
  knownIds: Iterable<string>;
  marketplace?: string;
}): string[] {
  if (input.marketplace) return [input.marketplace];
  // refresh-all 只刷新已经物化的 Host known records；项目声明必须逐个显式物化，
  // 避免一次全量刷新把任意 Workspace 声明写进全局 marketplace 状态。
  return [...new Set(input.knownIds)];
}

export async function setZCodeMarketplaceSourceEnabled(
  options: ResolveZCodePluginsOptions & { enabled: boolean; marketplace: string },
): Promise<{ enabled: boolean; marketplace: string }> {
  // 状态写入在调用方锁内进行（协议写命令已加 withPluginStorageLock）；这里不再嵌套加锁。
  const { configResult, pluginStorageRoot, workingDirectory } = resolvePluginContext(options);
  ensureDefaultPluginMarketplaces(pluginStorageRoot);
  const known = loadKnownMarketplacesSync(pluginStorageRoot);
  // 存在性按“有效来源”判定：声明但未物化的来源也要能开关。
  const effective = resolveEffectiveMarketplaceRecords({
    configResult,
    known,
    workingDirectory,
  });
  if (!effective.some(({ record }) => record.id === options.marketplace)) {
    throw new Error(`Marketplace not found: ${options.marketplace}`);
  }
  return writeMarketplaceSourceEnabled({
    enabled: options.enabled,
    marketplace: options.marketplace,
    storageRoot: pluginStorageRoot,
  });
}

function createMarketplaceSourceDisabledDiagnostic(
  marketplaceId: string,
): PluginLoadOutcome["diagnostics"][number] {
  return {
    code: "plugin_marketplace_source_disabled",
    message: `Marketplace source is disabled: ${marketplaceId}`,
    pluginId: marketplaceId,
    severity: "error",
  };
}

function createMarketplaceSourceRepointDiagnostic(
  marketplaceId: string,
): PluginLoadOutcome["diagnostics"][number] {
  return {
    code: "plugin_marketplace_invalid",
    message:
      `Workspace marketplace declaration "${marketplaceId}" conflicts with an existing Host source. ` +
      "Remove the existing marketplace or use a different marketplace id before materializing it.",
    pluginId: marketplaceId,
    severity: "error",
  };
}

function createReservedMarketplaceDeclarationDiagnostic(
  marketplaceId: string,
): PluginLoadOutcome["diagnostics"][number] {
  return {
    code: "plugin_marketplace_declaration_reserved",
    message:
      `Workspace marketplace declaration "${marketplaceId}" uses a reserved official id and was ignored. ` +
      "Use a different marketplace id for project declarations.",
    pluginId: marketplaceId,
    severity: "warning",
  };
}

class MarketplaceSourceRepointError extends Error {}

function toPluginDiagnostic(diagnostic: {
  code: string;
  message: string;
  pluginId?: string;
  severity: "warning" | "error";
}): PluginLoadOutcome["diagnostics"][number] {
  return {
    code: diagnostic.code as PluginLoadOutcome["diagnostics"][number]["code"],
    message: diagnostic.message,
    ...(diagnostic.pluginId ? { pluginId: diagnostic.pluginId } : {}),
    severity: diagnostic.severity,
  };
}

/**
 * 本地导入的失败诊断。适配器只抛文案（无结构化 code），按最常见的几种归类：
 * 路径不存在、清单缺失、其余（非法 ZIP/链接/特殊文件/清单损坏）都算清单不可用。
 * 失败时适配器不会写入安装记录，之前的可用安装保持可用。
 */
function toLocalInstallDiagnostic(error: unknown): PluginLoadOutcome["diagnostics"][number] {
  const message = error instanceof Error ? error.message : String(error);
  if (isInstallReviewMismatchError(error)) {
    return toPluginDiagnostic({
      code: PLUGIN_INSTALL_REVIEW_MISMATCH_CODE,
      message,
      severity: "error",
    });
  }
  const sourceCode = getPluginSourceDiagnosticCode(error);
  if (sourceCode) {
    return toPluginDiagnostic({ code: sourceCode, message, severity: "error" });
  }
  const missingPath =
    (error as { code?: unknown } | null)?.code === "ENOENT" || message.includes("does not exist");
  const missingManifest = message.startsWith("Plugin manifest not found:");
  return toPluginDiagnostic({
    code: missingPath
      ? "plugin_root_not_found"
      : missingManifest
        ? "plugin_manifest_not_found"
        : "plugin_manifest_invalid",
    message,
    severity: "error",
  });
}

function toMarketplaceInstallDiagnostic(
  error: unknown,
  pluginId: string,
): PluginLoadOutcome["diagnostics"][number] {
  const message = error instanceof Error ? error.message : String(error);
  if (isInstallReviewMismatchError(error)) {
    return toPluginDiagnostic({
      code: PLUGIN_INSTALL_REVIEW_MISMATCH_CODE,
      message,
      pluginId,
      severity: "error",
    });
  }
  if (error instanceof MarketplaceSourceRepointError) {
    return toPluginDiagnostic({
      code: "plugin_marketplace_invalid",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (isMarketplaceSourceDisabledError(error)) {
    return toPluginDiagnostic({
      code: error.diagnosticCode,
      message,
      pluginId,
      severity: "error",
    });
  }
  const sourceCode = getPluginSourceDiagnosticCode(error);
  if (sourceCode) {
    return toPluginDiagnostic({
      code: sourceCode,
      message,
      pluginId,
      severity: "error",
    });
  }
  if (message.startsWith("Plugin not found:")) {
    return toPluginDiagnostic({
      code: "plugin_not_found",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (message.includes("Cross-marketplace dependency")) {
    return toPluginDiagnostic({
      code: "plugin_dependency_cross_marketplace",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (message.includes("dependency cycle")) {
    return toPluginDiagnostic({
      code: "plugin_dependency_cycle",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (
    message.includes("Dependency not found") ||
    message.includes("Marketplace not found for dependency")
  ) {
    return toPluginDiagnostic({
      code: "plugin_dependency_missing",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (message.includes("source is recognized but not supported")) {
    return toPluginDiagnostic({
      code: "plugin_marketplace_source_unsupported",
      message,
      pluginId,
      severity: "error",
    });
  }
  return toPluginDiagnostic({
    code: "plugin_marketplace_invalid",
    message,
    pluginId,
    severity: "error",
  });
}

/** 安装权限确认失效（内容或闭包变化）时沿用同一诊断码，让 UI 重新审阅。 */
function isInstallReviewMismatchError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === PLUGIN_INSTALL_REVIEW_MISMATCH_CODE
  );
}

function toMarketplaceRefreshDiagnostic(
  error: unknown,
  marketplaceId: string,
): PluginLoadOutcome["diagnostics"][number] {
  const message = error instanceof Error ? error.message : String(error);
  return toPluginDiagnostic({
    code: getPluginSourceDiagnosticCode(error) ?? "plugin_marketplace_invalid",
    message,
    pluginId: marketplaceId,
    severity: "error",
  });
}
