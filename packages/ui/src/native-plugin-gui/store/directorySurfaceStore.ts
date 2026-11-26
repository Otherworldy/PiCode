import type { ZCodeNativePluginGuiEvent, ZCodeNativePluginGuiResult } from "@picode/shared";
import type { PluginGuiSurfaceSnapshot } from "../contract.js";
import {
  EMPTY_GUI_SURFACE,
  reduceGuiDirectoryEvent,
  reduceGuiSurfaceSnapshot,
  type GuiDirectoryState,
} from "../domain/directoryState.js";
import { touchActivePageBudget } from "../domain/filterContributions.js";

const EMPTY_BUDGET: readonly string[] = [];

/**
 * 独立外部表面与预算存储：
 * 修复：`surfaces` 与 `activePageBudget` 原先作为 Context React state 随每次订阅/流式
 * 推送重建整棵 Provider `value`，导致全应用（Sidebar/Timeline/MentionPlugin）连环重渲染并在
 * `usePluginGuiSurface` 中形成无限 `subscribeSurface` 循环。拆成按 `surfaceKey` 精准订阅的
 * 外部 store 后，流式日志或单表面状态更新只通知对应挂载点，不再波及全局树。
 */
export class DirectorySurfaceStore {
  private surfaces: Record<string, PluginGuiSurfaceSnapshot>;
  private activePageBudget: readonly string[] = EMPTY_BUDGET;
  private surfaceListeners = new Map<string, Set<() => void>>();
  private budgetListeners = new Set<() => void>();

  constructor(initialSurfaces?: Record<string, PluginGuiSurfaceSnapshot>) {
    this.surfaces = initialSurfaces ? { ...initialSurfaces } : {};
  }

  getSurfacesRecord = (): Readonly<Record<string, PluginGuiSurfaceSnapshot>> => this.surfaces;

  getSurfaceSnapshot = (key: string): PluginGuiSurfaceSnapshot =>
    this.surfaces[key] ?? EMPTY_GUI_SURFACE;

  getActivePageBudget = (): readonly string[] => this.activePageBudget;

  subscribeSurfaceKey = (key: string, listener: () => void): (() => void) => {
    let set = this.surfaceListeners.get(key);
    if (!set) {
      set = new Set();
      this.surfaceListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      const listeners = this.surfaceListeners.get(key);
      if (!listeners) return;
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.surfaceListeners.delete(key);
      }
    };
  };

  subscribeBudget = (listener: () => void): (() => void) => {
    this.budgetListeners.add(listener);
    return () => {
      this.budgetListeners.delete(listener);
    };
  };

  touchPageBudget = (pageKey: string): void => {
    const next = touchActivePageBudget([...this.activePageBudget], pageKey);
    if (
      next.length === this.activePageBudget.length &&
      next.every((item, idx) => item === this.activePageBudget[idx])
    ) {
      return;
    }
    this.activePageBudget = next;
    for (const listener of this.budgetListeners) listener();
  };

  reset = (nextSurfaces?: Record<string, PluginGuiSurfaceSnapshot>): void => {
    const prevKeys = Object.keys(this.surfaces);
    this.surfaces = nextSurfaces ? { ...nextSurfaces } : {};
    const changedKeys = new Set<string>(prevKeys);
    for (const key of Object.keys(this.surfaces)) changedKeys.add(key);
    for (const key of changedKeys) {
      const listeners = this.surfaceListeners.get(key);
      if (listeners) {
        for (const listener of listeners) listener();
      }
    }
    if (this.activePageBudget.length > 0) {
      this.activePageBudget = EMPTY_BUDGET;
      for (const listener of this.budgetListeners) listener();
    }
  };

  applySnapshot = (
    key: string,
    res: Extract<ZCodeNativePluginGuiResult, { status: "surfaceState" }>,
  ): void => {
    const prevState: GuiDirectoryState = {
      contributions: [],
      surfaces: this.surfaces,
      loading: false,
    };
    const nextState = reduceGuiSurfaceSnapshot(prevState, key, res);
    if (nextState === prevState) return;
    const prevEntry = this.surfaces[key];
    this.surfaces = nextState.surfaces;
    if (prevEntry !== this.surfaces[key]) {
      const listeners = this.surfaceListeners.get(key);
      if (listeners) {
        for (const listener of listeners) listener();
      }
    }
  };

  applyEvent = (
    event: ZCodeNativePluginGuiEvent,
    subscribedKeys: ReadonlyMap<string, { pluginId: string; surfaceId: string; sessionId?: string }>,
  ): void => {
    const prevSurfaces = this.surfaces;
    const prevState: GuiDirectoryState = {
      contributions: [],
      surfaces: prevSurfaces,
      loading: false,
    };
    const nextState = reduceGuiDirectoryEvent(prevState, event, subscribedKeys);
    if (nextState === prevState) return;
    this.surfaces = nextState.surfaces;
    for (const key of Object.keys(this.surfaces)) {
      if (prevSurfaces[key] !== this.surfaces[key]) {
        const listeners = this.surfaceListeners.get(key);
        if (listeners) {
          for (const listener of listeners) listener();
        }
      }
    }
  };
}
