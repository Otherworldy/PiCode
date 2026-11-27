import { randomUUID } from "node:crypto";
import type {
  PluginGuiCallHandler,
  PluginGuiConfigSnapshot,
  PluginGuiInteractionRequest,
  PluginGuiInteractionResponse,
  PluginGuiModelCompleteRequest,
  PluginGuiModelCompleteResult,
  PluginGuiSessionHandle,
  PluginGuiWorkspaceHandle,
  PluginModeChangeListener,
  PluginReviewHoldOptions,
  PluginSessionModeRef,
} from "@picode/contracts";
import type { ZCodeNativePluginGuiEvent, ZCodeNativePluginGuiPendingInteraction } from "@picode/shared";

export interface PluginGuiSessionController {
  getActiveMode(): PluginSessionModeRef | null;
  requestModeChange(pluginId: string, modeId: string | null): Promise<boolean>;
  beginReviewHold(pluginId: string, holdId: string, options?: PluginReviewHoldOptions): void;
  settleReviewHold(pluginId: string, holdId: string): void;
}

export interface PendingInteractionRecord {
  dto: ZCodeNativePluginGuiPendingInteraction;
  workspaceKey: string;
  resolve: (res: PluginGuiInteractionResponse) => void;
  cleanupAbort?: () => void;
}

export interface CallRegistration {
  pluginId: string;
  workspaceKey: string;
  sessionId?: string;
  method: string;
  handler: PluginGuiCallHandler<Record<string, unknown>, unknown>;
}

export function scopeCompositeKey(workspaceKey: string, sessionId?: string): string {
  return sessionId ? `${workspaceKey}\u0000${sessionId}` : workspaceKey;
}

export function callKey(pluginId: string, method: string, workspaceKey: string, sessionId?: string): string {
  return `${pluginId}\u0001${method}\u0001${scopeCompositeKey(workspaceKey, sessionId)}`;
}

export interface HubHandleHost {
  callHandlers: Map<string, CallRegistration>;
  interactions: Map<string, PendingInteractionRecord>;
  publishState(input: { pluginId: string; surfaceId: string; workspaceKey: string; sessionId?: string; state: unknown }): void;
  pushStream(input: { pluginId: string; streamId: string; workspaceKey: string; sessionId?: string; chunk: string }): void;
  clearStream(input: { pluginId: string; streamId: string; workspaceKey: string; sessionId?: string }): void;
  emit(workspaceKey: string, event: ZCodeNativePluginGuiEvent): void;
  invalidateWorkspace(input: { pluginId: string; workspaceKey: string }): number;
  getSessionController(workspaceKey: string, sessionId: string): PluginGuiSessionController | undefined;
  addModeListener(
    workspaceKey: string,
    sessionId: string,
    pluginId: string,
    listener: PluginModeChangeListener,
  ): () => void;
}

export function createSessionHandle(
  host: HubHandleHost,
  input: {
    pluginId: string;
    workspaceKey: string;
    sessionId: string;
    readConfig?: () => Promise<PluginGuiConfigSnapshot>;
    withWorkspaceFileLock?: <T>(fn: () => Promise<T>) => Promise<T>;
    completeModel?: (
      request: PluginGuiModelCompleteRequest,
      signal?: AbortSignal,
    ) => Promise<PluginGuiModelCompleteResult>;
  },
): { handle: PluginGuiSessionHandle; dispose: () => void } {
  const ownedCalls = new Set<string>();
  const ownedInteractions = new Set<string>();
  const ownedModeUnsubs = new Set<() => void>();
  const ownedHolds = new Set<string>();
  let disposed = false;

  const assertActive = () => {
    if (disposed) throw new Error(`Plugin GUI handle disposed for ${input.pluginId}`);
  };

  const handle: PluginGuiSessionHandle = {
    pluginId: input.pluginId,
    workspaceKey: input.workspaceKey,
    sessionId: input.sessionId,
    publishState: (surfaceId, state) => {
      if (!disposed) host.publishState({ pluginId: input.pluginId, surfaceId, workspaceKey: input.workspaceKey, sessionId: input.sessionId, state });
    },
    pushStream: (streamId, chunk) => {
      if (!disposed) host.pushStream({ pluginId: input.pluginId, streamId, workspaceKey: input.workspaceKey, sessionId: input.sessionId, chunk });
    },
    clearStream: (streamId) => {
      if (!disposed) host.clearStream({ pluginId: input.pluginId, streamId, workspaceKey: input.workspaceKey, sessionId: input.sessionId });
    },
    onCall: <TParams = Record<string, unknown>, TResult = unknown>(
      method: string,
      handler: PluginGuiCallHandler<TParams, TResult>,
    ) => {
      assertActive();
      const key = callKey(input.pluginId, method, input.workspaceKey, input.sessionId);
      host.callHandlers.set(key, {
        pluginId: input.pluginId,
        workspaceKey: input.workspaceKey,
        sessionId: input.sessionId,
        method,
        handler: handler as PluginGuiCallHandler<Record<string, unknown>, unknown>,
      });
      ownedCalls.add(key);
      return () => {
        ownedCalls.delete(key);
        host.callHandlers.delete(key);
      };
    },
    openSurface: (surfaceId, params) => {
      if (!disposed) {
        host.emit(input.workspaceKey, {
          type: "openSurface",
          pluginId: input.pluginId,
          surfaceId,
          sessionId: input.sessionId,
          ...(params ? { params: params as never } : {}),
        });
      }
    },
    closeSurface: (surfaceId) => {
      if (!disposed) {
        host.emit(input.workspaceKey, {
          type: "closeSurface",
          pluginId: input.pluginId,
          surfaceId,
          sessionId: input.sessionId,
        });
      }
    },
    invalidateWorkspace: () => {
      if (!disposed) {
        host.invalidateWorkspace({ pluginId: input.pluginId, workspaceKey: input.workspaceKey });
      }
    },
    requestInteraction: (request: PluginGuiInteractionRequest, signal?: AbortSignal) => {
      assertActive();
      const interactionId = request.interactionId?.trim() || `int:${randomUUID()}`;
      const dto: ZCodeNativePluginGuiPendingInteraction = {
        pluginId: input.pluginId,
        sessionId: input.sessionId,
        interactionId,
        title: request.title,
        ...(request.description ? { description: request.description } : {}),
        ...(request.surfaceId ? { surfaceId: request.surfaceId } : {}),
        ...(request.view ? { view: request.view as never } : {}),
        ...(request.fields ? { fields: request.fields as never } : {}),
        ...(request.submitTitle ? { submitTitle: request.submitTitle } : {}),
        ...(request.cancelTitle ? { cancelTitle: request.cancelTitle } : {}),
        createdAt: Date.now(),
      };
      return new Promise<PluginGuiInteractionResponse>((resolve) => {
        if (signal?.aborted) {
          resolve({ status: "cancelled" });
          return;
        }
        const settle = (res: PluginGuiInteractionResponse) => {
          const entry = host.interactions.get(interactionId);
          if (!entry) return;
          host.interactions.delete(interactionId);
          ownedInteractions.delete(interactionId);
          entry.cleanupAbort?.();
          host.emit(input.workspaceKey, {
            type: "interaction",
            pluginId: input.pluginId,
            sessionId: input.sessionId,
            interactionId,
            interaction: null,
          });
          resolve(res);
        };
        const onAbort = () => settle({ status: "cancelled" });
        signal?.addEventListener("abort", onAbort, { once: true });
        host.interactions.set(interactionId, {
          dto,
          workspaceKey: input.workspaceKey,
          resolve: settle,
          cleanupAbort: () => signal?.removeEventListener("abort", onAbort),
        });
        ownedInteractions.add(interactionId);
        host.emit(input.workspaceKey, {
          type: "interaction",
          pluginId: input.pluginId,
          sessionId: input.sessionId,
          interactionId,
          interaction: dto,
        });
      });
    },
    readConfig: async () => {
      if (disposed || !input.readConfig) return { values: {}, sources: {} };
      return input.readConfig();
    },
    withWorkspaceFileLock: async <T>(fn: () => Promise<T>): Promise<T> => {
      assertActive();
      if (!input.withWorkspaceFileLock) return fn();
      return input.withWorkspaceFileLock(fn);
    },
    completeModel: async (request, signal) => {
      assertActive();
      if (!input.completeModel) {
        throw Object.assign(new Error("Model completion is unavailable"), {
          code: "capability_denied",
        });
      }
      return input.completeModel(request, signal);
    },
    getActiveMode: () => {
      if (disposed) return null;
      return host.getSessionController(input.workspaceKey, input.sessionId)?.getActiveMode() ?? null;
    },
    onModeChange: (listener) => {
      assertActive();
      const unsub = host.addModeListener(input.workspaceKey, input.sessionId, input.pluginId, listener);
      ownedModeUnsubs.add(unsub);
      return () => {
        ownedModeUnsubs.delete(unsub);
        unsub();
      };
    },
    requestModeChange: async (modeId) => {
      if (disposed) return false;
      const controller = host.getSessionController(input.workspaceKey, input.sessionId);
      if (!controller) return false;
      return controller.requestModeChange(input.pluginId, modeId);
    },
    beginReviewHold: (holdId, options) => {
      if (disposed) return;
      const trimmed = holdId.trim();
      if (!trimmed) return;
      ownedHolds.add(trimmed);
      host
        .getSessionController(input.workspaceKey, input.sessionId)
        ?.beginReviewHold(input.pluginId, trimmed, options);
    },
    settleReviewHold: (holdId) => {
      if (disposed) return;
      const trimmed = holdId.trim();
      if (!trimmed) return;
      ownedHolds.delete(trimmed);
      host
        .getSessionController(input.workspaceKey, input.sessionId)
        ?.settleReviewHold(input.pluginId, trimmed);
    },
  };

  return {
    handle,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const key of ownedCalls) host.callHandlers.delete(key);
      ownedCalls.clear();
      for (const id of ownedInteractions) host.interactions.get(id)?.resolve({ status: "cancelled" });
      ownedInteractions.clear();
      for (const unsub of ownedModeUnsubs) unsub();
      ownedModeUnsubs.clear();
      const controller = host.getSessionController(input.workspaceKey, input.sessionId);
      for (const holdId of ownedHolds) controller?.settleReviewHold(input.pluginId, holdId);
      ownedHolds.clear();
    },
  };
}

export function createWorkspaceHandle(
  host: HubHandleHost,
  input: { pluginId: string; workspaceKey: string; scope: "app" | "workspace" },
): { handle: PluginGuiWorkspaceHandle; dispose: () => void } {
  const ownedCalls = new Set<string>();
  let disposed = false;

  const handle: PluginGuiWorkspaceHandle = {
    pluginId: input.pluginId,
    workspaceKey: input.workspaceKey,
    scope: input.scope,
    publishState: (surfaceId, state) => {
      if (!disposed) host.publishState({ pluginId: input.pluginId, surfaceId, workspaceKey: input.workspaceKey, state });
    },
    pushStream: (streamId, chunk) => {
      if (!disposed) host.pushStream({ pluginId: input.pluginId, streamId, workspaceKey: input.workspaceKey, chunk });
    },
    clearStream: (streamId) => {
      if (!disposed) host.clearStream({ pluginId: input.pluginId, streamId, workspaceKey: input.workspaceKey });
    },
    onCall: <TParams = Record<string, unknown>, TResult = unknown>(
      method: string,
      handler: PluginGuiCallHandler<TParams, TResult>,
    ) => {
      if (disposed) throw new Error(`Plugin workspace GUI handle disposed for ${input.pluginId}`);
      const key = callKey(input.pluginId, method, input.workspaceKey);
      host.callHandlers.set(key, {
        pluginId: input.pluginId,
        workspaceKey: input.workspaceKey,
        method,
        handler: handler as PluginGuiCallHandler<Record<string, unknown>, unknown>,
      });
      ownedCalls.add(key);
      return () => {
        ownedCalls.delete(key);
        host.callHandlers.delete(key);
      };
    },
    openSurface: (surfaceId, params) => {
      if (!disposed) {
        host.emit(input.workspaceKey, {
          type: "openSurface",
          pluginId: input.pluginId,
          surfaceId,
          ...(params ? { params: params as never } : {}),
        });
      }
    },
    closeSurface: (surfaceId) => {
      if (!disposed) {
        host.emit(input.workspaceKey, { type: "closeSurface", pluginId: input.pluginId, surfaceId });
      }
    },
    invalidateWorkspace: () => {
      if (!disposed) {
        host.invalidateWorkspace({ pluginId: input.pluginId, workspaceKey: input.workspaceKey });
      }
    },
  };

  return {
    handle,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const key of ownedCalls) host.callHandlers.delete(key);
      ownedCalls.clear();
    },
  };
}
