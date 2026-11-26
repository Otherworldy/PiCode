import { describe, expect, it, vi } from "vitest";
import type { PluginGuiContribution } from "../contract.js";
import {
  areGuiContributionsEqual,
  guiSurfaceKeyOf,
  reduceGuiSurfaceSnapshot,
} from "../domain/directoryState.js";
import { DirectorySurfaceStore } from "./directorySurfaceStore.js";

describe("DirectorySurfaceStore 与状态归约幂等性", () => {
  it("重复应用完全相同的 surfaceState 快照时不返回新 state 引用且不触发监听器", () => {
    const store = new DirectorySurfaceStore();
    const key = guiSurfaceKeyOf("picode-process", "capsule", "sess-1");
    const listener = vi.fn();
    const unsub = store.subscribeSurfaceKey(key, listener);

    const payload = {
      status: "surfaceState" as const,
      pluginId: "picode-process",
      surfaceId: "capsule",
      sessionId: "sess-1",
      stateRevision: 0,
      state: { summary: "No running processes", runningCount: 0 },
      streams: [],
      pendingInteractions: [],
    };

    store.applySnapshot(key, payload);
    expect(listener).toHaveBeenCalledTimes(1);
    const firstSnap = store.getSurfaceSnapshot(key);

    store.applySnapshot(key, { ...payload, state: { ...payload.state } });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSurfaceSnapshot(key)).toBe(firstSnap);

    const prevState = { contributions: [], surfaces: { [key]: firstSnap }, loading: false };
    const nextState = reduceGuiSurfaceSnapshot(prevState, key, {
      ...payload,
      state: { ...payload.state },
    });
    expect(nextState).toBe(prevState);
    unsub();
  });

  it("仅通知对应 surfaceKey 的订阅者，不惊扰同工作区其他会话表面", () => {
    const store = new DirectorySurfaceStore();
    const k1 = guiSurfaceKeyOf("picode-process", "capsule", "sess-1");
    const k2 = guiSurfaceKeyOf("picode-process", "capsule", "sess-2");
    const l1 = vi.fn();
    const l2 = vi.fn();
    store.subscribeSurfaceKey(k1, l1);
    store.subscribeSurfaceKey(k2, l2);

    const subscribedKeys = new Map([
      [k1, { pluginId: "picode-process", surfaceId: "capsule", sessionId: "sess-1" }],
      [k2, { pluginId: "picode-process", surfaceId: "capsule", sessionId: "sess-2" }],
    ]);

    store.applyEvent(
      {
        type: "stream",
        pluginId: "picode-process",
        sessionId: "sess-1",
        streamId: "proc-1",
        chunk: "hello\n",
        reset: false,
        watermark: "1",
      },
      subscribedKeys,
    );

    expect(l1).toHaveBeenCalledTimes(1);
    expect(l2).not.toHaveBeenCalled();
    expect(store.getSurfaceSnapshot(k1).streams["proc-1"]).toBe("hello\n");
    expect(store.getSurfaceSnapshot(k2).streams["proc-1"]).toBeUndefined();
  });

  it("目录贡献列表未实质变化时保持引用一致", () => {
    const base: PluginGuiContribution[] = [
      {
        pluginId: "picode-process",
        contributionId: "capsule-badge",
        surfaceId: "capsule",
        slot: "session.capsule.badge",
        container: "action",
        scope: "session",
        renderer: "native",
        title: "BG",
        actionIds: [],
        hasBackend: true,
        viewId: "v1",
      },
    ];
    expect(areGuiContributionsEqual(base, [{ ...base[0]! }])).toBe(true);
    expect(areGuiContributionsEqual(base, [{ ...base[0]!, hasBackend: false }])).toBe(false);
  });
});
