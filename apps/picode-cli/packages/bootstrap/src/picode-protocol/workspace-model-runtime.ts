import { sessionConfigOwner, sessionSelection } from "./session-config.js";
import { legacyApp } from "./session-owner.js";
/* eslint-disable max-lines -- workspace 模型协议与兼容请求处理仍集中在本文件。 */
import { createInMemorySessionEventStore } from "@picode/adapters/storage";
import type { ModelSelection } from "@picode/contracts";
import {
  checkPiPluginUpdates,
  forgetPiPluginUpdate,
  installPiPlugin,
  removePiPlugin,
  listPiCatalog,
  listPiPluginConfigs,
  listPiPlugins,
  mutatePiCatalog,
  piPluginUpdateCacheKey,
  probePiPluginInstallTools,
  readPiPluginUpdateView,
  savePiPluginUpdateCheck,
  searchPiPackageCatalog,
  setPiPluginEnabled,
  subscribePiModelCatalogChanges,
  updatePiPlugin,
  workspaceKey,
  writePiPluginConfig,
} from "@picode/pi-host";
import {
  ZCODE_WORKSPACE_IDENTITY_ENV,
  zcodePiModelCatalogChangedNotificationSchema,
  zcodePiModelsMutateParamsSchema,
  zcodePiPluginsParamsSchema,
  zcodeProtocolNotifications,
  zcodeProviderTestModelConnectivityParamsSchema,
  zcodeWorkspaceReadPresentationParamsSchema,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import type { ZCodeApp, ZCodeAppOptions } from "../app/types.js";
import { listProtocolSlashCommands, livePiSlashCommands } from "./slash-commands.js";
import {
  parseParams,
  type ZCodeProtocolAgentServerContext,
  type ZCodeProtocolSessionRecord,
} from "./server-types.js";
import { runSessionModelConfigMutation } from "../picode-protocol-v4/model-config-mutation.js";
import { createProviderRuntimeHeadersPort } from "./provider-runtime-headers.js";

export async function readWorkspacePresentation(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(zcodeWorkspaceReadPresentationParamsSchema, rawParams);
  // 配置型虚拟模型通过插件入口选择，不作为普通模型列出。
  const catalog = await listPiCatalog({
    selectableOnly: true,
    refreshAvailability: true,
    extensionCwd: params.workspace.workspacePath,
  }).catch(() => null);
  return {
    workspace: params.workspace,
    mode: "build" as const,
    slashCommands: await listProtocolSlashCommands({
      env: context.deps.env,
      logger: context.logger,
      workingDirectory: params.workspace.workspacePath,
      ...livePiSlashCommands(context.sessions.values(), params.workspace.workspacePath),
    }),
    ...(catalog
      ? {
          models: catalog.models,
          ...(catalog.defaultProvider ? { defaultProvider: catalog.defaultProvider } : {}),
          ...(catalog.defaultModel ? { defaultModel: catalog.defaultModel } : {}),
          ...(catalog.defaultThought ? { defaultThought: catalog.defaultThought } : {}),
        }
      : {}),
  };
}

export function createPiModelCatalogNotificationBridge(
  context: Pick<ZCodeProtocolAgentServerContext, "deps" | "notify">,
): () => void {
  let catalogSeq = 0;
  let disposed = false;
  let inFlight = false;
  let pending = false;

  const push = async () => {
    if (disposed) return;
    if (inFlight) {
      pending = true;
      return;
    }
    inFlight = true;
    try {
      do {
        pending = false;
        const catalog = await listPiCatalog({ refreshAvailability: false, selectableOnly: true }).catch(() => null);
        if (disposed || !catalog) continue;
        const workspacePath = context.deps.cwd || process.cwd();
        const workspaceIdentity =
          (context.deps.env ?? process.env)[ZCODE_WORKSPACE_IDENTITY_ENV]?.trim() || undefined;
        const workspace = {
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          workspaceKey: workspaceKey(workspaceIdentity, workspacePath),
        };
        catalogSeq += 1;
        const payload = zcodePiModelCatalogChangedNotificationSchema.safeParse({
          workspace,
          catalogSeq,
          models: catalog.models,
          ...(catalog.defaultProvider ? { defaultProvider: catalog.defaultProvider } : {}),
          ...(catalog.defaultModel ? { defaultModel: catalog.defaultModel } : {}),
          ...(catalog.defaultThought ? { defaultThought: catalog.defaultThought } : {}),
        });
        if (payload.success) {
          context.notify({
            method: zcodeProtocolNotifications.piModelCatalogChanged,
            params: payload.data,
          });
        }
      } while (pending && !disposed);
    } finally {
      inFlight = false;
    }
  };

  const unsubscribe = subscribePiModelCatalogChanges(() => {
    void push();
  });

  return () => {
    disposed = true;
    unsubscribe();
  };
}

export async function mutatePiModels(rawParams: unknown) {
  const params = parseParams(zcodePiModelsMutateParamsSchema, rawParams);
  return mutatePiCatalog({
    action: params.action,
    ...(params.workspace?.workspacePath ? { extensionCwd: params.workspace.workspacePath } : {}),
    ...(params.provider ? { provider: params.provider } : {}),
    ...(params.providerId ? { providerId: params.providerId } : {}),
    ...(params.defaultProvider ? { defaultProvider: params.defaultProvider } : {}),
    ...(params.defaultModel ? { defaultModel: params.defaultModel } : {}),
    ...(params.defaultThought !== undefined ? { defaultThought: params.defaultThought } : {}),
    ...(params.titleSummaryEnabled !== undefined
      ? { titleSummaryEnabled: params.titleSummaryEnabled }
      : {}),
    ...(params.titleSummaryProvider !== undefined
      ? { titleSummaryProvider: params.titleSummaryProvider }
      : {}),
    ...(params.titleSummaryModel !== undefined
      ? { titleSummaryModel: params.titleSummaryModel }
      : {}),
    ...(params.compactionProvider !== undefined
      ? { compactionProvider: params.compactionProvider }
      : {}),
    ...(params.compactionModel !== undefined ? { compactionModel: params.compactionModel } : {}),
  });
}

export async function mutatePiPlugins(rawParams: unknown) {
  const params = parseParams(zcodePiPluginsParamsSchema, rawParams);
  const cwd = params.workspace?.workspacePath || process.cwd();
  if (params.action === "prerequisites") {
    return { plugins: [], tools: await probePiPluginInstallTools(cwd) };
  }
  const cacheKey = piPluginUpdateCacheKey(cwd, params.workspace?.workspaceIdentity);
  if (params.action === "setEnabled") {
    if (!params.id || params.enabled === undefined) {
      throw new Error("Pi plugin toggle requires id and enabled");
    }
    await setPiPluginEnabled(cwd, params.id, params.enabled);
  } else if (params.action === "writeConfig") {
    if (!params.id || !params.values) throw new Error("Pi plugin config requires id and values");
    await writePiPluginConfig(params.id, params.values);
  } else if (params.action === "update") {
    if (!params.id) throw new Error("Pi plugin update requires id");
    await updatePiPlugin(cwd, params.id);
    await forgetPiPluginUpdate(cacheKey, params.id);
  } else if (params.action === "install") {
    if (!params.source) throw new Error("Pi plugin install requires source");
    await installPiPlugin(cwd, params.source, params.scope ?? "user");
  } else if (params.action === "remove") {
    if (!params.id) throw new Error("Pi plugin remove requires id");
    await removePiPlugin(cwd, params.id);
    await forgetPiPluginUpdate(cacheKey, params.id);
  }
  const catalog =
    params.action === "search"
      ? await searchPiPackageCatalog(params.query ?? "", params.from ?? 0, fetch, {
          ...(params.kind ? { kind: params.kind } : {}),
          ...(params.sort ? { sort: params.sort } : {}),
        })
      : undefined;
  const cached =
    params.action === "checkUpdates"
      ? await saveCheckedUpdates(cacheKey, cwd)
      : await readPiPluginUpdateView(cacheKey);
  return {
    plugins: await listPiPlugins(cwd),
    configs: await listPiPluginConfigs(),
    ...(cached
      ? {
          updates: cached.updates,
          ...(cached.checkedAt !== undefined ? { updatesCheckedAt: cached.checkedAt } : {}),
        }
      : {}),
    ...(catalog ? { catalog } : {}),
  };
}

async function saveCheckedUpdates(cacheKey: string, cwd: string) {
  // 开始时间必须取在网络检查之前，更新发生在检查期间才不会被旧结果写回。
  const startedAt = Date.now();
  return savePiPluginUpdateCheck(cacheKey, await checkPiPluginUpdates(cwd), startedAt);
}

export async function testProviderModelConnectivity(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
) {
  const params = parseParams(zcodeProviderTestModelConnectivityParamsSchema, rawParams);
  // 旧 Personal Config 跨进程 watcher 可能永久漏掉原子写事件；连接测试若不先
  // 主动刷新，会反复查询旧 Registry。这里复用正式 Registry refresh，不旁路创建配置事实。
  await context.deps.refreshProviderRegistry?.("provider-connectivity");
  const active = Array.from(context.sessions.values()).find(
    (record) => record.workspace.workspaceKey === params.workspace.workspaceKey,
  );
  const app =
    active?.app ??
    (await createWorkspaceZCodeApp(context, params.workspace, {
      env: context.deps.env,
      eventStore: createInMemorySessionEventStore(),
      runtimeConfig: { workingDirectory: params.workspace.workspacePath },
      sessionStore: context.deps.sessionStore,
      version: context.deps.version,
    }));
  try {
    await app.testModelConnectivity(
      { selection: params.selection as ModelSelection },
      { abortSignal },
    );
    return { success: true as const };
  } finally {
    if (active?.app !== app) await app.close?.();
  }
}

export async function createWorkspaceZCodeApp(
  context: ZCodeProtocolAgentServerContext,
  workspace: ZCodeWorkspaceRef,
  options: Omit<ZCodeAppOptions, "providerRegistry">,
): Promise<ZCodeApp> {
  const providerRuntimeHeadersPort =
    options.providerRuntimeHeadersPort ?? createProviderRuntimeHeadersPort(context, workspace);
  return context.deps.createZCodeApp({
    ...options,
    platform: context.deps.platform,
    providerRuntimeHeadersPort,
    runtimeConfig: {
      ...options.runtimeConfig,
      // createZCodeApp 会把 workingDirectory 规范化为执行 cwd。把协议入口的
      // workspacePath 单独注入 runtime，session 持久化才能保留本地 workspaceKey 的路径表示。
      workspacePath: workspace.workspacePath,
      // 远端 session 是 shared-host CUA 的第二层隔离边界：不能只传 workspacePath/identity，
      // 否则同一远端 workspace 的不同 attachment 会复用 Accessibility frame/action 状态。
      // 放在这个 helper 里而不是各调用点，是为了两条 session 创建路径都拿到同一份隔离键。
      ...(workspace.remoteSessionId ? { remoteSessionId: workspace.remoteSessionId } : {}),
      ...(workspace.workspaceIdentity
        ? {
            memory: {
              ...options.runtimeConfig?.memory,
              workspaceIdentity: workspace.workspaceIdentity,
            },
          }
        : {}),
      // Electron/Protocol 主会话之前没有像 CLI/TUI 那样显式开启模型流式，
      // 导致主 turn 退回 generateText 非流式请求，遇到返回 SSE 的兼容端点会按 JSON 解析失败。
      modelStreaming: options.runtimeConfig?.modelStreaming ?? "on",
    },
  });
}

export function hasSessionModelProvider(
  _context: ZCodeProtocolAgentServerContext,
  record: ZCodeProtocolSessionRecord,
  providerId: string,
): boolean {
  if (record.hosted)
    return record.hosted.listModels().some((model) => model.providerId === providerId);
  return legacyApp(record)
    .listModels()
    .some((model) => model.ref.providerId === providerId);
}

async function ensureSessionModelAvailableUnlocked(
  context: ZCodeProtocolAgentServerContext,
  record: ZCodeProtocolSessionRecord,
): Promise<boolean> {
  // 存量模型失效时不能静默改成 Registry 第一项覆盖用户选择；失效选择保持未绑定，
  // 由恢复/Composer 的选择校验和首发门禁处理；这里不能再写入另一份默认模型事实。
  // 保留该过渡入口是为了让旧协议调用方平稳退场。
  void context;
  void record;
  return false;
}

export async function ensureSessionModelAvailable(
  context: ZCodeProtocolAgentServerContext,
  record: ZCodeProtocolSessionRecord,
): Promise<boolean> {
  return runSessionModelConfigMutation(sessionConfigOwner(record), () =>
    ensureSessionModelAvailableUnlocked(context, record),
  );
}

export function resolveSessionModelContextWindow(
  _context: ZCodeProtocolAgentServerContext,
  record: ZCodeProtocolSessionRecord,
): number | undefined {
  // 缺档位会让恢复选择暂不绑定 Runtime，但模型身份仍可只读查询容量，不能伪造 20 万。
  if (record.hosted) return record.hosted.projector.getSnapshot().usage.contextWindow?.maxTokens;
  const selection = sessionSelection(record) ?? record.restoredModelSelection;
  const value = selection && legacyApp(record).getModelOption?.(selection)?.contextWindow;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
