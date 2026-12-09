import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type {
  PluginGuiCallResult,
  PluginGuiContribution,
  PluginGuiFrozenContext,
  PluginGuiHostWorkspace,
  PluginGuiModeDescriptor,
  PluginGuiMountSlot,
  PluginGuiOpenSurfaceRequest,
  PluginGuiSurfaceSnapshot,
  PluginGuiToolLabel,
} from "../contract.js";
import {
  EMPTY_GUI_CONTRIBUTIONS,
  EMPTY_GUI_MODES,
  EMPTY_GUI_SURFACE,
  guiSurfaceKeyOf,
} from "../domain/directoryState.js";
import { filterGuiContributions } from "../domain/filterContributions.js";
import { isGuiSectionVisible } from "../domain/surfaceVisibility.js";
import type { DirectorySurfaceStore } from "./directorySurfaceStore.js";

const NOOP_UNSUBSCRIBE = () => {};
const EMPTY_PAGE_BUDGET: readonly string[] = [];

export interface PluginGuiDirectoryValue {
  workspace: PluginGuiHostWorkspace | null;
  workspaceKey: string;
  activeSessionId?: string;
  contributions: readonly PluginGuiContribution[];
  modes?: readonly PluginGuiModeDescriptor[];
  toolLabels?: Readonly<Record<string, PluginGuiToolLabel>>;
  loading: boolean;
  loadFailed?: boolean;
  /** 在目录开始重读时同步变化，防止依赖旧贡献的异步手势结果生效。 */
  /** 在途刷新期间为 null。异步回执可用它同步检查目录是否失效。 */
  readonly refreshRevision?: number | null;
  surfaces: Readonly<Record<string, PluginGuiSurfaceSnapshot>>;
  activePageBudget: readonly string[];
  touchPageBudget: (pageKey: string) => void;
  refreshContributions: () => Promise<void>;
  subscribeSurface: (input: {
    pluginId: string;
    surfaceId: string;
    sessionId?: string;
  }) => Promise<void>;
  call: (input: {
    expectedViewId?:string;
    pluginId: string;
    method: string;
    sessionId?: string;
    params?: Record<string, unknown>;
    frozenContext?: PluginGuiFrozenContext;
  }) => Promise<PluginGuiCallResult>;
  resolveInteraction: (input: {
    pluginId: string;
    interactionId: string;
    sessionId?: string;
    outcome: "submitted" | "cancelled";
    values?: Record<string, string | number | boolean | null>;
  }) => Promise<boolean>;
  openSurface: (request: PluginGuiOpenSurfaceRequest, target?: PluginGuiHostWorkspace) => void;
}

export const PluginGuiDirectoryContext = createContext<PluginGuiDirectoryValue | null>(null);
export const PluginGuiSurfaceStoreContext = createContext<DirectorySurfaceStore | null>(null);

export const surfaceKeyOf = guiSurfaceKeyOf;

export function useOptionalPluginGuiDirectory(): PluginGuiDirectoryValue | null {
  return useContext(PluginGuiDirectoryContext);
}

/** 读取当前工作区已启用插件声明的会话模式列表（零贡献返回稳定空数组）。 */
export function usePluginGuiModes(): readonly PluginGuiModeDescriptor[] {
  const dir = useOptionalPluginGuiDirectory();
  return dir?.modes ?? EMPTY_GUI_MODES;
}

export function usePluginGuiPageBudget(): readonly string[] {
  const surfaceStore = useContext(PluginGuiSurfaceStoreContext);
  const subscribe = useCallback(
    (listener: () => void) =>
      surfaceStore ? surfaceStore.subscribeBudget(listener) : NOOP_UNSUBSCRIBE,
    [surfaceStore],
  );
  const getSnapshot = useCallback(
    () => (surfaceStore ? surfaceStore.getActivePageBudget() : EMPTY_PAGE_BUDGET),
    [surfaceStore],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function usePluginGuiSlot(
  slot: PluginGuiMountSlot,
  options?: { sessionId?: string | null; toolName?: string },
) {
  const dir = useOptionalPluginGuiDirectory();
  const dirContributions = dir?.contributions;
  const activeSessionId = dir?.activeSessionId;
  const contributions = useMemo(() => {
    if (!dirContributions || dirContributions.length === 0) return EMPTY_GUI_CONTRIBUTIONS;
    const filtered = filterGuiContributions(dirContributions, {
      slot,
      sessionId: options?.sessionId === null ? undefined : (options?.sessionId ?? activeSessionId),
      toolName: options?.toolName,
    });
    return filtered.length === 0 ? EMPTY_GUI_CONTRIBUTIONS : filtered;
  }, [activeSessionId, dirContributions, options?.sessionId, options?.toolName, slot]);

  return { contributions, dir };
}

export function usePluginGuiSurface(input: {
  pluginId: string;
  surfaceId: string;
  sessionId?: string;
  enabled?: boolean;
}) {
  const dir = useOptionalPluginGuiDirectory();
  const surfaceStore = useContext(PluginGuiSurfaceStoreContext);
  const subscribeSurface = dir?.subscribeSurface;
  const workspaceKey = dir?.workspaceKey ?? "";
  const enabled =
    input.enabled !== false && Boolean(dir && subscribeSurface && input.pluginId && input.surfaceId);
  const key = guiSurfaceKeyOf(input.pluginId, input.surfaceId, input.sessionId);

  const subscribe = useCallback(
    (listener: () => void) =>
      surfaceStore ? surfaceStore.subscribeSurfaceKey(key, listener) : NOOP_UNSUBSCRIBE,
    [key, surfaceStore],
  );
  const getSnapshot = useCallback(
    () => (surfaceStore ? surfaceStore.getSurfaceSnapshot(key) : EMPTY_GUI_SURFACE),
    [key, surfaceStore],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // 修复：只依赖稳定的 `subscribeSurface` 与定位参数，不依赖 `dir` 引用，
  // 彻底断开 `subscribeSurface -> setState -> 新 dir -> 再 subscribeSurface` 死循环。
  useEffect(() => {
    if (!enabled || !subscribeSurface) return;
    void subscribeSurface({
      pluginId: input.pluginId,
      surfaceId: input.surfaceId,
      sessionId: input.sessionId,
    });
  }, [enabled, input.pluginId, input.sessionId, input.surfaceId, subscribeSurface, workspaceKey]);

  return { snapshot, dir };
}

/**
 * 订阅目标 `section` 槽位下任意一条贡献的可见性（评估根节点 `when`），
 * 仅在 `false <-> true` 跨越时触发消费方（如状态胶囊外框）重渲染。
 */
export function useHasVisibleGuiSection(
  slot: PluginGuiMountSlot,
  options?: { sessionId?: string; toolName?: string },
): boolean {
  const { contributions, dir } = usePluginGuiSlot(slot, options);
  const surfaceStore = useContext(PluginGuiSurfaceStoreContext);
  const subscribeSurface = dir?.subscribeSurface;
  const workspaceKey = dir?.workspaceKey ?? "";
  const sessionId = options?.sessionId ?? dir?.activeSessionId;
  const sectionEntries = useMemo(
    () => contributions.filter((entry) => entry.container === "section"),
    [contributions],
  );

  useEffect(() => {
    if (!subscribeSurface || sectionEntries.length === 0) return;
    for (const entry of sectionEntries) {
      if (entry.renderer !== "native") continue;
      void subscribeSurface({
        pluginId: entry.pluginId,
        surfaceId: entry.surfaceId,
        sessionId: entry.scope === "session" ? sessionId : undefined,
      });
    }
  }, [sectionEntries, sessionId, subscribeSurface, workspaceKey]);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!surfaceStore || sectionEntries.length === 0) return NOOP_UNSUBSCRIBE;
      const unsubs = sectionEntries.map((entry) =>
        surfaceStore.subscribeSurfaceKey(
          guiSurfaceKeyOf(
            entry.pluginId,
            entry.surfaceId,
            entry.scope === "session" ? sessionId : undefined,
          ),
          listener,
        ),
      );
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [sectionEntries, sessionId, surfaceStore],
  );

  const getSnapshot = useCallback(() => {
    if (sectionEntries.length === 0) return false;
    return sectionEntries.some((entry) => {
      if (entry.renderer !== "native") return true;
      const key = guiSurfaceKeyOf(
        entry.pluginId,
        entry.surfaceId,
        entry.scope === "session" ? sessionId : undefined,
      );
      const snap = surfaceStore ? surfaceStore.getSurfaceSnapshot(key) : EMPTY_GUI_SURFACE;
      return isGuiSectionVisible(entry, snap);
    });
  }, [sectionEntries, sessionId, surfaceStore]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
