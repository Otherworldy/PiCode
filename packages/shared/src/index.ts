export type {
  FileBinaryPreview,
  FileEntry,
  FileMediaPreview,
  FileStat,
  FileTextSlice,
  FileWatchEvent,
  WorkspaceFileEntry,
  SystemInfo,
  AppSettings,
  IntegratedTerminalShellDialect,
  IntegratedTerminalShellOption,
  IntegratedTerminalShellSelection,
  Locale,
  LocalePreference,
  ZCodeInteractionBehavior,
  TabId,
  TabState,
  ResourceUsageCategory,
  ResourceUsageBaseGroupKey,
  ResourceUsageProcess,
  HostResourceUsageProcess,
  ResourceUsageSnapshot,
  RemoteTargetSnapshot,
  RemoteWorkspaceSessionEntry,
  PersistedWorkspaceSessionEntry,
} from "./protocol.js";
export type { WorkspacePurpose } from "./workspacePurpose.js";
export { DEFAULT_LOCALE } from "./protocol.js";
export {
  PROTOCOL_METHOD_NOT_FOUND_CODE,
  hasMethodNotFoundCode,
  isMethodNotFoundError,
  isMethodNotFoundFor,
} from "./protocol-errors.js";
export { ZCODE_VERSION, ZCODE_COMMIT, ZCODE_BUILD_TIME } from "./version.js";
export type { HelloMessage, HelloAckMessage } from "./handshake.js";
export type { ZCodeEnv, ZCodeProductFlavor } from "./env.js";
export type { RemoteAssetInstallMode } from "./remoteAssetInstallMode.js";
export type {
  RemoteResourcePackageId,
  RemoteResourcePackageSelection,
} from "./remoteResourcePackages.js";
export type {
  DockerConnectOptions,
  RemoteTarget,
  SSHConnectOptions,
  SshProxyEndpoint,
  SshProxyKind,
  SshRemotePlatform,
  WSLConnectOptions,
} from "./remoteTarget.js";
export {
  buildRemoteWorkspaceIdentity,
  resolveRemoteWorkspaceSessionIdentity,
  stripRemoteTargetSecrets,
} from "./remoteTarget.js";
export { buildSshRemoteHostKey } from "./remoteSshHostKey.js";
export { buildRemoteEnvironmentKey } from "./remoteEnvironmentKey.js";
export type {
  ShortcutChannel,
  ShortcutCommandEntry,
  ShortcutCommandId,
  ParsedShortcutBinding,
} from "./shortcutCommands.js";
export {
  SHORTCUT_COMMANDS,
  isPluginShortcutId,
  getDefaultShortcutBindings,
  isValidShortcutBinding,
  normalizeShortcutKey,
  parseShortcutBinding,
  serializeShortcutBinding,
} from "./shortcutCommands.js";
export {
  ZCODE_ENV,
  ZCODE_PRODUCT_FLAVOR,
  ZCODE_APP_VERSION_ENV,
  ZCODE_BUILD_COMMIT_ID_ENV,
  RUNTIME_ZCODE_DEBUG,
  normalizeZCodeEnv,
  normalizeZCodeProductFlavor,
} from "./env.js";
export * from "./errors.js";
export type { SessionCreateSource } from "./sessionCreateSource.js";
export { resolveSafeEndpointHostname } from "./endpointHostname.js";
export * from "./validation.js";
export * from "./api.js";
export * from "./picode-protocol/index.js";
export {
  isRecommendedPiPluginInstalled,
  isRecommendedPiPluginSource,
  recommendedPiPluginSourceMatches,
  recommendedPiPlugins,
  recommendedPiPluginSources,
  type RecommendedPiPluginSource,
} from "./recommended-pi-plugins.js";
export {
  PI_PLUGIN_CATALOG_PAGE_SIZE,
  normalizePiPluginInstallSource,
  piPluginInstallSourceInstalled,
  piPluginSourcesMatch,
} from "./pi-plugin-source.js";
export * from "./account-provider-state.js";
// re-home：旧协议承重面的幸存文件（消费者继续走 barrel，零感知）
export * from "./picode-protocol-legacy-types.js";
export * from "./picode-task-types-core.js";
export { resolveVersionedTaskTitle } from "./picode-task-title.js";
export * from "./task-realtime-core.js";
export * from "./remote-workspace-identity.js";
export * from "./picode-api-retry-status.js";
export * from "./picode-network-debug-status.js";
export * from "./picode-session-visible-content.js";
export * from "./official-mcp-auth.js";
export * from "./official-mcp-tool-error.js";
export * from "./conversation-message-projection-policy.js";
export * from "./conversation-share.js";
export * from "./conversation-preview-artifacts.js";
export * from "./picode-session-task-status.js";
export * from "./picode-tool-projection-memory.js";
export * from "./picode-slash-command-help.js";
export * from "./picodeEndpoint.js";
export * from "./picode-source-headers.js";
export * from "./picode-agent-policy.js";
export * from "./picode-media-policy.js";
export * from "./media-preview.js";
export * from "./plugin-display-name.js";
export * from "./picode-agent-runtime.js";
export * from "./runtimeEnv.js";
export * from "./markdown-artifact-images.js";
export * from "./serviceAuthority.js";
export * from "./server-remote.js";
export * from "./appUpdate.js";

export interface ICredentialStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export * from "./test-ids.js";
export * from "./channels.js";
export * from "./storage.js";
export * from "./oauth.js";
export * from "./desktopMenu.js";
export * from "./feedback.js";
export * from "./e2e-test-bridge.js";
export * from "./remoteAppConfig.js";
export * from "./helpAppConfig.js";
export * from "./remoteAssetInstallMode.js";
export * from "./remoteResourcePackages.js";
export * from "./plan-identity.js";
export {
  BROWSER_SCREENSHOT_SURFACE_PREPARE_TIMEOUT_MS,
  BROWSER_VIEW_RESTORE_BOOTSTRAP_URL,
  LOCAL_MEDIA_PREVIEW_SCHEME,
  DesktopCommandIds,
  buildLocalMediaPreviewUrl,
  createOpenInEditorRemoteTarget,
} from "./platform.js";
export type {
  BrowserViewSurfaceScaleMode,
  DesktopZoomState,
  WindowControlsOverlayMetrics,
} from "./platform.js";
export type { LaunchMarks } from "./launchMarks.js";
export { LAUNCH_MARKS_QUERY_KEY, parseLaunchMarks, serializeLaunchMarks } from "./launchMarks.js";
export type {
  CancelPendingRemoteConnectionRequest,
  BindRemoteWorkspaceSessionContextRequest,
  BrowserTabResidencyState,
  BrowserViewCloseTabNotification,
  BrowserViewCloseTabRequest,
  BrowserViewOperationPayload,
  BrowserViewResidencyReportPayload,
  BrowserViewResidencyTransitionPayload,
  BrowserViewRestoredTabShell,
  BrowserViewRestoreTabsRequest,
  BrowserViewScreenshotSurfacePreparePayload,
  BrowserViewScreenshotSurfaceReadyPayload,
  BrowserViewScreenshotSurfaceReleasePayload,
  BrowserViewViewportChangedPayload,
  ChromeBrowserDataImportError,
  ChromeBrowserDataImportOptions,
  ChromeBrowserDataImportResult,
  ConnectRemoteRequest,
  CreateTempTextAttachmentRequest,
  CreateTempTextAttachmentResult,
  SaveFileRequest,
  SaveFileResult,
  PrintPageToPdfResult,
  DesktopCommandId,
  CuaOsSupport,
  DesktopWindowChromeState,
  DesktopTitleBarTheme,
  DockerContainerInfo,
  EditorInfo,
  ApplicationIconInfo,
  ApplicationIconLocator,
  ApplicationIconRequest,
  BrowserGuestAttachRejectReason,
  BrowserGuestAttachResult,
  EmbeddedBrowserDataClearResult,
  EmbeddedBrowserOpenUrlRequest,
  IPlatformService,
  OpenInEditorRemoteTarget,
  OpenInEditorOptions,
  RemoteConnectionRuntimeLog,
  RemoteSessionClosedEvent,
  RemoteServiceSession,
  SSHConfigAliasOption,
  TaskNotificationPayload,
  WindowControlsOverlayReadyPayload,
  WSLDistro,
  ZCodeStdioTapDevState,
} from "./platform.js";
export type {
  CuaAccessibilitySettingsResult,
  CuaPermissionKind,
  OpenCuaPermissionOnboardingOptions,
  PrepareCuaHelperPermissionDragResult,
} from "./cuaAccessibilitySettings.js";
export type { ZCodeTaskCreateResult } from "./picode-task-types.js";
export * from "./picode-task-types.js";
export * from "./automation-types.js";
export * from "./off-peak-types.js";
export * from "./background-task-control-merge.js";
export * from "./background-task-controls.js";
export * from "./background-task-notifications.js";
export * from "./background-bash-jobs.js";
export * from "./picode-agent-model-state.js";
export * from "./task-realtime.js";
export { formatTimestamp, formatLogPrefix } from "./log-format.js";
export * from "./model-provider-types.js";
export * from "./model-provider-family.js";
export * from "./provider-family-connection-selection.js";
export * from "./provider-provisioning.js";
export * from "./custom-model-value.js";
export * from "./model-selection-types.js";
export * from "./model-selection-key.js";
export * from "./model-selection.js";
export * from "./legacy-model-provider-identity.js";
export * from "./official-glm-model-id.js";
export * from "./skills-types.js";
export * from "./skill-sync.js";
export * from "./mcp-sync.js";
export * from "./plugin-sync.js";
export * from "./remote-sync.js";
export * from "./plugin-types.js";
export * from "./subagents-types.js";
export * from "./builtin-subagents.js";
export * from "./settings-source.js";
export * from "./settings-errors.js";
export * from "./app-runtime-preferences.js";
export * from "./host-shared-preferences.js";
export * from "./plugin-host-preferences.js";
export * from "./plugin-workspace-git.js";
export * from "./plugin-workspace-files.js";
export * from "./plugin-task-services.js";
export * from "./plugin-session-list.js";
export * from "./plugin-session-metadata-write.js";
export * from "./plugin-workspace-changes.js";
export * from "./workspace-task-change.js";
export * from "./plugin-projects.js";
export * from "./plugin-scoped-platform-intents.js";
export * from "./plugin-platform-selection-handover.js";
export * from "./conversation-selection-delivery.js";
export * from "./plugin-host-preferences-delivery.js";
export * from "./command-types.js";
export * from "./plugin-manifest-paths.js";
export * from "./plugin-marketplaces.js";
export * from "./lineChangeStat.js";
export * from "./process-names.js";
export * from "./mcp.js";
export * from "./runtime-tool-runtime.js";
export * from "./git.js";
export * from "./assistant-message-parts.js";
export * from "./picodePersistedMessageMerge.js";
export * from "./assistant-presentation.js";
export * from "./tool-call-summary.js";
export * from "./tool-identity.js";
export * from "./streaming-tool-input-preview.js";
export * from "./tool-plan-adapter.js";
export * from "./permission-request-preview.js";
export * from "./settings-sync.js";
export * from "./uuid.js";
export * from "./usage-stats.js";
export * from "./coding-plan-subscription.js";
export * from "./forceUpdate.js";
export * from "./intranetProbe.js";
export * from "./intranetDefaults.js";
export * from "./hooks.js";
export * from "./openrouter-attribution.js";
export * from "./workspaceSessionRestore.js";
export * from "./skill-scan-policy.js";
export * from "./browser-use/index.js";

export * from "./coding-plan-reset.js";
export {
  parseSubagentMarkdownSelection,
  formatSubagentMarkdownModel,
} from "./subagent-markdown-selection.js";
export * from "./memoryDiagnostics.js";
export * from "./database-startup.js";
export * from "./progressWatchdog.js";
export * from "./execution-state.js";

export { bashOutputDisplaySchema } from "./bash-output-display.js";
export * from "./pluginStoreOrder.js";
export * from "./clientConfig.js";
export * from "./pluginStoreOrdering.js";
export * from "./session-debug.js";
export { redactFeedbackText } from "./feedbackPrivacy.js";
export {
  DESKTOP_PET_BUBBLE_MAX_HEIGHT,
  DESKTOP_PET_BUBBLE_MAX_OFFSET,
  DESKTOP_PET_BUBBLE_MAX_WIDTH,
  DESKTOP_PET_BUBBLE_MIN_HEIGHT,
  DESKTOP_PET_BUBBLE_MIN_WIDTH,
  DESKTOP_PET_DISPLAY_SCALE_DEFAULT,
  DESKTOP_PET_DISPLAY_SCALE_MAX,
  DESKTOP_PET_DISPLAY_SCALE_MIN,
  DESKTOP_PET_AUTO_PAGE_MS_DEFAULT,
  DESKTOP_PET_AUTO_PAGE_MS_MAX,
  DESKTOP_PET_AUTO_PAGE_MS_MIN,
  DESKTOP_PET_READER_FONT_SIZE_DEFAULT,
  DESKTOP_PET_READER_FONT_SIZE_MAX,
  DESKTOP_PET_READER_FONT_SIZE_MIN,
  DESKTOP_PET_READER_HOTKEY_DEFAULT,
  DESKTOP_PET_READER_LETTER_SPACING_DEFAULT,
  DESKTOP_PET_READER_LETTER_SPACING_MAX,
  DESKTOP_PET_READER_LETTER_SPACING_MIN,
  DESKTOP_PET_READER_LINE_HEIGHT_DEFAULT,
  DESKTOP_PET_READER_LINE_HEIGHT_MAX,
  DESKTOP_PET_READER_LINE_HEIGHT_MIN,
  desktopPetAutoPageMs,
  desktopPetReaderTextMetrics,
  normalizeDesktopPetAutoPageMs,
  normalizeDesktopPetCropCharacter,
  normalizeDesktopPetDisplayScale,
  normalizeDesktopPetReaderBubbleRect,
  normalizeDesktopPetReaderFontSize,
  normalizeDesktopPetReaderHotkey,
  normalizeDesktopPetStageCrop,
  normalizeDesktopPetReaderHotkeyMode,
  normalizeDesktopPetReaderLetterSpacing,
  normalizeDesktopPetReaderLineHeight,
} from "./desktopPetReader.js";
export type {
  DesktopPetBubbleLayout,
  DesktopPetReaderBubbleRect,
  DesktopPetStageCrop,
} from "./desktopPetReader.js";
export type { DesktopPetPersistedSettings } from "./desktopPetReader.js";
export {
  deriveDesktopPetMood,
  desktopPetMoodSlot,
  mergeDesktopPetMoods,
  normalizeDesktopPetMood,
} from "./desktopPetMood.js";
export type { DesktopPetMood } from "./desktopPetMood.js";
export { DESKTOP_PET_RECOMMENDED_PACK_URL } from "./desktopPetDownload.js";
export type { DesktopPetDownloadFailure, DesktopPetDownloadStatus } from "./desktopPetDownload.js";
export type { DesktopPetInstalledPack } from "./desktopPetInstalled.js";
export {
  MOBILE_REMOTE_DEFAULT_PORT,
  MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE,
  parseMobileRemotePort,
  resolveMobileRemoteListenPort,
  windowWorkspaceCatalogEntrySchema,
  windowWorkspaceCatalogSchema,
} from "./mobileRemote.js";
export type {
  MobileRemoteFirewallState,
  MobileRemotePairingStatus,
  MobileRemoteWorkspaceListItem,
  WindowWorkspaceCatalogEntry,
} from "./mobileRemote.js";

export * from "./plugin-prefix-changes.js";
