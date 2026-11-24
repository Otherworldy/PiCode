// Descriptors & collection (browser-safe)
export { type ServiceDescriptor, createServiceDescriptor } from "./descriptors.js";
export { ServiceCollection } from "./collection.js";
export {
  IModelSelectionService,
  IProviderSettingsService,
  type ModelSelectionView,
  type ModelSelectionViewInput,
  type ProviderSettingsProviderView,
  type ProviderSettingsView,
} from "./model-provider/providerFacadeServices.js";
export {
  createAccountRequestAuthService,
  type IAccountRequestAuthService,
  type AccountRequestAuthInput,
  type AccountRequestAuthMaterial,
  type AccountRequestAuthResolver,
} from "./model-provider/accountRequestAuthService.js";
export { IProviderProvisioningTargetService } from "./model-provider/providerProvisioning.js";
export {
  collectServiceMemoryDiagnostics,
  memoryDiagnosticsRegistry,
  registerMemoryDiagnosticsProvider,
} from "./memoryDiagnostics.js";

// Accessor
export type { IServiceAccessor } from "./accessor.js";
export {
  ConversationShareServiceError,
  createUnsupportedConversationShareService,
  IConversationShareService,
} from "./conversation-share/conversationShare.js";
export type {
  ConversationShareSelection,
  ConversationSharePublishProgress,
  ConversationShareImportProgress,
  ImportConversationShareInput,
  ImportConversationShareResult,
  ImportedConversationShare,
  ConversationShareServiceErrorKind,
  ConversationShareFailureIssue,
  ConversationShareFailureIssueCode,
  ConversationSharePreflightInput,
  ConversationSharePreflightResult,
  ConversationShareAllowedArtifact,
  ConversationShareTurnPreflightResult,
  PublishTextConversationInput,
} from "./conversation-share/conversationShare.js";
// Conversation share 的具体实现依赖 Node 文件系统，只能从 @picode/services/node 引入；
// 根入口必须保持 browser-safe，避免 renderer 解析到 node:* 模块。

// File service — IFileService is both a type (interface) and value (descriptor)
export { IFileService } from "./file/file.js";
export { IMediaPreviewService } from "./media-preview/mediaPreview.js";
export type { MediaPreviewPreparation } from "./media-preview/mediaPreview.js";

// Git service — IGitService is both a type (interface) and value (descriptor)
export { IGitService } from "./git/git.js";
export { IGitCheckpointService } from "./git/gitCheckpoint.js";

// System service — ISystemService is both a type (interface) and value (descriptor)
export { ISystemService } from "./system/system.js";

// Terminal service — ITerminalService is both a type (interface) and value (descriptor)
export { ITerminalService } from "./terminal/terminal.js";

// Setting service — ISettingService is both a type (interface) and value (descriptor)
export { ISettingService } from "./setting/setting.js";

// Credential service — ICredentialService is both a type (interface) and value (descriptor)
export { ICredentialService } from "./credential/credential.js";

// Broadcast service — IBroadcastService is both a type (interface) and value (descriptor)
export { IBroadcastService } from "./broadcast/broadcast.js";

export type {
  BroadcastClaimAcquireResult,
  BroadcastClaimLease,
  BroadcastMessage,
} from "./broadcast/broadcast.js";

// 客户端可见广播服务的保留频道边界；Host 所有者实例不经此包装。
export {
  RESERVED_BROADCAST_CHANNEL_MESSAGE,
  guardReservedBroadcastChannels,
  isReservedBroadcastChannel,
} from "./broadcast/reservedBroadcastChannels.js";

// PiCode task wrapper service — task 列表/置顶/归档等 app 侧包装状态入口。
export { IZCodeTaskService } from "./session/picodeTaskService.js";
export type {
  ZCodeArchivedTaskDeletionResult,
  ZCodeTaskListKind,
  ZCodeTaskListQuery,
  ZCodeTaskListResult,
  ZCodeTaskListSortBy,
  ZCodeTaskListWorkspaceScope,
  ZCodeTaskReadyOutcome,
  ZCodeGroupedTaskRef,
  ZCodeGroupedTaskView,
  ZCodeGroupedTaskViewNode,
  ZCodeGroupedTaskViewOrderInput,
  ZCodeGroupedTaskViewQuery,
  ZCodeGroupedTaskViewStructure,
  ZCodeGroupedTaskViewStructureMember,
  ZCodeGroupedTaskViewStructureTopOrder,
  ZCodeGroupedTaskViewTopLevelNodeRef,
  ZCodeTaskGroup,
  ZCodeTaskGroupColor,
} from "./session/picodeTaskService.js";
export type { ZCodeTaskListItem } from "./session/picodeTaskListTypes.js";

export { IWindowControllerService } from "./window-controller/windowController.js";
export type {
  WindowHostControllerFrame,
  WindowHostControllerMutation,
  WindowHostControllerTaskListItem,
  WindowHostControllerTaskListResult,
} from "./window-controller/windowController.js";

// PiCode agent service — IZCodeAgentService is both a type (interface) and value (descriptor)
export {
  IZCodeAgentService,
  type ZCodeAgentLocalRuntimeChildProcesses,
  ZCODE_AGENT_RUNTIME_UNAVAILABLE_CODE,
} from "./picode-agent/picodeAgent.js";
export {
  isZCodeAgentMcpStatusModeUnsupportedError,
  ZCODE_AGENT_MCP_STATUS_MODE_UNSUPPORTED_ERROR_CODE,
  ZCodeAgentMcpStatusModeUnsupportedError,
} from "./picode-agent/picodeAgentErrors.js";
export {
  createZCodeAgentConnectionScope,
  readTrustedZCodeAgentV4Connection,
} from "./picode-agent/picodeAgentConnectionScope.js";
// 原生插件客户端附件（OpenSpec task 1.3）：Host 侧每端口 facade 与受信 client 登记表。
// 帧只走 Host→CLI 私有方法，不注册成任何 MessagePort channel。
export {
  createNativePluginAttachment,
  nativePluginAttachmentClients,
  withNativePluginAttachment,
} from "./picode-agent/nativePluginAttachment.js";
export type {
  NativePluginAttachmentClientKind,
  NativePluginAttachmentFacade,
  NativePluginAttachmentOutcome,
} from "./picode-agent/nativePluginAttachment.js";
// 静态原生会话面板（`session.panel`）：端口 facade 身份由 Host 闭包注入，帧只走私有方法。
export { withNativePluginSessionPanelRequest } from "./picode-agent/nativePluginPanel.js";
// 受管文件引用（OpenSpec task 4.6 Host 半段）：select-file 交接后的引用所有者。
export { createPluginFileReferenceOwner } from "./picode-agent/nativePluginFileReferences.js";
export {
  PLUGIN_FILE_REFERENCE_LIMITS,
  PLUGIN_FILE_REFERENCE_SURFACES,
} from "./picode-agent/nativePluginFileReferencesContract.js";
export type {
  CreatePluginFileReferenceOwnerOptions,
  PluginFileReferenceFailureReason,
  PluginFileReferenceFileIdentity,
  PluginFileReferenceInstance,
  PluginFileReferenceInstanceHandle,
  PluginFileReferenceIssueOutcome,
  PluginFileReferenceLimits,
  PluginFileReferenceMissingReason,
  PluginFileReferenceOpenOutcome,
  PluginFileReferenceOpenRejectionReason,
  PluginFileReferenceOpenTarget,
  PluginFileReferenceOwner,
  PluginFileReferenceReadOutcome,
  PluginFileReferenceRejectionReason,
  PluginFileReferenceScope,
  PluginFileReferenceStoragePort,
  PluginFileReferenceSurface,
  PluginFileReferenceWorkspaceFilePort,
  PluginFileReferenceWorkspaceResolveOutcome,
} from "./picode-agent/nativePluginFileReferencesContract.js";
// 一次性平台选择票据与私有 Host 交接（OpenSpec task 4.6 中间层）。
export { createPluginPlatformSelectionOwner } from "./picode-agent/nativePluginPlatformSelection.js";
export { createPluginPlatformHandover } from "./picode-agent/nativePluginPlatformHandover.js";
export type {
  CreatePluginPlatformHandoverOptions,
  CreatePluginPlatformSelectionOwnerOptions,
  PluginPlatformHandover,
  PluginPlatformHandoverOutcome,
  PluginPlatformSelectionAttachmentBinding,
  PluginPlatformSelectionConnection,
  PluginPlatformSelectionConsumeOutcome,
  PluginPlatformSelectionConsumeRejectionReason,
  PluginPlatformSelectionInstance,
  PluginPlatformSelectionIssueOutcome,
  PluginPlatformSelectionIssueRejectionReason,
  PluginPlatformSelectionLimits,
  PluginPlatformSelectionOwner,
  PluginPlatformSelectionResolveAttachment,
  PluginPlatformSelectionSurface,
  PluginPlatformSelectionVerify,
} from "./picode-agent/nativePluginPlatformSelectionContract.js";
export {
  createPluginHostPreferencesSnapshotReader,
  projectPluginHostPreferencesEvent,
} from "./setting/pluginHostPreferences.js";
export type { ObservableSettingService } from "./setting/observableSettingService.js";
export type {
  ZCodeAgentConnectionScope,
  ZCodeAgentV4ClientMode,
  ZCodeAgentV4ConnectionContext,
} from "./picode-agent/picodeAgentConnectionScope.js";
export type {
  ZCodeAgentAttachmentBeginParams,
  ZCodeAgentAttachmentChunkParams,
  ZCodeAgentAttachmentTerminalParams,
  ZCodeAgentCreateSessionParams,
  ZCodeAgentCuaPermissionObservation,
  ZCodeAgentInitializeResult,
  ZCodeAgentStorageStartupSnapshot,
  ZCodeAgentRuntimeLifecycleEvent,
  ZCodeAgentRuntimePolicy,
  ZCodeAgentReadSessionParams,
  ZCodeAgentResumeSessionParams,
  ZCodeAgentRunAutomationNowResult,
  ZCodeAgentSendPromptParams,
  ZCodeAgentServiceEvent,
  ZCodeAgentSessionSubscribeParams,
  ZCodeAgentSessionTarget,
  ZCodeAgentSetModeParams,
  ZCodeAgentSetModelParams,
  ZCodeAgentSetThoughtLevelParams,
  ZCodeAgentWorkspaceTarget,
} from "./picode-agent/picodeAgent.js";

// PiCode session service — app-facing session facade without PiCode Agent naming.
export { IZCodeSessionService } from "./picode-session/picodeSession.js";
export type {
  ZCodeSessionCreateParams,
  ZCodeSessionEventsParams,
  ZCodeSessionInitializeResult,
  ZCodeSessionListParams,
  ZCodeSessionMessagesParams,
  ZCodeSessionReadParams,
  ZCodeSessionResumeParams,
  ZCodeSessionServiceEvent,
  ZCodeSessionSetModeParams,
  ZCodeSessionSetModelParams,
  ZCodeSessionSetThoughtLevelParams,
  ZCodeSessionSubscribeParams,
  ZCodeTaskTarget,
  ZCodeSessionWorkspaceTarget,
} from "./picode-session/picodeSession.js";

// Hooks service — IHooksService is both a type (interface) and value (descriptor).
export { IHooksService } from "./hooks/hooks.js";

// Memory service — IMemoryService is both a type (interface) and value (descriptor).
export {
  IMemoryService,
  PROJECT_MEMORY_FILE_CHANGED_ERROR_CODE,
  PROJECT_MEMORY_PREVIEW_LIMIT_EXCEEDED_ERROR_CODE,
} from "./memory/memory.js";
export type {
  ProjectMemoryFileSummary,
  ProjectMemoryWorkspaceRef,
  ProjectMemoryWorkspaceSummary,
  WorkspaceMemoryModelRef,
} from "./memory/memory.js";

export type { SessionRealtimePort } from "./session/sessionRealtimePort.js";

// FileWatcher service — IFileWatcherService is both a type (interface) and value (descriptor)
export { IFileWatcherService } from "./fileWatcher/fileWatcher.js";

// OAuth service — IOAuthService is both a type (interface) and value (descriptor)
export { IOAuthService } from "./oauth/oauth.js";

// UsageStats service — IUsageStatsService is both a type (interface) and value (descriptor)
export { IUsageStatsService } from "./usage-stats/usageStats.js";

// Storage（资源管理器「存储」tab）：数据类型在 @picode/shared；这里只导出服务接口与卷分组纯函数
export type { IStorageService } from "./storage/contract.js";

// CodingPlanSubscription service — ICodingPlanSubscriptionService is both a type (interface) and value (descriptor)
export {
  ICodingPlanSubscriptionService,
  type OffPeakClientConfig,
} from "./coding-plan-subscription/codingPlanSubscription.js";
export {
  IClientScenesService,
  type ClientSceneConfig,
  type ClientSceneItem,
  type ClientSceneOption,
  type ClientSceneResponseBody,
  type ClientScenesResponse,
} from "./client-scenes/clientScenes.js";
export { isValidCronExpr } from "./session/automationCronValidation.js";
// 闲时任务管理服务（与 automation 服务面独立）；接口/描述符 browser-safe。
export { IOffPeakTaskService } from "./session/offPeakTask.js";
export type { OffPeakUpdateTaskParams } from "./session/offPeakTask.js";
export { ITodoService } from "./todos/todo.js";

// Skills service — ISkillsService is both a type (interface) and value (descriptor)
export { ISkillsService } from "./skills/skills.js";
export { ISkillSyncService } from "./skill-sync/skillSync.js";
export { IMcpSyncService } from "./mcp-sync/mcpSync.js";
export { IPluginSyncService } from "./plugin-sync/pluginSync.js";
export {
  ICuaPermissionService,
  type CuaPermissionState,
  type CuaPermissionRestartOptions,
  type CuaPermissionStatus,
  type CuaPermissionStatusQueryOptions,
  type CuaPermissionStatusResult,
  type CuaPermissionStatusUnavailable,
  isCuaPermissionStatusAvailable,
} from "./cua-permission-broker/cuaPermissionService.js";
export {
  ICuaPipSessionService,
  type CuaPipSessionService,
} from "./cua-permission-broker/cuaPipSession.js";

// Plugins service — IPluginsService is both a type (interface) and value (descriptor)
export { IPluginsService } from "./plugins/plugins.js";
// 设置页插件管理薄服务（UI 平台能力面不再直触 zcodeAgentService）
export { IPluginManagementService } from "./plugins/pluginManagement.js";
// 成形状能力授权的管理边界：手机远控与独立 Web Host 只能改 legacy kind 级授权
export {
  assertShapedCapabilityMutationAllowed,
  guardPluginManagementShapedMutations,
  isLocalDesktopAttachment,
  isShapedCapabilityMutation,
  SHAPED_CAPABILITY_LOCAL_ONLY_MESSAGE,
} from "./plugins/pluginCapabilityMutationScope.js";

// Subagents service — ISubagentsService is both a type (interface) and value (descriptor)
export { ISubagentsService } from "./subagents/subagents.js";

// Commands service — ICommandsService is both a type (interface) and value (descriptor)
export { ICommandsService } from "./commands/commands.js";

export { ISettingsSyncService } from "./settings-sync/settingsSync.js";

export { IFeedbackService } from "./feedback/feedback.js";
export type { FeedbackUploadProgress } from "./feedback/feedback.js";
export { IPromptAttachmentTransferService } from "./prompt-attachment-transfer/promptAttachmentTransfer.js";
export type {
  PromptAttachmentStageParams,
  PromptAttachmentStageResult,
  PromptAttachmentTransferPhase,
  PromptAttachmentTransferProgress,
} from "./prompt-attachment-transfer/promptAttachmentTransfer.js";
export type {
  CreateFeedbackTicketInput,
  FeedbackAttachment,
  FeedbackAttachmentKind,
  FeedbackComment,
  FeedbackDeviceInfo,
  FeedbackListQuery,
  FeedbackListResult,
  FeedbackReporter,
  FeedbackTicketDetail,
  FeedbackTicketFramework,
  FeedbackTicketModule,
  FeedbackTicketSeverity,
  FeedbackTicketStatus,
  FeedbackTicketSummary,
  FeedbackTicketType,
} from "@picode/shared";

// 插件 UI 桥：描述符、参数类型与工厂；App-Provided Tools 另有独立描述符。
export {
  createPluginUiBridgeService,
  createPluginUiAppToolsService,
  createPluginUiSamplingService,
  IPluginUiSamplingService,
  type PluginUiSamplingParams,
  type PluginUiCancelSamplingParams,
  PluginUiBridgeError,
  IPluginUiAppToolsService,
  type PluginUiAppToolInstanceParams,
  type PluginUiAppToolCallParams,
  type PluginUiAppToolAcceptedResult,
  type PluginUiRegisterAppToolsParams,
  type PluginUiRegisterAppToolsResult,
  type PluginUiResolveAppToolCallParams,
} from "./plugin-ui-bridge/index.js";
export {
  IPluginUiBridgeService,
  type PluginUiCallToolParams,
  type PluginUiCallToolResult,
  type PluginUiPrepareSandboxParams,
  type PluginUiReadResourceParams,
  type PluginUiReadResourceResult,
  type PluginUiPluginScope,
  type PluginUiListResourcesParams,
  type PluginUiListResourcesResult,
  type PluginUiListResourceTemplatesResult,
  type PluginUiResourceSubscriptionParams,
  type PluginUiSurfaceEntry,
  type PluginUiWorkspaceTarget,
} from "./plugin-ui-bridge/contract.js";
export { IClientConfigService } from "./client-config/clientConfig.js";

export { IGenUiService } from "./gen-ui/contract.js";
export type { GenUiPrepareParams } from "./gen-ui/contract.js";

// 项目目录（共享成员、别名、目录顺序）：Host 服务描述符与错误；node 侧挂载工厂在 @picode/services/node。
export {
  IProjectCatalogActionsService,
  IProjectCatalogReadService,
  IProjectCatalogService,
  ProjectCatalogError,
} from "./project-catalog/index.js";
export type {
  ProjectCatalogChange,
  ProjectCatalogChangeEvent,
  ProjectCatalogErrorCode,
  ProjectCatalogMember,
  ProjectCatalogMemberKind,
  ProjectCatalogNavigationTarget,
  ProjectCatalogOpenTarget,
  ProjectCatalogRegisterInput,
  ProjectCatalogRegisterResult,
  ProjectCatalogRemoveResult,
  ProjectCatalogSnapshot,
} from "./project-catalog/index.js";

// 原生插件的会话列表与元数据动作（OpenSpec task 3.2）：动作目录、校验与宿主适配器工厂。
export {
  PLUGIN_TASK_METADATA_ACTIONS,
  PLUGIN_TASK_METADATA_DEFAULT_LIMIT,
  PLUGIN_TASK_METADATA_MAX_LIMIT,
  PLUGIN_TASK_METADATA_MAX_SCAN,
  PLUGIN_TASK_METADATA_RESULT_STATUSES,
  PluginTaskMetadataError,
  createPluginSessionMetadataBridge,
  getPluginTaskMetadataAction,
  isPluginTaskMetadataAction,
  listPluginTaskMetadataActions,
  pluginTaskMetadataWorkspaceKey,
  resolvePluginTaskMetadataScope,
  toPluginTaskMetadataSession,
} from "./plugin-session-metadata/index.js";
export type {
  PluginTaskMetadataAction,
  PluginTaskMetadataActionDescriptor,
  PluginTaskMetadataBridge,
  PluginTaskMetadataBridgeOptions,
  PluginTaskMetadataCall,
  PluginTaskMetadataChangePort,
  PluginTaskMetadataDeletion,
  PluginTaskMetadataErrorCode,
  PluginTaskMetadataListEvent,
  PluginTaskMetadataOwnerPort,
  PluginTaskMetadataPage,
  PluginTaskMetadataResult,
  PluginTaskMetadataScope,
  PluginTaskMetadataSession,
  PluginTaskMetadataStatus,
  PluginTaskMetadataSubscription,
  PluginTaskMetadataTarget,
  PluginTaskMetadataTaskPort,
} from "./plugin-session-metadata/index.js";
