import { zcodeProtocolMethods, type ZCodeProtocolMessage } from "@picode/shared";
import { V4_METHODS, sshChatUploadIdSchema } from "@picode/shared/picode-protocol-v4";

const NATIVE_PLUGIN_WRITE_METHODS = new Set<string>([
  zcodeProtocolMethods.pluginsSetEnabled,
  zcodeProtocolMethods.pluginsMarketplaceAdd,
  zcodeProtocolMethods.pluginsMarketplaceSetSourceEnabled,
  zcodeProtocolMethods.pluginsMarketplaceRemove,
  zcodeProtocolMethods.pluginsMarketplaceUpdate,
  zcodeProtocolMethods.pluginsInstall,
  zcodeProtocolMethods.pluginsInstallLocal,
  zcodeProtocolMethods.pluginsUninstall,
  zcodeProtocolMethods.pluginsUpdate,
  zcodeProtocolMethods.pluginsRestoreBuiltin,
  zcodeProtocolMethods.pluginsConfigure,
  zcodeProtocolMethods.pluginsResetConfig,
  zcodeProtocolMethods.pluginsGrantCapabilities,
  zcodeProtocolMethods.pluginsRevokeCapabilities,
]);

export function isNativePluginWrite(message: ZCodeProtocolMessage): boolean {
  return "id" in message && "method" in message && NATIVE_PLUGIN_WRITE_METHODS.has(message.method);
}

// MCP App 的请求由实例凭证和 callId 隔离；若与普通命令一起等待完成，
// uiCallTool 会挡住自己的 cancel/close，真实 stdio 链路将死锁。
const MCP_APP_CONCURRENT_METHODS = new Set<string>([
  zcodeProtocolMethods.mcpReadResource,
  zcodeProtocolMethods.mcpUiOpenInstance,
  zcodeProtocolMethods.mcpUiCloseInstance,
  zcodeProtocolMethods.mcpUiValidateInstance,
  zcodeProtocolMethods.mcpUiCallTool,
  zcodeProtocolMethods.mcpUiSampling,
  zcodeProtocolMethods.mcpUiCancelSampling,
  zcodeProtocolMethods.mcpUiCancelCall,
  zcodeProtocolMethods.mcpUiReadResource,
  zcodeProtocolMethods.mcpUiListResources,
  zcodeProtocolMethods.mcpUiListResourceTemplates,
  zcodeProtocolMethods.mcpUiSubscribeResource,
  zcodeProtocolMethods.mcpUiUnsubscribeResource,
  zcodeProtocolMethods.mcpUiRegisterAppTools,
  zcodeProtocolMethods.mcpUiUnregisterAppTools,
  zcodeProtocolMethods.mcpUiClaimAppToolCall,
  zcodeProtocolMethods.mcpUiResolveAppToolCall,
]);

function readAction(message: ZCodeProtocolMessage): string | undefined {
  if (!("params" in message)) return undefined;
  const params = message.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return undefined;
  const action = (params as { action?: unknown }).action;
  return typeof action === "string" ? action : undefined;
}

/** 设置页只读。改目录、查更新、装插件仍走串行队列。 */
function isSettingsCatalogRead(message: ZCodeProtocolMessage): boolean {
  if (!("method" in message)) return false;
  if (
    message.method === zcodeProtocolMethods.pluginsList ||
    message.method === zcodeProtocolMethods.pluginsOverview ||
    message.method === zcodeProtocolMethods.pluginsOverviewWithSources ||
    message.method === zcodeProtocolMethods.pluginsCapabilities ||
    message.method === zcodeProtocolMethods.pluginsDescribe
  ) {
    return true;
  }
  const action = readAction(message);
  return (
    (message.method === zcodeProtocolMethods.piModelsMutate && action === "get") ||
    (message.method === zcodeProtocolMethods.piPlugins &&
      (action === "list" || action === "search" || action === "prerequisites"))
  );
}

/** `operation.kind` 只用于调度，载荷校验和授权由 server 负责。 */
export function readNativePluginGuiOperationKind(message: ZCodeProtocolMessage): unknown {
  if (!("method" in message) || message.method !== zcodeProtocolMethods.nativePluginGui) return;
  const params = message.params;
  if (typeof params !== "object" || params === null) return;
  const operation = (params as { operation?: unknown }).operation;
  if (typeof operation !== "object" || operation === null) return;
  return (operation as { kind?: unknown }).kind;
}

/** 长活面板调用不能占住 FIFO，否则后续 unsubscribeSurface 会被挡住。 */
function isConcurrentNativePluginGui(message: ZCodeProtocolMessage): boolean {
  const kind = readNativePluginGuiOperationKind(message);
  return (
    kind === "subscribeSurface" ||
    kind === "call" ||
    kind === "resolveInteraction" ||
    kind === "pollEvents"
  );
}

export function readNativePluginPageKind(message: ZCodeProtocolMessage): unknown {
  if (!("method" in message) || message.method !== zcodeProtocolMethods.nativePluginPage) return;
  const params = message.params;
  if (typeof params !== "object" || params === null) return;
  return (params as { kind?: unknown }).kind;
}

function isNativePluginPageSettings(message: ZCodeProtocolMessage): boolean {
  return (
    "id" in message &&
    "method" in message &&
    message.method === zcodeProtocolMethods.nativePluginPageSettings
  );
}

function isSshChatTransfer(message: ZCodeProtocolMessage): boolean {
  if (!("method" in message)) return false;
  if (message.method === zcodeProtocolMethods.sshChatAttachment) return true;
  if (message.method !== V4_METHODS.attachmentCommit) return false;
  const params = message.params;
  // 两种来源均可能等待 SCP；不能占住释放操作或下一草稿的 FIFO。票据归属与接纳仍由会话校验。
  return typeof params === "object" && params !== null && "uploadId" in params &&
    sshChatUploadIdSchema.safeParse(params.uploadId).success;
}

export function shouldBypassProcessingQueue(message: ZCodeProtocolMessage): boolean {
  // 模型任务占住串行队列时，停止/取消请求必须仍能进入 server，
  // 才能把底层 AbortSignal 传给真实模型请求。控制面只旁路当前执行，普通请求仍保持串行。
  // 设置页的模型目录、插件列表和市场搜索是只读。跟会话命令排队会让首次打开一直停在「正在读取」。
  const pageKind = readNativePluginPageKind(message);
  return (
    "id" in message &&
    "method" in message &&
    (message.method === zcodeProtocolMethods.sessionStop ||
      message.method === zcodeProtocolMethods.workspaceCancelGenerateText ||
      MCP_APP_CONCURRENT_METHODS.has(message.method) ||
      isSshChatTransfer(message) ||
      isConcurrentNativePluginGui(message) ||
      pageKind === "read" ||
      pageKind === "configureSettingsPage" ||
      isNativePluginPageSettings(message) ||
      isSettingsCatalogRead(message))
  );
}
