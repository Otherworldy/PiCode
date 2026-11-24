import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BroadcastMessage, IBroadcastService } from "@picode/services";
import type { HostSharedPreferences, HostSharedPreferencesPatch } from "@picode/shared";

/**
 * 共享偏好的两条路径必须在 store 层分开：
 * - 用户意图（setTheme / setNotificationEnabled…）应用本地并提交 Host；
 * - 权威事件与跨窗口广播只应用运行态与本地缓存，绝不回调 Host，否则会形成写回环。
 *
 * 这里用最小 DOM/localStorage 替身驱动真实 store 工厂，不依赖 jsdom。
 */

const storage = new Map<string, string>();

class FakeClassList {
  toggle(): void {}
}

const fakeDocumentElement = {
  classList: new FakeClassList(),
  hasAttribute: () => false,
  setAttribute: () => {},
  style: { setProperty: () => {} },
};

const fakeWindow = {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
  },
  matchMedia: () => ({
    addEventListener: () => {},
    addListener: () => {},
    matches: false,
    removeEventListener: () => {},
    removeListener: () => {},
  }),
};

const fakeLocalStorage = fakeWindow.localStorage;
(globalThis as { window?: unknown }).window = fakeWindow;
// taskNotificationPreferences 直接使用全局 localStorage；测试替身两处都要挂。
(globalThis as { localStorage?: unknown }).localStorage = fakeLocalStorage;
(globalThis as { document?: unknown }).document = {
  createElement: () => ({}) as never,
  documentElement: fakeDocumentElement,
  head: { append: () => {} },
  querySelector: () => null,
};

const { createZCodeStore } = await import("./index.js");

function createFakeBroadcastService(): {
  emit(message: BroadcastMessage): void;
  sent: BroadcastMessage[];
  service: IBroadcastService;
} {
  const listeners = new Set<(message: BroadcastMessage) => void>();
  const sent: BroadcastMessage[] = [];
  const service = {
    acquireClaim: async () => ({ status: "unavailable" as const }),
    commitClaim: async () => {},
    onMessage: (listener: (message: BroadcastMessage) => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    releaseClaim: async () => {},
    send: async (message: BroadcastMessage) => {
      sent.push(message);
    },
    tryClaim: async () => true,
  } as unknown as IBroadcastService;
  return {
    emit: (message) => {
      for (const listener of listeners) listener(message);
    },
    sent,
    service,
  };
}

const HOST_PREFERENCES: HostSharedPreferences = {
  themePreference: "system",
  localePreference: "zh-CN",
  taskNotificationEnabled: false,
  taskNotificationSoundEnabled: false,
};

beforeEach(() => {
  storage.clear();
});

describe("store host shared preference paths", () => {
  it("persists user intent exactly once through the single commit bridge", () => {
    const broadcast = createFakeBroadcastService();
    const persist = vi.fn<(patch: HostSharedPreferencesPatch) => void>();
    const store = createZCodeStore(broadcast.service, {
      persistHostSharedPreferences: persist,
    });

    store.getState().setTheme("system");
    store.getState().setNotificationEnabled(false);
    store.getState().setNotificationSoundEnabled(false);

    expect(store.getState().theme).toBe("system");
    expect(store.getState().notificationEnabled).toBe(false);
    expect(store.getState().notificationSoundEnabled).toBe(false);
    expect(persist.mock.calls).toEqual([
      [{ themePreference: "system" }],
      [{ taskNotificationEnabled: false }],
      [{ taskNotificationSoundEnabled: false }],
    ]);
    // 本地缓存继续镜像运行态，供首屏与提示音判定读取。
    expect(storage.get("zcode-theme")).toBe("system");
    expect(storage.get("zcode-notification-enabled")).toBe("false");
  });

  it("does not re-commit when the requested value is already applied", () => {
    const broadcast = createFakeBroadcastService();
    const persist = vi.fn<(patch: HostSharedPreferencesPatch) => void>();
    const store = createZCodeStore(broadcast.service, {
      persistHostSharedPreferences: persist,
    });

    store.getState().setTheme("zai-dark");
    store.getState().setTheme("zai-dark");

    // 默认值就是 zai-dark：第一次也不该产生多余写入。
    expect(persist).not.toHaveBeenCalled();
  });

  it("applies owner snapshots without writing back to the host", () => {
    const broadcast = createFakeBroadcastService();
    const persist = vi.fn<(patch: HostSharedPreferencesPatch) => void>();
    const store = createZCodeStore(broadcast.service, {
      persistHostSharedPreferences: persist,
    });

    store.getState().applyHostSharedPreferences(HOST_PREFERENCES);
    store.getState().applyHostSharedPreferences(HOST_PREFERENCES);

    expect(store.getState().theme).toBe("system");
    expect(store.getState().notificationEnabled).toBe(false);
    expect(store.getState().notificationSoundEnabled).toBe(false);
    expect(persist).not.toHaveBeenCalled();
    expect(storage.get("zcode-theme")).toBe("system");
  });

  it("applies cross-window theme broadcasts without re-committing", () => {
    const broadcast = createFakeBroadcastService();
    const persist = vi.fn<(patch: HostSharedPreferencesPatch) => void>();
    const store = createZCodeStore(broadcast.service, {
      persistHostSharedPreferences: persist,
    });

    broadcast.emit({ channel: "state:theme", payload: "light" });

    expect(store.getState().theme).toBe("zai-light");
    expect(persist).not.toHaveBeenCalled();
  });

  it("keeps local-only behaviour when no commit bridge is available", () => {
    const broadcast = createFakeBroadcastService();
    const store = createZCodeStore(broadcast.service);

    store.getState().setTheme("light");

    expect(store.getState().theme).toBe("zai-light");
    expect(storage.get("zcode-theme")).toBe("zai-light");
  });
});
