import type { PluginHostPreferencesEvent } from "@picode/shared";
import type { NativePluginBinding, NativePluginClientAttachment } from "@picode/pi-host";
import type { createPluginHostPreferencesDelivery } from "@picode/shared";
import type { NativePluginPageAsset } from "./native-plugin-page-assets.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

export const NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS = Object.freeze({
  maxInstances: 16,
  maxListedPages: 32,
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
  scopedPlatformIntents?: readonly ("copy-text" | "select-file" | "open-workspace-file")[];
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
  | { status: "ok"; asset: NativePluginPageAsset }
  | NativePluginPageInstanceFailure;

export interface NativePluginPageInstancesOptions {
  runtime: NativePluginRuntimeAuthority;
  capabilitySupported?(id: string): boolean;
  settingsPageSupported?: boolean;
  limits?: Partial<NativePluginPageInstanceLimits>;
  maxBytes?: number;
}

export interface PageCandidate {
  contributionId: string;
  entry: string;
  pluginId: string;
  title: string;
  viewId: string;
  scopeKind: "app" | "workspace";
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
  binding: NativePluginBinding;
  closed: boolean;
  contributionId: string;
  entry: string;
  token: string;
  instanceId: string;
  pluginId: string;
  settings?: PageSettingsLease;
  settingsPage?: { saving: boolean };
}
