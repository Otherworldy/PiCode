import { sshChatRequestSchema } from "@picode/shared/picode-protocol-v4";
import {WorkspacePluginActivation} from "./native-plugin-workspace-activation.js";
import { ensureAppDataDir } from "@picode/shared/node";
import { querySessionDebug } from "./session-debug.js";
import { resolveZCodeCustomCommandPrompt } from "../custom-command-prompt.js";
import {
  NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS,
  zcodeProtocolMethods,
  zcodeNativePluginDirectoryChangedParamsSchema,
  zcodeNativePluginAutomationReadResultSchema,
  zcodeNativePluginWorkspaceChangesParamsSchema,
  zcodeNativePluginWorkspaceChangesResultSchema,
  prefixChangesReply,manualActionReply,pluginDomainRoutesResult,zcodeNativePluginWorkspaceGitParamsSchema,
  zcodeNativePluginWorkspaceFilesParamsSchema,
  zcodeNativePluginWorkspaceFilesResultSchema,
  zcodeNativePluginWorkspaceGitResultSchema,
  zcodeNativePluginWorkspaceTaskReadParamsSchema,
  zcodeNativePluginSessionListParamsSchema,
  zcodeNativePluginSessionListResultSchema,
  zcodeWorkspaceCancelGenerateTextParamsSchema,
  zcodeWorkspaceHookTrustGrantParamsSchema,
} from "@picode/shared";
import type {
  BrowserControlPort,
  CollaborationMode,
  McpElicitationRequest,
  McpElicitationResult,
  McpServerConfig,
  McpServerNotification,
  SessionId,
} from "@picode/contracts";
import type { ConversationRow } from "@picode/shared/picode-protocol-v4";
import { InMemoryWorkspaceHookPolicyProvider, PermissionService } from "@picode/core";
import { requestMcpElicitation } from "./interaction-broker.js";
import {
  V4_METHODS,
  V4_NOTIFICATIONS,
  parseConversationTopic,
  parseSessionsIndexTopic,
  parseWorkspaceConfigTopic,
  v4ConversationSessionFilePathParamsSchema,
} from "@picode/shared/picode-protocol-v4";
import type {
  ZCodeProtocolError,
  ZCodeProtocolMessage,
  ZCodeProtocolMethod,
  ZCodeProtocolNotification,
  ZCodeProtocolRequest,
  ZCodeProtocolRequestId,
  ZCodeProtocolResponse,
} from "@picode/shared";
import {
  cancelBackgroundTask,
  closeSession,
  deleteStoredSession,
  compactSession,
  createSession,
  forkSession,
  generateWorkspaceText,
  getTaskTokenUsage,
  getUsageStats,
  listSessions,
  listSessionSubagents,
  readEvents,
  readMessages,
  readSession,
  resumeSession,
  sendPrompt,
  setMode,
  setModel,
  setThoughtLevel,
  stopSession,
  subscribeSession,
} from "./server-operations.js";
import { listChildProcesses } from "./process-child-processes.js";
import { ProtocolRuntimeResources } from "./runtime-resources.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import { createProtocolPiProviderAuth } from "./pi-provider-auth.js";
import {
  createProtocolNativePluginAttachment,
  isUnsupportedNativePluginScope,
} from "./native-plugin-attachment.js";
import {
  createProtocolNativePluginGui,
  type NativePluginGuiProtocolOptions,
} from "./native-plugin-gui.js";
import { sessionStatusSource } from "./native-plugin-session-status.js";
import { readSessionAttachment } from "./session-files.js";
import { dispatchNativePluginHistory } from "../picode-protocol-v4/native-plugin-history-dispatch.js";
import { createNativePluginHistoryUpdates } from "./native-plugin-history-updates.js";
import { dispatchNativePluginSessionSelection } from "../picode-protocol-v4/native-plugin-session-selection.js";
import { dispatchNativePluginContent } from "../picode-protocol-v4/native-plugin-content-dispatch.js";
import { createSessionContentSource } from "../picode-protocol-v4/plugin-session-content-source.js";
import { PluginSessionHistoryError } from "../picode-protocol-v4/plugin-session-history.js";
import { createProtocolNativePluginPage } from "./native-plugin-page.js";
import { createProtocolNativePluginPlatformSelection } from "./native-plugin-platform-selection.js";
import {
  createNativePluginProjectsPageReader,
  createNativePluginProjectsReader,
} from "./native-plugin-projects.js";
import { createNativePluginHostPreferencesReader } from "./native-plugin-host-preferences.js";
import { summarizeSessionTitle } from "./session-title-summary.js";
import {
  createPiModelCatalogNotificationBridge,
  mutatePiModels,
  mutatePiPlugins,
  readWorkspacePresentation,
  testProviderModelConnectivity,
} from "./workspace-model-runtime.js";
import { getSkillReferenceCatalog } from "./skill-reference-catalog.js";
import { getAgentToolCatalog } from "./agent-tool-catalog.js";
import { listMcpServers } from "./mcp.js";
import {
  callMcpUiTool,
  sampleMcpUi,
  cancelMcpUiSampling,
  cancelMcpUiToolCall,
  listMcpUiResourceTemplates,
  listMcpUiResources,
  claimMcpUiAppToolCall,
  registerMcpUiAppTools,
  resolveMcpUiAppToolCall,
  unregisterMcpUiAppTools,
  readMcpUiResource,
  readMcpUiResourceForUi,
  routeMcpServerNotification,
  subscribeMcpUiResource,
  unsubscribeMcpUiResource,
} from "./mcp-ui/index.js";
import { listPluginUiSurfaces } from "./plugin-ui-surfaces.js";
import {
  addPluginMarketplace,
  configurePlugin,
  describePlugin,
  getPluginCapabilities,
  getPluginsOverview,
  getPluginsOverviewWithSources,
  setPluginMarketplaceSourceEnabled,
  grantPluginCapabilitiesCommand,
  installLocalPlugin,
  installPlugin,
  listPlugins,
  removePluginMarketplace,
  resetPluginConfig,
  restoreBuiltinPlugin,
  revokePluginCapabilitiesCommand,
  setPluginEnabled,
  uninstallPlugin,
  updatePlugin,
  updatePluginMarketplace,
  validatePlugin,
} from "./plugins.js";
import { getPluginReferenceCatalog } from "./plugin-reference-catalog.js";
import { updateInteractionPreferences } from "./interaction-preferences.js";
import { updateAccountProviderConfig } from "./account-provider-config.js";
import { updateModelIoPreferences } from "./model-io-preferences.js";
import { updateOffPeakToolPolicy } from "./off-peak-tool-policy.js";
import { grantWorkspaceHookTrustForProtocol } from "./workspace-hook-trust.js";
import {
  V4InteractionRegistry,
  resolveV4InteractionRegistryOptionsFromEnv,
} from "../picode-protocol-v4/interaction-registry.js";
import { PluginSessionExecutions } from "./native-plugin-session-executions.js";
import { sessionExecutionPorts } from "./native-plugin-execution-ports.js";
import { createConversationV4Gateway } from "./v4-bridge.js";
import { createSessionResidentPoolHost } from "./session-residency.js";
import {
  DEFAULT_SESSION_RESIDENT_HIGH_WATER_COUNT,
  SessionResidentPool,
} from "./session-resident-pool.js";
import { createProtocolBrowserControlBroker } from "./browser-control-broker.js";
import {
  createProtocolLogger,
  isErrorResponse,
  isNotification,
  isRequest,
  isResponse,
  ProtocolRequestError,
  type ParamsSchema,
  parseParams,
  toProtocolError,
  type ZCodeProtocolClientRequestOptions,
  type ZCodeProtocolAgentDependencies,
  type ZCodeProtocolAgentServerContext,
  type ZCodeProtocolSessionRecord,
} from "./server-types.js";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createProductionPiProviderAuth,
  createSdkSessionFactory,
  ensurePiSdk,
  getPiSdkStatus,
  HostSessionRegistry,
  mapPiToolName,
  NativePluginModelCompletionGate,
  PluginGuiHub,
  requestDiagnosticLogLevel,
  type NativePluginBinding,
} from "@picode/pi-host";
import {
  createPiCapabilityPorts,
  hostBrowserSkillPaths,
  nativePluginSkillPaths,
  piRuntimeMcpServers,
} from "./pi-capabilities.js";
import { createInMemorySessionEventStore } from "@picode/contracts";

export type { ZCodeProtocolAgentDependencies, ZCodeProtocolSessionRecord };

import { closeMcpUiInstance, openMcpUiInstance, validateMcpUiInstance } from "./mcp-ui/index.js";
const MAX_CLIENT_REQUEST_REANNOUNCE_INTERVAL_MS = 10_000;
/** `requestClient` 在帧发出之前就失败的两个稳定码里的「没有已连接客户端」。 */
const CLIENT_REQUEST_NOT_ATTACHED_CODE = -32020;

type ZCodeProtocolOutboundMessage = ZCodeProtocolNotification | ZCodeProtocolRequest;

/**
 * Trust store 落盘后各 session 的 coordinator
 * 内存镜像（仅创建时 load）不会自动更新，已信任 Hook 继续被拒、banner pendingCount
 * 停留旧值。pretrust 授权成功后按 workspaceKey 通知所有匹配的活跃 session 重载。
 * 独立导出为纯调度函数（不触网、不发事件），便于回归测试直接构造 sessions Map。
 */
async function notifyWorkspaceHookTrustGrantSessions(input: {
  grantedWorkspaceKey?: string;
  sessions: Map<string, ZCodeProtocolSessionRecord>;
}): Promise<void> {
  if (!input.grantedWorkspaceKey) return;
  await Promise.all(
    [...input.sessions.values()]
      .filter((record) => record.workspace.workspaceKey === input.grantedWorkspaceKey)
      .flatMap((record) => (record.app ? [record.app.reloadWorkspaceHookTrust()] : [])),
  );
}

function collectResidencySessionIds(params: unknown): string[] {
  if (!params || typeof params !== "object") return [];
  const candidate = params as {
    commands?: unknown;
    sessionId?: unknown;
    topic?: unknown;
  };
  const sessionIds = new Set<string>();
  if (typeof candidate.sessionId === "string" && candidate.sessionId.length > 0) {
    sessionIds.add(candidate.sessionId);
  }
  if (typeof candidate.topic === "string") {
    const topicSessionId = parseConversationTopic(candidate.topic);
    if (topicSessionId) sessionIds.add(topicSessionId);
  }
  if (Array.isArray(candidate.commands)) {
    for (const command of candidate.commands) {
      if (!command || typeof command !== "object") continue;
      const sessionId = (command as { sessionId?: unknown }).sessionId;
      if (typeof sessionId === "string" && sessionId.length > 0) {
        sessionIds.add(sessionId);
      }
    }
  }
  return [...sessionIds];
}

function getOperationId(params: unknown): string | undefined {
  if (!params || typeof params !== "object") return undefined;
  const operationId = (params as { operationId?: unknown }).operationId;
  return typeof operationId === "string" && operationId.trim().length > 0
    ? operationId.trim()
    : undefined;
}

interface ZCodeProtocolPostResponseBatch {
  readonly messages: readonly ZCodeProtocolOutboundMessage[];
  commit(): boolean;
}

interface PendingClientRequest<T> {
  method: string;
  reject: (error: Error) => void;
  resolve: (value: T) => void;
  resultSchema: ParamsSchema<T>;
  requestKeys: Set<string>;
  signal?: AbortSignal;
  timeout?: ReturnType<typeof setTimeout>;
  reannounceTimer?: ReturnType<typeof setTimeout>;
  abortHandler?: () => void;
}

export class ZCodeProtocolAgentServer {
  private readonly runtimeResources: ProtocolRuntimeResources;
  private shutdownPromise?: Promise<void>;
  readonly browserControlPort: BrowserControlPort;
  /**
   * 官方 MCP 身份头端口所需的最小上下文。
   * MCP 连接池的构造早于 server，需要在 server 就绪后回填闭包持有的引用——
   * 与 v4Gateway 同样的构造顺序收口方式。只暴露 requestClient，不外泄整个 context。
   */
  /** MCP server 发起的 elicitation/create → 用户提问。 */
  requestMcpElicitation(
    request: McpElicitationRequest,
    options?: { signal?: AbortSignal },
  ): Promise<McpElicitationResult> {
    return requestMcpElicitation(this.context, request, options);
  }

  /** MCP server 通知 → 会话 live 事件 / agent 日志。 */
  handleMcpNotification(notification: McpServerNotification): void {
    routeMcpServerNotification(this.context, notification);
  }

  get officialMcpAuthRequestContext(): Pick<ZCodeProtocolAgentServerContext, "requestClient"> {
    return this.context;
  }

  private messageSink?: (message: ZCodeProtocolOutboundMessage) => void;
  private clientDisconnectError?: Error;
  private readonly piProviderAuth: ReturnType<typeof createProtocolPiProviderAuth>;
  private stopPiModelCatalogSync?: () => void;
  /**
   * 原生插件客户端附件：只由 Desktop Host 的私有 stdio 帧调用，不注册成 MessagePort
   * channel，Renderer 与插件页面都拿不到这个入口。
   */
  private workspaceActivation?:WorkspacePluginActivation;
  private readonly nativePluginAttachment = createProtocolNativePluginAttachment(
    () => this.context.nativePluginRuntime,
    (w,id)=>this.workspaceActivation?.opened(w,id),
  );
  private readonly pluginGuiHub = new PluginGuiHub();
  private readonly nativePluginModelGate: NativePluginModelCompletionGate;
  private readonly nativePluginGui: ReturnType<typeof createProtocolNativePluginGui>;
  private readonly nativePluginPlatformSelection: ReturnType<
    typeof createProtocolNativePluginPlatformSelection
  >;
  private pendingNativePluginHistoryReads = 0;

  private pluginHistoryRows(
    binding: NativePluginBinding,
    sessionId: SessionId,
  ): readonly ConversationRow[] | undefined {
    const record = this.context.sessions.get(sessionId);
    if (!record?.hosted || record.workspace.workspaceKey !== binding.scope.workspaceKey) {
      return undefined;
    }
    return this.context.v4Gateway?.getPluginHistoryRows(sessionId);
  }
  private resourcePorts?:import("./native-plugin-page-resources.js").PageResourcePorts;
  private readonly nativePluginPage = createProtocolNativePluginPage(
    () => this.context.nativePluginRuntime,
    {interactions:{
      calls:(key,id)=>{const r=this.context.sessions.get(id as SessionId);return r?.workspace.workspaceKey===key?r.hosted?.ui.toolInteractions:undefined;},
      save:async(key,id,input)=>{const r=this.context.sessions.get(id as SessionId);if(!r?.hosted||r.workspace.workspaceKey!==key)throw Error("missing_target");
        const {saveInteractionAsset}=await import("./session-files.js");return saveInteractionAsset(r,input);}
    },resourcePorts:()=>this.resourcePorts, getDecisionStore:()=>this.context.deps.sessionStore?.pluginDecisions, inspectRunnerAction: (page, id, kind,v) => this.nativePluginGui.inspectRunnerAction(page, id, kind,v) },
  );
  private readonly context: ZCodeProtocolAgentServerContext;
  private readonly logger;
  /** 本进程唯一的历史更新 owner（3.3 增量切面）：shutdown 时释放。 */
  private nativePluginHistoryUpdates?: import("./native-plugin-history-updates.js").NativePluginHistoryUpdates;
  private readonly pendingClientRequests = new Map<string, PendingClientRequest<unknown>>();
  private readonly workspaceGenerateTextControllers = new Map<string, AbortController>();
  /**
   * subscribe initial frame 按 JSON-RPC request id 隔离。connection 必须先 take，
   * 再写 response line，最后按数组顺序写 notification，不能靠 microtask 猜时序。
   */
  private readonly postResponseOutbox = new Map<
    ZCodeProtocolRequestId,
    ZCodeProtocolPostResponseBatch
  >();
  private nextClientRequestId = 1;

  constructor(deps: ZCodeProtocolAgentDependencies) {
    this.piProviderAuth = createProtocolPiProviderAuth(
      (params) => {
        this.messageSink?.({ method: zcodeProtocolMethods.piProviderAuthEvent, params });
      },
      () => createProductionPiProviderAuth(deps.cwd),
    );
    const historySource = deps.sessionStore;
    const listSelectionInputs = historySource?.listSessionInputs?.bind(historySource);
    const nativePluginModelGate = new NativePluginModelCompletionGate({ logger: this.logger });
    this.nativePluginModelGate = nativePluginModelGate;
    this.pluginGuiHub.onEvent((sequence, workspaceKey, event) => {
      this.messageSink?.({
        method: zcodeProtocolMethods.nativePluginGui,
        params: { sequence, workspaceKey, event },
      });
    });
    const runnerPorts: NonNullable<NativePluginGuiProtocolOptions["runnerPorts"]> = {
      modelGate: nativePluginModelGate,
      readHostPreferences: createNativePluginHostPreferencesReader({
        requestClient: (...args) => this.requestClient(...args),
      }),
      prefixChanges:(frame,signal)=>this.requestClient(zcodeProtocolMethods.nativePluginPrefixChanges,frame,prefixChangesReply,{signal,timeoutMs:5000}),
      inspectDomainRoutes:workspace=>this.requestClient(zcodeProtocolMethods.nativePluginInspectDomainRoutes,{workspace,filesChanged:true},pluginDomainRoutesResult,{timeoutMs:1500}).catch(()=>this.requestClient(zcodeProtocolMethods.nativePluginInspectDomainRoutes,{workspace},pluginDomainRoutesResult,{timeoutMs:1500}).catch(()=>({head:false,automation:false}))),
      readWorkspaceGit: async (workspace, input, signal) => {
        const params = zcodeNativePluginWorkspaceGitParamsSchema.parse({ workspace, input });
        const response = await this.requestClient(
          zcodeProtocolMethods.nativePluginReadWorkspaceGit,
          params,
          zcodeNativePluginWorkspaceGitResultSchema,
          { signal, timeoutMs: 5_000 },
        );
        if (response.status !== "available") throw new Error("Workspace Git read unavailable");
        return response.result;
      },
      readWorkspaceFiles: (workspace, input, signal) =>
        this.requestClient(
          zcodeProtocolMethods.nativePluginReadWorkspaceFiles,
          zcodeNativePluginWorkspaceFilesParamsSchema.parse({ workspace, input }),
          zcodeNativePluginWorkspaceFilesResultSchema,
          { signal, timeoutMs: 5_000 },
        ),
      workspaceChanges: (params, signal) =>
        this.requestClient(
          zcodeProtocolMethods.nativePluginWorkspaceChanges,
          zcodeNativePluginWorkspaceChangesParamsSchema.parse(params),
          zcodeNativePluginWorkspaceChangesResultSchema,
          {
            signal,
            timeoutMs:
              params.step === "next"
                ? NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS.holdMs + 5_000
                : 5_000,
          },
        ),
      readWorkspaceAutomations: (workspace, input, signal) =>
        this.requestClient(
          zcodeProtocolMethods.nativePluginReadWorkspaceAutomations,
          zcodeNativePluginWorkspaceTaskReadParamsSchema.parse({ workspace, input }),
          zcodeNativePluginAutomationReadResultSchema,
          { signal, timeoutMs: 5_000 },
        ),
      readProjects: createNativePluginProjectsReader({
        requestClient: (...args) => this.requestClient(...args),
      }),
      readProjectsPage: createNativePluginProjectsPageReader({
        requestClient: (...args) => this.requestClient(...args),
      }),
      readSessionList: (workspace, input, signal) =>
        this.requestClient(
          zcodeProtocolMethods.nativePluginReadSessionList,
          zcodeNativePluginSessionListParamsSchema.parse({ workspace, input }),
          zcodeNativePluginSessionListResultSchema,
          { signal, timeoutMs: 5_000 },
        ),
      sessionStatus: (key,id) => sessionStatusSource(this.context.sessions,key,id),
      readSessionHistory: historySource
        ? async (binding, input, signal) => {
            const authority = this.context.nativePluginRuntime?.authority;
            if (!authority || this.pendingNativePluginHistoryReads >= 2) {
              throw new Error("Session history unavailable");
            }
            this.pendingNativePluginHistoryReads += 1;
            try {
              return await dispatchNativePluginHistory(
                {
                  authority,
                  binding,
                  source: historySource,
                  signal,
                  readPiHistory: this.context.piHost?.readScopedSessionHistory.bind(
                    this.context.piHost,
                  ),
                  activeRows: (sessionId) => this.pluginHistoryRows(binding, sessionId),
                },
                input,
              );
            } catch (error) {
              if (error instanceof PluginSessionHistoryError && error.recovery) {
                return { kind: "error", code: error.code, recovery: error.recovery };
              }
              throw error;
            } finally {
              this.pendingNativePluginHistoryReads -= 1;
            }
          }
        : undefined,
      readSessionContent: historySource
        ? async (binding, input, signal) => {
            const runtime = this.context.nativePluginRuntime;
            if (!runtime) throw new Error("Native plugin content read unavailable");
            return dispatchNativePluginContent(
              {
                attachments: {
                  read: async (asset) => {
                    const record = this.context.sessions.get(asset.sessionId);
                    if (!record) throw new Error("Plugin content session is not hosted");
                    return readSessionAttachment(record, {
                      attachmentIndex: asset.attachmentIndex,
                      maxBytes: asset.maxBytes,
                      messageId: asset.messageId,
                      mime: asset.mime,
                      ref: asset.ref,
                    });
                  },
                },
                authority: runtime.authority,
                binding,
                signal,
                source: createSessionContentSource({
                  readPiTranscript: this.context.piHost?.readScopedSessionHistory.bind(
                    this.context.piHost,
                  ),
                  store: historySource,
                }),
              },
              input,
            );
          }
        : undefined,
      readSessionSelection:
        historySource && listSelectionInputs
          ? async (binding, input, signal) => {
              const authority = this.context.nativePluginRuntime?.authority;
              if (!authority || this.pendingNativePluginHistoryReads >= 2) {
                throw new Error("Session selection unavailable");
              }
              this.pendingNativePluginHistoryReads += 1;
              try {
                return await dispatchNativePluginSessionSelection(
                  {
                    activeRows: (sessionId) => this.pluginHistoryRows(binding, sessionId),
                    authority,
                    binding,
                    provenance: { listSessionInputs: listSelectionInputs },
                    readPiHistory: this.context.piHost?.readScopedSessionHistory.bind(
                      this.context.piHost,
                    ),
                    signal,
                    source: historySource,
                  },
                  input,
                );
              } finally {
                this.pendingNativePluginHistoryReads -= 1;
              }
            }
          : undefined,
      historyUpdates: {
        retain: (input) =>
          this.context.nativePluginHistoryUpdates?.retain(input) ?? Promise.resolve(undefined),
      },
    };
    this.resourcePorts={...runnerPorts,manual:p=>this.requestClient(zcodeProtocolMethods.nativePluginManualAutomation,p,manualActionReply,{timeoutMs:15000})};
    this.nativePluginGui = createProtocolNativePluginGui({
      getRuntime: () => this.context.nativePluginRuntime,
      getHub: () => this.context.pluginGuiHub,
      runnerPorts,
    });
    this.nativePluginPlatformSelection = createProtocolNativePluginPlatformSelection({
      getRuntime: () => this.context.nativePluginRuntime,
      readInstance: (query) => {
        if (query.surface !== "page") return undefined;
        return this.nativePluginPage.readSelectionInstance({
          connectionAttachmentId: query.connection.connectionAttachmentId,
          connectionGeneration: query.connection.connectionGeneration,
          instanceId: query.instanceId,
          pluginId: query.pluginId,
          surface: query.surface,
          requireOpenDeclaration: query.requireOpenDeclaration,
          workspace: query.connection.workspace,
        });
      },
    });
    this.runtimeResources = new ProtocolRuntimeResources(deps.createZCodeApp);
    const resolvedDeps = {
      ...deps,
      createZCodeApp: this.runtimeResources.create,
      // 默认 turn 窗口保留策略。
      createSessionEventStore:
        deps.createSessionEventStore ?? (() => createInMemorySessionEventStore()),
      workspaceHookPolicyProvider:
        deps.workspaceHookPolicyProvider ?? new InMemoryWorkspaceHookPolicyProvider(),
    };
    this.logger = createProtocolLogger(resolvedDeps);
    const capabilities = createPiCapabilityPorts(() => this.context);
    // 原生插件运行时授权 owner：本进程唯一，shutdown 时释放。
    // 存储根解析失败时保持不可用（fail closed），不影响无关的会话/MCP 路径。
    let nativePluginRuntime: NativePluginRuntimeAuthority | undefined;
    try {
      nativePluginRuntime = new NativePluginRuntimeAuthority({
        workspacePrepared:w=>this.workspaceActivation?.ready(w),
        env: resolvedDeps.env,
        logger: this.logger,
        storageRoot: resolveHostPluginStorageRoot({
          env: resolvedDeps.env,
          ...(resolvedDeps.cwd ? { workingDirectory: resolvedDeps.cwd } : {}),
        }),
      });
    } catch (error) {
      this.logger?.warn("native plugin runtime authority unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // 历史更新 owner（3.3 增量切面）：序号空间、授权订阅租约与背压都在它里面。
    // 没有授权 owner 时保持不可用（fail closed），不影响无关的会话/MCP 路径。
    // `activeSession` 只回活会话的工作区 key（`workspaceIdentity?.trim() || workspacePath`），
    // 不读存储、不启动 Agent，也不轮询会话表。
    const nativePluginHistoryUpdates = nativePluginRuntime
      ? createNativePluginHistoryUpdates({
          activeSession: (sessionId) => {
            const record = this.context.sessions.get(sessionId);
            return record ? { workspaceKey: record.workspace.workspaceKey } : undefined;
          },
          authority: nativePluginRuntime.authority,
        })
      : undefined;
    nativePluginRuntime?.onClose((event) => {
      if (event.kind === "grantsRevoked" || event.kind === "pluginDisabled") {
        // 共享安装代次退休时也须结束同包工具的待答；不能等用户下次点击才发现过期。
        this.context?.piHost?.recheckToolInteractions(event.pluginId);
      }
      if (event.kind === "grantsRevoked") nativePluginModelGate.abortPlugin(event.pluginId);
      else if (event.kind === "pluginDisabled") {
        nativePluginModelGate.abortPlugin(event.pluginId);
        this.context?.piHost?.revokePluginMode?.(event.pluginId, event.workspaceKey);
      } else if (event.kind === "attachment")
        nativePluginModelGate.abortAttachment(event.attachmentId);
      else if (event.kind === "session") nativePluginModelGate.abortSession(event);
      else if (event.kind === "dispose") nativePluginModelGate.abortAll();
    });
    if(nativePluginRuntime)this.workspaceActivation=new WorkspacePluginActivation(nativePluginRuntime,runnerPorts,this.logger);
    this.nativePluginHistoryUpdates = nativePluginHistoryUpdates;
    this.context = {
      ...(nativePluginHistoryUpdates ? { nativePluginHistoryUpdates } : {}),
      ...(nativePluginRuntime ? { nativePluginRuntime } : {}),
      nativePluginModelGate,
      resolvePluginContextReceipts:this.nativePluginGui.resolveContextReceipts,
      pluginGuiHub: this.pluginGuiHub,
      assertServing: () => this.runtimeResources.assertServing(),
      trackHosted: (hosted) => this.runtimeResources.trackHosted(hosted),
      runSessionCreation: (create) => this.runtimeResources.runSessionCreation(create),
      deps: resolvedDeps,
      logger: this.logger,
      appRuntimePreferences: {
        modelIoFullRetentionEnabled: false,
        offPeakToolEnabled: false,
      },
      notify: (notification) => this.messageSink?.(notification),
      requestClient: (method, params, resultSchema, options) =>
        this.requestClient(method, params, resultSchema, options),
      sessions: new Map<string, ZCodeProtocolSessionRecord>(),
      // 交互应答登记表（broker 反向请求 × v4 resolveInteraction 命令的汇合点）。
      v4Interactions: new V4InteractionRegistry(
        resolveV4InteractionRegistryOptionsFromEnv(deps.env ?? process.env),
      ),
      piHost: new HostSessionRegistry({
        capabilities,
        pluginGuiHub: this.pluginGuiHub,
        resolveDeclarativeCommand: (cwd, text) =>
          resolveZCodeCustomCommandPrompt(text, {
            declarativeOnly: true,
            env: resolvedDeps.env,
            logger: this.logger,
            workingDirectory: cwd,
          }),
        storageRoot: join(ensureAppDataDir(homedir())),
        onConversationOpenTiming: (timing) => {
          this.logger?.info(
            `conversation open timing session=${timing.sessionId} readJsonlMs=${String(timing.readJsonlMs)} createPiSessionMs=${String(timing.createPiSessionMs)} replayMs=${String(timing.replayMs)} bytes=${String(timing.bytes)} events=${String(timing.eventCount)}`,
            {
              event: "pi_host.conversation.open_timing",
              module: "pi-host",
              ...timing,
            },
          );
        },
        createSession: createSdkSessionFactory({
          onRequestDiagnostic: (diagnostic) => {
            this.logger?.[requestDiagnosticLogLevel(diagnostic)]("Pi provider request", {
              event: "pi_host.provider.request",
              module: "pi-host",
              ...diagnostic,
            });
          },
          onImageDiagnostic: (diagnostic) => {
            const level = diagnostic.failedImages > 0 ? "warn" : "info";
            this.logger?.[level]("Pi image processing", {
              event: "pi_host.image.processing",
              module: "pi-host",
              ...diagnostic,
            });
          },
          capabilities,
          mcpCompat: {
            runtimeServers: ({ cwd }) => piRuntimeMcpServers(this.context, cwd),
            outgoingMeta: async ({ serverName, config, sessionId }) =>
              this.context.deps.mcpPort?.piOutgoingMeta?.({
                serverName,
                config: config as unknown as McpServerConfig,
                sessionId,
              }),
            officialFetch: ({ serverName, config }) =>
              this.context.deps.mcpPort?.piOfficialFetch?.({
                serverName,
                config: config as unknown as McpServerConfig,
              }),
          },
          skillPaths: (cwd) => [
            ...hostBrowserSkillPaths(this.context, cwd),
            ...nativePluginSkillPaths(this.context, cwd),
          ],
        }),
        loadExtensions: true,
        createToolPermission: (hosted) => {
          const service = new PermissionService();
          return async ({ toolName, args }) => {
            const mapped = mapPiToolName(toolName);
            const mode =
              (hosted.projector.getSnapshot().config.mode as CollaborationMode) || "build";
            if (mode === "yolo") return "allow";
            const result = service.checkPermission({
              toolName: mapped,
              input: args,
              riskLevel: service.getRiskLevel(mapped),
              mode,
            });
            if (result.decision === "allow") return "allow";
            if (result.decision === "deny") return "deny";
            return (await hosted.requestConfirm(mapped, result.reason ?? `Allow ${mapped}?`, args))
              ? "allow"
              : "deny";
          };
        },
      }),
    };
    // v4 通道：gateway 闭包持有 context 做帧出口与命令副作用，构造完立即挂回。
    this.context.v4Gateway = createConversationV4Gateway(this.context);
    if(deps.sessionStore?.pluginDecisions)runnerPorts.decisions=deps.sessionStore.pluginDecisions;
    if(deps.sessionStore?.pluginReceipts && this.context.piHost)runnerPorts.executions=new PluginSessionExecutions(deps.sessionStore.pluginReceipts,sessionExecutionPorts(this.context));
    this.browserControlPort = createProtocolBrowserControlBroker(this.context);
    this.context.browserControlPort = this.browserControlPort;
    const sessionResidentTargetCount =
      deps.sessionResidentPoolOptions?.targetCount ?? deps.sessionResidentTargetCount;
    const sessionResidentHighWaterCount =
      deps.sessionResidentPoolOptions?.highWaterCount ??
      (sessionResidentTargetCount === undefined
        ? undefined
        : Math.max(DEFAULT_SESSION_RESIDENT_HIGH_WATER_COUNT, sessionResidentTargetCount));
    // 单 CLI resident session 池：协议 request release 主动收敛，资源 sampler 只作兜底。
    this.context.sessionResidentPool = new SessionResidentPool(
      createSessionResidentPoolHost(this.context),
      {
        ...deps.sessionResidentPoolOptions,
        // legacy target 曾同时覆盖 high/low，导致迟滞窗口塌为 0；只覆盖 low。
        // 仅配置 target 且超过默认 high 时抬升隐式 high，显式非法组合仍由 pool 拒绝。
        highWaterCount: sessionResidentHighWaterCount,
        targetCount: sessionResidentTargetCount,
      },
    );
    this.stopPiModelCatalogSync = createPiModelCatalogNotificationBridge(this.context);
  }

  get hasPiHost(): boolean {
    return this.context.piHost !== undefined;
  }

  /** 低频 sampler 兜底入口；正常收敛由每个协议 request 的 operation lease 释放触发。 */
  rebalanceResidentSessions(): void {
    this.context.sessionResidentPool?.rebalance();
  }

  /**
   * 借同一 60s 节拍做 event store 的时间兜底淘汰：
   * subagent 子 session 只有一个 turn，等不到下一个 turn_started，只能按时间清。返回淘汰条数。
   */
  pruneSessionEventStores(nowMs: number = Date.now()): number {
    let evicted = 0;
    for (const record of this.context.sessions.values()) {
      evicted += record.eventStore.pruneTransientEvents?.(nowMs) ?? 0;
    }
    return evicted;
  }

  /** 同一 60s 节拍：释放已终态、无订阅者、无 record 的 detached subagent child publisher。 */
  pruneDetachedChildPublishers(nowMs: number = Date.now()): number {
    return this.context.v4Gateway?.pruneDetachedChildPublishers(nowMs) ?? 0;
  }

  /**
   * 内存诊断计数器，随 60s 资源采样写本地日志。
   * 只读 Map.size / 数组长度，不触碰 session 状态；持久化 event store 不提供 getStats 时计 0。
   */
  collectMemoryDiagnostics(): Record<string, number> {
    let eventRows = 0;
    let eventEvicted = 0;
    let eventTransientRetained = 0;
    for (const record of this.context.sessions.values()) {
      const stats = record.eventStore.getStats?.();
      eventRows += stats?.events ?? 0;
      eventEvicted += stats?.evictedEvents ?? 0;
      eventTransientRetained += stats?.retainedTransient ?? 0;
    }
    const counters: Record<string, number> = {
      sessions: this.context.sessions.size,
      eventRows,
      eventEvicted,
      eventTransientRetained,
    };
    const v4 = this.context.v4Gateway?.collectMemoryDiagnostics();
    if (v4) {
      for (const [key, value] of Object.entries(v4)) {
        counters[`v4.${key}`] = value;
      }
    }
    return counters;
  }

  setNotificationSink(sink: (message: ZCodeProtocolOutboundMessage) => void): void {
    this.runtimeResources.assertServing();
    this.clientDisconnectError = undefined;
    this.messageSink = sink;
  }

  disconnectClient(error: Error): void {
    this.clientDisconnectError = error;
    this.stopPiModelCatalogSync?.();
    this.stopPiModelCatalogSync = undefined;
    this.piProviderAuth.disconnect();
    this.nativePluginModelGate.abortAll();
    void this.nativePluginPage.dispose();
    this.nativePluginGui.dispose();
    this.pluginGuiHub.dispose();
    // 连接关闭后反向请求已不可能收到响应，必须先结束 pending，
    // 否则正在物化 Session 的 handler 会阻塞 connection 的关闭流程。
    const pendingRequests = new Set(this.pendingClientRequests.values());
    for (const pending of pendingRequests) {
      this.cleanupClientRequest(pending);
      pending.reject(error);
    }
  }

  /** 进程资源关闭，不使用会删除产品会话/发布 session.removed 的 session/close。 */
  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    const resources = this.runtimeResources.close();
    // 原生插件 owner 只归还租约与私有安装副本；与 app/hosted 释放并行，互不阻塞。
    const nativePlugins = this.context.nativePluginRuntime?.dispose() ?? Promise.resolve();
    // 历史更新订阅随进程结束：之后的提交不再交付给已关闭的 runner。
    this.nativePluginHistoryUpdates?.dispose();
    const pages = this.nativePluginPage.dispose();
    this.shutdownPromise = Promise.all([resources, nativePlugins, pages]).then(() => undefined);
    const error = new Error("PiCode Protocol runtime stopping");
    this.disconnectClient(error);
    this.messageSink = undefined;
    this.clearPostResponseMessages();
    for (const controller of this.workspaceGenerateTextControllers.values())
      controller.abort(error);
    for (const record of this.context.sessions.values()) {
      record.activeAbortController?.abort(error);
      try {
        record.unsubscribe?.();
      } catch {
        this.logger?.warn("Session unsubscribe failed during protocol shutdown", {
          event: "zcode_protocol.session.unsubscribe.failed",
        });
      }
    }
    return this.shutdownPromise;
  }

  /** app drain 有界结束后释放投影；即使某个 app.close 挂起也必须执行。 */
  disposeProjections(): void {
    this.context.v4Gateway?.dispose();
    this.context.sessions.clear();
  }

  /** 一次性取走某 request 的 post-response messages；重复 take 返回空数组。 */
  takePostResponseMessages(requestId: ZCodeProtocolRequestId): ZCodeProtocolOutboundMessage[] {
    const batch = this.takePostResponseBatch(requestId);
    batch?.commit();
    return [...(batch?.messages ?? [])];
  }

  /** production NDJSON 取完整 batch；只有全部 write 成功后才调 commit。 */
  takePostResponseBatch(requestId: ZCodeProtocolRequestId): ZCodeProtocolPostResponseBatch | null {
    const batch = this.postResponseOutbox.get(requestId) ?? null;
    this.postResponseOutbox.delete(requestId);
    return batch;
  }

  /** connection close / server dispose 时释放尚未写出的 initial frame 引用。 */
  clearPostResponseMessages(): void {
    this.postResponseOutbox.clear();
  }

  async handleMessage(
    message: ZCodeProtocolMessage,
  ): Promise<ZCodeProtocolError | ZCodeProtocolResponse | undefined> {
    this.runtimeResources.assertServing();
    if (isResponse(message)) {
      this.resolveClientRequest(message.id, message.result);
      return undefined;
    }
    if (isErrorResponse(message)) {
      this.rejectClientRequest(
        message.id,
        new ProtocolRequestError(message.error.code, message.error.message, message.error.data),
      );
      return undefined;
    }
    if (isRequest(message)) {
      return await this.handleRequest(message);
    }
    if (isNotification(message)) {
      this.logger?.debug("PiCode Protocol notification ignored", {
        event: "zcode_protocol.notification.ignored",
        method: message.method,
        module: "bootstrap.zcode_protocol",
      });
    }
    return undefined;
  }

  private async handleRequest(
    request: ZCodeProtocolRequest,
  ): Promise<ZCodeProtocolError | ZCodeProtocolResponse> {
    // request id 可在前一请求完成后复用；新请求不能继承未消费的旧 outbox。
    this.postResponseOutbox.delete(request.id);
    if (request.method === zcodeProtocolMethods.piProviderAuth) {
      const result = this.clientDisconnectError
        ? { status: "error", code: "invalid-operation" }
        : await this.piProviderAuth.request(request.params);
      return this.ok(request.id, result);
    }
    if (request.method === zcodeProtocolMethods.nativePluginAttachment) {
      const result = this.clientDisconnectError
        ? { status: "error", code: "invalid-operation" }
        : await this.nativePluginAttachment.request(request.params);
      return this.ok(request.id, result);
    }
    if (request.method === zcodeProtocolMethods.nativePluginDirectoryChanged) {
      // 管理进程写盘后的 Host 私有帧。新目录读取不得搭上写盘前的装配。
      const parsed = zcodeNativePluginDirectoryChangedParamsSchema.safeParse(request.params);
      if (this.clientDisconnectError || !parsed.success || isUnsupportedNativePluginScope(parsed.data.workspace)) {
        return this.fail(request.id, -32602, "Invalid native plugin directory target");
      }
      const { workspacePath, workspaceIdentity } = parsed.data.workspace;
      this.context.nativePluginRuntime?.forgetPreparation(workspaceIdentity?.trim() || workspacePath);
      return this.ok(request.id, { acknowledged: true });
    }
    if (request.method === zcodeProtocolMethods.nativePluginGui || request.method === zcodeProtocolMethods.nativePluginObserveSessionSurface || request.method === zcodeProtocolMethods.nativePluginAuthorizeContextInput || request.method === zcodeProtocolMethods.nativePluginSessionHandoff) {
      if (this.clientDisconnectError) {
        return this.fail(
          request.id,
          -32000,
          "Plugin GUI request is not attached to this connection",
          {
            code: "plugin_gui_detached",
          },
        );
      }
      const outcome = await this.nativePluginGui.request(request.params, request.method === zcodeProtocolMethods.nativePluginGui ? "gui" : request.method === zcodeProtocolMethods.nativePluginAuthorizeContextInput ? "contextInput" : request.method===zcodeProtocolMethods.nativePluginSessionHandoff?"sessionHandoff":"observation");
      return outcome.status === "ok"
        ? this.ok(request.id, outcome.result)
        : this.fail(request.id, -32000, outcome.message, { code: outcome.code });
    }
    if (request.method === zcodeProtocolMethods.nativePluginPage) {
      const outcome = await this.nativePluginPage.request(request.params);
      return outcome.status === "error"
        ? this.fail(request.id, -32000, outcome.message, { code: outcome.code })
        : this.ok(request.id, outcome);
    }
    if (request.method === zcodeProtocolMethods.nativePluginPageQueryApi) {
      const result = this.nativePluginPage.queryApi(request.params);
      return result.status === "error"
        ? this.fail(request.id, -32602, result.message, { code: result.code })
        : this.ok(request.id, result);
    }
    if (request.method === zcodeProtocolMethods.nativePluginPageSettings) {
      // 设置事件帧与页面实例共用注册表；同步复核后直接返回放行的帧捕获或 idle/unavailable。
      const outcome = this.nativePluginPage.settings(request.params);
      return outcome.status === "error"
        ? this.fail(request.id, -32000, outcome.message, { code: outcome.code })
        : this.ok(request.id, outcome);
    }
    if (request.method === zcodeProtocolMethods.nativePluginSelectionTicket) {
      // 选择票据签发复核：只回实例身份或稳定拒绝码，票据本体不上这条通道。
      return this.ok(
        request.id,
        await this.nativePluginPlatformSelection.attestTicket(request.params),
      );
    }
    if (request.method === zcodeProtocolMethods.nativePluginHandoverSelectedFile) {
      // 交接复核：票据绑定的同一份身份仍成立时才回 `attested`，Host 随后才消费票据并读选中项。
      return this.ok(
        request.id,
        await this.nativePluginPlatformSelection.attestHandover(request.params),
      );
    }
    if (request.method === zcodeProtocolMethods.nativePluginOpenWorkspaceFileAuthorization) {
      // 受控打开的独立授权：只复核同一份实例与连接是否仍持有 `platform.open-workspace-file`。
      // 帧里没有引用与路径，因此这里也不读文件系统、不碰引用记录。
      return this.ok(
        request.id,
        await this.nativePluginPlatformSelection.attestOpen(request.params),
      );
    }
    let releaseResidencyOperation: (() => void) | undefined;
    const directoryRead = request.method === zcodeProtocolMethods.sessionSubagents;
    const leaseStartedAt = directoryRead ? performance.now() : 0;
    const logLease = (stage: string) => {
      if (!directoryRead) return;
      this.logger?.info("PiCode Protocol subagent directory lease", {
        event: "zcode_protocol.subagent_directory.lease",
        requestId: request.id,
        stage,
        durationMs: Math.round(performance.now() - leaseStartedAt),
      });
    };
    try {
      // subscribe hydration、workspace 配置与 resume 都可能跨 await。若只看
      // session 当前状态，sampler 会在 handler 持有旧 record 时把它关闭。进程级 lease
      // 覆盖整个 request；能识别的 sessionIds 额外用于冷恢复闸门与 LRU touch。
      logLease("acquiring");
      releaseResidencyOperation = await this.context.sessionResidentPool?.acquireOperation(
        collectResidencySessionIds(request.params),
      );
      logLease("acquired");
      const result = await this.dispatchRequest(request);
      return this.ok(request.id, result);
    } catch (error) {
      this.postResponseOutbox.delete(request.id);
      const protocolError = toProtocolError(error);
      return this.fail(request.id, protocolError.code, protocolError.message, protocolError.data);
    } finally {
      releaseResidencyOperation?.();
      logLease(releaseResidencyOperation ? "released" : "not_acquired");
    }
  }

  private async dispatchRequest(request: ZCodeProtocolRequest) {
    switch (request.method) {
      // ── v4 conversation 通道（竖切，与旧 session/* 并存）──
      case V4_METHODS.connectionFlow: {
        this.requireV4Gateway().setConnectionFlowState(request.params);
        return {};
      }
      case V4_METHODS.conversationSubscribe: {
        // 同一 subscribe 方法按 topic 前缀分派：
        // sessions-index/* → 列表订阅；workspace-config/* → 配置目录订阅；否则 conversation。
        const gateway = this.requireV4Gateway();
        const topic = (request.params as { topic?: unknown } | null)?.topic;
        let dispatch;
        if (typeof topic === "string" && parseSessionsIndexTopic(topic) !== null) {
          dispatch = await gateway.subscribeSessionsIndexReserved(request.params);
        } else if (typeof topic === "string" && parseWorkspaceConfigTopic(topic) !== null) {
          dispatch = await gateway.subscribeWorkspaceConfigReserved(request.params);
        } else {
          dispatch = await gateway.subscribeReserved(request.params);
        }
        if (dispatch.initialWires.length > 0) {
          this.postResponseOutbox.set(request.id, {
            messages: dispatch.initialWires.map((wire) => ({
              method: V4_NOTIFICATIONS.conversationFrame,
              params: wire,
            })),
            commit: dispatch.commit,
          });
        }
        return { ack: dispatch.ack };
      }
      case V4_METHODS.conversationResync: {
        // same-sub recovery 与 subscribe 共用确定性 post-response outbox；公共
        // response 仍 strict ACK-only，physical recovery 只能在 ACK line 后发送。
        const dispatch = this.requireV4Gateway().resyncReserved(request.params);
        if (dispatch.initialWires.length > 0) {
          this.postResponseOutbox.set(request.id, {
            messages: dispatch.initialWires.map((wire) => ({
              method: V4_NOTIFICATIONS.conversationFrame,
              params: wire,
            })),
            commit: dispatch.commit,
          });
        }
        return { ack: dispatch.ack };
      }
      case V4_METHODS.conversationUnsubscribe: {
        // topic + subscriptionId + connectionId 精确命中唯一 publisher；禁止按裸
        // subId 对 conversation/sessions-index/workspace-config 广撒网。
        this.requireV4Gateway().unsubscribe(request.params);
        return {};
      }
      // ── 行分页 query（独立分支，便于与帧分派改动合并）──
      case V4_METHODS.conversationRowsRange:
        return await this.requireV4Gateway().rowsRange(request.params);
      case V4_METHODS.conversationPlans:
        return await this.requireV4Gateway().plans(request.params);
      case V4_METHODS.backgroundBashOutput:
        return await this.requireV4Gateway().backgroundBashOutput(request.params);
      case V4_METHODS.conversationFileChanges:
        return await this.requireV4Gateway().fileChanges(request.params);
      case V4_METHODS.conversationFileRewindPreview:
        return await this.requireV4Gateway().fileRewindPreview(request.params);
      // 附件只能走小 RPC transaction，禁止 full-data attachment/put 单行。
      case V4_METHODS.attachmentBegin:
        return await this.requireV4Gateway().attachmentBegin(request.params);
      case V4_METHODS.attachmentChunk:
        return await this.requireV4Gateway().attachmentChunk(request.params);
      case V4_METHODS.attachmentCommit:
        return await this.requireV4Gateway().attachmentCommit(request.params);
      case V4_METHODS.attachmentAbort:
        await this.requireV4Gateway().attachmentAbort(request.params);
        return {};
      case V4_METHODS.attachmentRead:
        return await this.requireV4Gateway().attachmentRead(request.params);
      case V4_METHODS.conversationAttachmentRead:
        return await this.requireV4Gateway().conversationAttachmentRead(request.params);
      case V4_METHODS.conversationAttachmentStat:
        return await this.requireV4Gateway().conversationAttachmentStat(request.params);
      case V4_METHODS.attachmentPreviewSource:
        return await this.requireV4Gateway().attachmentPreviewSource(request.params);
      // ── usage query（additive）：与旧 usage/stats、session/usage 同一数据访问
      // 层（usage store 聚合），仅换 v4 名字空间——不经 v4Gateway（无会话投影依赖），
      // 也不经旧 op 分派（无桥）。旧 case 保留到旧词删除（老 host 版本兼容）。──
      case V4_METHODS.usageStats:
        return await getUsageStats(this.context, request.params);
      case V4_METHODS.conversationUsage:
        return await getTaskTokenUsage(this.context, request.params);
      case V4_METHODS.conversationSessionFilePath: {
        const params = v4ConversationSessionFilePathParamsSchema.parse(request.params);
        const path = await this.context.piHost?.getSessionFilePath({
          sessionId: params.sessionId,
          identity: params.workspaceIdentity,
        });
        return { path: path ?? null, exists: path !== null && path !== undefined };
      }
      case V4_METHODS.command:
        return this.requireV4Gateway().handleCommand(request.params);
      case V4_METHODS.commandsQuery:
        return this.requireV4Gateway().queryCommands(request.params);
      case zcodeProtocolMethods.sessionCreate:
        return await createSession(this.context, request.params, request.trace);
      case zcodeProtocolMethods.sessionResume:
        return await resumeSession(this.context, request.params);
      case zcodeProtocolMethods.sessionList:
        return await listSessions(this.context, request.params);
      case zcodeProtocolMethods.sessionSubagents: {
        const logger = this.context.logger?.child({ requestId: request.id });
        return await listSessionSubagents(
          logger ? { ...this.context, logger } : this.context,
          request.params,
        );
      }
      case zcodeProtocolMethods.sessionRead:
        return await readSession(this.context, request.params);
      case zcodeProtocolMethods.sessionMessages:
        return await readMessages(this.context, request.params);
      case zcodeProtocolMethods.sessionEvents:
        return await readEvents(this.context, request.params);
      case zcodeProtocolMethods.sessionSubscribe:
        return await subscribeSession(this.context, request.params);
      case zcodeProtocolMethods.sessionSend:
        return await sendPrompt(this.context, request.params);
      case zcodeProtocolMethods.sessionStop:
        return await stopSession(this.context, request.params);
      case zcodeProtocolMethods.sessionCancelBackgroundTask:
        return await cancelBackgroundTask(this.context, request.params);
      case zcodeProtocolMethods.sessionFork:
        return await forkSession(this.context, request.params);
      case zcodeProtocolMethods.sessionCompact:
        return await compactSession(this.context, request.params);
      case zcodeProtocolMethods.sessionSetModel:
        return await setModel(this.context, request.params);
      case zcodeProtocolMethods.sessionSetThoughtLevel:
        return await setThoughtLevel(this.context, request.params);
      case zcodeProtocolMethods.sessionSetMode:
        return await setMode(this.context, request.params);
      case zcodeProtocolMethods.sessionClose:
        return await closeSession(this.context, request.params);
      case zcodeProtocolMethods.sessionDelete:
        return await deleteStoredSession(this.context, request.params);
      case zcodeProtocolMethods.sessionSummarizeTitle:
        return await summarizeSessionTitle(this.context, request.params);
      case zcodeProtocolMethods.workspaceReadPresentation:
        return await readWorkspacePresentation(this.context, request.params);
      case zcodeProtocolMethods.piModelsMutate:
        return await mutatePiModels(request.params);
      case zcodeProtocolMethods.piPlugins:
        return await mutatePiPlugins(request.params);
      case zcodeProtocolMethods.workspaceHookTrustGrant: {
        const grantResult = await grantWorkspaceHookTrustForProtocol(request.params, {
          appVersion: this.context.deps.version,
          policyProvider: this.context.deps.workspaceHookPolicyProvider,
        });
        if (grantResult.accepted) {
          await notifyWorkspaceHookTrustGrantSessions({
            // dispatch 层的 params 是弱类型；grant 内部已用同一 schema parse 过，这里
            // safeParse 只为取出 workspaceKey 做匹配，失败即跳过通知（防御，正常必成功）。
            grantedWorkspaceKey: zcodeWorkspaceHookTrustGrantParamsSchema.safeParse(request.params)
              .success
              ? zcodeWorkspaceHookTrustGrantParamsSchema.parse(request.params).workspace
                  .workspaceKey
              : undefined,
            sessions: this.context.sessions,
          });
        }
        return grantResult;
      }
      case zcodeProtocolMethods.providerUpdateAccountConfig:
        return await updateAccountProviderConfig(this.context, request.params);
      case zcodeProtocolMethods.workspaceUpdateInteractionPreferences:
        return await updateInteractionPreferences(this.context, request.params);
      case zcodeProtocolMethods.workspaceUpdateModelIoPreferences:
        return await updateModelIoPreferences(this.context, request.params);
      case zcodeProtocolMethods.workspaceUpdateOffPeakToolPolicy:
        return await updateOffPeakToolPolicy(this.context, request.params);
      case zcodeProtocolMethods.workspaceGenerateText:
        return await this.withWorkspaceGenerateTextSignal(request, (signal) =>
          generateWorkspaceText(this.context, request.params, signal),
        );
      case zcodeProtocolMethods.workspaceCancelGenerateText:
        return this.cancelWorkspaceGenerateText(request.params);
      case zcodeProtocolMethods.providerTestModelConnectivity:
        return await testProviderModelConnectivity(this.context, request.params);
      case zcodeProtocolMethods.mcpList:
        return await listMcpServers(this.context, request.params);
      case zcodeProtocolMethods.mcpReadResource:
        return await readMcpUiResource(this.context, request.params);
      case zcodeProtocolMethods.mcpUiOpenInstance:
        return openMcpUiInstance(this.context, request.params);
      case zcodeProtocolMethods.mcpUiValidateInstance:
        return validateMcpUiInstance(this.context, request.params);
      case zcodeProtocolMethods.mcpUiCloseInstance:
        return closeMcpUiInstance(this.context, request.params);
      case zcodeProtocolMethods.mcpUiSampling:
        return sampleMcpUi(this.context, request.params);
      case zcodeProtocolMethods.mcpUiCancelSampling:
        return cancelMcpUiSampling(this.context, request.params);
      case zcodeProtocolMethods.mcpUiCallTool:
        return await callMcpUiTool(this.context, request.params);
      case zcodeProtocolMethods.mcpUiCancelCall:
        return await cancelMcpUiToolCall(this.context, request.params);
      case zcodeProtocolMethods.mcpUiReadResource:
        return await readMcpUiResourceForUi(this.context, request.params);
      case zcodeProtocolMethods.mcpUiListResources:
        return await listMcpUiResources(this.context, request.params);
      case zcodeProtocolMethods.mcpUiListResourceTemplates:
        return await listMcpUiResourceTemplates(this.context, request.params);
      case zcodeProtocolMethods.mcpUiSubscribeResource:
        return await subscribeMcpUiResource(this.context, request.params);
      case zcodeProtocolMethods.mcpUiUnsubscribeResource:
        return await unsubscribeMcpUiResource(this.context, request.params);
      case zcodeProtocolMethods.mcpUiRegisterAppTools:
        return await registerMcpUiAppTools(this.context, request.params);
      case zcodeProtocolMethods.mcpUiUnregisterAppTools:
        return await unregisterMcpUiAppTools(this.context, request.params);
      case zcodeProtocolMethods.mcpUiClaimAppToolCall:
        return await claimMcpUiAppToolCall(this.context, request.params);
      case zcodeProtocolMethods.mcpUiResolveAppToolCall:
        return await resolveMcpUiAppToolCall(this.context, request.params);
      case zcodeProtocolMethods.pluginsList:
        return await listPlugins(this.context, request.params);
      case zcodeProtocolMethods.pluginsOverview:
        return await getPluginsOverview(this.context, request.params);
      case zcodeProtocolMethods.pluginsOverviewWithSources:
        return await getPluginsOverviewWithSources(this.context, request.params);
      case zcodeProtocolMethods.pluginsSetEnabled:
        return await setPluginEnabled(this.context, request.params);
      case zcodeProtocolMethods.pluginsMarketplaceAdd:
        return await addPluginMarketplace(this.context, request.params);
      case zcodeProtocolMethods.pluginsMarketplaceSetSourceEnabled:
        return await setPluginMarketplaceSourceEnabled(this.context, request.params);
      case zcodeProtocolMethods.pluginsMarketplaceRemove:
        return await removePluginMarketplace(this.context, request.params);
      case zcodeProtocolMethods.pluginsMarketplaceUpdate:
        return await updatePluginMarketplace(this.context, request.params);
      case zcodeProtocolMethods.pluginsInstall:
        return await installPlugin(this.context, request.params);
      case zcodeProtocolMethods.pluginsInstallLocal:
        return await installLocalPlugin(this.context, request.params);
      case zcodeProtocolMethods.pluginsUninstall:
        return await uninstallPlugin(this.context, request.params);
      case zcodeProtocolMethods.pluginsUpdate:
        return await updatePlugin(this.context, request.params);
      case zcodeProtocolMethods.pluginsRestoreBuiltin:
        return await restoreBuiltinPlugin(this.context, request.params);
      case zcodeProtocolMethods.pluginsDescribe:
        return await describePlugin(this.context, request.params);
      case zcodeProtocolMethods.pluginsConfigure:
        return await configurePlugin(this.context, request.params);
      case zcodeProtocolMethods.pluginsResetConfig:
        return await resetPluginConfig(this.context, request.params);
      case zcodeProtocolMethods.pluginsValidate:
        return await validatePlugin(this.context, request.params);
      case zcodeProtocolMethods.pluginsCapabilities:
        return await getPluginCapabilities(this.context, request.params);
      case zcodeProtocolMethods.pluginsGrantCapabilities:
        return await grantPluginCapabilitiesCommand(this.context, request.params);
      case zcodeProtocolMethods.pluginsRevokeCapabilities:
        return await revokePluginCapabilitiesCommand(this.context, request.params);
      case zcodeProtocolMethods.pluginsReferenceCatalogWithCategory:
        return await getPluginReferenceCatalog(this.context, request.params, true);
      case zcodeProtocolMethods.pluginsReferenceCatalog:
        return await getPluginReferenceCatalog(this.context, request.params);
      case zcodeProtocolMethods.pluginsListUiSurfaces:
        return await listPluginUiSurfaces(this.context, request.params);
      case zcodeProtocolMethods.skillsReferenceCatalog:
        return await getSkillReferenceCatalog(this.context, request.params);
      case zcodeProtocolMethods.agentToolCatalog:
        return await getAgentToolCatalog(this.context, request.params);
      case zcodeProtocolMethods.processChildProcesses:
        return listChildProcesses(this.context.deps.mcpProcessRegistry?.listProcesses() ?? []);
      case zcodeProtocolMethods.sshChatAttachment: {
        if(this.clientDisconnectError) throw this.clientDisconnectError;
        const input=sshChatRequestSchema.parse(request.params);
        const hosted=this.context.sessions.get(input.sessionId)?.hosted;
        if(!hosted?.sshChatAttachments || hosted.identity!==input.workspaceIdentity)throw Error("fault.attachment.sshChatScope");
        const store=this.context.deps.sessionStore;
        return hosted.sshChatAttachments.request(input,store?.getSessionInputById ? async key=>(await store.getSessionInputById!(key))?.sessionID===input.sessionId : undefined);
      }
      case zcodeProtocolMethods.runtimeCapabilities: {
        await ensurePiSdk();
        return { independentPlanState: true, ...(process.env.ZCODE_SSH_REMOTE ? {sshChatAttachments:1} : {}), piSdk: getPiSdkStatus() };
      }
      case zcodeProtocolMethods.usageStats:
        return await getUsageStats(this.context, request.params);
      case zcodeProtocolMethods.sessionDebug:
        return querySessionDebug(this.context, request.params);
      case zcodeProtocolMethods.sessionUsage:
        return await getTaskTokenUsage(this.context, request.params);
      default:
        throw new ProtocolRequestError(-32601, `Method not found: ${request.method}`);
    }
  }

  private requireV4Gateway() {
    if (!this.context.v4Gateway) {
      throw new ProtocolRequestError(-32603, "v4 gateway is not initialized");
    }
    return this.context.v4Gateway;
  }

  private async withWorkspaceGenerateTextSignal<T>(
    request: ZCodeProtocolRequest,
    run: (signal?: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const operationId = getOperationId(request.params);
    if (!operationId) return await run();

    if (this.workspaceGenerateTextControllers.has(operationId)) {
      // 重复 operationId 会覆盖首个请求的 AbortController，导致首个请求失去取消能力。
      // 活跃 operationId 必须保持唯一；请求结束后 finally 会释放，之后才允许复用。
      throw new ProtocolRequestError(
        -32600,
        `Workspace generate operation is already active: ${operationId}`,
      );
    }

    const controller = new AbortController();
    this.workspaceGenerateTextControllers.set(operationId, controller);
    try {
      return await run(controller.signal);
    } finally {
      if (this.workspaceGenerateTextControllers.get(operationId) === controller) {
        this.workspaceGenerateTextControllers.delete(operationId);
      }
    }
  }

  private cancelWorkspaceGenerateText(rawParams: unknown) {
    const params = parseParams(zcodeWorkspaceCancelGenerateTextParamsSchema, rawParams);
    const controller = this.workspaceGenerateTextControllers.get(params.operationId);
    if (!controller) return { operationId: params.operationId, cancelled: false };
    controller.abort(new DOMException("Workspace model request cancelled", "AbortError"));
    this.workspaceGenerateTextControllers.delete(params.operationId);
    return { operationId: params.operationId, cancelled: true };
  }

  private ok(id: ZCodeProtocolRequestId, result: unknown): ZCodeProtocolResponse {
    return { id, result };
  }

  private fail(
    id: ZCodeProtocolRequestId,
    code: number,
    message: string,
    data?: unknown,
  ): ZCodeProtocolError {
    return { error: { code, data, message }, id };
  }

  /**
   * 私有客户请求是否「确实没发出去」：没有已连接客户端或连接已知断开都发生在写帧之前，
   * 领域一定没跑；其余（超时、断开、取消、回执不合契约）都不能证明这一点。
   */
  private clientRequestNeverSent(error: unknown): boolean {
    return (
      error === this.clientDisconnectError ||
      (error instanceof ProtocolRequestError && error.code === CLIENT_REQUEST_NOT_ATTACHED_CODE)
    );
  }

  private requestClient<T>(
    method: ZCodeProtocolMethod,
    params: unknown,
    resultSchema: ParamsSchema<T>,
    options?: ZCodeProtocolClientRequestOptions,
  ): Promise<T> {
    if (this.clientDisconnectError) {
      throw this.clientDisconnectError;
    }
    if (!this.messageSink) {
      throw new ProtocolRequestError(-32020, `No PiCode Protocol client is attached for ${method}`);
    }

    return new Promise<T>((resolve, reject) => {
      let active = true;
      const pending: PendingClientRequest<T> = {
        method,
        reject,
        resolve,
        resultSchema,
        requestKeys: new Set(),
        signal: options?.signal,
      };
      const cleanup = () => {
        active = false;
        this.cleanupClientRequest(pending);
      };
      pending.abortHandler = () => {
        cleanup();
        reject(new ProtocolRequestError(-32021, `Client request cancelled: ${method}`));
      };
      if (options?.signal?.aborted) {
        pending.abortHandler();
        return;
      }
      if (options?.timeoutMs !== undefined) {
        pending.timeout = setTimeout(() => {
          cleanup();
          reject(
            new ProtocolRequestError(-32022, `Client request timed out: ${method}`, {
              timeoutMs: options.timeoutMs,
            }),
          );
        }, options.timeoutMs);
      }
      options?.signal?.addEventListener("abort", pending.abortHandler, { once: true });
      const sendClientRequest = () => {
        if (!active) {
          return;
        }
        const id = `server-${this.nextClientRequestId++}`;
        const key = String(id);
        pending.requestKeys.add(key);
        this.pendingClientRequests.set(key, pending as PendingClientRequest<unknown>);
        this.messageSink?.({
          id,
          method,
          params,
          ...(options?.trace ? { trace: options.trace } : {}),
        });
      };
      sendClientRequest();
      const reannounceIntervalMs =
        options?.reannounceIntervalMs !== undefined &&
        Number.isFinite(options.reannounceIntervalMs) &&
        options.reannounceIntervalMs > 0
          ? Math.floor(options.reannounceIntervalMs)
          : undefined;
      if (reannounceIntervalMs !== undefined) {
        let nextReannounceIntervalMs = reannounceIntervalMs;
        const scheduleReannounce = () => {
          pending.reannounceTimer = setTimeout(() => {
            if (!active) {
              return;
            }
            sendClientRequest();
            nextReannounceIntervalMs = Math.min(
              nextReannounceIntervalMs * 2,
              MAX_CLIENT_REQUEST_REANNOUNCE_INTERVAL_MS,
            );
            scheduleReannounce();
          }, nextReannounceIntervalMs);
        };
        scheduleReannounce();
      }
    });
  }

  private resolveClientRequest(id: ZCodeProtocolRequestId, result: unknown): void {
    const key = String(id);
    const pending = this.pendingClientRequests.get(key);
    if (!pending) {
      return;
    }
    this.cleanupClientRequest(pending);
    try {
      pending.resolve(pending.resultSchema.parse(result));
    } catch (error) {
      pending.reject(
        error instanceof Error ? error : new Error(`Invalid response: ${pending.method}`),
      );
    }
  }

  private rejectClientRequest(id: ZCodeProtocolRequestId, error: Error): void {
    const key = String(id);
    const pending = this.pendingClientRequests.get(key);
    if (!pending) {
      return;
    }
    this.cleanupClientRequest(pending);
    pending.reject(error);
  }

  private cleanupClientRequest<T>(pending: PendingClientRequest<T>): void {
    if (pending.timeout) {
      clearTimeout(pending.timeout);
    }
    if (pending.reannounceTimer) {
      clearTimeout(pending.reannounceTimer);
    }
    if (pending.abortHandler) {
      pending.signal?.removeEventListener("abort", pending.abortHandler);
    }
    for (const requestKey of pending.requestKeys) {
      this.pendingClientRequests.delete(requestKey);
    }
    pending.requestKeys.clear();
  }
}

/** Pi 的 write/edit 输入字段在不同版本里叫 path 或 file_path。 */
function piToolPath(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const value = record.path ?? record.file_path;
  return typeof value === "string" ? value : "";
}
