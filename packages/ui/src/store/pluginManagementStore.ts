/* eslint-disable max-lines -- 插件管理库存、目标代数与迟到读写的归属判断需要集中维护，拆文件会扩大行为面。 */
import { create } from "zustand";
import type {
  ZCodeAvailablePluginSummary,
  ZCodeInstalledPluginSummaryWithIdentity,
  ZCodePluginDiagnostic,
  ZCodePluginInfo,
  ZCodePluginInstallReview,
  ZCodePluginMarketplaceSourceState,
  ZCodeNativePluginPageTarget,
  ZCodePluginMarketplaceSummary,
  ZCodePluginScope,
  ZCodePluginsDescribeResult,
  ZCodePluginsInstallResult,
} from "@picode/shared";
import type { IPluginManagementService, IServiceAccessor } from "@picode/services";
import { logger } from "@/logger.js";
import {
  beginStoreOperation,
  endStoreOperation,
  loadInto,
  readPluginsOverview,
  runWorkspaceOperation,
  throwForErrorDiagnostic,
  toWorkspaceTarget,
  type ActivePluginOperation,
} from "@/store/pluginManagementStoreLoading.js";
import { setPluginEnabledOptimistically } from "@/store/pluginManagementStoreEnabled.js";
import type { PendingPluginInstallReview } from "@/store/pluginInstallReview.js";
import {
  commitInstallReview,
  discardInstallReview,
  previewInstall,
} from "@/store/pluginManagementStoreInstallReview.js";

export type PluginConfigPageTarget = {
  service: NonNullable<IServiceAccessor["nativePluginPageService"]>;
  target: Pick<Extract<ZCodeNativePluginPageTarget, { kind: "configureSettingsPage" }>, "instanceId" | "workspace">;
  contextGeneration: number;
};

// 市场详情按需拉取的组件清单缓存：按 pluginId 记 loading/data/error，避免重复请求与切换闪烁。
export interface PluginDescribeEntry {
  status: "loading" | "loaded" | "error";
  data?: ZCodePluginsDescribeResult;
  error?: string;
}

// 设置页「插件管理」的数据源: 经 IPluginManagementService 薄服务由 zcode-cli 提供 (list + enable/disable)。
// UI 不再直触 IZCodeAgentService，plugins/* 旧协议词的消费收拢到服务实现一处。
// 与已 retired 的 marketplace pluginStore 无关, 故单独建一个精简 store。
export interface PluginManagementState {
  workspacePath: string | null;
  workspaceIdentity: string | null;
  /** 远端 workspace 的运行时会话身份；与 workspacePath 一起构成目标绑定。 */
  remoteSessionId: string | null;
  configScope: ZCodePluginScope | null;
  /** initialize 时绑定的权威服务引用；旧引用的读写一律拒绝，避免写错 Host。 */
  pluginService: IPluginManagementService | null;
  /**
   * 目标是否为本机 Desktop Host 的本地工作区。成形状（v2）原生能力授权
   * 只在这样的目标上存在（服务端也只接受本机附件提交），其他目标不展示也不提交。
   */
  localDesktopHost: boolean;
  /** 目标/附件/配置范围切换时递增；用于拒绝 A→B→A 回绑后旧目标的迟到响应。 */
  contextGeneration: number;
  /** 读取代次：写回执后递增，写前启动的读取不得再回写。 */
  readGeneration: number;
  plugins: ZCodePluginInfo[];
  marketplaces: ZCodePluginMarketplaceSummary[];
  /** 每个来源的启停状态；null 表示对端不支持该能力（旧 Host/旧 CLI），界面隐藏开关。 */
  marketplaceSources: ZCodePluginMarketplaceSourceState[] | null;
  /** 最近一次 overview 是否成功；false 表示来源存在性未知，不能推导孤立状态。 */
  marketplaceAvailabilityKnown: boolean;
  availablePlugins: ZCodeAvailablePluginSummary[];
  installedPlugins: ZCodeInstalledPluginSummaryWithIdentity[];
  restorableBuiltins: ZCodeAvailablePluginSummary[];
  diagnostics: ZCodePluginDiagnostic[];
  loading: boolean;
  error: string | null;
  /**
   * 最近一次失败操作的归属插件：带 pluginId 的操作（如 setEnabled）失败写该
   * id；无插件目标的操作（marketplace add/update/validate、列表加载、refresh）写 null。
   * 消费方（CUA 输入框按钮等）只应把「目标是自己」的 error 当成自身错误，避免共享
   * error 字段把无关失败误映射成自己的错误态。
   */
  lastFailedPluginId: string | null;
  togglingPluginId: string | null;
  /** 当前上下文全部在途操作的唯一事实源（每条带独立 token，支持多插件并发安装进度展示）。 */
  activeOperations: ActivePluginOperation[];
  /** 当前全部在途操作的去重 ID 列表（由 activeOperations 同步派生）。 */
  activeOperationIds: string[];
  /** 兼容单槽忙碌读口（等于最近登记的活跃操作 ID 或 null）。 */
  operationId: string | null;
  operationVersion: number;
  /**
   * 安装权限确认框的唯一投影：预览回执绑定发起时的目标 Host。
   * 目标切换（含 A→B→A）时随 contextGeneration 一起清空，不跨 Host 复用。
   */
  installReview: PendingPluginInstallReview | null;
  /** 当前 installReview 对应的活跃操作 token，提交完成或取消时释放。 */
  installReviewToken: number | null;
  /** 并发预览返回后排队等待用户依次确认的后续审查项（FIFO）。 */
  installReviewQueue: Array<{ review: PendingPluginInstallReview; token: number }>;
  installReviewCommitting: boolean;
  /** 安装已成功但后续授权失败的部分成功原因；不写进 error，避免被当成安装失败。 */
  installReviewGrantFailure: string | null;
  describeCache: Record<string, PluginDescribeEntry>;
  initialize: (params: {
    /**
     * 目标是否为本机 Desktop 的本地工作区。缺省按 false（失败关闭）：
     * 只有确认是本机桌面的调用方才会打开成形状授权。
     */
    localDesktopHost?: boolean;
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
    configScope?: ZCodePluginScope;
    pluginService: IPluginManagementService;
  }) => Promise<void>;
  refresh: (pluginService: IPluginManagementService) => Promise<void>;
  addMarketplace: (source: string, pluginService: IPluginManagementService) => Promise<boolean>;
  updateMarketplace: (
    marketplace: string | null,
    pluginService: IPluginManagementService,
  ) => Promise<boolean>;
  /** 静默后台自动刷新单个默认市场：不占用可见 operationId，失败仅记日志不覆盖界面错误态。 */
  autoRefreshMarketplace: (
    marketplace: string,
    pluginService: IPluginManagementService,
  ) => Promise<boolean>;
  removeMarketplace: (
    marketplace: string,
    pluginService: IPluginManagementService,
  ) => Promise<void>;
  installPlugin: (
    pluginName: string,
    marketplace: string,
    pluginService: IPluginManagementService,
    scope?: ZCodePluginScope,
    review?: ZCodePluginInstallReview[],
    protocolVersion?: number,
  ) => Promise<ZCodePluginsInstallResult | null>;
  /**
   * 从本机 ZIP 文件或插件目录导入受管快照（Host 记为 `<name>@picode-local`）。
   * 路径由 Desktop 本机选择器给出；只应路由到本地 Host 的管理服务。
   */
  installLocalPlugin: (
    path: string,
    pluginService: IPluginManagementService,
    review?: ZCodePluginInstallReview[],
    protocolVersion?: number,
  ) => Promise<ZCodePluginsInstallResult | null>;
  /** 预览市场条目的宿主权限；有权限时登记确认框，无权限时直接继续安装。 */
  previewPluginInstall: (
    pluginName: string,
    marketplace: string,
    pluginService: IPluginManagementService,
    scope?: ZCodePluginScope,
  ) => Promise<boolean>;
  /** 预览本机 ZIP／目录的宿主权限，规则同市场条目。 */
  previewLocalPluginInstall: (
    path: string,
    pluginService: IPluginManagementService,
  ) => Promise<boolean>;
  /** 提交确认框里的选择：仅安装，或安装后授予来源可授权的能力。 */
  commitPluginInstallReview: (
    choice: "install" | "install-and-grant",
    pluginService: IPluginManagementService,
  ) => Promise<boolean>;
  /** 取消／关闭确认框：丢弃尚未提交的预览（可传预期项引用防双击连消队列下一项），提交进行中不生效。 */
  cancelPluginInstallReview: (expectedReview?: PendingPluginInstallReview) => void;
  uninstallPlugin: (
    pluginId: string,
    pluginService: IPluginManagementService,
    removeCache?: boolean,
    /** 用户显式选择的「保留配置和数据」；未勾选时不发送该字段（旧 Host 不认识）。 */
    keepData?: boolean,
  ) => Promise<boolean>;
  updatePlugin: (pluginId: string, pluginService: IPluginManagementService) => Promise<void>;
  restoreBuiltin: (pluginId: string, pluginService: IPluginManagementService) => Promise<void>;
  configurePlugin: (
    pluginId: string,
    options: Record<string, string | number | boolean>,
    pluginService: IPluginManagementService,
    scope?: ZCodePluginScope,
    clearOptionKeys?: string[],
    credentialOptionKeys?: string[],
    settingsPage?: PluginConfigPageTarget,
  ) => Promise<boolean>;
  resetPluginConfig: (
    pluginId: string,
    pluginService: IPluginManagementService,
    scope?: ZCodePluginScope,
  ) => Promise<boolean>;
  validateSource: (source: string, pluginService: IPluginManagementService) => Promise<void>;
  /** 市场来源启停：提交显式目标值，回执后由共用读链路重读。 */
  setSourceEnabled: (
    marketplace: string,
    enabled: boolean,
    pluginService: IPluginManagementService,
  ) => Promise<boolean>;
  setEnabled: (
    pluginId: string,
    enabled: boolean,
    pluginService: IPluginManagementService,
    scope?: ZCodePluginScope,
  ) => Promise<boolean>;
  // 按需拉取插件组件清单（名称+描述）；force 跳过缓存重试。
  describePlugin: (
    pluginId: string,
    pluginName: string,
    marketplace: string,
    pluginService: IPluginManagementService,
    force?: boolean,
  ) => Promise<void>;
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const usePluginManagementStore = create<PluginManagementState>((set, get) => ({
  localDesktopHost: false,
  workspacePath: null,
  workspaceIdentity: null,
  remoteSessionId: null,
  configScope: null,
  pluginService: null,
  contextGeneration: 0,
  readGeneration: 0,
  plugins: [],
  marketplaces: [],
  marketplaceSources: null,
  marketplaceAvailabilityKnown: false,
  availablePlugins: [],
  installedPlugins: [],
  restorableBuiltins: [],
  diagnostics: [],
  loading: false,
  error: null,
  lastFailedPluginId: null,
  togglingPluginId: null,
  activeOperations: [],
  activeOperationIds: [],
  operationId: null,
  operationVersion: 0,
  installReview: null,
  installReviewToken: null,
  installReviewQueue: [],
  installReviewCommitting: false,
  installReviewGrantFailure: null,
  describeCache: {},

  async initialize({
    localDesktopHost = false,
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    configScope,
    pluginService,
  }) {
    const normalizedIdentity = workspaceIdentity?.trim() || null;
    const normalizedRemoteSessionId = remoteSessionId?.trim() || null;
    const normalizedConfigScope = configScope ?? null;
    const current = get();
    const contextChanged =
      current.workspacePath !== workspacePath ||
      current.workspaceIdentity !== normalizedIdentity ||
      current.remoteSessionId !== normalizedRemoteSessionId ||
      current.configScope !== normalizedConfigScope ||
      current.pluginService !== pluginService;
    if (contextChanged) {
      // 目标/附件/配置范围切换：递增代数并清空旧目标的快照、详情与忙碌态。
      // 用代数而不只比较字段，是因为 A→B→A 回绑后字段会重新相等；旧目标的迟到读写
      // 仍必须被拒绝。配置保存后的 overview 刷新可能还没结束，旧 operationId 也不能
      // 继续把新目标的输入控件置灰，故一并清空并用版本号防止旧操作误清理。
      set({
        localDesktopHost,
        workspacePath,
        workspaceIdentity: normalizedIdentity,
        remoteSessionId: normalizedRemoteSessionId,
        configScope: normalizedConfigScope,
        pluginService,
        contextGeneration: current.contextGeneration + 1,
        readGeneration: current.readGeneration + 1,
        plugins: [],
        marketplaces: [],
        marketplaceSources: null,
        marketplaceAvailabilityKnown: false,
        availablePlugins: [],
        installedPlugins: [],
        restorableBuiltins: [],
        diagnostics: [],
        loading: true,
        error: null,
        lastFailedPluginId: null,
        togglingPluginId: null,
        activeOperations: [],
        activeOperationIds: [],
        operationId: null,
        operationVersion: current.operationVersion + 1,
        // 目标／配置范围切换：旧 Host 的未提交预览、排队项与部分成功提示一并丢弃，A→B→A 也靠代数区分。
        installReview: null,
        installReviewToken: null,
        installReviewQueue: [],
        installReviewCommitting: false,
        installReviewGrantFailure: null,
        describeCache: {},
      });
    } else {
      // 同一绑定的重复 initialize 保留缓存，并复用正在进行的读取。
      const hasCache = current.plugins.length > 0;
      set({
        localDesktopHost,
        workspacePath,
        workspaceIdentity: normalizedIdentity,
        remoteSessionId: normalizedRemoteSessionId,
        configScope: normalizedConfigScope,
        pluginService,
        loading: !hasCache,
        marketplaceAvailabilityKnown: hasCache ? current.marketplaceAvailabilityKnown : false,
        error: null,
        lastFailedPluginId: null,
      });
    }
    await loadInto(set, get, {
      workspacePath,
      workspaceIdentity: normalizedIdentity,
      remoteSessionId: normalizedRemoteSessionId,
      configScope: normalizedConfigScope,
      pluginService,
    });
  },

  async refresh(pluginService) {
    const { workspacePath, workspaceIdentity, remoteSessionId, configScope } = get();
    if (!workspacePath) {
      return;
    }
    // 读路径以 initialize 绑定的服务为准：调用方可能持有旧引用（例如远端同步刷新
    // 仍按旧签名传入），不能让它把读取切到别的 Host。
    const boundService = get().pluginService ?? pluginService;
    set({ error: null, lastFailedPluginId: null });
    await loadInto(set, get, {
      workspacePath,
      workspaceIdentity,
      remoteSessionId,
      configScope,
      pluginService: boundService,
    });
  },

  async addMarketplace(source, pluginService) {
    return runWorkspaceOperation(
      set,
      get,
      pluginService,
      `marketplace:add:${source}`,
      async (workspace) => {
        await pluginService.addPluginMarketplace({
          ...workspace,
          source,
        });
      },
    );
  },

  async setSourceEnabled(marketplace, enabled, pluginService) {
    // 与市场写命令共用同一串行队列与目标守卫；成功后 runWorkspaceOperation 会重读，
    // 界面只以重读结果为准，不用乐观状态冒充事实。
    return runWorkspaceOperation(
      set,
      get,
      pluginService,
      `marketplace:source:${marketplace}`,
      async (workspace) => {
        await pluginService.setMarketplaceSourceEnabled({
          ...workspace,
          enabled,
          marketplace,
        });
      },
    );
  },

  async updateMarketplace(marketplace, pluginService) {
    let refreshError: string | null = null;
    const succeeded = await runWorkspaceOperation(
      set,
      get,
      pluginService,
      `marketplace:update:${marketplace ?? "__all__"}`,
      async (workspace) => {
        const result = await pluginService.updatePluginMarketplace({
          ...workspace,
          ...(marketplace ? { marketplace } : {}),
        });
        // 刷新允许部分成功，因此仍要 reload overview 保留成功来源；但仅 warn
        // 并返回 true，桌面与手机 Web 都会把旧快照误报成刷新成功。先记住错误，reload 后再写入
        // 共用 store 的可见错误态，同时返回 false，让所有入口获得一致的部分失败语义。
        const blockingDiagnostic = result.diagnostics?.find(
          (diagnostic) => diagnostic.severity === "error",
        );
        if (blockingDiagnostic) {
          refreshError = blockingDiagnostic.message;
          logger.warn("[plugins] marketplace refresh partially failed", {
            diagnostics: result.diagnostics,
          });
        }
      },
    );
    if (succeeded && refreshError) {
      // 列表刷新失败无插件目标，归属清空（不指向任何插件）。
      set({ error: refreshError, lastFailedPluginId: null });
      return false;
    }
    return succeeded;
  },

  async autoRefreshMarketplace(marketplace, pluginService) {
    const current = get();
    const { workspacePath, workspaceIdentity, remoteSessionId, configScope, contextGeneration } =
      current;
    const readGeneration = current.readGeneration;
    if (!workspacePath) return false;
    if (current.pluginService && current.pluginService !== pluginService) return false;
    if (typeof pluginService.updatePluginMarketplace !== "function") return false;
    const isCurrentContext = (): boolean => {
      const state = get();
      return state.contextGeneration === contextGeneration && state.pluginService === pluginService;
    };
    const target = toWorkspaceTarget({ workspacePath, workspaceIdentity, remoteSessionId });
    try {
      const result = await pluginService.updatePluginMarketplace({
        ...target,
        marketplace,
      });
      const blockingDiagnostic = result?.diagnostics?.find(
        (diagnostic) => diagnostic.severity === "error",
      );
      if (blockingDiagnostic) {
        // 静默自动刷新遇到错误直接放弃回写，既不覆盖可见错误态，也不触发多余列表重拉。
        logger.warn("[plugins] auto marketplace refresh failed", {
          marketplace,
          message: blockingDiagnostic.message,
        });
        return false;
      }
      if (!isCurrentContext()) return false;
      // 静默回填最新目录快照：不递增 readGeneration，避免打断并发的用户 describePlugin/validateSource；
      // 回读失败时仅记 warn，绝不覆盖界面已有错误态或清掉当前列表。
      const [listResult, overviewResult] = await Promise.all([
        pluginService.listPlugins({
          ...target,
          ...(configScope ? { configScope } : {}),
        }),
        readPluginsOverview(pluginService, {
          ...target,
          ...(configScope ? { configScope } : {}),
        }),
      ]);
      // 静默回填与显式写共用同一份读链路：来源状态一起更新；写入推进读取代次后
      // 这次静默结果已过期，直接丢弃，避免旧目录覆盖刚提交的开关。
      if (!isCurrentContext() || get().readGeneration !== readGeneration) return false;
      const overview = overviewResult.overview;
      set({
        plugins: listResult.plugins,
        marketplaces: overview.marketplaces,
        marketplaceSources: overviewResult.marketplaceSources,
        marketplaceAvailabilityKnown: true,
        availablePlugins: overview.availablePlugins,
        installedPlugins: overview.installedPlugins,
        restorableBuiltins: overview.restorableBuiltins,
        diagnostics: [...listResult.diagnostics, ...overview.diagnostics],
        loading: false,
      });
      return true;
    } catch (error) {
      logger.warn("[plugins] auto marketplace refresh failed", {
        marketplace,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  },

  async removeMarketplace(marketplace, pluginService) {
    await runWorkspaceOperation(
      set,
      get,
      pluginService,
      `marketplace:remove:${marketplace}`,
      async (workspace) => {
        await pluginService.removePluginMarketplace({
          ...workspace,
          marketplace,
        });
      },
    );
  },

  async installPlugin(
    pluginName,
    marketplace,
    pluginService,
    scope = "user",
    review,
    protocolVersion,
  ) {
    let installed: ZCodePluginsInstallResult | null = null;
    const succeeded = await runWorkspaceOperation(
      set,
      get,
      pluginService,
      `plugin:install:${pluginName}@${marketplace}`,
      async (workspace) => {
        const result = await pluginService.installPlugin({
          ...workspace,
          ...(protocolVersion ? { protocolVersion } : {}),
          ...(review ? { review } : {}),
          pluginName,
          marketplace,
          scope,
        });
        // CLI 为了保留结构化诊断，安装失败会返回成功的 RPC envelope，
        // 并把实际错误放进 diagnostics。旧 UI 忽略返回值后继续刷新，看起来像按钮无响应，
        // 也没有错误和重试入口；这里将 error diagnostic 收敛到既有 operation 错误态。
        throwForErrorDiagnostic(result.diagnostics);
        installed = result;
      },
    );
    // 授权必须用这次安装实际落盘的实例身份：上下文已换绑时不把结果交给调用方。
    return succeeded ? installed : null;
  },

  async installLocalPlugin(path, pluginService, review, protocolVersion) {
    // 复用 install 的诊断契约：Host 校验失败时以 diagnostics 回包，不能当成安装成功。
    // 成功后 runWorkspaceOperation 用调用时捕获的 workspace/service 重读库存，
    // 迟到回执不会写进另一个 Host 的列表。
    let installed: ZCodePluginsInstallResult | null = null;
    const succeeded = await runWorkspaceOperation(
      set,
      get,
      pluginService,
      `plugin:install-local:${path}`,
      async (workspace) => {
        const result = await pluginService.installLocalPlugin({
          ...workspace,
          ...(protocolVersion ? { protocolVersion } : {}),
          ...(review ? { review } : {}),
          path,
        });
        throwForErrorDiagnostic(result.diagnostics);
        installed = result;
      },
    );
    return succeeded ? installed : null;
  },

  async previewPluginInstall(pluginName, marketplace, pluginService, scope = "user") {
    return previewInstall(set, get, pluginService, {
      kind: "marketplace",
      marketplace,
      pluginName,
      scope,
    });
  },

  async previewLocalPluginInstall(path, pluginService) {
    return previewInstall(set, get, pluginService, { kind: "local", path });
  },

  async commitPluginInstallReview(choice, pluginService) {
    return commitInstallReview(set, get, pluginService, choice);
  },

  cancelPluginInstallReview(expectedReview) {
    discardInstallReview(set, get, expectedReview);
  },

  async uninstallPlugin(pluginId, pluginService, removeCache = true, keepData = false) {
    return runWorkspaceOperation(
      set,
      get,
      pluginService,
      `plugin:uninstall:${pluginId}`,
      async (workspace) => {
        const result = await pluginService.uninstallPlugin({
          ...workspace,
          pluginId,
          removeCache,
          // 只在勾选时附加字段：旧 Host 的严格 schema 会拒绝不认识的键。
          ...(keepData ? { keepData: true } : {}),
        });
        throwForErrorDiagnostic(result.diagnostics);
      },
    );
  },

  async updatePlugin(pluginId, pluginService) {
    await runWorkspaceOperation(
      set,
      get,
      pluginService,
      `plugin:update:${pluginId}`,
      async (workspace) => {
        const result = await pluginService.updatePlugin({ ...workspace, pluginId });
        // update 与 install 共享同一诊断式失败契约。抛入 runWorkspaceOperation 后不会
        // 覆盖当前 overview，因此旧版本和 update badge 会一直保留到用户重试成功。
        throwForErrorDiagnostic(result.diagnostics);
      },
    );
  },

  async restoreBuiltin(pluginId, pluginService) {
    await runWorkspaceOperation(
      set,
      get,
      pluginService,
      `plugin:restore:${pluginId}`,
      async (workspace) => {
        await pluginService.restoreBuiltinPlugin({ ...workspace, pluginId });
      },
    );
  },

  async configurePlugin(
    pluginId,
    options,
    pluginService,
    scope = "user",
    clearOptionKeys = [],
    credentialOptionKeys = [],
    settingsPage,
  ) {
    if (settingsPage) {
      const state = get();
      const { workspace } = settingsPage.target;
      if (state.contextGeneration !== settingsPage.contextGeneration || state.configScope !== scope ||
          state.workspacePath !== workspace.workspacePath ||
          state.workspaceIdentity !== (workspace.workspaceIdentity?.trim() || null) || state.remoteSessionId) return false;
    }
    return await runWorkspaceOperation(
      set,
      get,
      pluginService,
      `plugin:configure:${pluginId}`,
      async (workspace) => {
        try {
          if (settingsPage) {
            const receipt = await settingsPage.service.control({
              ...settingsPage.target,
              kind: "configureSettingsPage",
              scope,
              options,
              ...(credentialOptionKeys.length > 0 ? { credentialOptionKeys } : {}),
              ...(clearOptionKeys.length > 0 ? { clearOptionKeys } : {}),
            });
            if (receipt.status !== "saved") throw new Error("Plugin configuration save failed");
            return;
          }
          await pluginService.configurePlugin({
            ...workspace,
            pluginId,
            options,
            scope,
            ...(credentialOptionKeys.length > 0 ? { credentialOptionKeys } : {}),
            ...(clearOptionKeys.length > 0 ? { clearOptionKeys } : {}),
          });
        } catch {
          // 插件配置含凭据；旧宿主的错误可能回显输入，不能进入界面或日志。
          throw new Error("Plugin configuration save failed");
        }
      },
    );
  },

  async resetPluginConfig(pluginId, pluginService, scope = "workspace") {
    return await runWorkspaceOperation(
      set,
      get,
      pluginService,
      `plugin:reset-config:${pluginId}`,
      async (workspace) => {
        await pluginService.resetPluginConfig({
          ...workspace,
          pluginId,
          scope,
        });
      },
    );
  },

  async validateSource(source, pluginService) {
    const current = get();
    const { workspacePath, workspaceIdentity, remoteSessionId, contextGeneration, readGeneration } =
      current;
    if (!workspacePath) return;
    if (current.pluginService && current.pluginService !== pluginService) {
      logger.warn("[plugins] reject validate from stale service binding", { source });
      return;
    }
    const operationId = `marketplace:validate:${source}`;
    const operationToken = beginStoreOperation(set, get, operationId);
    // 校验回执也必须按启动时的目标与读取代次检查，迟到结果不能写进新目标的 diagnostics。
    const isCurrentRead = (): boolean => {
      const state = get();
      return (
        state.contextGeneration === contextGeneration &&
        state.readGeneration === readGeneration &&
        state.pluginService === pluginService
      );
    };
    try {
      const result = await pluginService.validatePlugin({
        ...toWorkspaceTarget({ workspacePath, workspaceIdentity, remoteSessionId }),
        source,
      });
      if (!isCurrentRead()) return;
      set({ diagnostics: result.diagnostics });
    } catch (error) {
      logger.error("[plugins] validate source failed", { source, error: toMessage(error) });
      if (!isCurrentRead()) return;
      set({ error: toMessage(error), lastFailedPluginId: null });
    } finally {
      endStoreOperation(set, get, operationToken);
    }
  },

  async setEnabled(pluginId, enabled, pluginService, scope = "user") {
    return setPluginEnabledOptimistically(set, get, pluginId, enabled, pluginService, scope);
  },

  async describePlugin(pluginId, pluginName, marketplace, pluginService, force = false) {
    const current = get();
    const {
      workspacePath,
      workspaceIdentity,
      remoteSessionId,
      describeCache,
      contextGeneration,
      readGeneration,
    } = current;
    if (!workspacePath) return;
    if (current.pluginService && current.pluginService !== pluginService) {
      logger.warn("[plugins] reject describe from stale service binding", { pluginId });
      return;
    }
    const cached = describeCache[pluginId];
    // 已加载或正在加载时命中缓存，不重复请求；force 时强制重试。
    if (!force && cached && cached.status !== "error") return;
    const loadingEntry: PluginDescribeEntry = { status: "loading" };
    set({
      describeCache: { ...get().describeCache, [pluginId]: loadingEntry },
    });
    const isCurrentRead = (): boolean => {
      const state = get();
      return (
        state.contextGeneration === contextGeneration &&
        state.readGeneration === readGeneration &&
        state.pluginService === pluginService
      );
    };
    // 迟到 describe 不能写进新目标的缓存；同时只清理自己留下的 loading 占位，
    // 避免把后来重试的条目误删或让缓存永远停在 loading。
    const dropStalePlaceholder = (): void => {
      if (get().describeCache[pluginId] !== loadingEntry) return;
      const nextCache = { ...get().describeCache };
      delete nextCache[pluginId];
      set({ describeCache: nextCache });
    };
    try {
      const data = await pluginService.describePlugin({
        ...toWorkspaceTarget({ workspacePath, workspaceIdentity, remoteSessionId }),
        marketplace,
        pluginName,
      });
      if (!isCurrentRead()) {
        dropStalePlaceholder();
        return;
      }
      const blockingDiagnostic = data.diagnostics?.find(
        (diagnostic) => diagnostic.severity === "error",
      );
      if (data.components.length === 0 && blockingDiagnostic) {
        // CLI 的 describe 对不可解析来源采用 diagnostics 回包而非 RPC reject。
        // 旧 UI 把该回包缓存为 loaded，详情只显示空白且永远没有重试入口；这里将无组件的
        // error diagnostic 映射成可恢复错误态，同时保留正常的部分成功回包。
        set({
          describeCache: {
            ...get().describeCache,
            [pluginId]: { status: "error", error: blockingDiagnostic.message },
          },
        });
        return;
      }
      set({
        describeCache: {
          ...get().describeCache,
          [pluginId]: { status: "loaded", data },
        },
      });
    } catch (error) {
      logger.error("[plugins] describe failed", {
        pluginId,
        marketplace,
        error: toMessage(error),
      });
      if (!isCurrentRead()) {
        dropStalePlaceholder();
        return;
      }
      set({
        describeCache: {
          ...get().describeCache,
          [pluginId]: { status: "error", error: toMessage(error) },
        },
      });
    }
  },
}));
