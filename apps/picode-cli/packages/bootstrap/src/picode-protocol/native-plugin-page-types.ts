import type { PluginHostPreferencesEvent } from "@picode/shared";
import type { NativePluginBinding, NativePluginClientAttachment } from "@picode/pi-host";
import type { createPluginHostPreferencesDelivery } from "@picode/shared";
import type { NativePluginPageAsset } from "./native-plugin-page-assets.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

export const NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS = Object.freeze({
  maxInstances: 16,
  maxListedPages: 32,
} as const);

export const NATIVE_PLUGIN_PAGE_PREVIEW_LIMITS = Object.freeze({
  maxPreviewsPerInstance: 4,
} as const);

export type NativePluginPageInstanceLimits = {
  [Key in keyof typeof NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS]: number;
};

export const NATIVE_PLUGIN_PAGE_INSTANCE_ERROR_CODES = [
  "plugin_page_instance_denied",
  "plugin_page_instance_detached",
  "plugin_page_instance_invalid",
  "plugin_page_instance_limit",
  "plugin_page_instance_not_granted",
  "plugin_page_instance_stale",
  "plugin_page_instance_unavailable",
  "plugin_page_instance_unsupported",
] as const;

export type NativePluginPageInstanceErrorCode =
  (typeof NATIVE_PLUGIN_PAGE_INSTANCE_ERROR_CODES)[number];

export interface NativePluginPageInstanceFailure {
  status: "error";
  code: NativePluginPageInstanceErrorCode;
  message: string;
}

export interface NativePluginPageWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface NativePluginPageClientInput {
  connectionAttachmentId: string;
  connectionGeneration: number;
  workspace: NativePluginPageWorkspace;
}

export interface NativePluginPageOpenInput extends NativePluginPageClientInput {
  pluginId: string;
  contributionId: string;
  slot?: string | undefined;
  interactionId?:string;
  sessionId?: string | undefined;
}

export interface NativePluginPageCloseInput extends NativePluginPageClientInput {
  instanceId: string;
}

export type NativePluginPageCopyTextRecheckInput = NativePluginPageCloseInput;

export interface NativePluginPageCopyTextRecheckOutcome {
  status: "copyTextRecheck";
  authorized: boolean;
}

export interface NativePluginPageSelectionInstanceInput extends NativePluginPageCloseInput {
  pluginId: string;
  surface: "page" | "section";
  requireOpenDeclaration?: true;
}

export interface NativePluginPageSelectionInstance {
  pluginId: string;
  instanceId: string;
  surface: "page" | "section";
  bindingId: string;
  bindingGeneration: number;
}

export interface NativePluginPageReadInput {
  instanceId: string;
  token: string;
  relativePath: string;
  signal?: AbortSignal;
  maxBytes?: number;
}

export interface NativePluginPageRegisterPreviewInput extends NativePluginPageCloseInput {
  html: string;
}

export interface NativePluginPageReadPreviewInput {
  instanceId: string;
  token: string;
  asset: "doc" | "bridge";
  signal?: AbortSignal;
}

export interface NativePluginPageSettingsInput extends NativePluginPageClientInput {
  instanceId: string;
}

export type NativePluginPageSettingsCommand =
  | (NativePluginPageSettingsInput & { action: "subscribe" })
  | (NativePluginPageSettingsInput & { action: "offer"; event: PluginHostPreferencesEvent })
  | (NativePluginPageSettingsInput & { action: "ack"; sequence: number })
  | (NativePluginPageSettingsInput & { action: "release" });

export type NativePluginPageSettingsOutcome =
  | { payload: PluginHostPreferencesEvent; sequence: number; status: "delivery" }
  | { status: "subscribed" }
  | { status: "idle" }
  | { status: "unavailable" };

export interface NativePluginPageListing {
  contributionId: string;
  pluginId: string;
  title: string;
}

export interface NativePluginPageHandle {
  contributionId: string;
  entry: string;
  generation: number;
  instanceId: string;
  pluginId: string;
  previewBridgeToken?: string;
  scopedPlatformIntents?: readonly (
    | "copy-text"
    | "select-file"
    | "open-workspace-file"
    | "untrusted-html-preview"
  )[];
  token: string;
}

export type NativePluginPageListOutcome =
  | { status: "listed"; pages: NativePluginPageListing[] }
  | NativePluginPageInstanceFailure;

export type NativePluginPageOpenOutcome =
  | { status: "opened"; instance: NativePluginPageHandle }
  | NativePluginPageInstanceFailure;

export type NativePluginPageCloseOutcome =
  | { status: "closed" }
  | NativePluginPageInstanceFailure;

export type NativePluginPageAssetOutcome =
  | { status: "ok"; asset: NativePluginPageAsset; allowUntrustedHtmlPreview?: boolean }
  | NativePluginPageInstanceFailure;

export type NativePluginPageRegisterPreviewOutcome =
  | {
      status: "previewRegistered";
      previewToken: string;
      generation: number;
      bridgeAssetAvailable: boolean;
    }
  | NativePluginPageInstanceFailure;

export type NativePluginPageReadPreviewOutcome =
  | { status: "ok"; asset: NativePluginPageAsset }
  | { status: "previewGone" }
  | NativePluginPageInstanceFailure;

export interface NativePluginPageInstancesOptions {
  interactions?:import("./native-plugin-page-interactions.js").PageInteractionPorts;
  resourcePorts?:()=>import("./native-plugin-page-resources.js").PageResourcePorts|undefined;
  getDecisionStore?:()=>import("@picode/contracts").PluginDecisionStorePort|undefined;
  runtime: NativePluginRuntimeAuthority;
  capabilitySupported?(id: string): boolean;
  inspectRunnerAction?: import("./native-plugin-runner-dispatch.js").PageRunnerInspector;
  settingsPageSupported?: boolean;
  limits?: Partial<NativePluginPageInstanceLimits>;
  maxBytes?: number;
}

export interface PageCandidate {
  inspectDomainRoutes?:boolean;
  contributionId: string;
  entry: string;
  previewBridge?: string;
  pluginId: string;
  title: string;
  viewId: string;
  scopeKind: "app" | "workspace" | "session";
  requiresAppClientRead: boolean;
}

export interface PageOwner {
  attachment: NativePluginClientAttachment;
  attachmentId: string;
  connectionGeneration: number;
  workspaceKey: string;
  workspace: NativePluginPageWorkspace;
}

export interface PageSettingsLease {
  binding: NativePluginBinding;
  closed: boolean;
  queue: ReturnType<typeof createPluginHostPreferencesDelivery>;
  response?: NativePluginPageSettingsOutcome;
}

export interface PageInstance extends PageOwner {
  interactionId?:string;
  domainRoutes?:{head:boolean;automation:boolean};
  /** 打开时的 GUI 普通调用路径；不作为会话读取授权的目标。 */
  dispatchSessionId?: string;
  /** 冻结挂载目标；资源显示绑定仍独立，冷会话不因此取得执行租约。 */
  session?: { id: string; leaseId?: string };
  binding: NativePluginBinding;
  closed: boolean;
  contributionId: string;
  entry: string;
  previewBridge?: string;
  previewBridgeToken?: string;
  previews?: Map<string, { bytes: Uint8Array; createdAt: number }>;
  token: string;
  instanceId: string;
  pluginId: string;
  settings?: PageSettingsLease;
  settingsPage?: { saving: boolean };
}
