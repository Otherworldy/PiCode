import type {
  ZCodeNativePluginGuiContributionDescriptor,
  ZCodeNativePluginGuiFrozenContext,
  ZCodeNativePluginGuiPendingInteraction,
  ZCodeNativePluginGuiResult,
  ZCodeNativePluginGuiSlot,
  ZCodeNativePluginGuiStreamSnapshot,
  ZCodeNativePluginGuiToolLabel,
  ZCodeNativePluginModeDescriptor,
} from "@picode/shared";

export type PluginGuiMountSlot = ZCodeNativePluginGuiSlot;
export type PluginGuiContribution = ZCodeNativePluginGuiContributionDescriptor;
export type PluginGuiModeDescriptor = ZCodeNativePluginModeDescriptor;
export type PluginGuiToolLabel = ZCodeNativePluginGuiToolLabel;
export type PluginGuiFrozenContext = ZCodeNativePluginGuiFrozenContext;
export type PluginGuiPendingInteraction = ZCodeNativePluginGuiPendingInteraction;
export type PluginGuiStreamSnapshot = ZCodeNativePluginGuiStreamSnapshot;

export interface PluginGuiHostWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export interface PluginGuiSurfaceSnapshot {
  stateRevision: number;
  state: Record<string, unknown>;
  streams: Record<string, string>;
  streamWatermarks: Record<string, string>;
  pendingInteractions: PluginGuiPendingInteraction[];
  loaded: boolean;
}

export interface PluginGuiOpenSurfaceRequest {
  pluginId: string;
  surfaceId: string;
  title: string;
  titleI18n?: Record<string, string>;
  icon?: string;
  slot?: PluginGuiMountSlot;
  sessionId?: string;
  params?: Record<string, unknown>;
  frozenContext?: PluginGuiFrozenContext;
  /** Renderer-only confirmation bound to the originating Composer. */
  confirmation?: { actionId: string; onResult: (result: PluginGuiCallResult) => boolean };
}

export interface PluginGuiMentionItem {
  id: string;
  pluginId: string;
  label: string;
  description?: string;
  payload: unknown;
}

export type PluginGuiCallResult = Extract<ZCodeNativePluginGuiResult, { status: "called" }>;
