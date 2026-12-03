import {
  PLUGIN_CAPABILITY_PROTOCOL_VERSIONS,
  PLUGIN_CAPABILITY_PROTOCOL_VERSION_MAX,
  PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
  zcodePluginsCapabilitiesParamsSchema,
  zcodePluginsConfigureParamsSchema,
  zcodePluginsGrantCapabilitiesParamsSchema,
  zcodePluginsRevokeCapabilitiesParamsSchema,
  zcodePluginsResetConfigParamsSchema,
  zcodePluginsInstallParamsSchema,
  zcodePluginsInstallLocalParamsSchema,
  zcodePluginsMarketplaceAddParamsSchema,
  zcodePluginsMarketplaceRemoveParamsSchema,
  zcodePluginsMarketplaceSetSourceEnabledParamsSchema,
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
  type ZCodeInstalledPluginSummaryWithIdentity,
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
  type ZCodePluginsMarketplaceSetSourceEnabledResult,
  type ZCodePluginsOverviewResult,
  type ZCodePluginsOverviewWithSourcesResult,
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
  getZCodePluginsOverviewWithSources,
  installZCodeLocalPlugin,
  installZCodeMarketplacePlugin,
  projectZCodePluginSettings,
  removeZCodePluginMarketplace,
  resolveZCodePlugins,
  resetZCodePluginConfig,
  restoreBuiltinPlugin as restoreBuiltinPluginCore,
  setZCodeMarketplaceSourceEnabled,
  setZCodePluginEnabled,
  uninstallZCodeMarketplacePlugin,
  updateZCodePluginMarketplace,
  validateZCodePlugin,
  type ZCodePluginsOverviewData,
  type ZCodePluginSettingsProjection,
} from "../plugins.js";
import { listInstalledPluginRecords } from "@picode/adapters/plugins";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  readPluginCapabilityGrants,
  resolveCapabilitySourceKind,
  resolvePluginInstallIdentity,
  resolvePluginUiCapabilityStates,
  revokePluginCapabilities,
  type InstalledPluginRecord,
  type PluginInstallReview,
  type PluginSettingsScope,
} from "@picode/adapters/plugins";
import {
  isCapabilitySourceEligible,
  legacyCapabilityKinds,
  normalizeCapabilityPathPrefixes,
  PLUGIN_CONTRIBUTION_HOST_READY,
  projectDeclaredUiCapabilities,
  samePathPrefixes,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type PluginCapabilityGrantRecord,
  type PluginCapabilitySourceKind,
  type PluginUiCapabilityGrantRequest,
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
    ...(plugin.displayName !== undefined ? { displayName: plugin.displayName } : {}),
    ...(plugin.displayNameI18n !== undefined ? { displayNameI18n: plugin.displayNameI18n } : {}),
    ...(plugin.description !== undefined ? { description: plugin.description } : {}),
    ...(plugin.descriptionI18n !== undefined ? { descriptionI18n: plugin.descriptionI18n } : {}),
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

/**
 * 把设置视图的投影叠回列表 DTO：配置值与逐键来源只来自已保存的非敏感值。
 * `userConfig` 声明、组件、来源等其它字段保持既有投影不变。
 */
function applyPluginSettingsProjection(
  info: ZCodePluginInfo,
  projection: ZCodePluginSettingsProjection,
): ZCodePluginInfo {
  const { configuredOptions: _configuredOptions, optionSources: _optionSources, ...rest } = info;
  return {
    ...rest,
    ...(Object.keys(projection.configuredOptions).length > 0
      ? { configuredOptions: projection.configuredOptions }
      : {}),
    ...(Object.keys(projection.optionSources).length > 0
      ? { optionSources: projection.optionSources }
      : {}),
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
  // 接管原生设置的本地包：值从设置视图投影（不含敏感值、默认值与信封版本）。
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const installRecords = listInstalledPluginRecords(pluginStorageRoot);
  const settingsScope: PluginSettingsScope = params.configScope === "user" ? "user" : "workspace";
  const plugins = await Promise.all(
    outcome.plugins.map(async (plugin) => {
      const info = toPluginInfo(plugin, configResult);
      const projection = await projectZCodePluginSettings({
        ...(context.deps?.env ? { env: context.deps.env } : {}),
        configResult,
        diagnostics: outcome.diagnostics,
        installRecords,
        logger: context.logger,
        plugin,
        plugins: outcome.plugins,
        pluginStorageRoot,
        scope: settingsScope,
        ...(params.workspace.workspaceIdentity !== undefined
          ? { workspaceIdentity: params.workspace.workspaceIdentity }
          : {}),
        workspacePath: params.workspace.workspacePath,
        workingDirectory: params.workspace.workspacePath,
      });
      return projection ? applyPluginSettingsProjection(info, projection) : info;
    }),
  );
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
  // 启用配置写入当前不可回滚：一旦写盘完成必须继续完成 mode/运行时与贡献广播结算，不因迟到取消而分裂状态。
  const wKey = toWorkspaceKey(params.workspace);
  const targetWorkspaceKey = params.scope === "workspace" ? wKey : undefined;
  if (!result.enabled) {
    context.piHost?.revokePluginMode?.(result.plugin.id, targetWorkspaceKey);
    await context.nativePluginRuntime?.notifyPluginDisabled(result.plugin.id, targetWorkspaceKey);
    await context.nativePluginRuntime?.invalidate([result.plugin.id], targetWorkspaceKey);
  } else {
    await context.nativePluginRuntime?.prepare({
      workspaceKey: wKey,
      workspacePath: params.workspace.workspacePath,
    });
  }
  context.pluginGuiHub?.notifyContributionsChanged?.(wKey);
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
  return toOverviewResult(
    getZCodePluginsOverview({
      configResult: createPluginConfigView(
        context,
        params.workspace.workspacePath,
        params.configScope,
      ),
      logger: context.logger,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
}

/**
 * 与 `plugins/overview` 共用同一份目录构造（见 bootstrap `buildZCodePluginsOverview`），
 * 只是额外投影来源开关状态；旧方法形状不变。
 */
export async function getPluginsOverviewWithSources(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsOverviewWithSourcesResult> {
  const params = parseParams(zcodePluginsOverviewParamsSchema, rawParams);
  const result = getZCodePluginsOverviewWithSources({
    configResult: createPluginConfigView(
      context,
      params.workspace.workspacePath,
      params.configScope,
    ),
    logger: context.logger,
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    ...toOverviewResult(result.overview),
    marketplaceSources: result.marketplaceSources.map((source) => ({
      enabled: source.enabled,
      id: source.id,
    })),
  };
}

function toOverviewResult(overview: ZCodePluginsOverviewData): ZCodePluginsOverviewResult {
  return {
    marketplaces: overview.marketplaces.map(toMarketplaceSummary),
    availablePlugins: overview.availablePlugins.map(toAvailablePluginSummary),
    installedPlugins: overview.installedPlugins.map((plugin) => toInstalledPluginSummary(plugin, true)),
    restorableBuiltins: overview.restorableBuiltins.map(toAvailablePluginSummary),
    diagnostics: overview.diagnostics.map(toPluginDiagnostic),
    capability: { supported: true },
  };
}

export async function setPluginMarketplaceSourceEnabled(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodePluginsMarketplaceSetSourceEnabledResult> {
  const params = parseParams(zcodePluginsMarketplaceSetSourceEnabledParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  // 与既有市场写命令共用串行队列与 storage lock。
  const result = await withPluginStorageLock(pluginStorageRoot, async () =>
    setZCodeMarketplaceSourceEnabled({
      enabled: params.enabled,
      marketplace: params.marketplace,
      workingDirectory: params.workspace.workspacePath,
    }),
  );
  return { marketplace: { enabled: result.enabled, id: result.marketplace } };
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
  const installProtocol = resolveInstallProtocol(params.protocolVersion);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const result = await withCommittedPluginRevalidation(
    context,
    pluginStorageRoot,
    (commitOptions) =>
      withPluginStorageLock(pluginStorageRoot, () =>
        installZCodeMarketplacePlugin({
          ...commitOptions,
          abortSignal,
          dryRun: params.dryRun,
          logger: context.logger,
          marketplace: params.marketplace,
          pluginName: params.pluginName,
          ...(params.review ? { review: toInstallReviewParam(params.review) } : {}),
          scope: params.scope,
          workingDirectory: params.workspace.workspacePath,
        }),
      ),
  );
  if (result.installedPlugins.length > 0) {
    // 真实安装落盘后广播贡献变更，使已打开的工作区无需重启即可刷新挂载点与运行时。
    context.pluginGuiHub?.notifyContributionsChanged?.(toWorkspaceKey(params.workspace));
  }
  return {
    dependencyClosure: result.dependencyClosure,
    installedPlugins: result.installedPlugins.map((plugin) =>
      toInstalledPluginSummary(plugin, installProtocol.withInstallIdentity),
    ),
    diagnostics: result.diagnostics.map(toPluginDiagnostic),
    // 与 installLocalPlugin 一致：必须经 toInstallReview 投影为协议契约字段，
    // 防止 adapter 内部字段（例如 hasPiExtensions）透出触发客户端 strict schema 校验失败。
    ...(result.reviewedPlugins
      ? { reviewedPlugins: result.reviewedPlugins.map(toInstallReview) }
      : {}),
  };
}

export async function installLocalPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<ZCodePluginsInstallResult> {
  const params = parseParams(zcodePluginsInstallLocalParamsSchema, rawParams);
  const installProtocol = resolveInstallProtocol(params.protocolVersion);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const result = await withCommittedPluginRevalidation(
    context,
    pluginStorageRoot,
    (commitOptions) =>
      installZCodeLocalPlugin({
        ...commitOptions,
        abortSignal,
        logger: context.logger,
        path: params.path,
        ...(params.review ? { review: toInstallReviewParam(params.review) } : {}),
        workingDirectory: params.workspace.workspacePath,
      }),
  );
  if (result.installedPlugins.length > 0) {
    context.pluginGuiHub?.notifyContributionsChanged?.(toWorkspaceKey(params.workspace));
  }
  return {
    dependencyClosure: result.dependencyClosure,
    installedPlugins: result.installedPlugins.map((plugin) =>
      toInstalledPluginSummary(plugin, installProtocol.withInstallIdentity),
    ),
    diagnostics: result.diagnostics.map(toPluginDiagnostic),
    ...(result.reviewedPlugins
      ? { reviewedPlugins: result.reviewedPlugins.map(toInstallReview) }
      : {}),
  };
}

/** 库存提交后配置或后续更新仍可能失败，必须在锁释放后复核已提交的 ID。 */
async function withCommittedPluginRevalidation<T>(
  context: ZCodeProtocolAgentServerContext,
  pluginStorageRoot: string,
  operation: (options: {
    pluginStorageRoot: string;
    onInventoryCommitted: (pluginIds: readonly string[]) => void;
  }) => Promise<T>,
): Promise<T> {
  const committed = new Set<string>();
  try {
    return await operation({
      pluginStorageRoot,
      onInventoryCommitted: (pluginIds) => {
        for (const pluginId of pluginIds) committed.add(pluginId);
      },
    });
  } finally {
    for (const pluginId of committed) {
      await context.nativePluginRuntime?.revalidateRevokedGrants(pluginId, pluginStorageRoot);
    }
  }
}

/**
 * 安装回执的版本协商：缺省或 v1 保持旧回应形状；v2 才带上安装实例身份。
 * 不认识的版本明确报错，不用旧形状假装成功。
 */
function resolveInstallProtocol(requestedVersion: number | undefined): {
  withInstallIdentity: boolean;
} {
  const negotiated = negotiatedCapability(requestedVersion);
  if (!negotiated.supported) {
    throw new ProtocolRequestError(-32000, "Plugin install protocol version is not supported", {
      reasonCode: "protocol_version_unsupported",
    });
  }
  return {
    withInstallIdentity: negotiated.protocolVersion >= PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION,
  };
}

/**
 * 预览摘要的协议投影：适配器结构带内部字段（如 `access`），协议只下发 UI 需要的部分。
 * `uiCapabilities.available` 就是宿主真实情况，不因用户确认而改变。
 */
function toInstallReview(entry: PluginInstallReview): ZCodePluginInstallReview {
  return {
    canAuthorize: entry.canAuthorize,
    capabilities: [...entry.capabilities],
    installDigest: entry.installDigest,
    pluginId: entry.pluginId,
    ...(entry.unsupportedCapabilities?.length
      ? { unsupportedCapabilities: [...entry.unsupportedCapabilities] }
      : {}),
    ...(entry.uiCapabilities?.length
      ? {
          uiCapabilities: entry.uiCapabilities.map((capability) => ({
            available: capability.available,
            contributionIds: [...capability.contributionIds],
            id: capability.id,
            ...(capability.pathPrefixes ? { pathPrefixes: [...capability.pathPrefixes] } : {}),
            required: capability.required,
            scope: capability.scope,
            version: capability.version,
          })),
        }
      : {}),
  };
}

/**
 * 回传的用户确认：适配器提交时只核对 `pluginId` 与 `installDigest`，
 * 因此这里只保留这两项与能力列表，不把预览时的状态带回写路径。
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
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  const removed = await withCommittedPluginRevalidation(
    context,
    pluginStorageRoot,
    (commitOptions) =>
      uninstallZCodeMarketplacePlugin({
        ...commitOptions,
        logger: context.logger,
        marketplace: params.marketplace,
        pluginId: params.pluginId,
        pluginName: params.pluginName,
        removeCache: params.removeCache,
        // 显式卸载的保留数据选项：缺省不传，等价于彻底清除。
        keepData: params.keepData,
        workingDirectory: params.workspace.workspacePath,
      }),
  );
  if (removed) {
    context.piHost?.revokePluginMode?.(removed.id);
    const wKey = params.workspace.workspaceKey || params.workspace.workspacePath;
    if (wKey) context.pluginGuiHub?.notifyContributionsChanged?.(wKey);
  }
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
  return withCommittedPluginRevalidation(context, pluginStorageRoot, (commitOptions) =>
    withPluginStorageLock(pluginStorageRoot, async () => {
      const installedPlugins: ZCodeInstalledPluginSummary[] = [];
      const dependencyClosure: string[] = [];
      const diagnostics: ZCodePluginDiagnostic[] = [];
      for (const record of installed) {
        const result = await installZCodeMarketplacePlugin({
          ...commitOptions,
          logger: context.logger,
          marketplace: record.marketplace,
          pluginName: record.name,
          scope: record.scope,
          workingDirectory: params.workspace.workspacePath,
        });
        installedPlugins.push(
          ...result.installedPlugins.map((plugin) => toInstalledPluginSummary(plugin)),
        );
        dependencyClosure.push(...result.dependencyClosure);
        diagnostics.push(...result.diagnostics.map(toPluginDiagnostic));
      }
      if (installedPlugins.length > 0) {
        context.pluginGuiHub?.notifyContributionsChanged?.(toWorkspaceKey(params.workspace));
      }
      return { dependencyClosure, installedPlugins, diagnostics };
    }),
  );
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
    credentialOptionKeys: params.credentialOptionKeys,
    scope: params.scope,
    ...(params.workspace.workspaceIdentity !== undefined
      ? { workspaceIdentity: params.workspace.workspaceIdentity }
      : {}),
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

function toInstalledPluginSummary(
  input: {
    id: string;
    name: string;
    marketplace: string;
    description?: string;
    version?: string;
    enabled: boolean;
    scope: "user" | "workspace";
    installPath?: string;
    installedAt?: string;
    /** 该次安装实际落盘的实例身份；经库存或安装回执下发。 */
    installIdentity?: string;
    componentTypes?: string[];
    hookDetails?: ZCodeInstalledPluginSummary["hookDetails"];
    updateStatus?: "none" | "update-available" | "version-changed";
    latestVersion?: string;
    listing?: ZCodeInstalledPluginSummary["listing"];
  },
  withInstallIdentity = false,
): ZCodeInstalledPluginSummaryWithIdentity {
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
    ...(withInstallIdentity && input.installIdentity
      ? { installIdentity: input.installIdentity }
      : {}),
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
  // 缺省按 v1：旧客户端不带版本号，必须继续拿到原来的 kind 级投影。
  if (requestedVersion === undefined) {
    return { protocolVersion: PLUGIN_CAPABILITY_PROTOCOL_VERSIONS[0] ?? 1, supported: true };
  }
  if (PLUGIN_CAPABILITY_PROTOCOL_VERSIONS.includes(requestedVersion)) {
    return { protocolVersion: requestedVersion, supported: true };
  }
  return {
    protocolVersion: PLUGIN_CAPABILITY_PROTOCOL_VERSION_MAX,
    reason: "protocol_version_unsupported",
    supported: false,
  };
}

/** 身份 key 统一为 `workspaceIdentity?.trim() || workspacePath`（见 AGENTS.md）。 */
function toWorkspaceKey(workspace: { workspaceIdentity?: string; workspacePath: string }): string {
  return workspace.workspaceIdentity?.trim() || workspace.workspacePath;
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
  protocolVersion: number;
  workspaceKey: string;
}): ZCodePluginCapabilityState {
  const contributions = input.plugin.contributions ?? [];
  const sourceKind: PluginCapabilitySourceKind | undefined = input.record
    ? resolveCapabilitySourceKind(input.record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE)
    : input.grant?.sourceKind;
  const eligible = sourceKind ? isCapabilitySourceEligible(sourceKind) : false;
  // v2 起：安装、启用、授权、可用四个维度分开投影。
  const modern = input.protocolVersion >= PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION;
  const installIdentity = input.record
    ? resolvePluginInstallIdentity(input.record)
    : (input.grant?.ui?.installIdentity ?? undefined);
  const capabilities: ZCodePluginCapabilityState["capabilities"] = [];
  // kind 级项目：`ui` 不进这个集合，它走下面的成形状授权。
  for (const kind of legacyCapabilityKinds(contributions)) {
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
      ...(modern ? { available: PLUGIN_CONTRIBUTION_HOST_READY.has(kind) } : {}),
    });
  }
  const uiCapabilities = modern
    ? resolvePluginUiCapabilityStates({
        declarations: projectDeclaredUiCapabilities(contributions).declarations,
        ...(input.grant?.ui ? { grant: input.grant.ui } : {}),
        ...(input.installDigest ? { installDigest: input.installDigest } : {}),
        ...(installIdentity ? { installIdentity } : {}),
        eligible,
        workspaceKey: input.workspaceKey,
      }).map(({ declaration, state }) => ({
        available: declaration.available,
        contributionIds: [...declaration.contributionIds],
        id: declaration.id,
        ...(declaration.pathPrefixes ? { pathPrefixes: [...declaration.pathPrefixes] } : {}),
        required: declaration.required,
        scope: declaration.scope,
        state,
        version: declaration.version,
      }))
    : undefined;
  return {
    pluginId: input.plugin.id,
    epoch: input.grant?.epoch ?? 0,
    ...(sourceKind ? { sourceKind } : {}),
    ...(input.installDigest ? { installDigest: input.installDigest } : {}),
    ...(modern && installIdentity ? { installIdentity } : {}),
    capabilities,
    ...(uiCapabilities ? { uiCapabilities } : {}),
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
  const workspaceKey = toWorkspaceKey(params.workspace);
  const plugins = target.plugins.map((plugin) => {
    const record = target.records.get(plugin.id);
    const grant = target.grants.plugins[plugin.id];
    const installDigest =
      record || grant ? tryInstallDigest(plugin.rootPath || record?.installPath || "") : undefined;
    return toCapabilityState({
      ...(grant ? { grant } : {}),
      ...(installDigest ? { installDigest } : {}),
      plugin,
      protocolVersion: capability.protocolVersion,
      ...(record ? { record } : {}),
      workspaceKey,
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
  // UI 能力授权只在 v2 形状上存在；v1 带 ui 字段一律拒绝，不能静默降级成 kind 授权。
  if (
    params.uiCapabilities?.length &&
    capability.protocolVersion < PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION
  ) {
    throw new ProtocolRequestError(
      -32000,
      "Shaped UI capability grants require protocol version 2",
      { reasonCode: "plugin_capability_unsupported", pluginId: params.pluginId },
    );
  }
  abortSignal?.throwIfAborted();
  const workspacePath = params.workspace.workspacePath;
  const workspaceKey = toWorkspaceKey(params.workspace);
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
      const contributions = plugin.contributions ?? [];
      const requested = (params.capabilities ?? []).find(
        (kind) =>
          !PLUGIN_CONTRIBUTION_HOST_READY.has(kind) ||
          !contributions.some((contribution) => contribution.kind === kind),
      );
      if (requested) {
        throw new ProtocolRequestError(-32000, `Native capability is not supported: ${requested}`, {
          reasonCode: "plugin_capability_unsupported",
          pluginId: params.pluginId,
        });
      }
      const uiRequest = resolveUiGrantRequest({
        contributions,
        pluginId: params.pluginId,
        requested: params.uiCapabilities,
      });
      if (uiRequest && (!params.expectedInstallDigest || !params.expectedInstallIdentity)) {
        // 成形状授权必须同时带上审阅时的摘要与安装实例身份；缺一个就无法证明是同一代安装。
        throw new ProtocolRequestError(
          -32000,
          "Shaped UI capability grants require the reviewed install digest and identity",
          { reasonCode: "plugin_capability_stale_install", pluginId: params.pluginId },
        );
      }
      const result = await grantPluginCapabilities({
        ...(params.capabilities ? { capabilities: params.capabilities } : {}),
        ...(params.expectedInstallDigest
          ? { expectedInstallDigest: params.expectedInstallDigest }
          : {}),
        storageRoot,
        target: {
          officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
          record,
          rootPath: plugin.rootPath || record.installPath,
        },
        ...(uiRequest && params.expectedInstallDigest && params.expectedInstallIdentity
          ? {
              ui: {
                capabilities: uiRequest,
                expectedInstallDigest: params.expectedInstallDigest,
                expectedInstallIdentity: params.expectedInstallIdentity,
                workspaceKey,
              },
            }
          : {}),
      });
      context.pluginGuiHub?.notifyContributionsChanged?.(workspaceKey);
      return {
        capability,
        state: toCapabilityState({
          grant: result.record,
          installDigest: result.record.installDigest,
          plugin,
          protocolVersion: capability.protocolVersion,
          record,
          workspaceKey,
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
  // 成形状撤销只存在于 v2；v1 带 uiCapabilityIds 一律拒绝，不能按 kind 语义静默处理。
  if (
    params.uiCapabilityIds !== undefined &&
    capability.protocolVersion < PLUGIN_UI_CAPABILITY_PROTOCOL_VERSION
  ) {
    throw new ProtocolRequestError(
      -32000,
      "Shaped UI capability revokes require protocol version 2",
      { reasonCode: "plugin_capability_unsupported", pluginId: params.pluginId },
    );
  }
  abortSignal?.throwIfAborted();
  const target = resolveCapabilityTarget(context, params.workspace.workspacePath, params.pluginId);
  const record = target.records.get(params.pluginId);
  const plugin = target.plugins[0];
  const workspaceKey = toWorkspaceKey(params.workspace);
  const revoked = await withPluginStorageLock(target.storageRoot, async () => {
    const result = await revokePluginCapabilities({
      ...(params.capabilities ? { capabilities: params.capabilities } : {}),
      ...(params.uiCapabilityIds ? { uiCapabilityIds: params.uiCapabilityIds } : {}),
      pluginId: params.pluginId,
      storageRoot: target.storageRoot,
      // 成形状授权按目标工作区结算：撤一个目标不能连带清掉其他工作区的授权。
      workspaceKey,
    });
    // 持久化成功后必须结算会话，即使管理请求已取消。
    // 只撤成形状 UI 能力时还没有会话绑定可结算（执行侧绑定属于 task 1.3），
    // 不动 ask/status 的现有绑定。
    if (
      result.record &&
      (params.capabilities !== undefined || params.uiCapabilityIds === undefined)
    ) {
      context.piHost?.revokePluginCapabilities(
        params.pluginId,
        target.storageRoot,
        result.record.epoch,
      );
    }
    return result;
  });
  // 空的 UI 能力列表表示撤销目标范围内的全部授权，也要通知运行时复核在途读取。
  if (params.uiCapabilityIds !== undefined) {
    await context.nativePluginRuntime?.revalidateRevokedGrants(params.pluginId, target.storageRoot);
  }
  context.pluginGuiHub?.notifyContributionsChanged?.(workspaceKey);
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
      protocolVersion: capability.protocolVersion,
      ...(record ? { record } : {}),
      workspaceKey,
    }),
    diagnostics: [],
  };
}

/**
 * 校验成形状 UI 能力申请：ID 必须在公开目录里、版本与作用域必须与目录一致，
 * 且必须是本插件的 `kind: "ui"` 条目真正声明过的。任何一项不满足都拒绝整次授权。
 */
function resolveUiGrantRequest(input: {
  contributions: readonly NonNullable<PluginMetadata["contributions"]>[number][];
  pluginId: string;
  requested:
    | readonly { id: string; scope: string; version: number; pathPrefixes?: string[] }[]
    | undefined;
}): Array<PluginUiCapabilityGrantRequest & { contributionIds?: string[] }> | undefined {
  if (!input.requested?.length) return undefined;
  const declared = new Map(
    projectDeclaredUiCapabilities(input.contributions).declarations.map((capability) => [
      capability.id,
      capability,
    ]),
  );
  return input.requested.map((requested) => {
    const capability = declared.get(requested.id);
    let normalizedPrefixes: string[] | undefined;
    if (requested.pathPrefixes !== undefined) {
      const normalized = normalizeCapabilityPathPrefixes(requested.pathPrefixes);
      if (!normalized.ok) {
        throw new ProtocolRequestError(-32000, normalized.reason, {
          reasonCode: "plugin_capability_unsupported",
          pluginId: input.pluginId,
        });
      }
      normalizedPrefixes = normalized.prefixes;
    }
    if (
      !capability ||
      capability.version !== requested.version ||
      capability.scope !== requested.scope ||
      !samePathPrefixes(normalizedPrefixes, capability.pathPrefixes)
    ) {
      throw new ProtocolRequestError(
        -32000,
        `Native capability is not declared by this plugin: ${requested.id}`,
        { reasonCode: "plugin_capability_unsupported", pluginId: input.pluginId },
      );
    }
    return {
      id: capability.id,
      ...(capability.pathPrefixes ? { pathPrefixes: [...capability.pathPrefixes] } : {}),
      scope: capability.scope,
      version: capability.version,
    };
  });
}
