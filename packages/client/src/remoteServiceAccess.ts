import { IGenUiService } from "@picode/services";
import {
  PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS,
  ServiceChannels,
  ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS,
  pluginPlatformOpenHostResultSchema,
  pluginPlatformOpenWorkspaceFileRequestSchema,
  pluginPlatformSelectionHandoverRequestSchema,
  pluginPlatformSelectionTicketOutcomeSchema,
  pluginPlatformSelectionTicketRequestSchema,
  pluginScopedPlatformIntentResultSchema,
  zcodeNativePluginGuiResultSchema,
  zcodeNativePluginGuiTargetSchema,
  zcodeNativePluginPageControlResultSchema,
  zcodeNativePluginPageSettingsDeliverySchema,
  zcodeNativePluginPageSettingsTargetSchema,
  zcodeNativePluginPageTargetSchema,
} from "@picode/shared";
import { ProxyChannel, type IChannelClient } from "@picode/rpc";
import type { INativePluginGuiService } from "@picode/services";
import {
  IFileService,
  IMediaPreviewService,
  IGitService,
  IGitCheckpointService,
  ISystemService,
  ITerminalService,
  ISettingService,
  IProjectCatalogActionsService,
  IProjectCatalogReadService,
  ICredentialService,
  IBroadcastService,
  IZCodeTaskService,
  IZCodeAgentService,
  IZCodeSessionService,
  ICuaPermissionService,
  IConversationShareService,
  IFileWatcherService,
  IOAuthService,
  IModelSelectionService,
  IProviderSettingsService,
  IProviderProvisioningTargetService,
  IUsageStatsService,
  ICodingPlanSubscriptionService,
  IClientConfigService,
  IClientScenesService,
  IOffPeakTaskService,
  ITodoService,
  ISkillsService,
  ISkillSyncService,
  IMcpSyncService,
  IPluginUiAppToolsService,
  IPluginUiSamplingService,
  IPluginUiBridgeService,
  IPluginSyncService,
  IPluginsService,
  IPluginManagementService,
  ISubagentsService,
  ICommandsService,
  IHooksService,
  IMemoryService,
  ISettingsSyncService,
  IFeedbackService,
  IPromptAttachmentTransferService,
  IWindowControllerService,
  type IServiceAccessor,
} from "@picode/services";

export interface RemoteServiceAccessOptions {
  projectCatalog?: boolean;
  nativePluginGui?: boolean;
  nativePluginPages?: boolean;
  /** 每条已认证附件的原生插件文件选择（票据 + 交接）；只有 local 附件提供。 */
  nativePluginPlatformSelection?: boolean;
}

/**
 * RemoteServiceAccess — 通过 ChannelClient 自动创建类型安全的服务代理
 *
 * 新增服务只需在此添加一个 getter。
 */
export class RemoteServiceAccess implements IServiceAccessor {
  readonly fileService: IFileService;
  readonly mediaPreviewService: IMediaPreviewService;
  readonly gitService: IGitService;
  readonly gitCheckpointService: IGitCheckpointService;
  readonly systemService: ISystemService;
  readonly terminalService: ITerminalService;
  readonly settingService: ISettingService;
  readonly projectCatalogReadService?: IProjectCatalogReadService;
  readonly projectCatalogActionsService?: IProjectCatalogActionsService;
  readonly nativePluginGuiService?: INativePluginGuiService;
  readonly nativePluginPageService?: IServiceAccessor["nativePluginPageService"];
  readonly nativePluginPlatformSelectionService?: IServiceAccessor["nativePluginPlatformSelectionService"];
  readonly credentialService: ICredentialService;
  readonly broadcastService: IBroadcastService;
  readonly zcodeTaskService: IZCodeTaskService;
  readonly windowControllerService: IWindowControllerService;
  readonly zcodeAgentService: IZCodeAgentService;
  readonly zcodeSessionService: IZCodeSessionService;
  // cuaPermissionService 在 IServiceAccessor 上是可选（远端/bots host 不提供），但桌面 renderer
  // 经 RPC 一定能拿到（main host 始终注册此 descriptor；非 macOS / 未启用时方法返回 available:false）。
  readonly cuaPermissionService: ICuaPermissionService;
  readonly conversationShareService: IConversationShareService;
  readonly fileWatcherService: IFileWatcherService;
  readonly oauthService: IOAuthService;
  readonly providerSettingsService: IProviderSettingsService;
  readonly modelSelectionService: IModelSelectionService;
  /** Host-only target proxy；不属于 IServiceAccessor，避免向 Renderer 暴露 Secret 写入接口。 */
  readonly providerProvisioningTargetService!: IProviderProvisioningTargetService;
  readonly usageStatsService: IUsageStatsService;
  readonly codingPlanSubscriptionService: ICodingPlanSubscriptionService;
  readonly clientConfigService: IClientConfigService;
  readonly clientScenesService: IClientScenesService;
  readonly offPeakTaskService: IOffPeakTaskService;
  readonly todoService: ITodoService;
  readonly skillsService: ISkillsService;
  readonly skillSyncService: ISkillSyncService;
  readonly mcpSyncService: IMcpSyncService;
  readonly genUiService: IGenUiService;
  readonly pluginUiBridgeService: IPluginUiBridgeService;
  readonly pluginUiSamplingService: IPluginUiSamplingService;
  readonly pluginUiAppToolsService: IPluginUiAppToolsService;
  readonly pluginSyncService: IPluginSyncService;
  readonly pluginsService: IPluginsService;
  readonly pluginManagementService: IPluginManagementService;
  readonly subagentsService: ISubagentsService;
  readonly commandsService: ICommandsService;
  readonly hooksService: IHooksService;
  readonly memoryService: IMemoryService;
  readonly settingsSyncService: ISettingsSyncService;
  readonly feedbackService: IFeedbackService;
  readonly promptAttachmentTransferService: IPromptAttachmentTransferService;

  constructor(channelClient: IChannelClient, options?: RemoteServiceAccessOptions) {
    if (options?.nativePluginGui ?? options?.nativePluginPages) {
      const guiChannel = channelClient.getChannel(ServiceChannels.NativePluginGui);
      this.nativePluginGuiService = {
        async request(rawTarget) {
          const target = zcodeNativePluginGuiTargetSchema.safeParse(rawTarget);
          if (!target.success) throw new Error("Plugin GUI bridge is unavailable");
          const result = zcodeNativePluginGuiResultSchema.safeParse(
            await guiChannel.call("request", target.data),
          );
          if (!result.success) throw new Error("Plugin GUI bridge is unavailable");
          return result.data;
        },
        onGuiEvent(workspaceKey) {
          return guiChannel.listen("events", workspaceKey);
        },
      };
    }
    if (options?.nativePluginPages) {
      const channel = channelClient.getChannel(ServiceChannels.NativePluginPages);
      this.nativePluginPageService = {
        async requestSettings(rawTarget) {
          const target = zcodeNativePluginPageSettingsTargetSchema.safeParse(rawTarget);
          if (!target.success) throw new Error("Plugin page is not available");
          await channel.call("settings", target.data);
        },
        onHostSettings(instanceId) {
          const target = zcodeNativePluginPageSettingsTargetSchema.safeParse({
            action: "subscribe",
            instanceId,
          });
          if (!target.success) throw new Error("Plugin page is not available");
          return (listener) =>
            channel.listen<unknown>(
              "hostSettings",
              target.data.instanceId,
            )((value) => {
              const delivery = zcodeNativePluginPageSettingsDeliverySchema.safeParse(value);
              if (delivery.success) listener(delivery.data);
              else if (
                value &&
                typeof value === "object" &&
                "status" in value &&
                value.status === "closed" &&
                Object.keys(value).length === 1
              ) {
                listener({ status: "closed" });
              }
            });
        },
        async control(rawTarget) {
          const target = zcodeNativePluginPageTargetSchema.safeParse(rawTarget);
          if (!target.success) throw new Error("Plugin page is not available");
          const result = zcodeNativePluginPageControlResultSchema.safeParse(
            await channel.call("control", target.data),
          );
          if (
            !result.success ||
            result.data.status !== ZCODE_NATIVE_PLUGIN_PAGE_CONTROL_STATUS[target.data.kind]
          ) {
            throw new Error("Plugin page is not available");
          }
          return result.data;
        },
      };
    }
    if (options?.nativePluginPlatformSelection) {
      const channel = channelClient.getChannel(ServiceChannels.NativePluginPlatformSelection);
      this.nativePluginPlatformSelectionService = {
        async ticket(rawRequest) {
          const request = pluginPlatformSelectionTicketRequestSchema.safeParse(rawRequest);
          if (!request.success) throw new Error("Plugin file selection is not available");
          const outcome = pluginPlatformSelectionTicketOutcomeSchema.safeParse(
            await channel.call(PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS.ticket, request.data),
          );
          if (!outcome.success) throw new Error("Plugin file selection is not available");
          return outcome.data;
        },
        async handover(rawRequest) {
          const request = pluginPlatformSelectionHandoverRequestSchema.safeParse(rawRequest);
          if (!request.success) throw new Error("Plugin file selection is not available");
          const receipt = pluginScopedPlatformIntentResultSchema.safeParse(
            await channel.call(PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS.handover, request.data),
          );
          // 回执就是共享 select-file 帧：形状不合约时丢弃，不编造一个「已选中」。
          if (!receipt.success) throw new Error("Plugin file selection is not available");
          return receipt.data;
        },
        async open(rawRequest) {
          const request = pluginPlatformOpenWorkspaceFileRequestSchema.safeParse(rawRequest);
          if (!request.success) throw new Error("Plugin file opening is not available");
          const result = pluginPlatformOpenHostResultSchema.safeParse(
            await channel.call(PLUGIN_PLATFORM_SELECTION_CHANNEL_COMMANDS.open, request.data),
          );
          if (
            !result.success ||
            (result.data.status === "resolved" &&
              (result.data.reference.referenceId !== request.data.referenceId ||
                result.data.reference.source !== "workspace"))
          ) {
            throw new Error("Plugin file opening is not available");
          }
          return result.data;
        },
      };
    }
    if (options?.projectCatalog) {
      this.projectCatalogReadService = ProxyChannel.toService<IProjectCatalogReadService>(
        channelClient.getChannel(IProjectCatalogReadService.channelName),
      );
      this.projectCatalogActionsService = ProxyChannel.toService<IProjectCatalogActionsService>(
        channelClient.getChannel(IProjectCatalogActionsService.channelName),
      );
    }
    this.fileService = ProxyChannel.toService<IFileService>(
      channelClient.getChannel(IFileService.channelName),
    );
    // Host 已注册 media-preview channel，但遗漏 renderer proxy 时，PreviewPane
    // 会静默回退到 8 MiB 的 file.readMediaPreview，导致大 MP4 无法打开。
    this.mediaPreviewService = ProxyChannel.toService<IMediaPreviewService>(
      channelClient.getChannel(IMediaPreviewService.channelName),
    );
    this.gitService = ProxyChannel.toService<IGitService>(
      channelClient.getChannel(IGitService.channelName),
    );
    this.gitCheckpointService = ProxyChannel.toService<IGitCheckpointService>(
      channelClient.getChannel(IGitCheckpointService.channelName),
    );
    this.systemService = ProxyChannel.toService<ISystemService>(
      channelClient.getChannel(ISystemService.channelName),
    );
    this.terminalService = ProxyChannel.toService<ITerminalService>(
      channelClient.getChannel(ITerminalService.channelName),
    );
    this.settingService = ProxyChannel.toService<ISettingService>(
      channelClient.getChannel(ISettingService.channelName),
    );
    this.credentialService = ProxyChannel.toService<ICredentialService>(
      channelClient.getChannel(ICredentialService.channelName),
    );
    this.broadcastService = ProxyChannel.toService<IBroadcastService>(
      channelClient.getChannel(IBroadcastService.channelName),
    );
    this.zcodeTaskService = ProxyChannel.toService<IZCodeTaskService>(
      channelClient.getChannel(IZCodeTaskService.channelName),
    );
    this.windowControllerService = ProxyChannel.toService<IWindowControllerService>(
      channelClient.getChannel(IWindowControllerService.channelName),
    );
    this.zcodeAgentService = ProxyChannel.toService<IZCodeAgentService>(
      channelClient.getChannel(IZCodeAgentService.channelName),
    );
    this.zcodeSessionService = ProxyChannel.toService<IZCodeSessionService>(
      channelClient.getChannel(IZCodeSessionService.channelName),
    );
    this.cuaPermissionService = ProxyChannel.toService<ICuaPermissionService>(
      channelClient.getChannel(ICuaPermissionService.channelName),
    );
    this.conversationShareService = ProxyChannel.toService<IConversationShareService>(
      channelClient.getChannel(IConversationShareService.channelName),
    );
    this.fileWatcherService = ProxyChannel.toService<IFileWatcherService>(
      channelClient.getChannel(IFileWatcherService.channelName),
    );
    this.oauthService = ProxyChannel.toService<IOAuthService>(
      channelClient.getChannel(IOAuthService.channelName),
    );
    this.providerSettingsService = ProxyChannel.toService<IProviderSettingsService>(
      channelClient.getChannel(IProviderSettingsService.channelName),
    );
    this.modelSelectionService = ProxyChannel.toService<IModelSelectionService>(
      channelClient.getChannel(IModelSelectionService.channelName),
    );
    Object.defineProperty(this, "providerProvisioningTargetService", {
      value: ProxyChannel.toService<IProviderProvisioningTargetService>(
        channelClient.getChannel(IProviderProvisioningTargetService.channelName),
      ),
      enumerable: false,
    });
    this.usageStatsService = ProxyChannel.toService<IUsageStatsService>(
      channelClient.getChannel(IUsageStatsService.channelName),
    );
    this.codingPlanSubscriptionService = ProxyChannel.toService<ICodingPlanSubscriptionService>(
      channelClient.getChannel(ICodingPlanSubscriptionService.channelName),
    );
    this.clientConfigService = ProxyChannel.toService<IClientConfigService>(
      channelClient.getChannel(IClientConfigService.channelName),
    );
    this.clientScenesService = ProxyChannel.toService<IClientScenesService>(
      channelClient.getChannel(IClientScenesService.channelName),
    );
    this.offPeakTaskService = ProxyChannel.toService<IOffPeakTaskService>(
      channelClient.getChannel(IOffPeakTaskService.channelName),
    );
    this.todoService = ProxyChannel.toService<ITodoService>(
      channelClient.getChannel(ITodoService.channelName),
    );
    this.skillsService = ProxyChannel.toService<ISkillsService>(
      channelClient.getChannel(ISkillsService.channelName),
    );
    this.skillSyncService = ProxyChannel.toService<ISkillSyncService>(
      channelClient.getChannel(ISkillSyncService.channelName),
    );
    this.mcpSyncService = ProxyChannel.toService<IMcpSyncService>(
      channelClient.getChannel(IMcpSyncService.channelName),
    );
    this.genUiService = ProxyChannel.toService<IGenUiService>(
      channelClient.getChannel(IGenUiService.channelName),
    );
    this.pluginUiBridgeService = ProxyChannel.toService<IPluginUiBridgeService>(
      channelClient.getChannel(IPluginUiBridgeService.channelName),
    );
    this.pluginUiSamplingService = ProxyChannel.toService<IPluginUiSamplingService>(
      channelClient.getChannel(IPluginUiSamplingService.channelName),
    );
    this.pluginUiAppToolsService = ProxyChannel.toService<IPluginUiAppToolsService>(
      channelClient.getChannel(IPluginUiAppToolsService.channelName),
    );
    this.pluginSyncService = ProxyChannel.toService<IPluginSyncService>(
      channelClient.getChannel(IPluginSyncService.channelName),
    );
    this.pluginsService = ProxyChannel.toService<IPluginsService>(
      channelClient.getChannel(IPluginsService.channelName),
    );
    this.pluginManagementService = ProxyChannel.toService<IPluginManagementService>(
      channelClient.getChannel(IPluginManagementService.channelName),
    );
    this.subagentsService = ProxyChannel.toService<ISubagentsService>(
      channelClient.getChannel(ISubagentsService.channelName),
    );
    this.commandsService = ProxyChannel.toService<ICommandsService>(
      channelClient.getChannel(ICommandsService.channelName),
    );
    this.hooksService = ProxyChannel.toService<IHooksService>(
      channelClient.getChannel(IHooksService.channelName),
    );
    this.memoryService = ProxyChannel.toService<IMemoryService>(
      channelClient.getChannel(IMemoryService.channelName),
    );
    this.settingsSyncService = ProxyChannel.toService<ISettingsSyncService>(
      channelClient.getChannel(ISettingsSyncService.channelName),
    );
    this.feedbackService = ProxyChannel.toService<IFeedbackService>(
      channelClient.getChannel(IFeedbackService.channelName),
    );
    this.promptAttachmentTransferService = ProxyChannel.toService<IPromptAttachmentTransferService>(
      channelClient.getChannel(IPromptAttachmentTransferService.channelName),
    );
  }
}
