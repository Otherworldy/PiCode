import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useServices } from "@/hooks/useServices.js";
import type {
  PluginGuiContribution,
  PluginGuiHostWorkspace,
  PluginGuiModeDescriptor,
  PluginGuiOpenSurfaceRequest,
  PluginGuiSurfaceSnapshot,
  PluginGuiToolLabel,
} from "../contract.js";
import {
  areGuiContributionsEqual,
  areGuiModesEqual,
  areGuiToolLabelsEqual,
  EMPTY_GUI_CONTRIBUTIONS,
  EMPTY_GUI_MODES,
  EMPTY_GUI_TOOL_LABELS,
  guiSurfaceKeyOf,
} from "../domain/directoryState.js";
import { buildOpenSurfaceRequestFromEvent, enrichOpenSurfaceRequest } from "../domain/localizeContribution.js";
import { DirectorySurfaceStore } from "./directorySurfaceStore.js";
import { PluginGuiDirectoryContext, PluginGuiSurfaceStoreContext, type PluginGuiDirectoryValue } from "./pluginGuiDirectoryContext.js";

export {
  surfaceKeyOf, useHasVisibleGuiSection, useOptionalPluginGuiDirectory,
  usePluginGuiModes, usePluginGuiPageBudget, usePluginGuiSlot,
  usePluginGuiSurface, type PluginGuiDirectoryValue,
} from "./pluginGuiDirectoryContext.js";

export function PluginGuiDirectoryProvider({
  activeSessionId,
  children,
  initialContributions,
  initialModes,
  initialSurfaces,
  initialToolLabels,
  onOpenSurface,
  workspace,
}: {
  workspace: PluginGuiHostWorkspace | null;
  activeSessionId?: string;
  initialContributions?: PluginGuiContribution[];
  initialModes?: PluginGuiModeDescriptor[];
  initialSurfaces?: Record<string, PluginGuiSurfaceSnapshot>;
  initialToolLabels?: Readonly<Record<string, PluginGuiToolLabel>>;
  onOpenSurface?: (request: PluginGuiOpenSurfaceRequest) => void;
  children: ReactNode;
}) {
  const services = useServices();
  const guiService = services.nativePluginGuiService;
  const rawPath = workspace?.workspacePath?.trim() ?? "";
  const rawIdentity = workspace?.workspaceIdentity?.trim() ?? "";
  const rawRemote = workspace?.remoteSessionId?.trim() ?? "";
  const isRemote = Boolean(rawRemote || rawIdentity.startsWith("remote:"));
  const effectiveWorkspace = useMemo<PluginGuiHostWorkspace | null>(
    () =>
      rawPath && !isRemote
        ? {
            workspacePath: rawPath,
            ...(rawIdentity ? { workspaceIdentity: rawIdentity } : {}),
          }
        : null,
    [isRemote, rawIdentity, rawPath],
  );
  const workspaceKey = effectiveWorkspace
    ? effectiveWorkspace.workspaceIdentity || effectiveWorkspace.workspacePath
    : "";

  const surfaceStoreRef = useRef<DirectorySurfaceStore | null>(null);
  if (!surfaceStoreRef.current) {
    surfaceStoreRef.current = new DirectorySurfaceStore(initialSurfaces);
  }
  const surfaceStore = surfaceStoreRef.current;

  const [contributions, setContributions] = useState<readonly PluginGuiContribution[]>(
    () => initialContributions ?? EMPTY_GUI_CONTRIBUTIONS,
  );
  const [modes, setModes] = useState<readonly PluginGuiModeDescriptor[]>(
    () => initialModes ?? EMPTY_GUI_MODES,
  );
  const [toolLabels, setToolLabels] = useState<Readonly<Record<string, PluginGuiToolLabel>>>(
    () => initialToolLabels ?? EMPTY_GUI_TOOL_LABELS,
  );
  const [loading, setLoading] = useState(false);

  const lastSequenceRef = useRef<number>(0);
  const workspaceGenerationRef = useRef<number>(0);
  const prevWorkspaceKeyRef = useRef<string>(workspaceKey);
  const subscribedKeysRef = useRef<
    Map<string, { pluginId: string; surfaceId: string; sessionId?: string }>
  >(new Map());
  const completedSubscribeKeysRef = useRef<Set<string>>(new Set());
  const inFlightSubscribeRef = useRef<Map<string, Promise<void>>>(new Map());
  const commandSeqRef = useRef(0);
  const onOpenSurfaceRef = useRef(onOpenSurface);
  onOpenSurfaceRef.current = onOpenSurface;

  const resetDirectoryState = useCallback(() => {
    setContributions((prev) => (prev.length === 0 ? prev : EMPTY_GUI_CONTRIBUTIONS));
    setModes((prev) => (prev.length === 0 ? prev : EMPTY_GUI_MODES));
    setToolLabels((prev) => (Object.keys(prev).length === 0 ? prev : EMPTY_GUI_TOOL_LABELS));
  }, []);

  const refreshContributions = useCallback(async () => {
    if (!guiService || !effectiveWorkspace) {
      resetDirectoryState();
      setLoading(false);
      return;
    }
    const gen = workspaceGenerationRef.current;
    setLoading(true);
    try {
      const res = await guiService.request({
        kind: "listContributions",
        workspace: effectiveWorkspace,
        ...(activeSessionId ? { sessionId: activeSessionId } : {}),
      });
      if (gen !== workspaceGenerationRef.current) return;
      if (res.status === "contributions") {
        const nextContributions =
          res.contributions.length === 0 ? EMPTY_GUI_CONTRIBUTIONS : res.contributions;
        const nextModes = res.modes?.length ? res.modes : EMPTY_GUI_MODES;
        const nextLabels =
          res.toolLabels && Object.keys(res.toolLabels).length > 0
            ? res.toolLabels
            : EMPTY_GUI_TOOL_LABELS;
        setContributions((prev) => (areGuiContributionsEqual(prev, nextContributions) ? prev : nextContributions));
        setModes((prev) => (areGuiModesEqual(prev, nextModes) ? prev : nextModes));
        setToolLabels((prev) => (areGuiToolLabelsEqual(prev, nextLabels) ? prev : nextLabels));
      }
      setLoading(false);
    } catch {
      if (gen !== workspaceGenerationRef.current) return;
      resetDirectoryState();
      setLoading(false);
    }
  }, [activeSessionId, effectiveWorkspace, guiService, resetDirectoryState]);

  const refreshContributionsRef = useRef(refreshContributions);
  refreshContributionsRef.current = refreshContributions;

  const subscribeSurface = useCallback(
    (input: { pluginId: string; surfaceId: string; sessionId?: string }): Promise<void> => {
      if (!guiService || !effectiveWorkspace) return Promise.resolve();
      const key = guiSurfaceKeyOf(input.pluginId, input.surfaceId, input.sessionId);
      subscribedKeysRef.current.set(key, input);
      // 修复：同一工作区世代内对相同 `(pluginId, surfaceId, sessionId)` 做幂等与在途去重，
      // 避免多处挂载同一 surface（如 capsule badge/section/tool-card）时重复发起 RPC。
      if (completedSubscribeKeysRef.current.has(key)) {
        return Promise.resolve();
      }
      const existing = inFlightSubscribeRef.current.get(key);
      if (existing) {
        return existing;
      }
      const gen = workspaceGenerationRef.current;
      let promise!: Promise<void>;
      promise = (async () => {
        try {
          const res = await guiService.request({
            kind: "subscribeSurface",
            workspace: effectiveWorkspace,
            pluginId: input.pluginId,
            surfaceId: input.surfaceId,
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          });
          if (gen !== workspaceGenerationRef.current || res.status !== "surfaceState") return;
          completedSubscribeKeysRef.current.add(key);
          surfaceStore.applySnapshot(key, res);
        } catch {
          // 静默容错，下次重连或刷新重试
        } finally {
          if (inFlightSubscribeRef.current.get(key) === promise) {
            inFlightSubscribeRef.current.delete(key);
          }
        }
      })();
      inFlightSubscribeRef.current.set(key, promise);
      return promise;
    },
    [effectiveWorkspace, guiService, surfaceStore],
  );

  // 工作区或传输通道切换时重置快照与事件订阅（不随 activeSessionId 切换反复重建事件通道）
  useEffect(() => {
    workspaceGenerationRef.current += 1;
    lastSequenceRef.current = 0;
    subscribedKeysRef.current.clear();
    completedSubscribeKeysRef.current.clear();
    inFlightSubscribeRef.current.clear();

    const workspaceChanged = prevWorkspaceKeyRef.current !== workspaceKey;
    prevWorkspaceKeyRef.current = workspaceKey;

    if (!guiService || !effectiveWorkspace) {
      if (workspaceChanged || initialSurfaces === undefined) surfaceStore.reset();
      if (workspaceChanged || initialContributions === undefined) {
        setContributions((prev) => (prev.length === 0 ? prev : EMPTY_GUI_CONTRIBUTIONS));
      }
      if (workspaceChanged || initialModes === undefined) {
        setModes((prev) => (prev.length === 0 ? prev : EMPTY_GUI_MODES));
      }
      if (workspaceChanged || initialToolLabels === undefined) {
        setToolLabels((prev) => (Object.keys(prev).length === 0 ? prev : EMPTY_GUI_TOOL_LABELS));
      }
      setLoading(false);
      return;
    }

    if (workspaceChanged) {
      surfaceStore.reset();
      resetDirectoryState();
    }

    let active = true;
    const handleEvent = (ev: Parameters<typeof surfaceStore.applyEvent>[0]) => {
      if (ev.type === "contributionsChanged") void refreshContributionsRef.current();
      else if (ev.type === "openSurface")
        onOpenSurfaceRef.current?.(buildOpenSurfaceRequestFromEvent(contributionsRef.current, ev));
      else surfaceStore.applyEvent(ev, subscribedKeysRef.current);
    };
    const sub = guiService.onGuiEvent?.(workspaceKey)((packet) => {
      if (!active) return;
      if (packet.sequence > lastSequenceRef.current + 1 && lastSequenceRef.current > 0) {
        // 发现序列断档（如手机睡眠后重连）：主动补拉重放并必要时快照回退
        void guiService
          .request({
            kind: "pollEvents",
            workspace: effectiveWorkspace,
            sinceSequence: lastSequenceRef.current,
          })
          .then((batch) => {
            if (!active || batch.status !== "events") return;
            lastSequenceRef.current = batch.sequence;
            if (batch.reset) {
              completedSubscribeKeysRef.current.clear();
              inFlightSubscribeRef.current.clear();
              void refreshContributionsRef.current();
              for (const meta of subscribedKeysRef.current.values()) void subscribeSurface(meta);
              return;
            }
            for (const ev of batch.events) handleEvent(ev);
          })
          .catch(() => undefined);
      }
      lastSequenceRef.current = packet.sequence;
      handleEvent(packet.event);
    });

    return () => {
      active = false;
      sub?.dispose();
    };
  }, [
    effectiveWorkspace,
    guiService,
    initialContributions,
    initialModes,
    initialSurfaces,
    initialToolLabels,
    resetDirectoryState,
    subscribeSurface,
    surfaceStore,
    workspaceKey,
  ]);

  // 独立刷新目录（工作区或当前会话切换仅重算 hasBackend 与贡献列表，不清空既有表面状态）
  useEffect(() => {
    if (!guiService || !effectiveWorkspace) return;
    void refreshContributions();
  }, [effectiveWorkspace, guiService, refreshContributions]);

  const call = useCallback<PluginGuiDirectoryValue["call"]>(
    async (input) => {
      commandSeqRef.current += 1;
      const commandId = `ui-cmd-${commandSeqRef.current}`;
      if (!guiService || !effectiveWorkspace) {
        return {
          status: "called",
          commandId,
          outcome: "rejected",
          code: "plugin_gui_unavailable",
          message: "Plugin GUI service unavailable",
        };
      }
      const res = await guiService.request({
        kind: "call",
        workspace: effectiveWorkspace,
        pluginId: input.pluginId,
        method: input.method,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        commandId,
        ...(input.params ? { params: input.params as Record<string, never> } : {}),
        ...(input.frozenContext ? { frozenContext: input.frozenContext } : {}),
      });
      return res.status === "called"
        ? res
        : {
            status: "called",
            commandId,
            outcome: "error",
            code: "unexpected_reply",
            message: "Unexpected reply from plugin GUI",
          };
    },
    [effectiveWorkspace, guiService],
  );

  const resolveInteraction = useCallback<PluginGuiDirectoryValue["resolveInteraction"]>(
    async (input) => {
      const targetSessionId = input.sessionId ?? activeSessionId;
      if (!guiService || !effectiveWorkspace || !targetSessionId) return false;
      try {
        const res = await guiService.request({
          kind: "resolveInteraction",
          workspace: effectiveWorkspace,
          pluginId: input.pluginId,
          sessionId: targetSessionId,
          interactionId: input.interactionId,
          outcome: input.outcome,
          ...(input.values ? { values: input.values } : {}),
        });
        return res.status === "interactionResolved";
      } catch {
        return false;
      }
    },
    [activeSessionId, effectiveWorkspace, guiService],
  );

  const contributionsRef = useRef(contributions);
  contributionsRef.current = contributions;
  const openSurface = useCallback((request: PluginGuiOpenSurfaceRequest) => {
    onOpenSurfaceRef.current?.(enrichOpenSurfaceRequest(contributionsRef.current, request));
  }, []);

  const touchPageBudget = useCallback(
    (pageKey: string) => surfaceStore.touchPageBudget(pageKey),
    [surfaceStore],
  );

  const value = useMemo<PluginGuiDirectoryValue>(
    () => ({
      workspace: effectiveWorkspace,
      workspaceKey,
      activeSessionId,
      contributions,
      modes,
      toolLabels,
      loading,
      get surfaces() {
        return surfaceStore.getSurfacesRecord();
      },
      get activePageBudget() {
        return surfaceStore.getActivePageBudget();
      },
      touchPageBudget,
      refreshContributions,
      subscribeSurface,
      call,
      resolveInteraction,
      openSurface,
    }),
    [
      activeSessionId, call, contributions, effectiveWorkspace, loading,
      modes, openSurface, refreshContributions, resolveInteraction,
      subscribeSurface, surfaceStore, toolLabels, touchPageBudget, workspaceKey,
    ],
  );

  return (
    <PluginGuiSurfaceStoreContext.Provider value={surfaceStore}>
      <PluginGuiDirectoryContext.Provider value={value}>
        {children}
      </PluginGuiDirectoryContext.Provider>
    </PluginGuiSurfaceStoreContext.Provider>
  );
}
