import {
  PLUGIN_CAPABILITY_PROTOCOL_VERSION,
  zcodePluginsCapabilitiesParamsSchema,
  zcodePluginsConfigureParamsSchema,
  zcodePluginsGrantCapabilitiesParamsSchema,
  zcodePluginsRevokeCapabilitiesParamsSchema,
  zcodePluginsResetConfigParamsSchema,
  zcodePluginsInstallParamsSchema,
  zcodePluginsInstallLocalParamsSchema,
  zcodePluginsMarketplaceAddParamsSchema,
  zcodePluginsMarketplaceRemoveParamsSchema,
  zcodePluginsMarketplaceUpdateParamsSchema,
  zcodePluginsOverviewParamsSchema,
  zcodePluginsListParamsSchema,
  zcodePluginsSetEnabledParamsSchema,
  zcodePluginsUninstallParamsSchema,
  zcodePluginsUpdateParamsSchema,
  zcodePluginsValidateParamsSchema,
  zcodePluginsDescribeParamsSchema,
  zcodePluginsRestoreBuiltinParamsSchema,
  type ZCodeAvailablePluginSummary,
  type ZCodeInstalledPluginSummary,
  type ZCodePluginComponentGroup,
  type ZCodePluginDiagnostic,
  type ZCodePluginInfo,
  type ZCodePluginInstallReview,
  type ZCodePluginMarketplaceSummary,
  type ZCodePluginsConfigureResult,
  type ZCodePluginsDescribeResult,
  type ZCodePluginsInstallResult,
  type ZCodePluginsListResult,
  type ZCodePluginsMarketplaceMutationResult,
  type ZCodePluginsOverviewResult,
  type ZCodePluginsRestoreBuiltinResult,
  type ZCodePluginCapabilityState,
  type ZCodePluginsCapabilitiesResult,
  type ZCodePluginsGrantCapabilitiesResult,
  type ZCodePluginsRevokeCapabilitiesResult,
  type ZCodePluginsSetEnabledResult,
  type ZCodePluginsUninstallResult,
  type ZCodePluginsValidateResult,
} from "@picode/shared";
import type { PluginDiagnostic, PluginMetadata } from "@picode/contracts";
import {
  addZCodePluginMarketplace,
  configureZCodePlugin,
  describeZCodePlugin,
  getZCodePluginsOverview,
  installZCodeLocalPlugin,
  installZCodeMarketplacePlugin,
  removeZCodePluginMarketplace,
  resolveZCodePlugins,
  resetZCodePluginConfig,
  restoreBuiltinPlugin as restoreBuiltinPluginCore,
  setZCodePluginEnabled,
  uninstallZCodeMarketplacePlugin,
  updateZCodePluginMarketplace,
  validateZCodePlugin,
} from "../plugins.js";
import { listInstalledPluginRecords } from "@picode/adapters/plugins";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  readPluginCapabilityGrants,
  resolveCapabilitySourceKind,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import {
  contributionKinds,
  isCapabilitySourceEligible,
  PLUGIN_CONTRIBUTION_HOST_READY,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type PluginCapabilityGrantRecord,
  type PluginCapabilitySourceKind,
} from "@picode/contracts";
import { withPluginStorageLock } from "../lib/plugin-storage-lock.js";
import { getCliStorageRoot, getPluginStorageRoot } from "../app/paths.js";
import { resolveOfficialPluginHostMcpServerNames } from "../app/official-plugin-definitions.js";
import { createConfig, resolvePath, type ConfigResult } from "@picode/adapters/config";
import {
  parseParams,
  ProtocolRequestError,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

// 把 CLI 的 PluginMetadata 投影成协议可序列化的 ZCodePluginInfo (只保留 UI 需要的字段)。
function toPluginInfo(plugin: PluginMetadata, configResult?: ConfigResult): ZCodePluginInfo {
  const hostMcpServerNames = resolveOfficialPluginHostMcpServerNames(plugin.id);
  const configuredOptions = Object.fromEntries(
    Object.entries(plugin.configuredOptions ?? {}).filter(
      ([key]) => plugin.userConfig?.[key]?.sensitive !== true,
    ),
  );
  const enabledSource = configResult?.sources.plugins.enabled[plugin.id];
  const optionSources = configResult?.sources.plugins.options[plugin.id];
  const rootSource =
    plugin.source === "inline" && configResult
      ? resolveInlinePluginRootSource(plugin.rootPath, configResult)
      : undefined;
  return {
    id: plugin.id,
    name: plugin.name,
    ...(plugin.description !== undefined ? { description: plugin.description } : {}),
    ...(plugin.version !== undefined ? { version: plugin.version } : {}),
    enabled: plugin.enabled,
    source: plugin.source,
    marketplace: plugin.marketplace,
    // manifest 的作者/主页回退字段（商店 listing 优先）。
    ...(plugin.author !== undefined ? { author: plugin.author } : {}),
    ...(plugin.authorUrl !== undefined ? { authorUrl: plugin.authorUrl } : {}),
    ...(plugin.homepage !== undefined ? { homepage: plugin.homepage } : {}),
    skillCount: plugin.skillCount,
    skillRootCount: plugin.skillRootCount,
    commandRootCount: plugin.commandRootCount,
    // 权威组件清单随 list 下发，名称+描述由 loader 枚举（与启用态无关），供详情 UI 直接展示。
    components: plugin.components.map((group) => ({
      kind: group.kind,
      items: group.items.map((item) => ({
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
      })),
    })),
    declaredMcpServerNames: plugin.declaredMcpServerNames,
    mcpServerNames: plugin.mcpServerNames,
    ...(hostMcpServerNames.length > 0 ? { hostMcpServerNames } : {}),
    hookDetails: plugin.hookDetails,
    rootPath: plugin.rootPath,
    ...(plugin.userConfig ? { userConfig: plugin.userConfig } : {}),
    ...(Object.keys(configuredOptions).length > 0 ? { configuredOptions } : {}),
    ...(rootSource ? { rootSource } : {}),
    ...(enabledSource ? { enabledSource } : {}),
    ...(optionSources && Object.keys(optionSources).length > 0 ? { optionSources } : {}),
  };
}

function resolveInlinePluginRootSource(
  pluginRootPath: string,
  configResult: ConfigResult,
): "user" | "workspace" | undefined {
  const resolvedPluginRoot = normalizePluginRootForComparison(pluginRootPath);
  // Workspace 优先：同一路径同时出现在两层配置时，项目声明是更高优先级的归属证据。
  if (
    configResult.sources.plugins.dirs.workspace.some(
      (rootPath) => normalizePluginRootForComparison(rootPath) === resolvedPluginRoot,
    )
  ) {
    return "workspace";
  }
  if (
    configResult.sources.plugins.dirs.user.some(
      (rootPath) => normalizePluginRootForComparison(rootPath) === resolvedPluginRoot,
    )
  ) {
    return "user";
  }
  return undefined;
}

function createPluginConfigView(
  context: ZCodeProtocolAgentServerContext,
  workspacePath: string,
  configScope: "user" | "workspace" | undefined,
): ConfigResult {
  // Settings 的 User 与 Workspace 现在是同一批 Host Plugin 的两个配置视图。
  // User 视图若继续加载 project config，会把 Workspace override 投影成 User 当前值；
  // 不传 workingDirectory 可保留 User/default 层，同时仍由调用方的 workspacePath 决定
  // package storage 和相对执行上下文。
  return createConfig({
    env: context.deps?.env,
    ...(configScope === "user" ? {} : { workingDirectory: workspacePath }),
  });
}

function createMissingConfiguredPluginInfos(
  configResult: ConfigResult,
  discoveredPluginIds: ReadonlySet<string>,
): ZCodePluginInfo[] {
  const configuredPluginIds = new Set([
    ...Object.keys(configResult.config.plugins.enabledPlugins),
    ...Object.keys(configResult.config.plugins.options),
  ]);
  return [...configuredPluginIds].flatMap((pluginId) => {
    if (discoveredPluginIds.has(pluginId)) return [];
    const separatorIndex = pluginId.lastIndexOf("@");
    if (separatorIndex <= 0 || separatorIndex === pluginId.length - 1) {
      return [];
    }
    const enabledSource = configResult.sources.plugins.enabled[pluginId];
    const optionSources = configResult.sources.plugins.options[pluginId];
    return [
      {
        id: pluginId,
        name: pluginId.slice(0, separatorIndex),
        enabled: configResult.config.plugins.enabledPlugins[pluginId] ?? false,
        source: "missing",
        marketplace: pluginId.slice(separatorIndex + 1),
        skillCount: 0,
        skillRootCount: 0,
        commandRootCount: 0,
        components: [],
        declaredMcpServerNames: [],
        mcpServerNames: [],
        rootPath: "",
        packageStatus: "missing",
        ...(enabledSource ? { enabledSource } : {}),
        ...(optionSources && Object.keys(optionSources).length > 0 ? { optionSources } : {}),
      },
    ];
  });
}

function normalizePluginRootForComparison(
  rootPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const resolvedRoot = resolvePath(rootPath);
  // Windows 路径不区分大小写，且配置与 loader 可能分别返回正斜杠和反斜杠。
  // 若直接做字符串比较，会把同一个 Workspace plugins.dirs 根误判为无归属。
  return platform === "win32" ? resolvedRoot.replaceAll("\\", "/").toLowerCase() : resolvedRoot;
}

function toPluginDiagnostic(diagnostic: PluginDiagnostic): ZCodePluginDiagnostic {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    severity: diagnostic.severity,
    ...(diagnostic.pluginId !== undefined ? { pluginId: diagnostic.pluginId } : {}),
  };
}

export async function listPlugins(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsListResult> {
  const params = parseParams(zcodePluginsListParamsSchema, rawParams);
  const configResult = createPluginConfigView(
    context,
    params.workspace.workspacePath,
    params.configScope,
  );
  const outcome = resolveZCodePlugins({
    configResult,
    logger: context.logger,
    workingDirectory: params.workspace.workspacePath,
  });
  const plugins = outcome.plugins.map((plugin) => toPluginInfo(plugin, configResult));
  return {
    plugins: [
      ...plugins,
      ...createMissingConfiguredPluginInfos(
        configResult,
        new Set(plugins.map((plugin) => plugin.id)),
      ),
    ],
    diagnostics: outcome.diagnostics.map(toPluginDiagnostic),
  };
}

export async function setPluginEnabled(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsSetEnabledResult> {
  const params = parseParams(zcodePluginsSetEnabledParamsSchema, rawParams);
  abortSignal?.throwIfAborted();
  const result = await setZCodePluginEnabled({
    enabled: params.enabled,
    logger: context.logger,
    plugin: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  // 启用配置写入当前不可回滚；若取消在 IO 期间到达，只阻断后续响应和 UI 写入。
  abortSignal?.throwIfAborted();
  return {
    plugin: {
      ...toPluginInfo(result.plugin),
      enabledSource: params.scope ?? "user",
    },
    enabled: result.enabled,
  };
}

export async function getPluginsOverview(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsOverviewResult> {
  const params = parseParams(zcodePluginsOverviewParamsSchema, rawParams);
  const overview = getZCodePluginsOverview({
    configResult: createPluginConfigView(
      context,
      params.workspace.workspacePath,
      params.configScope,
    ),
    logger: context.logger,
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    marketplaces: overview.marketplaces.map(toMarketplaceSummary),
    availablePlugins: overview.availablePlugins.map(toAvailablePluginSummary),
    installedPlugins: overview.installedPlugins.map(toInstalledPluginSummary),
    restorableBuiltins: overview.restorableBuiltins.map(toAvailablePluginSummary),
    diagnostics: overview.diagnostics.map(toPluginDiagnostic),
    capability: { supported: true },
  };
}

export async function addPluginMarketplace(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsMarketplaceMutationResult> {
  const params = parseParams(zcodePluginsMarketplaceAddParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const marketplace = await withPluginStorageLock(pluginStorageRoot, async () =>
    addZCodePluginMarketplace({
      abortSignal,
      dryRun: params.dryRun,
      logger: context.logger,
      source: params.source,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  return { marketplace: toMarketplaceSummary(marketplace), diagnostics: [] };
}

export async function removePluginMarketplace(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsMarketplaceMutationResult> {
  const params = parseParams(zcodePluginsMarketplaceRemoveParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  await withPluginStorageLock(pluginStorageRoot, async () =>
    removeZCodePluginMarketplace({
      logger: context.logger,
      marketplace: params.marketplace,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  return { diagnostics: [] };
}

export async function updatePluginMarketplace(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsMarketplaceMutationResult> {
  const params = parseParams(zcodePluginsMarketplaceUpdateParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const result = await withPluginStorageLock(pluginStorageRoot, async () =>
    updateZCodePluginMarketplace({
      abortSignal,
      logger: context.logger,
      marketplace: params.marketplace,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  return {
    marketplaces: result.marketplaces.map(toMarketplaceSummary),
    diagnostics: result.diagnostics.map(toPluginDiagnostic),
  };
}

export async function installPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsInstallResult> {
  const params = parseParams(zcodePluginsInstallParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const result = await withPluginStorageLock(pluginStorageRoot, async () =>
    installZCodeMarketplacePlugin({
      abortSignal,
      dryRun: params.dryRun,
      logger: context.logger,
      marketplace: params.marketplace,
      pluginName: params.pluginName,
      ...(params.review ? { review: toInstallReviewParam(params.review) } : {}),
      scope: params.scope,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  return {
    dependencyClosure: result.dependencyClosure,
    installedPlugins: result.installedPlugins.map(toInstalledPluginSummary),
    diagnostics: result.diagnostics.map(toPluginDiagnostic),
    ...(result.reviewedPlugins ? { reviewedPlugins: result.reviewedPlugins } : {}),
  };
}

export async function installLocalPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsInstallResult> {
  const params = parseParams(zcodePluginsInstallLocalParamsSchema, rawParams);
  const result = await installZCodeLocalPlugin({
    abortSignal,
    logger: context.logger,
    path: params.path,
    ...(params.review ? { review: toInstallReviewParam(params.review) } : {}),
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    dependencyClosure: result.dependencyClosure,
    installedPlugins: result.installedPlugins.map(toInstalledPluginSummary),
    diagnostics: result.diagnostics.map(toPluginDiagnostic),
    ...(result.reviewedPlugins ? { reviewedPlugins: result.reviewedPlugins } : {}),
  };
}

/**
 * 协议层的预览摘要与适配器结构一致；显式投影而不是直接传递，避免两端字段漂移。
 * `preview` 字面量原样下发：宿主只在此次调用里计算，不保存任何待提交状态。
 */
function toInstallReviewParam(
  review: "preview" | ZCodePluginInstallReview[],
): "preview" | ZCodePluginInstallReview[] {
  if (review === "preview") return review;
  return review.map((entry) => ({
    canAuthorize: entry.canAuthorize,
    capabilities: [...entry.capabilities],
    installDigest: entry.installDigest,
    pluginId: entry.pluginId,
  }));
}

export async function uninstallPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsUninstallResult> {
  const params = parseParams(zcodePluginsUninstallParamsSchema, rawParams);
  const removed = await uninstallZCodeMarketplacePlugin({
    logger: context.logger,
    marketplace: params.marketplace,
    pluginId: params.pluginId,
    pluginName: params.pluginName,
    removeCache: params.removeCache,
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    ...(removed ? { removedPlugin: toInstalledPluginSummary(removed) } : {}),
    diagnostics: removed
      ? []
      : [{ code: "plugin_not_installed", message: "Plugin is not installed", severity: "error" }],
  };
}

export async function updatePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsInstallResult> {
  const params = parseParams(zcodePluginsUpdateParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const installed = listInstalledPluginRecords(pluginStorageRoot).filter((record) => {
    if (params.pluginId) return record.id === params.pluginId;
    if (params.marketplace) return record.marketplace === params.marketplace;
    return true;
  });
  // 与 uninstall 一样把整个重装循环串行化到同一 storageRoot 的 in-process 锁里，
  // 避免并发 update/install 交错读改写 installed_plugins.json / cache。
  return withPluginStorageLock(pluginStorageRoot, async () => {
    const installedPlugins: ZCodeInstalledPluginSummary[] = [];
    const dependencyClosure: string[] = [];
    // 聚合每条记录重装产生的诊断：installZCodeMarketplacePlugin 失败时不抛错，而是返回
    // CLI 形态的 PluginDiagnostic（见其错误分支的 toMarketplaceInstallDiagnostic），
    // 这里逐条经协议侧 toPluginDiagnostic 投影成 ZCodePluginDiagnostic 回传，
    // 让失败的重装显式暴露，而不是静默"成功"。
    const diagnostics: ZCodePluginDiagnostic[] = [];
    for (const record of installed) {
      const result = await installZCodeMarketplacePlugin({
        logger: context.logger,
        marketplace: record.marketplace,
        pluginName: record.name,
        scope: record.scope,
        workingDirectory: params.workspace.workspacePath,
      });
      installedPlugins.push(...result.installedPlugins.map(toInstalledPluginSummary));
      dependencyClosure.push(...result.dependencyClosure);
      diagnostics.push(...result.diagnostics.map(toPluginDiagnostic));
    }
    return { dependencyClosure, installedPlugins, diagnostics };
  });
}

// 恢复一个被抑制（"卸载"）的内置插件：清除 suppressedBuiltins 标记并立即重新 seed。
// bootstrap 侧的同名函数被别名为 restoreBuiltinPluginCore，避免与本协议处理器重名。
export async function restoreBuiltinPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsRestoreBuiltinResult> {
  const params = parseParams(zcodePluginsRestoreBuiltinParamsSchema, rawParams);
  await restoreBuiltinPluginCore({
    logger: context.logger,
    pluginId: params.pluginId,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function configurePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsConfigureResult> {
  const params = parseParams(zcodePluginsConfigureParamsSchema, rawParams);
  await configureZCodePlugin({
    clearOptionKeys: params.clearOptionKeys,
    dryRun: params.dryRun,
    logger: context.logger,
    options: params.options,
    pluginId: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function resetPluginConfig(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsConfigureResult> {
  const params = parseParams(zcodePluginsResetConfigParamsSchema, rawParams);
  await resetZCodePluginConfig({
    logger: context.logger,
    pluginId: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function validatePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsValidateResult> {
  const params = parseParams(zcodePluginsValidateParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const diagnostics = await withPluginStorageLock(pluginStorageRoot, async () =>
    validateZCodePlugin({
      logger: context.logger,
      marketplace: params.marketplace,
      pluginName: params.pluginName,
      source: params.source,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  return {
    ok: diagnostics.every((diagnostic) => diagnostic.severity !== "error"),
    diagnostics: diagnostics.map(toPluginDiagnostic),
    compatibility: {
      runnable: ["skills", "commands", "hooks", "mcpServers", "userConfig"],
      diagnosticOnly: ["agents", "lspServers", "outputStyles", "channels", "settings"],
      unsupported: ["mcpb", "dxt", "npm", "hostPattern", "pathPattern"],
    },
  };
}

export async function describePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsDescribeResult> {
  const params = parseParams(zcodePluginsDescribeParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const result = await withPluginStorageLock(pluginStorageRoot, async () =>
    describeZCodePlugin({
      logger: context.logger,
      marketplace: params.marketplace,
      pluginName: params.pluginName,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  const components: ZCodePluginComponentGroup[] = result.components.map((group) => ({
    kind: group.kind,
    items: group.items.map((item) => ({
      name: item.name,
      ...(item.description ? { description: item.description } : {}),
    })),
  }));
  const diagnostics = result.diagnostics.map(toPluginDiagnostic);
  return {
    components,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
    ...(result.metadata ? { metadata: result.metadata } : {}),
  };
}

function toMarketplaceSummary(input: {
  id: string;
  name: string;
  source: Record<string, unknown>;
  description?: string;
  lastUpdated?: string;
  pluginCount: number;
  isOfficial?: boolean;
  featured?: string[];
  refreshFailure?: ZCodePluginMarketplaceSummary["refreshFailure"];
}): ZCodePluginMarketplaceSummary {
  return {
    id: input.id,
    name: input.name,
    source: input.source,
    ...(input.description ? { description: input.description } : {}),
    ...(input.lastUpdated ? { lastUpdated: input.lastUpdated } : {}),
    pluginCount: input.pluginCount,
    ...(input.isOfficial !== undefined ? { isOfficial: input.isOfficial } : {}),
    ...(input.featured ? { featured: input.featured } : {}),
    ...(input.refreshFailure ? { refreshFailure: input.refreshFailure } : {}),
  };
}

function toAvailablePluginSummary(input: {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  installed: boolean;
  componentTypes?: string[];
  listing?: ZCodeAvailablePluginSummary["listing"];
}): ZCodeAvailablePluginSummary {
  return {
    id: input.id,
    name: input.name,
    marketplace: input.marketplace,
    ...(input.description ? { description: input.description } : {}),
    ...(input.version ? { version: input.version } : {}),
    installed: input.installed,
    ...(input.componentTypes ? { componentTypes: input.componentTypes } : {}),
    ...(input.listing ? { listing: input.listing } : {}),
  };
}

function toInstalledPluginSummary(input: {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  enabled: boolean;
  scope: "user" | "workspace";
  installPath?: string;
  installedAt?: string;
  componentTypes?: string[];
  hookDetails?: ZCodeInstalledPluginSummary["hookDetails"];
  updateStatus?: "none" | "update-available" | "version-changed";
  latestVersion?: string;
  listing?: ZCodeInstalledPluginSummary["listing"];
}): ZCodeInstalledPluginSummary {
  return {
    id: input.id,
    name: input.name,
    marketplace: input.marketplace,
    ...(input.description ? { description: input.description } : {}),
    ...(input.version ? { version: input.version } : {}),
    enabled: input.enabled,
    scope: input.scope,
    ...(input.installPath ? { installPath: input.installPath } : {}),
    ...(input.installedAt ? { installedAt: input.installedAt } : {}),
    ...(input.componentTypes ? { componentTypes: input.componentTypes } : {}),
    ...(input.hookDetails ? { hookDetails: input.hookDetails } : {}),
    ...(input.updateStatus ? { updateStatus: input.updateStatus } : {}),
    ...(input.latestVersion ? { latestVersion: input.latestVersion } : {}),
    ...(input.listing ? { listing: input.listing } : {}),
  };
}

function resolvePluginStorageRoot(workingDirectory: string): string {
  const config = createConfig({ workingDirectory });
  const storageRoot = resolvePath(config.config.storage.dir);
  return getPluginStorageRoot(getCliStorageRoot(storageRoot));
}

// ============================================================
// 原生插件能力授权：唯一写者在这里（同一把 pluginStorageLock），
// Renderer 只提交 pluginId + 能力；宿主重新解析安装记录与安装树摘要。
// ============================================================

function negotiatedCapability(requestedVersion: number | undefined): {
  supported: boolean;
  protocolVersion: number;
  reason?: string;
} {
  if (requestedVersion === undefined || requestedVersion === PLUGIN_CAPABILITY_PROTOCOL_VERSION) {
    return { protocolVersion: PLUGIN_CAPABILITY_PROTOCOL_VERSION, supported: true };
  }
  return {
    protocolVersion: PLUGIN_CAPABILITY_PROTOCOL_VERSION,
    reason: "protocol_version_unsupported",
    supported: false,
  };
}

function tryInstallDigest(rootPath: string): string | undefined {
  if (!rootPath) return undefined;
  try {
    return computePluginInstallDigest(rootPath);
  } catch {
    // 链接/越界/读失败都算「无法核验内容」，能力按 stale 处理而不是放行。
    return undefined;
  }
}

function toCapabilityState(input: {
  plugin: PluginMetadata;
  record?: InstalledPluginRecord;
  grant?: PluginCapabilityGrantRecord;
  installDigest?: string;
}): ZCodePluginCapabilityState {
  const contributions = input.plugin.contributions ?? [];
  const sourceKind: PluginCapabilitySourceKind | undefined = input.record
    ? resolveCapabilitySourceKind(input.record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE)
    : input.grant?.sourceKind;
  const eligible = sourceKind ? isCapabilitySourceEligible(sourceKind) : false;
  const capabilities: ZCodePluginCapabilityState["capabilities"] = [];
  for (const kind of contributionKinds(contributions)) {
    const entries = contributions.filter((contribution) => contribution.kind === kind);
    const granted = input.grant?.capabilities.includes(kind) ?? false;
    let state: ZCodePluginCapabilityState["capabilities"][number]["state"];
    if (!PLUGIN_CONTRIBUTION_HOST_READY.has(kind)) {
      state = "unsupported";
    } else if (!granted) {
      state = eligible ? "pending" : "untrusted_source";
    } else if (!input.installDigest || input.installDigest !== input.grant?.installDigest) {
      state = "stale_digest";
    } else {
      state = "granted";
    }
    capabilities.push({
      kind,
      contributionIds: entries.map((contribution) => contribution.id),
      requestedVersion: Math.max(...entries.map((contribution) => contribution.version)),
      required: entries.some((contribution) => contribution.required),
      state,
    });
  }
  return {
    pluginId: input.plugin.id,
    epoch: input.grant?.epoch ?? 0,
    ...(sourceKind ? { sourceKind } : {}),
    ...(input.installDigest ? { installDigest: input.installDigest } : {}),
    capabilities,
  };
}

function resolveCapabilityTarget(
  context: ZCodeProtocolAgentServerContext,
  workspacePath: string,
  pluginId: string | undefined,
): {
  storageRoot: string;
  plugins: PluginMetadata[];
  records: Map<string, InstalledPluginRecord>;
  grants: ReturnType<typeof readPluginCapabilityGrants>;
} {
  const configResult = createPluginConfigView(context, workspacePath, undefined);
  const outcome = resolveZCodePlugins({
    configResult,
    logger: context.logger,
    workingDirectory: workspacePath,
  });
  const plugins = pluginId
    ? outcome.plugins.filter((plugin) => plugin.id === pluginId)
    : outcome.plugins;
  const storageRoot = getPluginStorageRoot(
    getCliStorageRoot(resolvePath(configResult.config.storage.dir)),
  );
  const records = new Map(
    listInstalledPluginRecords(storageRoot).map((record) => [record.id, record]),
  );
  return { grants: readPluginCapabilityGrants(storageRoot), plugins, records, storageRoot };
}

export async function getPluginCapabilities(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsCapabilitiesResult> {
  const params = parseParams(zcodePluginsCapabilitiesParamsSchema, rawParams);
  const target = resolveCapabilityTarget(context, params.workspace.workspacePath, params.pluginId);
  const capability = negotiatedCapability(params.protocolVersion);
  if (!capability.supported) return { capability, plugins: [] };
  const plugins = target.plugins.map((plugin) => {
    const record = target.records.get(plugin.id);
    const grant = target.grants.plugins[plugin.id];
    const installDigest =
      record || grant ? tryInstallDigest(plugin.rootPath || record?.installPath || "") : undefined;
    return toCapabilityState({
      ...(grant ? { grant } : {}),
      ...(installDigest ? { installDigest } : {}),
      plugin,
      ...(record ? { record } : {}),
    });
  });
  return { capability, plugins };
}

export async function grantPluginCapabilitiesCommand(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsGrantCapabilitiesResult> {
  const params = parseParams(zcodePluginsGrantCapabilitiesParamsSchema, rawParams);
  const capability = negotiatedCapability(params.protocolVersion);
  if (!capability.supported) return { capability, diagnostics: [] };
  abortSignal?.throwIfAborted();
  const workspacePath = params.workspace.workspacePath;
  const config = createPluginConfigView(context, workspacePath, undefined);
  const storageRoot = getPluginStorageRoot(
    getCliStorageRoot(resolvePath(config.config.storage.dir)),
  );
  try {
    return await withPluginStorageLock(storageRoot, async () => {
      abortSignal?.throwIfAborted();
      // 安装可能在等待锁时发生，必须用锁内读取的记录核对用户审阅的摘要。
      const target = resolveCapabilityTarget(context, workspacePath, params.pluginId);
      const plugin = target.plugins[0];
      const record = target.records.get(params.pluginId);
      if (!plugin || !record || target.storageRoot !== storageRoot) {
        throw new ProtocolRequestError(-32000, "Plugin is not installed", {
          reasonCode: "plugin_not_found",
          pluginId: params.pluginId,
        });
      }
      const requested = params.capabilities.find(
        (kind) =>
          !PLUGIN_CONTRIBUTION_HOST_READY.has(kind) ||
          !plugin.contributions?.some((contribution) => contribution.kind === kind),
      );
      if (requested) {
        throw new ProtocolRequestError(-32000, `Native capability is not supported: ${requested}`, {
          reasonCode: "plugin_capability_unsupported",
          pluginId: params.pluginId,
        });
      }
      const result = await grantPluginCapabilities({
        capabilities: params.capabilities,
        expectedInstallDigest: params.expectedInstallDigest,
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record,
          rootPath: plugin.rootPath || record.installPath,
        },
      });
      return {
        capability,
        state: toCapabilityState({
          grant: result.record,
          installDigest: result.record.installDigest,
          plugin,
          record,
        }),
        diagnostics: [],
      };
    });
  } catch (error) {
    if (error instanceof ProtocolRequestError || abortSignal?.aborted) throw error;
    const code = (error as { code?: string }).code;
    const reasonCode =
      code === "plugin_capability_stale_install"
        ? "plugin_capability_stale_install"
        : code === "plugin_capability_untrusted_source"
          ? "plugin_capability_untrusted_source"
          : "plugin_capability_invalid";
    throw new ProtocolRequestError(-32000, (error as Error).message, {
      reasonCode,
      pluginId: params.pluginId,
    });
  }
}

export async function revokePluginCapabilitiesCommand(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsRevokeCapabilitiesResult> {
  const params = parseParams(zcodePluginsRevokeCapabilitiesParamsSchema, rawParams);
  const capability = negotiatedCapability(params.protocolVersion);
  if (!capability.supported) return { capability, diagnostics: [] };
  abortSignal?.throwIfAborted();
  const target = resolveCapabilityTarget(context, params.workspace.workspacePath, params.pluginId);
  const record = target.records.get(params.pluginId);
  const plugin = target.plugins[0];
  const revoked = await withPluginStorageLock(target.storageRoot, async () => {
    const result = await revokePluginCapabilities({
      ...(params.capabilities ? { capabilities: params.capabilities } : {}),
      pluginId: params.pluginId,
      storageRoot: target.storageRoot,
    });
    // 持久化成功后必须结算会话，即使管理请求已取消。
    if (result.record) {
      context.piHost?.revokePluginCapabilities(
        params.pluginId,
        target.storageRoot,
        result.record.epoch,
      );
    }
    return result;
  });
  abortSignal?.throwIfAborted();
  if (!plugin) return { capability, diagnostics: [] };
  const installDigest =
    record || revoked.record
      ? tryInstallDigest(plugin.rootPath || record?.installPath || "")
      : undefined;
  return {
    capability,
    state: toCapabilityState({
      ...(revoked.record ? { grant: revoked.record } : {}),
      ...(installDigest ? { installDigest } : {}),
      plugin,
      ...(record ? { record } : {}),
    }),
    diagnostics: [],
  };
}
