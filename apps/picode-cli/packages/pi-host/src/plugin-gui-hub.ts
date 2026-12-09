import type {
  PluginGuiCallResult,
  PluginGuiConfigSnapshot,
  PluginGuiFrozenContext,
  PluginGuiModelCompleteRequest,
  PluginGuiModelCompleteResult,
  PluginGuiSessionHandle,
  PluginGuiWorkspaceHandle,
  PluginModeChangeListener,
  PluginSessionModeRef,
  PluginUiScalar,
} from "@picode/contracts";
import type {
  ZCodeNativePluginGuiEvent,
  ZCodeNativePluginGuiPendingInteraction,
  ZCodeNativePluginGuiStreamSnapshot,
} from "@picode/shared";
import {
  callKey,
  createSessionHandle,
  createWorkspaceHandle,
  scopeCompositeKey,
  type CallRegistration,
  type HubHandleHost,
  type PendingInteractionRecord,
  type PluginGuiSessionController,
} from "./plugin-gui-handles.js";
import { PluginGuiStreamStore } from "./plugin-gui-stream.js";

const MAX_STATE_BYTES = 131_072;
const MAX_EVENT_LOG = 256;

interface SurfaceStateRecord {
  pluginId: string;
  surfaceId: string;
  workspaceKey: string;
  sessionId?: string;
  stateRevision: number;
  state: unknown;
}

function surfaceKey(pluginId: string, surfaceId: string, workspaceKey: string, sessionId?: string): string {
  return `${pluginId}\u0001${surfaceId}\u0001${scopeCompositeKey(workspaceKey, sessionId)}`;
}

function jsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value === undefined ? null : value), "utf8");
}

/**
 * 统一原生插件 GUI 状态、有界流、动作调用与交互挂起中枢。
 */
export class PluginGuiHub implements HubHandleHost {
  private readonly states = new Map<string, SurfaceStateRecord>();
  private readonly streamStore: PluginGuiStreamStore;
  readonly callHandlers = new Map<string, CallRegistration>();
  readonly interactions = new Map<string, PendingInteractionRecord>();
  private readonly sessionControllers = new Map<string, PluginGuiSessionController>();
  private readonly modeListeners = new Map<
    string,
    Set<{ pluginId: string; listener: PluginModeChangeListener }>
  >();
  private readonly eventLog: Array<{ seq: number; workspaceKey: string; event: ZCodeNativePluginGuiEvent }> = [];
  private readonly listeners = new Set<(seq: number, workspaceKey: string, event: ZCodeNativePluginGuiEvent) => void>();
  private readonly workspaceRevisions = new Map<string, number>();
  private eventSeq = 0;

  constructor() {
    this.streamStore = new PluginGuiStreamStore((workspaceKey, event) => this.emit(workspaceKey, event));
  }

  onEvent(listener: (seq: number, workspaceKey: string, event: ZCodeNativePluginGuiEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  mintSessionHandle(input: {
    pluginId: string;
    workspaceKey: string;
    sessionId: string;
    readConfig?: () => Promise<PluginGuiConfigSnapshot>;
    withWorkspaceFileLock?: <T>(fn: () => Promise<T>) => Promise<T>;
    completeModel?: (
      request: PluginGuiModelCompleteRequest,
      signal?: AbortSignal,
    ) => Promise<PluginGuiModelCompleteResult>;
  }): { handle: PluginGuiSessionHandle; dispose: () => void } {
    return createSessionHandle(this, input);
  }

  mintWorkspaceHandle(input: {
    pluginId: string;
    workspaceKey: string;
    scope: "app" | "workspace";
  }): { handle: PluginGuiWorkspaceHandle; dispose: () => void } {
    return createWorkspaceHandle(this, input);
  }

  publishState(input: {
    pluginId: string;
    surfaceId: string;
    workspaceKey: string;
    sessionId?: string;
    state: unknown;
  }): void {
    if (jsonByteLength(input.state) > MAX_STATE_BYTES) {
      throw Object.assign(new Error(`Plugin GUI state exceeds ${MAX_STATE_BYTES} bytes`), { code: "state_too_large" });
    }
    const key = surfaceKey(input.pluginId, input.surfaceId, input.workspaceKey, input.sessionId);
    const stateRevision = (this.states.get(key)?.stateRevision ?? 0) + 1;
    const normalized = input.state === undefined ? null : structuredClone(input.state);
    this.states.set(key, {
      pluginId: input.pluginId,
      surfaceId: input.surfaceId,
      workspaceKey: input.workspaceKey,
      sessionId: input.sessionId,
      stateRevision,
      state: normalized,
    });
    this.emit(input.workspaceKey, {
      type: "state",
      pluginId: input.pluginId,
      surfaceId: input.surfaceId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      stateRevision,
      state: normalized as never,
    });
  }

  pushStream(input: { pluginId: string; streamId: string; workspaceKey: string; sessionId?: string; chunk: string }): void {
    this.streamStore.push(input);
  }

  clearStream(input: { pluginId: string; streamId: string; workspaceKey: string; sessionId?: string }): void {
    this.streamStore.clear(input);
  }

  invalidateWorkspace(input: { pluginId: string; workspaceKey: string }): number {
    const key = `${input.pluginId}\u0001${input.workspaceKey}`;
    const revision = (this.workspaceRevisions.get(key) ?? 0) + 1;
    this.workspaceRevisions.set(key, revision);
    this.emit(input.workspaceKey, {
      type: "workspaceInvalidated",
      pluginId: input.pluginId,
      workspaceKey: input.workspaceKey,
      revision,
    });
    return revision;
  }

  clearSessionState(workspaceKey: string, sessionId: string): void {
    for (const [key, state] of this.states) {
      if (state.workspaceKey === workspaceKey && state.sessionId === sessionId) this.states.delete(key);
    }
    this.streamStore.clearSession(workspaceKey, sessionId);
  }

  readSurfaceSnapshot(input: {
    pluginId: string;
    surfaceId: string;
    workspaceKey: string;
    sessionId?: string;
    sinceStreamWatermark?: string;
  }): {
    stateRevision: number;
    state: unknown;
    streams: ZCodeNativePluginGuiStreamSnapshot[];
    pendingInteractions: ZCodeNativePluginGuiPendingInteraction[];
  } {
    const record =
      (input.sessionId
        ? this.states.get(surfaceKey(input.pluginId, input.surfaceId, input.workspaceKey, input.sessionId))
        : undefined) ?? this.states.get(surfaceKey(input.pluginId, input.surfaceId, input.workspaceKey));
    const streams = this.streamStore.snapshotsFor({
      pluginId: input.pluginId,
      workspaceKey: input.workspaceKey,
      sessionId: input.sessionId,
      sinceWatermark: input.sinceStreamWatermark,
    });
    const pendingInteractions: ZCodeNativePluginGuiPendingInteraction[] = [];
    for (const item of this.interactions.values()) {
      if (
        item.dto.pluginId === input.pluginId &&
        item.workspaceKey === input.workspaceKey &&
        (!input.sessionId || item.dto.sessionId === input.sessionId)
      ) {
        pendingInteractions.push(item.dto);
      }
    }
    return {
      stateRevision: record?.stateRevision ?? 0,
      state: record?.state ?? null,
      streams,
      pendingInteractions,
    };
  }

  hasSessionBackend(pluginId: string, workspaceKey: string, sessionId: string): boolean {
    const prefix = `${pluginId}\u0001`;
    const suffix = `\u0001${scopeCompositeKey(workspaceKey, sessionId)}`;
    for (const key of this.callHandlers.keys()) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) return true;
    }
    for (const key of this.states.keys()) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) return true;
    }
    return false;
  }

  private findCallHandler(pluginId: string, method: string, workspaceKey: string, sessionId?: string) {
    return (sessionId ? this.callHandlers.get(callKey(pluginId, method, workspaceKey, sessionId)) : undefined)
      ?? this.callHandlers.get(callKey(pluginId, method, workspaceKey));
  }

  hasCallHandler(pluginId: string, method: string, workspaceKey: string, sessionId?: string): boolean {
    return this.findCallHandler(pluginId, method, workspaceKey, sessionId) !== undefined;
  }

  async dispatchCall(input: {
    pluginId: string;
    method: string;
    workspaceKey: string;
    sessionId?: string;
    params?: Record<string, unknown>;
    frozenContext?: PluginGuiFrozenContext;
  }): Promise<PluginGuiCallResult | undefined> {
    const reg = this.findCallHandler(input.pluginId, input.method, input.workspaceKey, input.sessionId);
    if (!reg) return undefined;
    try {
      const data = await reg.handler(input.params ?? {}, input.frozenContext ?? {});
      return { outcome: "ok", ...(data !== undefined ? { data } : {}) };
    } catch (error) {
      const code =
        typeof (error as { code?: unknown })?.code === "string"
          ? ((error as { code: string }).code.toLowerCase().replace(/[^a-z0-9_.-]/g, "_").slice(0, 64) || "call_failed")
          : "call_failed";
      return {
        outcome: "error",
        code,
        message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
      };
    }
  }

  resolveInteraction(input: {
    pluginId: string;
    sessionId: string;
    interactionId: string;
    outcome: "submitted" | "cancelled";
    values?: Record<string, PluginUiScalar>;
  }): boolean {
    const entry = this.interactions.get(input.interactionId);
    if (!entry || entry.dto.pluginId !== input.pluginId || entry.dto.sessionId !== input.sessionId) {
      return false;
    }
    entry.resolve(
      input.outcome === "submitted"
        ? { status: "submitted", values: input.values ?? {} }
        : { status: "cancelled" },
    );
    return true;
  }

  readEventsSince(input: {
    workspaceKey: string;
    sessionId?: string;
    sinceSequence?: number;
  }): { sequence: number; reset: boolean; events: ZCodeNativePluginGuiEvent[] } {
    const since = input.sinceSequence ?? 0;
    const earliest = this.eventLog[0]?.seq ?? this.eventSeq;
    const reset = since > 0 && since < earliest - 1;
    const events = this.eventLog
      .filter((item) => {
        if (item.seq <= since || item.workspaceKey !== input.workspaceKey) return false;
        const evSession = "sessionId" in item.event ? item.event.sessionId : undefined;
        return !input.sessionId || !evSession || evSession === input.sessionId;
      })
      .map((item) => item.event);
    return { sequence: this.eventSeq, reset, events };
  }

  bindSessionController(
    workspaceKey: string,
    sessionId: string,
    controller: PluginGuiSessionController,
  ): () => void {
    const key = scopeCompositeKey(workspaceKey, sessionId);
    this.sessionControllers.set(key, controller);
    return () => {
      if (this.sessionControllers.get(key) === controller) {
        this.sessionControllers.delete(key);
      }
      this.modeListeners.delete(key);
    };
  }

  getSessionController(
    workspaceKey: string,
    sessionId: string,
  ): PluginGuiSessionController | undefined {
    return this.sessionControllers.get(scopeCompositeKey(workspaceKey, sessionId));
  }

  addModeListener(
    workspaceKey: string,
    sessionId: string,
    pluginId: string,
    listener: PluginModeChangeListener,
  ): () => void {
    const key = scopeCompositeKey(workspaceKey, sessionId);
    let set = this.modeListeners.get(key);
    if (!set) {
      set = new Set();
      this.modeListeners.set(key, set);
    }
    const entry = { pluginId, listener };
    set.add(entry);
    return () => {
      set?.delete(entry);
      if (set && set.size === 0) this.modeListeners.delete(key);
    };
  }

  notifyModeChanged(
    workspaceKey: string,
    sessionId: string,
    previousMode: PluginSessionModeRef | null,
    nextMode: PluginSessionModeRef | null,
  ): void {
    const key = scopeCompositeKey(workspaceKey, sessionId);
    const set = this.modeListeners.get(key);
    if (!set || set.size === 0) return;
    const prevPlugin = previousMode?.pluginId;
    const nextPlugin = nextMode?.pluginId;
    for (const entry of [...set]) {
      if (entry.pluginId === nextPlugin && nextMode) {
        if (previousMode?.pluginId !== nextMode.pluginId || previousMode.modeId !== nextMode.modeId) {
          try {
            entry.listener(true, nextMode.modeId);
          } catch {
            // ignore plugin callback error
          }
        }
      } else if (entry.pluginId === prevPlugin) {
        try {
          entry.listener(false, null);
        } catch {
          // ignore plugin callback error
        }
      }
    }
  }

  notifyContributionsChanged(workspaceKey: string): void {
    this.emit(workspaceKey, { type: "contributionsChanged", workspaceKey });
  }

  dispose(): void {
    this.streamStore.dispose();
    for (const item of this.interactions.values()) item.resolve({ status: "cancelled" });
    this.callHandlers.clear();
    this.sessionControllers.clear();
    this.modeListeners.clear();
    this.listeners.clear();
  }

  emit(workspaceKey: string, event: ZCodeNativePluginGuiEvent): void {
    this.eventSeq += 1;
    this.eventLog.push({ seq: this.eventSeq, workspaceKey, event });
    while (this.eventLog.length > MAX_EVENT_LOG) this.eventLog.shift();
    for (const listener of this.listeners) listener(this.eventSeq, workspaceKey, event);
  }
}
