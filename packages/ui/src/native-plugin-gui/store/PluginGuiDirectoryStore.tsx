import {readPluginDirectory} from "./readPluginDirectory.js";
import { createUuid } from "@picode/shared";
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
  resolveLocalGuiWorkspace,
} from "../domain/directoryState.js";
import { buildOpenSurfaceRequestFromEvent, enrichOpenSurfaceRequest } from "../domain/localizeContribution.js";
import { DirectorySurfaceStore } from "./directorySurfaceStore.js";
import { PluginGuiDirectoryContext, PluginGuiSurfaceStoreContext, type PluginGuiDirectoryValue } from "./pluginGuiDirectoryContext.js";
export {
  surfaceKeyOf, useHasVisibleGuiSection, useOptionalPluginGuiDirectory, usePluginGuiModes,
  usePluginGuiPageBudget, usePluginGuiSlot, usePluginGuiSurface, type PluginGuiDirectoryValue,
} from "./pluginGuiDirectoryContext.js";

export function PluginGuiDirectoryProvider({
  activeSessionId,
  children,
  initialContributions,
  initialModes,
  initialSurfaces,
  initialToolLabels,
  isVisible = true,
  observeOpenSurfaceEvents = true,
  onOpenSurface,
  workspace,
}: {
  workspace: PluginGuiHostWorkspace | null;
  activeSessionId?: string;
  initialContributions?: PluginGuiContribution[];
  initialModes?: PluginGuiModeDescriptor[];
  initialSurfaces?: Record<string, PluginGuiSurfaceSnapshot>;
  initialToolLabels?: Readonly<Record<string, PluginGuiToolLabel>>;
  /** 工作区壳层是否可见（从设置/插件商店覆盖层返回时从 false 变为 true，触发目录对齐）。 */
  isVisible?: boolean;
  observeOpenSurfaceEvents?: boolean;
  onOpenSurface?: (request: PluginGuiOpenSurfaceRequest, target?: PluginGuiHostWorkspace) => void;
  children: ReactNode;
}) {
  const services = useServices();
  const guiService = services.nativePluginGuiService;
  const rawPath = workspace?.workspacePath?.trim() ?? "";
  const rawIdentity = workspace?.workspaceIdentity?.trim() ?? "";
  const rawRemote = workspace?.remoteSessionId?.trim() ?? "";
  const effectiveWorkspace = useMemo(
    () => resolveLocalGuiWorkspace(rawPath, rawIdentity, rawRemote),
    [rawIdentity, rawPath, rawRemote],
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
  const [loadFailed, setLoadFailed] = useState(false);
  const scope = useMemo(() => ({ workspaceKey, guiService }), [workspaceKey, guiService]);
  const [directoryScope, setDirectoryScope] = useState(scope);
  const isCurrentDirectory = directoryScope === scope;

  const lastSequenceRef = useRef<number>(0);
  const workspaceGenerationRef = useRef<number>(0);
  const refreshSeqRef = useRef<number>(0);
  const settledRefreshSeqRef = useRef(0);
  const prevScopeRef = useRef(scope);
  const prevVisibleRef = useRef<boolean>(isVisible);
  const subscribedKeysRef = useRef<
    Map<string, { pluginId: string; surfaceId: string; sessionId?: string }>
  >(new Map());
  const completedSubscribeKeysRef = useRef<Set<string>>(new Set());
  const inFlightSubscribeRef = useRef<Map<string, Promise<void>>>(new Map());
  const onOpenSurfaceRef = useRef(onOpenSurface);
  onOpenSurfaceRef.current = onOpenSurface;

  const resetDirectoryState = useCallback(() => {
    setContributions((prev) => (prev.length === 0 ? prev : EMPTY_GUI_CONTRIBUTIONS));
    setModes((prev) => (prev.length === 0 ? prev : EMPTY_GUI_MODES));
    setToolLabels((prev) => (Object.keys(prev).length === 0 ? prev : EMPTY_GUI_TOOL_LABELS));
  }, []);

  const refreshContributions = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    if (!guiService || !effectiveWorkspace) {
      settledRefreshSeqRef.current = seq;
      resetDirectoryState();
      setLoadFailed(false);
      setLoading(false);
      return;
    }
    const gen = workspaceGenerationRef.current;
    setLoading(true);
    let res;
    try {
      res=await readPluginDirectory(guiService,effectiveWorkspace,activeSessionId);
    } catch {
      // 按目录加载失败处理，保留当前工作区已显示的快照。
    }
    // 同时校验工作区世代与请求序号，旧响应不能覆写新快照。
    if (gen !== workspaceGenerationRef.current || seq !== refreshSeqRef.current) return;
    setLoading(false);
    setLoadFailed(res?.status !== "contributions" || res.partial === true);
    // 失败时保留快照用于展示，但不能让旧命令恢复可派发；部分成功的快照仍有经复核的贡献。
    if (res?.status !== "contributions") return;
    settledRefreshSeqRef.current = seq;
    const nextContributions = res.contributions.length ? res.contributions : EMPTY_GUI_CONTRIBUTIONS;
    const nextModes = res.modes?.length ? res.modes : EMPTY_GUI_MODES;
    const nextLabels = res.toolLabels && Object.keys(res.toolLabels).length
      ? res.toolLabels
      : EMPTY_GUI_TOOL_LABELS;
    setContributions((prev) => (areGuiContributionsEqual(prev, nextContributions) ? prev : nextContributions));
    setModes((prev) => (areGuiModesEqual(prev, nextModes) ? prev : nextModes));
    setToolLabels((prev) => (areGuiToolLabelsEqual(prev, nextLabels) ? prev : nextLabels));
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

    const scopeChanged = prevScopeRef.current !== scope;
    if (scopeChanged) {
      prevScopeRef.current = scope;
      setDirectoryScope(scope);
    }

    if (!guiService || !effectiveWorkspace) {
      if (scopeChanged || initialSurfaces === undefined) surfaceStore.reset();
      if (scopeChanged || initialContributions === undefined)
        setContributions((prev) => (prev.length === 0 ? prev : EMPTY_GUI_CONTRIBUTIONS));
      if (scopeChanged || initialModes === undefined)
        setModes((prev) => (prev.length === 0 ? prev : EMPTY_GUI_MODES));
      if (scopeChanged || initialToolLabels === undefined)
        setToolLabels((prev) => (Object.keys(prev).length === 0 ? prev : EMPTY_GUI_TOOL_LABELS));
      setLoadFailed(false);
      setLoading(false);
      return;
    }

    if (scopeChanged) {
      // 同一工作区重连时也要清理旧连接的快照。
      surfaceStore.reset();
      resetDirectoryState();
      setLoadFailed(false);
    }

    let active = true;
    const handleEvent = (ev: Parameters<typeof surfaceStore.applyEvent>[0]) => {
      if (ev.type === "contributionsChanged") void refreshContributionsRef.current();
      else if (ev.type === "openSurface") {
        if (observeOpenSurfaceEvents) {
          onOpenSurfaceRef.current?.(buildOpenSurfaceRequestFromEvent(contributionsRef.current, ev));
        }
      } else surfaceStore.applyEvent(ev, subscribedKeysRef.current);
    };
    const sub = guiService.onGuiEvent?.(workspaceKey)((packet) => {
      if (!active) return;
      // sequence === 0 为 Host 跨进程/运行时就绪合成刷新信号，不得覆盖 CLI 真实事件序号水位。
      if (packet.sequence > 0) {
        if (packet.sequence > lastSequenceRef.current + 1 && lastSequenceRef.current > 0) {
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
      }
      handleEvent(packet.event);
    });

    return () => {
      active = false;
      sub?.dispose();
    };
  }, [
    effectiveWorkspace, guiService, initialContributions, initialModes,
    initialSurfaces, initialToolLabels, observeOpenSurfaceEvents, resetDirectoryState,
    scope, subscribeSurface, surfaceStore, workspaceKey,
  ]);

  // 独立刷新目录（工作区或当前会话切换仅重算 hasBackend 与贡献列表，不清空既有表面状态）
  useEffect(() => {
    if (!guiService || !effectiveWorkspace) return;
    void refreshContributions();
  }, [effectiveWorkspace, guiService, refreshContributions]);

  // 从设置/插件商店浮层返回工作区时补刷一次目录，覆盖离线或跨进程窗口期变更。
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = isVisible;
    if (!wasVisible && isVisible && guiService && effectiveWorkspace) {
      void refreshContributionsRef.current();
    }
  }, [effectiveWorkspace, guiService, isVisible]);

  const call = useCallback<PluginGuiDirectoryValue["call"]>(
    async (input) => {
      // 菜单重开会重建目录，与同附件上仍缓存的旧命令必须使用不同 ID。
      const commandId = createUuid();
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
        ...(input.expectedViewId?{expectedViewId:input.expectedViewId}:{}),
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
  // 显式目标的请求已由源目录补齐。
  const openSurface = useCallback<PluginGuiDirectoryValue["openSurface"]>((request, target) => {
    onOpenSurfaceRef.current?.(
      target ? request : enrichOpenSurfaceRequest(contributionsRef.current, request),
      target,
    );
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
      contributions: isCurrentDirectory ? contributions : EMPTY_GUI_CONTRIBUTIONS,
      modes: isCurrentDirectory ? modes : EMPTY_GUI_MODES,
      toolLabels: isCurrentDirectory ? toolLabels : EMPTY_GUI_TOOL_LABELS,
      loading: isCurrentDirectory && loading,
      loadFailed: isCurrentDirectory && loadFailed,
      get refreshRevision() {
        // React 尚未提交 loading 时，正在刷新的目录也不能接收动作的选模回执。
        return refreshSeqRef.current === settledRefreshSeqRef.current ? refreshSeqRef.current : null;
      },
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
      activeSessionId, call, contributions, effectiveWorkspace, isCurrentDirectory, loadFailed, loading,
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
