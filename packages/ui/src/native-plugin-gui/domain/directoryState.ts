import type { ZCodeNativePluginGuiEvent, ZCodeNativePluginGuiResult } from "@picode/shared";
import type {
  PluginGuiContribution,
  PluginGuiHostWorkspace,
  PluginGuiModeDescriptor,
  PluginGuiSurfaceSnapshot,
  PluginGuiToolLabel,
} from "../contract.js";
import { mergeStreamText } from "./filterContributions.js";

export const EMPTY_GUI_CONTRIBUTIONS: readonly PluginGuiContribution[] = [];
export const EMPTY_GUI_MODES: readonly PluginGuiModeDescriptor[] = [];
export const EMPTY_GUI_TOOL_LABELS: Readonly<Record<string, PluginGuiToolLabel>> = {};

export const EMPTY_GUI_SURFACE: PluginGuiSurfaceSnapshot = {
  stateRevision: 0,
  state: {},
  streams: {},
  streamWatermarks: {},
  pendingInteractions: [],
  loaded: false,
};

export interface GuiDirectoryState {
  contributions: PluginGuiContribution[];
  surfaces: Record<string, PluginGuiSurfaceSnapshot>;
  loading: boolean;
}

export function resolveLocalGuiWorkspace(
  workspacePath: string,
  workspaceIdentity: string,
  remoteSessionId: string,
): PluginGuiHostWorkspace | null {
  if (!workspacePath || remoteSessionId || workspaceIdentity.startsWith("remote:")) return null;
  return { workspacePath, ...(workspaceIdentity ? { workspaceIdentity } : {}) };
}

export function guiSurfaceKeyOf(pluginId: string, surfaceId: string, sessionId?: string): string {
  return `${pluginId}\u0000${surfaceId}\u0000${sessionId ?? ""}`;
}

function shallowEqualRecord(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

function arePendingInteractionsEqual(
  a: PluginGuiSurfaceSnapshot["pendingInteractions"],
  b: PluginGuiSurfaceSnapshot["pendingInteractions"],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const itemA = a[i]!;
    const itemB = b[i]!;
    if (
      itemA.interactionId !== itemB.interactionId ||
      itemA.title !== itemB.title ||
      itemA.description !== itemB.description
    ) {
      return false;
    }
  }
  return true;
}

export function areGuiModesEqual(
  a: readonly PluginGuiModeDescriptor[],
  b: readonly PluginGuiModeDescriptor[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.pluginId !== right.pluginId ||
      left.contributionId !== right.contributionId ||
      left.modeId !== right.modeId ||
      left.title !== right.title ||
      left.description !== right.description ||
      left.icon !== right.icon ||
      left.exclusive !== right.exclusive ||
      left.exclusiveGroup !== right.exclusiveGroup ||
      left.slashCommand !== right.slashCommand ||
      !shallowEqualRecord(left.titleI18n ?? {}, right.titleI18n ?? {}) ||
      !shallowEqualRecord(left.descriptionI18n ?? {}, right.descriptionI18n ?? {})
    ) {
      return false;
    }
  }
  return true;
}

export function areGuiContributionsEqual(
  a: readonly PluginGuiContribution[],
  b: readonly PluginGuiContribution[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.pluginId !== right.pluginId ||
      left.contributionId !== right.contributionId ||
      left.surfaceId !== right.surfaceId ||
      left.slot !== right.slot ||
      left.container !== right.container ||
      left.scope !== right.scope ||
      left.renderer !== right.renderer ||
      left.title !== right.title ||
      !shallowEqualRecord(left.titleI18n ?? {}, right.titleI18n ?? {}) ||
      left.icon !== right.icon ||
      left.hasBackend !== right.hasBackend ||
      left.initialStateActionId !== right.initialStateActionId ||
      left.confirmActionId !== right.confirmActionId ||
      left.shortcutCommandId!==right.shortcutCommandId || left.shortcut!==right.shortcut ||
      left.targetSurfaceId !== right.targetSurfaceId ||
      left.configuredModel?.providerId !== right.configuredModel?.providerId ||
      left.configuredModel?.modelId !== right.configuredModel?.modelId ||
      left.configuredModel?.displayName !== right.configuredModel?.displayName ||
      !shallowEqualRecord(left.configuredModel?.displayNameI18n ?? {}, right.configuredModel?.displayNameI18n ?? {}) ||
      left.viewId !== right.viewId
    ) {
      return false;
    }
  }
  return true;
}

export function areGuiToolLabelsEqual(
  a: Readonly<Record<string, PluginGuiToolLabel>>,
  b: Readonly<Record<string, PluginGuiToolLabel>>,
): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    const left = a[key];
    const right = Object.prototype.hasOwnProperty.call(b, key) ? b[key] : undefined;
    if (
      !left ||
      !right ||
      left.title !== right.title ||
      !shallowEqualRecord(left.titleI18n ?? {}, right.titleI18n ?? {})
    ) {
      return false;
    }
  }
  return true;
}

export function reduceGuiSurfaceSnapshot(
  prev: GuiDirectoryState,
  key: string,
  res: Extract<ZCodeNativePluginGuiResult, { status: "surfaceState" }>,
): GuiDirectoryState {
  const cur = prev.surfaces[key] ?? EMPTY_GUI_SURFACE;
  const nextStreams = { ...cur.streams };
  const nextWatermarks = { ...cur.streamWatermarks };
  let streamsChanged = false;
  for (const s of res.streams) {
    const merged = mergeStreamText(nextStreams[s.streamId], s.text, s.reset);
    if (merged !== nextStreams[s.streamId] || s.watermark !== nextWatermarks[s.streamId]) {
      streamsChanged = true;
    }
    nextStreams[s.streamId] = merged;
    nextWatermarks[s.streamId] = s.watermark;
  }
  const nextState = (res.state ?? {}) as Record<string, unknown>;
  // 修复：服务端返回与当前表面完全一致的初始/重复快照时直接复用原状态引用，
  // 避免无效创建新对象引用并触发下游订阅者重渲染。
  if (
    cur.loaded &&
    cur.stateRevision === res.stateRevision &&
    !streamsChanged &&
    shallowEqualRecord(cur.state, nextState) &&
    arePendingInteractionsEqual(cur.pendingInteractions, res.pendingInteractions)
  ) {
    return prev;
  }
  return {
    ...prev,
    surfaces: {
      ...prev.surfaces,
      [key]: {
        loaded: true,
        stateRevision: res.stateRevision,
        state: nextState,
        streams: streamsChanged ? nextStreams : cur.streams,
        streamWatermarks: streamsChanged ? nextWatermarks : cur.streamWatermarks,
        pendingInteractions: res.pendingInteractions,
      },
    },
  };
}

export function reduceGuiDirectoryEvent(
  prev: GuiDirectoryState,
  event: ZCodeNativePluginGuiEvent,
  subscribedKeys: ReadonlyMap<string, { pluginId: string; surfaceId: string; sessionId?: string }>,
): GuiDirectoryState {
  if (event.type === "state") {
    const key = guiSurfaceKeyOf(event.pluginId, event.surfaceId, event.sessionId);
    const cur = prev.surfaces[key] ?? EMPTY_GUI_SURFACE;
    if (event.stateRevision < cur.stateRevision) return prev;
    return {
      ...prev,
      surfaces: {
        ...prev.surfaces,
        [key]: {
          ...cur,
          loaded: true,
          stateRevision: event.stateRevision,
          state: event.state as Record<string, unknown>,
        },
      },
    };
  }
  if (event.type === "stream") {
    let changed = false;
    const nextSurfaces = { ...prev.surfaces };
    for (const [key, meta] of subscribedKeys.entries()) {
      if (meta.pluginId !== event.pluginId) continue;
      if (event.sessionId && meta.sessionId && event.sessionId !== meta.sessionId) continue;
      const cur = nextSurfaces[key] ?? EMPTY_GUI_SURFACE;
      const merged = mergeStreamText(cur.streams[event.streamId], event.chunk, event.reset);
      nextSurfaces[key] = {
        ...cur,
        streams: { ...cur.streams, [event.streamId]: merged },
        streamWatermarks: { ...cur.streamWatermarks, [event.streamId]: event.watermark },
      };
      changed = true;
    }
    return changed ? { ...prev, surfaces: nextSurfaces } : prev;
  }
  if (event.type === "interaction") {
    let changed = false;
    const nextSurfaces = { ...prev.surfaces };
    for (const [key, meta] of subscribedKeys.entries()) {
      if (meta.pluginId !== event.pluginId || meta.sessionId !== event.sessionId) continue;
      const cur = nextSurfaces[key] ?? EMPTY_GUI_SURFACE;
      const pending = event.interaction
        ? [
            ...cur.pendingInteractions.filter(
              (p) => p.interactionId !== event.interaction!.interactionId,
            ),
            event.interaction,
          ]
        : cur.pendingInteractions.filter((p) => p.interactionId !== event.interactionId);
      nextSurfaces[key] = { ...cur, pendingInteractions: pending };
      changed = true;
    }
    return changed ? { ...prev, surfaces: nextSurfaces } : prev;
  }
  return prev;
}
