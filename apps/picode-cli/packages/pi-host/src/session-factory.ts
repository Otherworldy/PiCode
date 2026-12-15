import type { NativePluginToolBinding } from "@picode/contracts";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  CreateAgentSessionOptions,
  CreateAgentSessionResult,
  ExtensionAPI,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { createFastMode, supportsFastMode } from "./fast-mode.js";
import { refreshPiModelAvailability } from "./pi-model-availability.js";
import {
  attachPiModelCatalogObserver,
  markPiExtensionProvidersLoaded,
  waitPiExtensionWarmupIfRunning,
  warmProductionExtensionProviders,
} from "./pi-model-catalog-sync.js";
import { createPiOAuthCredentialStore } from "./pi-oauth-credential-store.js";
import { createPiProviderAuthAdapter } from "./pi-provider-auth.js";
import {persistentInteractionReceipt} from "./tool-interaction-history.js";
import { runDedicatedInteraction, orderedInteractionRoute } from "./tool-interaction-execute.js";
import { ensurePiSdk, piCoding } from "./pi-sdk.js";
import {
  invokePackagePiExtension,
  loadPackagePiExtensionFactory,
  type LoadedPackagePiExtension,
} from "./package-pi-extensions.js";
import { zcodePluginLoaderExtras } from "./pi-plugins.js";
import {projectPluginReferences} from "./plugin-context-projection.js";
import { PackageBranchState } from "./package-branch-state.js";
import { PackageToolVisibility } from "./package-tool-visibility.js";
import { createSessionResourceLoader } from "./session-resource-loader.js";
import {
  expandUnloadedPromptTemplate,
  listSessionSlashCommands,
  registeredExtensionCommandText,
} from "./pi-slash-commands.js";
import { toPiSkillView } from "./pi-skills.js";
import { branchPiSessionFile, openOrCreateSession } from "./session-files.js";
import { shutdownPiSession } from "./session-shutdown.js";
import { InMemoryCredentialStore, type AssistantMessage } from "@earendil-works/pi-ai";
import { lowestPiThought, piAssistantText } from "./pi-assistant-text.js";
import {
  createCapabilityTools,
  runZcodeSubagent,
  thoughtLevelsOf,
  type PiCapabilityPorts,
  type ZcodeSubagentModel,
  type ZcodeSubagentProfile,
} from "./host-capabilities.js";
import { createBackgroundSubagents } from "./subagent-background.js";
import { createSubagentResultDelivery } from "./subagent-result-delivery.js";
import { readPiContextUsage } from "./context-breakdown.js";
import { createPermissionExtension } from "./permission-gate.js";
import { NATIVE_ASK_ENTRY } from "./presentation.js";
import { createImageIngestionExtension, type SessionImageDiagnostic } from "./image-ingestion.js";
import { createSystemPromptCoalesceExtension } from "./system-prompt-coalesce.js";
import {
  createRequestDiagnosticsExtension,
  type RequestDiagnostic,
} from "./request-diagnostics.js";
import { captureAbandonedBranch, summarizeAbandonedBranch } from "./branch-summary.js";
import {
  contextEventsOf,
  trimAssistantContentAtToolCall,
  deleteSessionBranch,
  labelSessionEntry,
  readSessionTree,
  resolveSessionEntry,
} from "./session-tree.js";
import {
  createDelegateProvider,
  mapThought,
  type DelegateProvider,
  type ZCodeModelStreamPort,
} from "./model-delegate.js";
import {
  readProcessSshRemoteSpec,
  readSshProjectSystemPrompt,
  sshCodingToolOptions,
  sshWorkspacePrompt,
} from "./ssh-remote.js";
import {
  omitFailedAssistantForContinue,
  runContinueAfterModelError,
} from "./continue-after-error.js";
import {
  createLazyChromeDevtoolsExtension,
  lazyChromeDevtoolsPrompt,
} from "./chrome-devtools-lazy.js";
import { McpTapRegistry } from "./mcp-connection-tap.js";
import {
  createZcodeMcpTransport,
  PLUGIN_MCP_FACTORY,
  loadLazyChromeDevtoolsServers,
  loadZcodeMcpConfig,
  registerableMcpServers,
  type PiMcpCompat,
} from "./pi-mcp.js";
import { bindPiInputIdentity, readPiInputIdentity } from "./pi-input-identity.js";
import {
  asPiEvent,
  type CreatePiSession,
  type PiHostEvent,
  type PiPersistedMessage,
  type PiSessionPort,
} from "./types.js";
import {
  alignStoredModelApi,
  deleteProvider,
  discoverPiModels,
  loadModelsJson,
  saveModelsJson,
  storedApiKey,
  toPiModelConfigView,
  toRuntimeConfig,
  upsertProvider,
  type PiDiscoveredModel,
  type PiModelConfigView,
  type PiProviderDraft,
} from "./model-config-file.js";
import {
  appendModelConfiguration,
  configuredModelUnavailable,
  configuredVirtualModel,
  getModelConfiguration,
  validModelConfiguration,
} from "./model-configuration.js";
import { bindCompactionModel } from "./compaction-model.js";
import {
  readCompactionModelSettings,
  writeCompactionModelSettings,
  notifyCompactionModelCatalogChanged,
} from "./compaction-model-settings.js";
import {
  applyTitleSummaryPatch,
  readTitleSummarySettings,
  writeTitleSummarySettings,
} from "./session-title-summary.js";

async function createIsolatedRuntime(delegate: DelegateProvider): Promise<ModelRuntime> {
  const runtime = await piCoding().ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  runtime.registerNativeProvider(delegate.provider);
  return runtime;
}

let productionRuntime:
  | Promise<{
      runtime: ModelRuntime;
      store: ReturnType<typeof createPiOAuthCredentialStore>;
    }>
  | undefined;

function getProductionModelRuntimeResources() {
  productionRuntime ??= ensurePiSdk().then(async () => {
    const coding = piCoding();
    const agentDir = coding.getAgentDir();
    await alignStoredModelApi(agentDir);
    const store = createPiOAuthCredentialStore(join(agentDir, "auth.json"));
    const runtime = await coding.ModelRuntime.create({ credentials: store.credentials });
    attachPiModelCatalogObserver(runtime);
    return { runtime, store };
  });
  return productionRuntime;
}

async function getProductionModelRuntime(): Promise<ModelRuntime> {
  return (await getProductionModelRuntimeResources()).runtime;
}

export async function warmExtensionProvidersIntoRuntime(input: {
  runtime: ModelRuntime;
  cwd: string;
  agentDir: string;
  switchRoot?: string;
}): Promise<void> {
  await ensurePiSdk();
  const coding = piCoding();
  const settingsManager = coding.SettingsManager.create(input.cwd, input.agentDir);
  const loader = createSessionResourceLoader(
    {
      cwd: input.cwd,
      agentDir: input.agentDir,
      settingsManager,
      extensionFactories: [],
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
    () => zcodePluginLoaderExtras(input.cwd, input.agentDir, [], input.switchRoot),
  );
  await loader.reload();
  const loadedExtensions = loader.getExtensions();
  const enabledPaths = new Set(
    loadedExtensions.extensions.flatMap((extension) => [
      extension.path,
      extension.resolvedPath,
      resolve(extension.resolvedPath),
    ]),
  );
  const isEnabledEntry = (extensionPath: string) =>
    enabledPaths.has(extensionPath) || enabledPaths.has(resolve(extensionPath));
  const extensionRuntime = loadedExtensions.runtime as unknown as {
    pendingProviderRegistrations?: Array<{
      name: string;
      config: unknown;
      extensionPath: string;
    }>;
    pendingNativeProviderRegistrations?: Array<{ provider: unknown; extensionPath: string }>;
    pendingVirtualModelRegistrations?: Array<{ definition: unknown; extensionPath: string }>;
  };
  for (const entry of extensionRuntime.pendingProviderRegistrations ?? []) {
    if (!isEnabledEntry(entry.extensionPath)) continue;
    try {
      input.runtime.registerProvider(entry.name, entry.config as never);
    } catch (error) {
      console.warn("pi-host failed to warm extension provider", {
        providerId: entry.name,
        extensionPath: entry.extensionPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  for (const entry of extensionRuntime.pendingNativeProviderRegistrations ?? []) {
    if (!isEnabledEntry(entry.extensionPath)) continue;
    try {
      input.runtime.registerNativeProvider(entry.provider as never);
    } catch (error) {
      console.warn("pi-host failed to warm native extension provider", {
        extensionPath: entry.extensionPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  for (const entry of extensionRuntime.pendingVirtualModelRegistrations ?? []) {
    if (!isEnabledEntry(entry.extensionPath)) continue;
    try {
      input.runtime.registerVirtualModel(entry.definition as never);
    } catch (error) {
      console.warn("pi-host failed to warm extension virtual model", {
        extensionPath: entry.extensionPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function scheduleProductionExtensionWarmup(runtime: ModelRuntime, extensionCwd?: string): void {
  const cwd = extensionCwd?.trim();
  if (!cwd || readProcessSshRemoteSpec(cwd)) return;
  const agentDir = piCoding().getAgentDir();
  warmProductionExtensionProviders({
    agentDir,
    cwd,
    run: () => warmExtensionProvidersIntoRuntime({ runtime, cwd, agentDir }),
  });
}

export async function createProductionPiProviderAuth(extensionCwd?: string) {
  const { runtime, store } = await getProductionModelRuntimeResources();
  scheduleProductionExtensionWarmup(runtime, extensionCwd);
  const coding = piCoding();
  const settings = coding.SettingsManager.create(process.cwd(), coding.getAgentDir());
  return createPiProviderAuthAdapter(
    runtime,
    { getDeviceId: () => settings.getOrCreateDeviceId() },
    store,
  );
}

/**
 * One-shot Pi completion for auxiliary calls (git commit message).
 * Returns null when the catalog has no such model so the caller can fall back;
 * pass `missingModel: "throw"` when the caller must tell "no such model" apart
 * from "the model answered nothing" (session title summary).
 */
export async function completePiPrompt(input: {
  providerId: string;
  modelId: string;
  schema?:import("@picode/contracts").PluginObjectSchema;
  missingModel?: "null" | "throw";
  prompt: string;
  system?: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  const providerId = input.providerId.trim();
  const modelId = input.modelId.trim();
  const prompt = input.prompt.trim();
  const system = input.system?.trim();
  if (!providerId || !modelId || !prompt) return null;
  const runtime = await getProductionModelRuntime();
  const model = runtime.getModel(providerId, modelId);
  if (!model) {
    // 模型不在运行时里（未配置、远端未下发）与"答了空内容"是两种事实，
    // 混成 null 会让上层把不可用模型当成已尝试并静默换成别的模型。
    if(input.schema)throw Object.assign(Error("Model unavailable for structured completion"),{code:"unsupported_model"});
    if (input.missingModel === "throw") {
      throw new Error(`model not available in runtime: ${providerId}/${modelId}`);
    }
    return null;
  }
  const schema=input.schema;
  if(schema&&model.api!=="anthropic-messages"&&model.api!=="openai-completions")throw Object.assign(Error("Unsupported structured model"),{code:"unsupported_model"});
  const thought = lowestPiThought(model);
  let message: AssistantMessage | undefined;
  for await (const event of runtime.streamSimple(
    model,
    {
      ...(system ? { systemPrompt: system } : {}),
      messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    },
    {
      ...(thought === "off" ? {} : { reasoning: thought }),
      ...(schema?{maxTokens:4096,maxRetries:0,onPayload:(raw:unknown)=>{
        if(!raw||typeof raw!=="object")throw Error("Invalid provider payload");
        const payload=raw as Record<string,unknown>;
        return model.api==="anthropic-messages"?
          {...payload,output_config:{...(payload.output_config as object),format:{type:"json_schema",schema}}}:
          {...payload,response_format:{type:"json_schema",json_schema:{name:"plugin_result",strict:true,schema}}};
      }}:{}),
      ...(input.signal ? { signal: input.signal } : {}),
    },
  )) {
    if (event.type === "done") message = event.message;
    else if (event.type === "error") {
      if(schema&&/(?:unsupported|not supported|not available).*(?:json_schema|response_format|output_config|structured)|(?:json_schema|response_format|output_config|structured).*(?:unsupported|not supported|not available)/iu.test(event.error.errorMessage??""))
        throw Object.assign(Error("Unsupported structured model"),{code:"unsupported_model"});
      throw new Error(event.error.errorMessage?.trim() || "模型请求失败。");
    }
  }
  if (!message) throw new Error("模型响应缺少文本内容。");
  if(schema&&(message.stopReason!=="stop"||message.content.some(p=>p.type!=="text"&&p.type!=="thinking")))return "";
  return piAssistantText(message);
}

function catalogContextWindow(model: { contextWindow?: number }): number | undefined {
  const value = model.contextWindow;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}

export async function listPiCatalog(options?: {
  selectableOnly?: boolean;
  refreshAvailability?: boolean;
  extensionCwd?: string;
}): Promise<{
  models: Array<{
    providerId: string;
    modelId: string;
    name?: string;
    thoughtLevels: string[];
    supportsFastMode?: boolean;
    contextWindow?: number;
  }>;
  defaultProvider?: string;
  defaultModel?: string;
  defaultThought?: string;
}> {
  const runtime = await getProductionModelRuntime();
  scheduleProductionExtensionWarmup(runtime, options?.extensionCwd);
  if (options?.refreshAvailability) await refreshPiModelAvailability(runtime);
  const settings = piCoding().SettingsManager.create(process.cwd(), piCoding().getAgentDir());
  return {
    models: runtime.getAvailableSnapshot().filter((model) => !options?.selectableOnly || model.api !== "pi-virtual").map((model) => {
      const contextWindow = catalogContextWindow(model);
      return {
        providerId: model.provider,
        modelId: model.id,
        name: model.name,
        thoughtLevels: thoughtLevelsOf(model),
        ...(supportsFastMode(model.api) ? { supportsFastMode: true } : {}),
        ...(contextWindow ? { contextWindow } : {}),
      };
    }),
    defaultProvider: settings.getDefaultProvider(),
    defaultModel: settings.getDefaultModel(),
    defaultThought: settings.getDefaultThinkingLevel() ?? "medium",
  };
}

async function listPiAvailableModelEntries(refreshAvailability: boolean, extensionCwd?: string) {
  const runtime = await getProductionModelRuntime();
  scheduleProductionExtensionWarmup(runtime, extensionCwd);
  if (refreshAvailability) await refreshPiModelAvailability(runtime);
  return runtime.getAvailableSnapshot().map((model) => ({
    providerId: model.provider,
    providerName: runtime.getProvider(model.provider)?.name ?? model.provider,
    providerApi: model.api,
    model: {
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      reasoning: model.reasoning,
      thinkingLevels: thoughtLevelsOf(model),
      input: [...model.input],
      api: model.api,
    },
  }));
}

export type PiModelsAction = "get" | "upsert" | "delete" | "setDefault" | "discover";

export async function mutatePiCatalog(input: {
  action: PiModelsAction;
  extensionCwd?: string;
  provider?: PiProviderDraft;
  providerId?: string;
  defaultProvider?: string;
  defaultModel?: string;
  defaultThought?: string;
  titleSummaryEnabled?: boolean;
  titleSummaryProvider?: string;
  titleSummaryModel?: string;
  compactionProvider?: string;
  compactionModel?: string;
}): Promise<
  PiModelConfigView & {
    availableModels?: Awaited<ReturnType<typeof listPiAvailableModelEntries>>;
    discovered?: PiDiscoveredModel[];
    titleSummaryEnabled: boolean;
    titleSummaryProvider?: string;
    titleSummaryModel?: string;
    compactionProvider?: string;
    compactionModel?: string;
  }
> {
  await ensurePiSdk();
  if (
    input.action === "setDefault" &&
    input.compactionProvider?.trim() &&
    input.compactionModel?.trim() &&
    typeof Reflect.get(piCoding().AgentSession.prototype, "_runDefaultCompaction") !== "function"
  ) {
    throw new Error("This Pi SDK does not support an independent compaction model");
  }
  const agentDir = piCoding().getAgentDir();
  const settings = piCoding().SettingsManager.create(process.cwd(), agentDir);
  let file = await loadModelsJson(agentDir);
  const finish = async <T extends PiModelConfigView>(view: T) => {
    const summary = await readTitleSummarySettings(agentDir);
    const compaction = await readCompactionModelSettings(agentDir);
    if (input.action === "upsert" || input.action === "delete") {
      await notifyCompactionModelCatalogChanged(agentDir);
    }
    const availableModels =
      input.action === "discover"
        ? undefined
        : await listPiAvailableModelEntries(
            input.action === "get",
            input.action === "get" ? input.extensionCwd : undefined,
          ).catch(() => undefined);
    return {
      ...view,
      ...(availableModels ? { availableModels } : {}),
      ...(compaction.provider
        ? { compactionProvider: compaction.provider, compactionModel: compaction.model }
        : {}),
      titleSummaryEnabled: summary.enabled,
      ...(summary.provider ? { titleSummaryProvider: summary.provider } : {}),
      ...(summary.model ? { titleSummaryModel: summary.model } : {}),
    };
  };

  if (input.action === "upsert" && input.provider) {
    file = upsertProvider(file, input.provider);
    await saveModelsJson(agentDir, file);
    const runtime = await getProductionModelRuntime();
    const stored = file.providers?.[input.provider.id];
    if (stored) runtime.registerProvider(input.provider.id, toRuntimeConfig(stored) as never);
  } else if (input.action === "delete" && input.providerId) {
    file = deleteProvider(file, input.providerId);
    await saveModelsJson(agentDir, file);
    const runtime = await getProductionModelRuntime();
    runtime.unregisterProvider(input.providerId);
  } else if (input.action === "setDefault") {
    if (input.compactionProvider !== undefined || input.compactionModel !== undefined) {
      if (input.compactionProvider === undefined || input.compactionModel === undefined) {
        throw new Error("Compaction provider and model must be set or cleared together");
      }
      const runtime = await getProductionModelRuntime();
      await writeCompactionModelSettings(
        agentDir,
        { provider: input.compactionProvider, model: input.compactionModel },
        (provider, model) => Boolean(runtime.getModel(provider, model)),
      );
    }
    let defaultsChanged = false;
    if (input.defaultProvider && input.defaultModel) {
      settings.setDefaultModelAndProvider(input.defaultProvider, input.defaultModel);
      defaultsChanged = true;
    }
    if (input.defaultThought) {
      settings.setDefaultThinkingLevel(mapThought(input.defaultThought));
      defaultsChanged = true;
    }
    if (defaultsChanged) await settings.flush();
    if (
      input.titleSummaryEnabled !== undefined ||
      input.titleSummaryProvider !== undefined ||
      input.titleSummaryModel !== undefined
    ) {
      const current = await readTitleSummarySettings(agentDir);
      await writeTitleSummarySettings(
        agentDir,
        applyTitleSummaryPatch(current, {
          ...(input.titleSummaryEnabled !== undefined
            ? { enabled: input.titleSummaryEnabled }
            : {}),
          ...(input.titleSummaryProvider !== undefined
            ? { provider: input.titleSummaryProvider }
            : {}),
          ...(input.titleSummaryModel !== undefined ? { model: input.titleSummaryModel } : {}),
        }),
      );
    }
  } else if (input.action === "discover") {
    const baseUrl = input.provider?.baseUrl ?? "";
    const apiKey =
      input.provider?.apiKey || storedApiKey(file, input.providerId ?? input.provider?.id ?? "");
    const discovered = await discoverPiModels(baseUrl, apiKey);
    return finish({
      ...toPiModelConfigView(file, {
        defaultProvider: settings.getDefaultProvider(),
        defaultModel: settings.getDefaultModel(),
        defaultThought: settings.getDefaultThinkingLevel() ?? "medium",
      }),
      discovered,
    });
  }

  return finish(
    toPiModelConfigView(file, {
      defaultProvider: settings.getDefaultProvider(),
      defaultModel: settings.getDefaultModel(),
      defaultThought: settings.getDefaultThinkingLevel() ?? "medium",
    }),
  );
}

export { branchPiSessionFile };

const SESSION_RELOAD_FAILED = "fault.command.sessionReloadFailed";
const BUILTIN_SEARCH_TOOLS = ["grep", "find", "ls"] as const;

function isAgentAlreadyProcessing(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("already processing");
}

/** Pi 默认不激活这些工具。扩展卸掉后，只要定义还在就补上。 */
export function withBuiltinSearchTools(
  active: readonly string[],
  available: readonly string[],
): string[] {
  const present = new Set(available);
  const next = [...active];
  const seen = new Set(active);
  for (const name of BUILTIN_SEARCH_TOOLS) {
    if (seen.has(name) || !present.has(name)) continue;
    seen.add(name);
    next.push(name);
  }
  return next;
}

/** 子会话才省略。对话分叉有父会话 id，仍要挂 codemode / tool_search / MCP。 */
export function mountPiHostExtensions(input: {
  isolated: boolean;
  loadExtensions: boolean;
  omitHostExtensions?: boolean;
}): boolean {
  return !input.isolated && input.loadExtensions && input.omitHostExtensions !== true;
}

export function createSdkSessionFactory(
  options: {
    delegate?: DelegateProvider;
    stream?: ZCodeModelStreamPort["stream"];
    defaultSelection?: { providerId: string; modelId: string; thought?: string };
    agentDir?: string;
    capabilities?: PiCapabilityPorts;
    /** Plugin and node_repl servers, plus official-auth hooks. User servers stay in Pi mcp.json. */
    mcpCompat?: PiMcpCompat;
    skillPaths?: (cwd: string) => string[];
    /** 测试注入。生产路径仍用 Pi 的 ModelRuntime。 */
    modelRuntime?: ModelRuntime;
    onImageDiagnostic?: (diagnostic: SessionImageDiagnostic) => void;
    onRequestDiagnostic?: (diagnostic: RequestDiagnostic) => void;
  } = {},
): CreatePiSession {
  const isolated = Boolean(options.delegate || options.stream);
  const selections = new Map<string, { providerId: string; modelId: string; thought?: string }>();
  const inner =
    options.stream ??
    async function* () {
      yield { type: "done" as const };
    };
  const stream: ZCodeModelStreamPort["stream"] = async function* (input) {
    const selected =
      (input.sessionId ? selections.get(input.sessionId) : undefined) ?? options.defaultSelection;
    yield* inner({
      ...input,
      ...(selected
        ? {
            providerId: selected.providerId,
            modelId: selected.modelId,
            thought: selected.thought,
          }
        : {}),
    });
  };
  const delegate = isolated ? (options.delegate ?? createDelegateProvider({ stream })) : undefined;
  let runtimePromise: Promise<ModelRuntime> | undefined;
  const runtime = () => {
    const injected = options.modelRuntime;
    if (injected) return ensurePiSdk().then(() => injected);
    runtimePromise ??= ensurePiSdk().then(() =>
      isolated && delegate ? createIsolatedRuntime(delegate) : getProductionModelRuntime(),
    );
    return runtimePromise;
  };

  return async (input) => {
    const modelRuntime = await runtime();
    const agentDir =
      options.agentDir ??
      (input.loadExtensions ? piCoding().getAgentDir() : join(tmpdir(), "zcode-pi-no-ext"));
    const settingsManager = isolated
      ? piCoding().SettingsManager.inMemory({ retry: { enabled: false } })
      : piCoding().SettingsManager.create(input.cwd, agentDir);
    const ssh = readProcessSshRemoteSpec(input.cwd);
    // 分叉会带 parentSessionId，用来记父会话。以前用它关掉 codemode / tool_search / MCP，
    // 分支请求里就没有 codemode 和 mcp__node_repl__js。只有子会话显式省略这些扩展。
    const usePiMcp = mountPiHostExtensions({
      isolated,
      loadExtensions: input.loadExtensions,
      omitHostExtensions: input.omitHostExtensions,
    });
    let mcpRuntime: ReturnType<typeof registerableMcpServers> = [];
    let nativeTools: NativePluginToolBinding[] = [];
    let activePackageExtensions: LoadedPackagePiExtension[] = [];
    const manager = openOrCreateSession(input);
    const branches = new PackageBranchState(()=>manager);
    const packageChoices = new PackageToolVisibility();
    // 共享 ModelRuntime 可以保留别的工作区的注册。配置型选择只认本会话加载的注册。
    const packageVirtualModels = new Map<string, () => boolean>();
    const modelKey = (providerId: string, modelId: string) => JSON.stringify([providerId, modelId]);
    const resolveConfiguredModel = (providerId: string, modelId: string) =>
      packageVirtualModels.get(modelKey(providerId, modelId))?.()
        ? configuredVirtualModel(modelRuntime, providerId, modelId)
        : undefined;
    let disposePackageExtensions: (() => void) | undefined;
    const runNativePluginTool = ssh ? undefined : input.runNativePluginTool;
    // 会话级 tap：宿主在 Pi 已建立的连接上复用同一个 MCP 客户端，不另起服务。
    const taps = new McpTapRegistry();
    const codingForMcp = usePiMcp ? piCoding() : undefined;
    let lazyChrome: ReturnType<typeof loadLazyChromeDevtoolsServers> = [];
    const extraSystemPrompts = () => [
      ...(ssh ? [sshWorkspacePrompt(ssh)] : []),
      ...(lazyChrome.length > 0 ? [lazyChromeDevtoolsPrompt(lazyChrome)] : []),
    ];
    // Pi 用本机 fs 按 cwd 找 .pi/SYSTEM.md。SSH 在 Windows 上会把远端路径 resolve 成本机盘符，
    // 项目提示词实际在远端。远端文件存在时用它替换发现结果，保持「项目优先于全局」。
    // 直接传 appendSystemPrompt 会关掉文件发现，所以额外说明走 override，接在追加段后面。
    const [sshProjectSystemPrompt, sshProjectAppendPrompt] = ssh
      ? await Promise.all([
          readSshProjectSystemPrompt(ssh),
          readSshProjectSystemPrompt(ssh, "append"),
        ])
      : [undefined, undefined];
    let activePluginModePromptSection: string | undefined;
    const resourceLoader = createSessionResourceLoader(
      {
        cwd: input.cwd,
        agentDir,
        settingsManager,
        extensionFactories: [
          createPermissionExtension(input.checkPermission),
          {
            name: "picode-subagent-catalog",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              pi.on("before_agent_start", async () => {
                for (const tool of capabilityTools) await tool.refreshCatalog();
              });
            },
          },
          {
            name: "picode-package-pi-extensions",
            hidden: true,
            factory: async (pi: ExtensionAPI) => {
              pi.on("session_tree", () => branches.changed());
              pi.on("session_start", event => { if (event.reason === "reload") branches.changed(); });
              for (const ext of activePackageExtensions) {
                try {
                  const current = ext.isCurrent ?? (() => true);
                  const tools = packageChoices.bind(ext.pluginId,current,(name,toolCallId,signal)=>{
                    const target = ext.toolInteractions?.find(entry => entry.toolName === name);
                    if (!target || !input.bindToolInteraction) return;
                    const images=target.captureImageAccess?.();
                    return input.bindToolInteraction({
                      toolName:name, toolCallId, pluginId:ext.pluginId, generation:target.generation,
                      surfaceId:target.surfaceId, signal, authorize:target.captureAccess(),
                      allowsImages:()=>images?.()==="available" && orderedInteractionRoute(live?.model,modelRuntime),
                      record:async receipt=>{pi.appendEntry("picode-tool-interaction-accepted-v1",persistentInteractionReceipt(receipt));},
                    });
                  });
                  const gui = Object.assign(Object.create(ext.gui),{toolVisibility:tools.handle,branchState:branches.bind(ext.pluginId,current,ext.gui.sessionId)});
                  await invokePackagePiExtension(pi, {...ext,gui}, (providerId, modelId, registered) => {
                    const key = modelKey(providerId, modelId);
                    if (!registered) packageVirtualModels.delete(key);
                    else if (ext.isModelRegistrationCurrent) {
                      packageVirtualModels.set(key, ext.isModelRegistrationCurrent);
                    }
                  },tools.configure);
                } catch (error) {
                  // 单个同包扩展加载失败不阻塞其余插件与内置扩展，但记录警告以免静默丢失工具或钩子。
                  console.warn("pi-host failed to invoke package piExtension", {
                    pluginId: ext.pluginId,
                    entryPath: ext.entryPath,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              }
            },
          },
          ...(runNativePluginTool
            ? [
                {
                  name: "picode-native-plugin-tools",
                  hidden: true,
                  factory: (pi: ExtensionAPI) => {
                    pi.on("session_start", () => {
                      const names = new Set(pi.getAllTools().map((tool) => tool.name));
                      const registered: typeof nativeTools = [];
                      for (const binding of nativeTools) {
                        const { name, description, inputSchema } = binding.tool;
                        // Pi 在 session_start 前尚未绑定工具目录，不能在 factory 阶段查重。
                        if (names.has(name)) continue;
                        pi.registerTool({
                          name,
                          label: name,
                          description,
                          parameters: inputSchema as Parameters<
                            ExtensionAPI["registerTool"]
                          >[0]["parameters"],
                          execute: async (callId, args, signal) => binding.kind==="toolInteraction"
                            ? runDedicatedInteraction({binding,args,callId,signal,ports:options.capabilities,bind:input.bindToolInteraction,
                                modelReady:()=>orderedInteractionRoute(live?.model,modelRuntime),
                                record:async receipt=>{pi.appendEntry("picode-tool-interaction-accepted-v1",persistentInteractionReceipt(receipt));}})
                            : ({
                            content: [
                              {
                                type: "text",
                                text: await runNativePluginTool(
                                  binding,
                                  args,
                                  callId,
                                  signal,
                                  (questions) => {
                                    pi.appendEntry(NATIVE_ASK_ENTRY, { toolCallId: callId, questions });
                                  },
                                ),
                              },
                            ],
                            details: {},
                          }),
                        });
                        names.add(name);
                        registered.push(binding);
                      }
                      input.onNativePluginToolsRegistered?.(registered);
                    });
                  },
                },
              ]
            : []),
          {
            name: "picode-plugin-mode-prompt",
            hidden: true,
            factory: (pi: ExtensionAPI) => {
              pi.on("before_agent_start", (event) => {
                const sections = event.systemPromptOptions?.sections;
                if (!sections) return;
                if (activePluginModePromptSection) {
                  sections.plugin_mode = activePluginModePromptSection;
                } else {
                  delete sections.plugin_mode;
                }
              });
            },
          },
          ...(usePiMcp && codingForMcp
            ? [
                {
                  name: PLUGIN_MCP_FACTORY,
                  factory: (pi: ExtensionAPI) => {
                    for (const server of mcpRuntime)
                      pi.registerMcpServer(server.name, server.config);
                  },
                },
                codingForMcp.createCodemodeExtension(),
                codingForMcp.createToolSearchExtension(),
                createLazyChromeDevtoolsExtension(() => lazyChrome),
                codingForMcp.createMcpExtension({
                  loadConfig: () => loadZcodeMcpConfig(agentDir, input.cwd),
                  createTransport: createZcodeMcpTransport({
                    compat: options.mcpCompat,
                    sessionId: input.sessionId,
                    taps,
                    pluginOwner: (name) => mcpRuntime.find((server) => server.name === name)?.owner,
                  }),
                }),
              ]
            : []),
          createImageIngestionExtension({
            autoResize: () => settingsManager.getImageAutoResize(),
            parentSessionId: input.parentSessionId,
            onDiagnostic: options.onImageDiagnostic,
          }),
          createRequestDiagnosticsExtension({
            configuredTransport: () => settingsManager.getTransport(),
            parentSessionId: input.parentSessionId,
            onDiagnostic: options.onRequestDiagnostic,
          }),
          createSystemPromptCoalesceExtension(),
        ],
        ...(sshProjectSystemPrompt !== undefined
          ? { systemPromptOverride: () => sshProjectSystemPrompt }
          : {}),
        ...(usePiMcp || ssh || sshProjectAppendPrompt !== undefined
          ? {
              appendSystemPromptOverride: (base: string[]) => [
                ...(sshProjectAppendPrompt !== undefined ? [sshProjectAppendPrompt] : base),
                ...extraSystemPrompts(),
              ],
            }
          : {}),
      },
      async () => {
        if (runNativePluginTool) {
          nativeTools = (await options.capabilities?.nativePluginTools?.(input.cwd,{workspaceIdentity:input.workspaceIdentity})) ?? [];
        }
        const prevDispose = disposePackageExtensions;
        disposePackageExtensions = undefined;
        activePackageExtensions = [];
        packageChoices.reset();
        branches.reset();
        packageVirtualModels.clear();
        prevDispose?.();
        if (!isolated && input.loadExtensions && !input.omitHostExtensions && !ssh) {
          const plan = await options.capabilities?.nativePluginPiExtensions?.({
            cwd: input.workspacePath ?? input.cwd,
            workspaceIdentity: input.workspaceIdentity,
            sessionId: input.sessionId,
          });
          if (plan) {
            disposePackageExtensions = plan.dispose;
            const loaded: LoadedPackagePiExtension[] = [];
            for (const entry of plan.entries) {
              try {
                const factory = await loadPackagePiExtensionFactory(entry.entryPath);
                loaded.push({ ...entry, factory });
              } catch (error) {
                // 无效扩展入口跳过，不影响同一会话其它已校验扩展；同时记录原因便于定位缺失工具。
                console.warn("pi-host failed to load package piExtension", {
                  pluginId: entry.pluginId,
                  entryPath: entry.entryPath,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            }
            activePackageExtensions = loaded;
          }
        }
        // 创建时捕获的 MCP 快照不会随 SDK reload 更新；资源加载前重读，避免旧 server 和懒启动参数复活。
        if (usePiMcp) {
          mcpRuntime = registerableMcpServers(
            (await options.mcpCompat?.runtimeServers({
              cwd: input.cwd,
              sessionId: input.sessionId,
            })) ?? [],
          );
          lazyChrome = loadLazyChromeDevtoolsServers(agentDir, input.cwd);
        }
        const skillPaths = options.skillPaths?.(input.cwd) ?? [];
        return !isolated && input.loadExtensions
          ? zcodePluginLoaderExtras(input.cwd, agentDir, skillPaths)
          : { loader: { additionalSkillPaths: skillPaths } };
      },
    );
    if (!isolated && input.loadExtensions && !ssh) {
      await waitPiExtensionWarmupIfRunning(agentDir, input.cwd);
    }
    await resourceLoader.reload();
    if (!isolated && input.loadExtensions && !ssh) {
      markPiExtensionProvidersLoaded(agentDir, input.cwd);
    }
    // 本地不塞 read/bash/grep/find。Pi 自己有，扩展（pi-fff）才能按原名换掉。
    // SSH 必须换成远端读写，否则这些工具打到本机盘。
    const sshTools = ssh ? piCoding().createCodingTools(input.cwd, sshCodingToolOptions(ssh)) : [];
    let live: CreateAgentSessionResult["session"] | undefined;
    let subagentResults: ReturnType<typeof createSubagentResultDelivery> | undefined;
    const prepareNativePiExtensions = !isolated && input.loadExtensions && !input.omitHostExtensions && !ssh
      ? options.capabilities?.nativePluginPiExtensions
      : undefined;
    const listNativePluginTools = options.capabilities?.nativePluginTools;
    const listNativeStatusTools =
      runNativePluginTool && listNativePluginTools ? () => listNativePluginTools(input.cwd) : undefined;
    // 子会话要写在真实父文件旁边，目录页才扫得到。
    const launchSubagent = (
      profile: ZcodeSubagentProfile,
      task: string,
      extra: {
        signal?: AbortSignal;
        onStarted?: (childSessionId: string) => void;
        model?: ZcodeSubagentModel;
        thought?: string;
      },
    ) => {
      const { model: requestedModel, thought: requestedThought, ...rest } = extra;
      return runZcodeSubagent({
        cwd: input.cwd,
        // Pi 落盘文件名带自己的时间戳，和注册表预先拼的路径不是同一个。
        parentSessionFile: live?.sessionFile || input.sessionFile,
        owner: input.subagentOwner,
        profile,
        task,
        check: input.checkPermission,
        modelRuntime,
        model: live?.model,
        thinkingLevel: live?.thinkingLevel,
        onImageDiagnostic: options.onImageDiagnostic,
        onRequestDiagnostic: options.onRequestDiagnostic,
        parentSessionId: input.sessionId,
        agentDir,
        ...rest,
        ...(requestedModel ? { requestedModel } : {}),
        ...(requestedThought ? { requestedThought } : {}),
        ...(sshTools.length > 0 ? { sshTools } : {}),
        nativePiExtensions: prepareNativePiExtensions
          ? (sessionId) => prepareNativePiExtensions({
              cwd: input.workspacePath ?? input.cwd,
              workspaceIdentity: input.workspaceIdentity,
              sessionId,
              transient: true,
            })
          : undefined,
        listNativeStatusTools,
        runNativePluginTool,
      });
    };
    // 后台派发的所有者是这个会话：并发上限、取消与结果投递都只在它这里。
    const backgroundSubagents = createBackgroundSubagents({
      owner: input.subagentOwner,
      run: (profile, task, onStarted, launch) =>
        launchSubagent(profile, task, { onStarted, ...launch }),
      notify: (notification) => {
        // 投递失败不改子代理的结算，但不能静默：这是结果的唯一副本。
        // `details` 带着拆开的结构化事实，宿主投影把它写到 assistantText 行的
        // `subagentSettlement`，UI 才能把这条通知画成工具卡而不是一大段正文。
        void subagentResults?.notify(notification).catch((error: unknown) => {
          console.error("background subagent result delivery failed", error);
        });
      },
    });
    const capabilityTools = options.capabilities
      ? createCapabilityTools({
          cwd: input.cwd,
          ports: options.capabilities,
          check: input.checkPermission,
          sessionId: input.sessionId,
          runSubagent: (profile, task, runOptions) => {
            const launch = {
              ...(runOptions.model ? { model: runOptions.model } : {}),
              ...(runOptions.thought ? { thought: runOptions.thought } : {}),
            };
            return runOptions.background
              ? Promise.resolve(backgroundSubagents.start(profile, task, launch))
              : launchSubagent(profile, task, { signal: runOptions.signal, ...launch });
          },
        })
      : [];
    const fastMode = createFastMode(modelRuntime, () =>
      input.omitHostExtensions ? undefined : live?.agent,
    );
    const created = await piCoding().createAgentSession({
      cwd: input.cwd,
      agentDir,
      ...(isolated && delegate ? { model: delegate.model, thinkingLevel: "off" as const } : {}),
      modelRuntime: fastMode.runtime,
      customTools: [...sshTools, ...capabilityTools] as never,
      // 不传 tools 白名单，也不关 builtin。插件工具保持启用，同名工具由插件替换。
      // 插件自带的 subagent 与 PiCode 代理定义冲突，主会话禁用它。
      ...(options.capabilities ? { excludeTools: ["subagent"] } : {}),
      resourceLoader,
      sessionManager: manager,
      settingsManager,
    });
    live = created.session;
    const session = created.session;
    packageChoices.ready(name=>session.getToolDefinition(name));
    const initialModel = session.model;
    const restoreBranchModel = () => {
      if (isolated) return;
      const branch = manager.getBranch();
      const explicit = branch.findLast((entry) => entry.type === "model_change");
      const context = manager.buildSessionContext();
      const explicitModel = explicit && modelRuntime.getModel(explicit.provider, explicit.modelId);
      const config = getModelConfiguration(manager);
      // 编排请求记的是实际提供响应的模型。虚拟模型选择以分支上的显式记录为准。
      const model = config
        ? resolveConfiguredModel(config.providerId, config.modelId)
        : explicitModel?.api === "pi-virtual"
          ? explicitModel
          : context.model
            ? modelRuntime.getModel(context.model.provider, context.model.modelId) ?? explicitModel
            : initialModel;
      if (!model) return;
      // 恢复档位不能追加记录，否则会改变回退后的叶子。
      session.agent.state.model = model;
      const levels = session.getAvailableThinkingLevels();
      const thought = mapThought(context.thinkingLevel);
      session.agent.state.thinkingLevel = levels.includes(thought) ? thought : (levels[0] ?? "off");
    };
    // 冷恢复时 SDK 已恢复普通选模。插件注册生效后补齐配置型模型。
    if (getModelConfiguration(manager)) restoreBranchModel();
    const assertConfiguredModelReady = () => {
      const selected = !isolated ? getModelConfiguration(manager) : undefined;
      if (!selected) return;
      const { providerId, modelId } = selected;
      if (!resolveConfiguredModel(providerId, modelId) || session.model?.provider !== providerId ||
          session.model.id !== modelId || session.model.api !== "pi-virtual") {
        throw configuredModelUnavailable(providerId, modelId);
      }
    };
    const modelRequestListeners = new Set<(event: PiHostEvent) => void>();
    const prepareRequest = session.agent.prepareRequest;
    session.agent.prepareRequest = async (request, signal) => {
      assertConfiguredModelReady();
      const prepared = await prepareRequest?.(request, signal);
      // Pi 在 prepareRequest 中完成虚拟模型路由。旁路摘要和压缩不经过此边界。
      const model = prepared?.model ?? request.model;
      if (!signal?.aborted && model.api !== "pi-virtual") {
        const thinkingLevel = prepared?.thinkingLevel ?? request.thinkingLevel;
        for (const listener of modelRequestListeners) {
          listener({ type: "model_request_started", providerId: model.provider, modelId: model.id, thinkingLevel });
        }
      }
      return prepared ?? undefined;
    };

    const compactionModel = await bindCompactionModel(session, modelRuntime, agentDir).catch(
      async (error: unknown) => {
        await shutdownPiSession(session);
        throw error;
      },
    );
    let reloadFailure: Error | undefined;
    const assertResourcesReady = () => {
      if (reloadFailure) throw reloadFailure;
    };
    const inputIdentity = bindPiInputIdentity(session);
    // 只读兼容：Goal 已移除，但旧会话 JSONL 里可能留着 goal-state 隐藏上下文。
    // 历史条目按原样留在会话文件里，并在前置阶段就从模型上下文过滤掉，避免扩展 context hook
    // 或模型收到过期目标，同时完整保留其余普通 custom 消息。
    const previousTransformContext = session.agent.transformContext;
    session.agent.transformContext = async (messages, signal) => {
      const filtered = messages.filter(
        (message) => message.role !== "custom" || message.customType !== "goal-state",
      );
      const withReferences=projectPluginReferences(filtered);
      return previousTransformContext ? await previousTransformContext(withReferences, signal) : withReferences;
    };
    subagentResults = createSubagentResultDelivery(session);
    // 编辑历史消息会先 abort 再 prompt。abort 的 agent_settled 和插件仍可能在
    // isStreaming 落下之前再进一次 prompt。Pi 抛 already processing，调用方经常不 await，
    // 进程错误边界会把 agent 打退出：模型第一句刚写出会话就没了。这里改成 followUp。
    const rawPrompt = session.prompt.bind(session);
    session.prompt = (async (text: string, options?: Parameters<typeof session.prompt>[1]) => {
      assertResourcesReady();
      try {
        return await rawPrompt(text, options);
      } catch (error) {
        if (options?.streamingBehavior || !isAgentAlreadyProcessing(error)) throw error;
        return rawPrompt(text, { ...options, streamingBehavior: "followUp" });
      }
    }) as typeof session.prompt;
    const persistedListeners = new Set<(notice: PiPersistedMessage) => void>();
    // Bug：分叉把 row.entityId 当成树节点。Pi 的节点 id 在 appendMessage 才生成，
    // 而且发生在 message_end 监听者返回之后。不在这里接住，实时会话永远 Entry not found。
    // Pi 的路径在首次写入前就已存在于内存。只有 _persist 成功返回且 flushed 为真才算提交。
    const hasWrittenSessionFile = () =>
      manager.isPersisted() &&
      Boolean(manager.getSessionFile()) &&
      (manager as unknown as { flushed?: boolean }).flushed === true;
    const isBranchSelection = (entry: ReturnType<typeof manager.getLeafEntry>) =>
      entry?.type === "custom" && entry.customType === "picode-branch-selection";
    const selectedLeafId = () => {
      let entry = manager.getLeafEntry();
      while (entry && (entry.type === "label" || isBranchSelection(entry))) {
        entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined;
      }
      return entry?.id;
    };
    const appendMessage = manager.appendMessage.bind(manager);
    // 追踪当前活跃轮次是否已消费过首条用户消息：只在真实中途消费/写盘边界给后续 user 消息
    // 打上 guided: true（绝不在提交边界静态打标，避免原轮刚结束/abort 后新开轮误粘上一轮）。
    let activeTurnRunning = false;
    let activeTurnHasUserMessage = false;
    const stopTurnGuideTracker = session.subscribe((event) => {
      if (event.type === "agent_start") {
        // 自动重试会再次发出 agent_start，但此时仍在同一轮中；只在上一轮已结束时重置。
        if (!activeTurnRunning) {
          activeTurnRunning = true;
          activeTurnHasUserMessage = false;
        }
        return;
      }
      if (event.type === "agent_end") {
        const willRetry = "willRetry" in event && event.willRetry === true;
        if (!willRetry) {
          activeTurnRunning = false;
          activeTurnHasUserMessage = false;
        }
        return;
      }
      if (event.type === "agent_settled") {
        activeTurnRunning = false;
        activeTurnHasUserMessage = false;
        return;
      }
      if (event.type === "message_start" && event.message && typeof event.message === "object") {
        const role = "role" in event.message ? event.message.role : undefined;
        if (role === "user") {
          if (activeTurnRunning && activeTurnHasUserMessage) {
            inputIdentity.markGuided(event.message);
          } else if (activeTurnRunning) {
            activeTurnHasUserMessage = true;
          }
        }
      }
    });
    manager.appendMessage = (message) => {
      inputIdentity.restore(message);
      const entryId = appendMessage(message);
      if ((message.role === "assistant" || message.role === "user") && hasWrittenSessionFile()) {
        const picodeInput = readPiInputIdentity((message as { picodeInput?: unknown }).picodeInput);
        const toolCallIds =
          message.role === "assistant"
            ? message.content.filter((part) => part.type === "toolCall").map((call) => call.id)
            : undefined;
        for (const listener of persistedListeners)
          listener({
            role: message.role,
            entryId,
            ...(picodeInput ? { picodeInput } : {}),
            toolCallIds,
          });
      }
      return entryId;
    };
    if (!ssh) {
      // Pi 默认不激活 grep/find/ls。fff 这类扩展按原名注册时它们才出现；
      // 扩展卸掉后内置定义还在，这里把没被占用的补进激活列表。
      const active = session.getActiveToolNames();
      const next = withBuiltinSearchTools(
        active,
        ["grep", "find", "ls"].filter((name) => session.getToolDefinition(name)),
      );
      if (next.length !== active.length) session.setActiveToolsByName(next);
    }
    if (ssh) {
      // createAgentSession 会 path.resolve。Windows 上 /root/app 变成 C:\root\app，
      // 系统提示和会话头都跟着错。建完再改回远端路径，并重建提示。
      (session.sessionManager as unknown as { cwd: string }).cwd = ssh.remotePath;
      (session as unknown as { _cwd: string })._cwd = ssh.remotePath;
      session.setActiveToolsByName(session.getActiveToolNames());
    }
    let lastTurn: Promise<void> = Promise.resolve();
    let shuttingDown: Promise<void> | undefined;
    // 模型事实属于 Pi session，必须是活值：设成创建时快照会让 switchModelConfig 之后
    // 的“当前模型”永远停在旧值，进而把后续切换当成同值 noop 吞掉。
    const readCurrentModel = () => {
      const selected = !isolated ? getModelConfiguration(manager) : undefined;
      if (selected) return { providerId: selected.providerId, modelId: selected.modelId };
      return session.model
        ? { providerId: session.model.provider, modelId: session.model.id }
        : isolated && delegate
          ? { providerId: delegate.model.provider, modelId: delegate.model.id }
          : undefined;
    };
    const preparePromptText = (text: string) =>
      expandUnloadedPromptTemplate(text, {
        cwd: input.cwd,
        agentDir,
        loadedNames: new Set(session.promptTemplates.map((template) => template.name)),
      });
    return {
      ...fastMode.ports,
      mcpTaps: taps,
      sessionId: input.sessionId,
      sessionFile: session.sessionFile ?? input.sessionFile,
      get currentModel() {
        return readCurrentModel();
      },
      get pluginModelConfiguration() {
        return !isolated ? getModelConfiguration(manager)?.configuration : undefined;
      },
      // 冷恢复时直接读取 Pi 的当前档位，避免投影用固定 medium 覆盖已恢复的值。
      get thinkingLevel() {
        return session.thinkingLevel;
      },
      // 通用默认表会给非推理模型多报档位，也会漏掉 Pi 的缺省 minimal；以会话接口为准。
      thoughtLevels: () => session.getAvailableThinkingLevels(),
      listModels: () =>
        modelRuntime.getAvailableSnapshot().map((model) => ({
          providerId: model.provider,
          modelId: model.id,
          name: model.name,
        })),
      listSkills: () => session.resourceLoader.getSkills().skills.map(toPiSkillView),
      listSlashCommands: () => listSessionSlashCommands(session),
      get isStreaming() {
        return session.isStreaming;
      },
      get isIdle() {
        return session.isIdle;
      },
      setPluginModePromptSection: (section) => {
        activePluginModePromptSection = section?.trim() || undefined;
      },
      reloadResources: async () => {
        const steeringMode = session.steeringMode;
        const followUpMode = session.followUpMode;
        try {
          try {
            await session.reload();
            packageChoices.ready(name=>session.getToolDefinition(name));
            // SDK 会把扩展初始化异常记入 errors 后正常返回；否则界面会把缺失能力误报为成功。
            const errors = session.resourceLoader.getExtensions().errors;
            if (errors.length > 0) {
              throw new Error(errors.map((error) => `${error.path}: ${error.error}`).join("\n"));
            }
          } finally {
            // SDK 的 session setter 会持久化到全局 settings；这里只恢复当前 Agent 的运行时队列模式。
            session.agent.steeringMode = steeringMode;
            session.agent.followUpMode = followUpMode;
          }
          reloadFailure = undefined;
        } catch (cause) {
          // shutdown 后失败的 runtime 可能只初始化了一半，必须等完整重试成功才能继续输入。
          reloadFailure = Object.assign(
            new Error(
              `Session resource reload failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              { cause },
            ),
            { reasonCode: SESSION_RELOAD_FAILED },
          );
          throw reloadFailure;
        }
      },
      prompt: (text, options) =>
        new Promise<boolean | "handled" | "queued">((resolve, reject) => {
          assertResourcesReady();
          const extension = registeredExtensionCommandText(text, listSessionSlashCommands(session));
          if (!extension) assertConfiguredModelReady();
          // 还在跑就不要进 Pi。裸 prompt 会抛 "already processing"，
          // 推迟执行的那次 rejection 接不住，进程会直接退出。
          // 扩展命令是 Pi 在跑的时候也立刻执行的，不走这条拒绝。
          if (session.isStreaming && !extension && !options?.streamingBehavior) {
            reject(new Error("pi prompt rejected: already streaming"));
            return;
          }
          const prepared = extension ?? preparePromptText(text);
          let settled = false;
          const pending = inputIdentity
            .prompt(
              prepared,
              {
                ...(options?.images?.length ? { images: options.images } : {}),
                ...(options?.streamingBehavior
                  ? { streamingBehavior: options.streamingBehavior }
                  : {}),
                source: "rpc",
                preflightResult: (result) => {
                  settled = true;
                  if (result === "started") {
                    subagentResults?.resume();
                    lastTurn = pending;
                  }
                  resolve(result === "handled" ? "handled" : result === "queued" ? "queued" : true);
                },
              },
              options?.picodeInput,
            )
            .catch((error: unknown) => {
              if (!settled) reject(error);
            });
          // 扩展命令不是模型回合。盖掉 lastTurn 会让还在跑的那一轮被当成已经结束。
          if (!extension && !options?.streamingBehavior) lastTurn = pending;
        }),
      recordExtensionOutput: (command, text) => {
        const body = text.trim();
        if (!body) return;
        session.sessionManager.appendCustomEntry("zcode-extension-output", {
          command,
          text: body,
        });
      },
      waitTurn: () => lastTurn,
      steer: async (text, images) => {
        assertResourcesReady();
        await session.steer(preparePromptText(text), images);
      },
      followUp: async (text, images) => {
        assertResourcesReady();
        await session.followUp(preparePromptText(text), images);
      },
      cancelSteering: (input) => inputIdentity.cancelSteering(input),
      abort: () => {
        // Stop 必须先阻止后台唤醒；等 SDK abort 完成再置位会漏掉同时完成的子代理。
        subagentResults?.hold();
        inputIdentity.cancelPending();
        return session.abort();
      },
      continueAfterError: async () => {
        assertConfiguredModelReady();
        if (reloadFailure) return Promise.reject(reloadFailure);
        if (session.isStreaming) return Promise.reject(new Error("still running"));
        const prepared = omitFailedAssistantForContinue({
          sessionManager: session.sessionManager,
          replaceMessages: (messages) => {
            session.agent.state.messages = messages;
          },
        });
        if (!prepared.ok) return Promise.reject(new Error("nothing to continue"));
        return new Promise<void>((resolve, reject) => {
          let settled = false;
          const stop = session.subscribe((event) => {
            if (event.type !== "agent_start" || settled) return;
            subagentResults?.resume();
            settled = true;
            stop();
            resolve();
          });
          const done = runContinueAfterModelError(
            session as unknown as Parameters<typeof runContinueAfterModelError>[0],
          );
          lastTurn = done;
          void done.then(
            () => {
              if (settled) return;
              settled = true;
              stop();
              reject(new Error("continue did not start"));
            },
            (error: unknown) => {
              if (settled) return;
              settled = true;
              stop();
              reject(error);
            },
          );
        });
      },
      compact: async () => {
        assertResourcesReady();
        subagentResults?.hold();
        await session.compact();
      },
      compactionModel: () => compactionModel.current(),
      contextUsage: () => readPiContextUsage(session, piCoding().formatSkillsForPrompt),
      captureAbandonedBranch: (request) => {
        assertResourcesReady();
        return captureAbandonedBranch(session, request);
      },
      summarizeAbandonedBranch: async (captured, options) => {
        assertResourcesReady();
        const result = await summarizeAbandonedBranch(
          session,
          captured as Parameters<typeof summarizeAbandonedBranch>[1],
          options,
        );
        return { ...result, historyCommitted: Boolean(result.summary) && hasWrittenSessionFile() };
      },
      navigateTree: async (targetId, options) => {
        assertResourcesReady();
        const before = selectedLeafId();
        const entryCount = manager.getEntryCount();
        const result = await session.navigateTree(targetId, options);
        if (!result.cancelled && selectedLeafId() !== before) restoreBranchModel();
        const leaf = manager.getLeafEntry();
        // SDK 导航可以只挪内存叶子。确认选择记录是本次追加的，不能用旧叶子或投影变化代替。
        const changedSelection =
          (isBranchSelection(leaf) || (leaf?.type === "label" && leaf.targetId === targetId)) &&
          selectedLeafId() !== before;
        const selection = result.summaryEntry ?? (changedSelection ? leaf : undefined);
        const historyCommitted =
          !result.cancelled &&
          selection !== undefined &&
          hasWrittenSessionFile() &&
          manager.getEntries().slice(entryCount).includes(selection);
        return { ...result, historyCommitted };
      },
      abortBranchSummary: () => {
        session.abortBranchSummary();
      },
      get isCompacting() {
        return session.isCompacting;
      },
      readTree: () => readSessionTree(session.sessionManager),
      labelEntry: (id, label) => {
        labelSessionEntry(session.sessionManager, id, label);
      },
      deleteBranch: (entryId) => {
        deleteSessionBranch(session, entryId);
      },
      contextEvents: () => contextEventsOf(session.sessionManager),
      trimAssistantAtToolCall: (toolCallId: string) => {
        const manager = session.sessionManager;
        for (const entry of manager.getBranch()) {
          if (entry.type !== "message" || entry.message.role !== "assistant") continue;
          const trimmed = trimAssistantContentAtToolCall(entry.message.content, toolCallId);
          if (!trimmed || JSON.stringify(trimmed) === JSON.stringify(entry.message.content))
            continue;
          manager.appendContextEdit(entry.id, {
            content: trimmed as Extract<
              NonNullable<Parameters<typeof manager.appendContextEdit>[1]>,
              { content: unknown }
            >["content"],
          });
          // navigateTree 已经按未裁切的消息刷过模型上下文。这里再刷一次，下一次请求才停在这个工具。
          session.agent.state.messages = manager.buildSessionProjection().messages;
          return hasWrittenSessionFile();
        }
      },
      resolveEntry: (id, hint) => resolveSessionEntry(session.sessionManager, id, hint),
      branchFrom: (entryId) => {
        const file = session.sessionFile;
        if (!file) throw new Error("session file missing");
        return branchPiSessionFile(file, entryId);
      },
      hasEntry: (id) => session.sessionManager.getEntry(id) != null,
      matchUserEntry: (text) =>
        resolveSessionEntry(session.sessionManager, "", { text, role: "user" }),
      setModel: async (provider, modelId, thought, pluginConfiguration) => {
        assertResourcesReady();
        if (pluginConfiguration !== undefined && !validModelConfiguration(pluginConfiguration)) return false;
        if (isolated) {
          if (pluginConfiguration !== undefined) return false;
          const next = { providerId: provider, modelId, thought };
          selections.set(session.sessionId, next);
          selections.set(input.sessionId, next);
          return true;
        }
        const model = pluginConfiguration !== undefined
          ? resolveConfiguredModel(provider, modelId)
          : modelRuntime.getModel(provider, modelId);
        if (!model) return false;
        if (pluginConfiguration === undefined || session.model?.provider !== provider ||
            session.model.id !== modelId || session.model.api !== model.api) {
          await session.setModel(model);
        }
        if (thought) session.setThinkingLevel(mapThought(thought));
        if (pluginConfiguration !== undefined) {
          appendModelConfiguration(manager, { providerId: provider, modelId, configuration: pluginConfiguration });
        }
        return true;
      },
      setThinkingLevel: (level) => {
        assertResourcesReady();
        session.setThinkingLevel(level);
        for (const key of [session.sessionId, input.sessionId]) {
          const current = selections.get(key);
          if (current) selections.set(key, { ...current, thought: level });
        }
      },
      get sessionName() {
        return session.sessionName;
      },
      setSessionName: (name) => {
        session.setSessionName(name);
      },
      setSteeringMode: (mode) => {
        assertResourcesReady();
        session.setSteeringMode(mode);
      },
      setFollowUpMode: (mode) => {
        assertResourcesReady();
        session.setFollowUpMode(mode);
      },
      bindUi: async (ui) => {
        try {
          await session.bindExtensions({ uiContext: ui as never, mode: "rpc" });
        } catch {
          // 无 UI / 无 extension 时不挡会话创建
        }
      },
      subscribe: (listener) => {
        modelRequestListeners.add(listener);
        const stopCompaction = compactionModel.subscribe(() =>
          listener({ type: "context_usage_changed" }),
        );
        const stopSession = session.subscribe((event) => {
          if ("message" in event && event.message && typeof event.message === "object")
            inputIdentity.restore(event.message);
          const mapped = asPiEvent(event);
          if (mapped) listener(mapped);
        });
        return () => {
          modelRequestListeners.delete(listener);
          stopCompaction();
          stopSession();
        };
      },
      notePersistedMessage: (listener) => {
        persistedListeners.add(listener);
        return () => {
          persistedListeners.delete(listener);
        };
      },
      dispose: () => {
        stopTurnGuideTracker();
        disposePackageExtensions?.();
        disposePackageExtensions = undefined;
        activePackageExtensions = [];
        packageChoices.reset();
        branches.reset();
        taps.closeAll();
        subagentResults?.dispose();
        compactionModel.dispose();
        inputIdentity.cancelPending();
        backgroundSubagents.abortAll();
        return (shuttingDown ??= shutdownPiSession(session));
      },
    } satisfies PiSessionPort;
  };
}
