import { describe, expect, it, vi } from "vitest";
import {
  HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
  HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
  appSettingsSchema,
  type AppSettings,
  type HostSharedPreferencesChangedEvent,
} from "@picode/shared";
import type { IBroadcastService } from "../broadcast/broadcast.js";
import type { ISettingService } from "./setting.js";
import { createObservableSettingService } from "./observableSettingService.js";
import { bindHostSharedPreferencesBroadcast } from "./hostSharedPreferencesBroadcast.js";

/**
 * Host 是共享偏好的唯一写者：提交后重读落盘结果并发布权威快照。
 * 这些用例锁定「哪些键会发事件」「非法值不进写队列」「revision 单调」三条边界。
 */

function createMemorySettingService(initial: AppSettings = appSettingsSchema.parse({})): {
  service: ISettingService;
  writes: Partial<AppSettings>[];
  current: () => AppSettings;
} {
  let current = initial;
  const writes: Partial<AppSettings>[] = [];
  const service: ISettingService = {
    async get() {
      return current;
    },
    async update(patch) {
      writes.push(patch);
      current = appSettingsSchema.parse({ ...current, ...patch });
    },
    async updateDataBaseDir() {},
    async ensureDefaultProject() {
      return { path: "/workspace", created: false };
    },
  };
  return { service, writes, current: () => current };
}

describe("observable setting service host shared preferences", () => {
  it("publishes one authoritative snapshot after a whitelisted commit", async () => {
    const memory = createMemorySettingService();
    const observable = createObservableSettingService(memory.service);
    const events: HostSharedPreferencesChangedEvent[] = [];
    const dispose = observable.onDidChangeHostSharedPreferences((event) => events.push(event));

    await observable.update({ themePreference: "system", locale: "zh-CN" });

    expect(memory.writes).toEqual([{ themePreference: "system", locale: "zh-CN" }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      changed: ["appearance.theme"],
      contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
      initialized: false,
      preferences: {
        themePreference: "system",
        localePreference: "system",
        taskNotificationEnabled: true,
        taskNotificationSoundEnabled: true,
      },
      revision: 1,
    });
    dispose();
  });

  it("marks events with the host initialization marker", async () => {
    const memory = createMemorySettingService();
    const observable = createObservableSettingService(memory.service);
    const events: HostSharedPreferencesChangedEvent[] = [];
    observable.onDidChangeHostSharedPreferences((event) => events.push(event));

    // 初始化前的普通保存：快照里未保存的键仍是 schema 默认值，事件必须自带未初始化标记。
    await observable.update({ themePreference: "light" });
    // 种子 + 标记一次提交后，同一 Host 的新事件才是可应用的偏好事实。
    await observable.update({ themePreference: "dark", hostSharedPreferencesVersion: 1 });

    expect(events.map((event) => event.initialized)).toEqual([false, true]);
  });

  it("keeps unrelated settings on the legacy update notification only", async () => {
    const memory = createMemorySettingService();
    const observable = createObservableSettingService(memory.service);
    const preferenceEvents: HostSharedPreferencesChangedEvent[] = [];
    const updatedKeys: string[][] = [];
    observable.onDidChangeHostSharedPreferences((event) => preferenceEvents.push(event));
    observable.onDidUpdate((event) => updatedKeys.push([...event.keys]));

    await observable.update({ keepAwakeWhileRunning: true });

    expect(updatedKeys).toEqual([["keepAwakeWhileRunning"]]);
    expect(preferenceEvents).toHaveLength(0);
  });

  it("rejects out-of-catalog values before they reach the write queue", async () => {
    const memory = createMemorySettingService();
    const observable = createObservableSettingService(memory.service);
    const events: HostSharedPreferencesChangedEvent[] = [];
    observable.onDidChangeHostSharedPreferences((event) => events.push(event));

    await expect(observable.update({ themePreference: "neon" } as never)).rejects.toThrow(
      /themePreference/,
    );
    await expect(
      observable.update({ taskNotificationSoundEnabled: "quiet" } as never),
    ).rejects.toThrow(/taskNotificationSoundEnabled/);

    expect(memory.writes).toEqual([]);
    expect(events).toEqual([]);
  });

  it("keeps revisions monotonic and snapshots authoritative under concurrent commits", async () => {
    const memory = createMemorySettingService();
    const observable = createObservableSettingService(memory.service);
    const events: HostSharedPreferencesChangedEvent[] = [];
    observable.onDidChangeHostSharedPreferences((event) => events.push(event));

    await Promise.all([
      observable.update({ themePreference: "light" }),
      observable.update({ taskNotificationEnabled: false }),
    ]);

    expect(events.map((event) => event.revision)).toEqual([1, 2]);
    expect(memory.current().themePreference).toBe("light");
    expect(memory.current().taskNotificationEnabled).toBe(false);
    // 事件携带完整快照，客户端可以无条件覆盖本地运行态。
    expect(events.at(-1)?.preferences).toEqual({
      themePreference: "light",
      localePreference: "system",
      taskNotificationEnabled: false,
      taskNotificationSoundEnabled: true,
    });
  });

  it("stops publishing after the last listener is disposed", async () => {
    const memory = createMemorySettingService();
    const observable = createObservableSettingService(memory.service);
    const listener = vi.fn();
    const dispose = observable.onDidChangeHostSharedPreferences(listener);
    dispose();

    await observable.update({ themePreference: "zai-light" });

    expect(listener).not.toHaveBeenCalled();
  });
});

describe("host shared preferences broadcast binding", () => {
  it("forwards owner events to the shared channel and stops on dispose", async () => {
    const memory = createMemorySettingService();
    const observable = createObservableSettingService(memory.service);
    const send = vi.fn(async (_message: { channel: string; payload: unknown }) => {});
    const dispose = bindHostSharedPreferencesBroadcast({
      settingService: observable,
      broadcastService: { send } as unknown as Pick<IBroadcastService, "send">,
    });

    await observable.update({ taskNotificationEnabled: false });
    await Promise.resolve();
    await Promise.resolve();

    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0]![0];
    expect(message.channel).toBe(HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL);
    expect(message.payload).toMatchObject({
      changed: ["notifications.task.enabled"],
      revision: 1,
    });

    await observable.update({ keepAwakeWhileRunning: false });
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);

    dispose();
    await observable.update({ taskNotificationEnabled: true });
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
