import { describe, expect, it, vi } from "vitest";
import {
  HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
  HOST_SHARED_PREFERENCES_VERSION,
  appSettingsSchema,
  type AppSettings,
  type HostSharedPreferences,
  type HostSharedPreferencesPatch,
  type Locale,
} from "@picode/shared";
import { createHostSharedPreferencesController } from "./hostSharedPreferencesController.js";

/**
 * 控制器负责三件事：读 Host 快照、只在桌面且 Host 未初始化时写入旧值种子、
 * 按 revision 应用权威事件。应用路径永远不回调提交路径，这是「无回环」的机械保证。
 */

const HOST_SNAPSHOT: HostSharedPreferences = {
  themePreference: "zai-dark",
  localePreference: "system",
  taskNotificationEnabled: true,
  taskNotificationSoundEnabled: true,
};

const LOCAL_SEED: HostSharedPreferences = {
  themePreference: "system",
  localePreference: "en-US",
  taskNotificationEnabled: false,
  taskNotificationSoundEnabled: false,
};

function buildSettings(input: {
  initialized: boolean;
  preferences?: Partial<HostSharedPreferences>;
}): AppSettings {
  return appSettingsSchema.parse({
    ...input.preferences,
    ...(input.initialized ? { hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION } : {}),
  });
}

function buildEvent(
  revision: number,
  preferences: Partial<HostSharedPreferences>,
  options: { initialized?: boolean } = {},
) {
  return {
    changed: ["appearance.theme"] as const,
    contractVersion: 1,
    initialized: options.initialized ?? true,
    preferences: { ...HOST_SNAPSHOT, ...preferences },
    revision,
  };
}

function createHarness(
  options: {
    settings?: AppSettings;
    seedSettings?: AppSettings;
    canSeed?: boolean;
    commitError?: Error;
    resolveSystemLocale?: () => Promise<Locale>;
  } = {},
) {
  const applied: HostSharedPreferences[] = [];
  const commits: { patch: HostSharedPreferencesPatch; resolvedLocale?: Locale }[] = [];
  const initializations: { seed: HostSharedPreferences; resolvedLocale?: Locale }[] = [];
  const settingsQueue: AppSettings[] = options.seedSettings
    ? [options.settings ?? buildSettings({ initialized: false }), options.seedSettings]
    : [options.settings ?? buildSettings({ initialized: true })];
  const readSettings = vi.fn(async () => settingsQueue.shift() ?? settingsQueue.at(-1)!);
  const commit = vi.fn(async () => {});
  const initialize = vi.fn(
    async (seedPreferences: HostSharedPreferences, commitOptions?: { resolvedLocale?: Locale }) => {
      initializations.push({
        seed: seedPreferences,
        resolvedLocale: commitOptions?.resolvedLocale,
      });
      if (options.commitError) throw options.commitError;
    },
  );
  const warn = vi.fn();
  const controller = createHostSharedPreferencesController({
    apply: (preferences) => applied.push(preferences),
    canSeed: () => options.canSeed ?? true,
    port: { commit, initialize },
    readLegacyLocalPreferences: () => LOCAL_SEED,
    readSettings,
    resolveSystemLocale: options.resolveSystemLocale,
    warn,
  });
  return { applied, commit, commits, controller, initializations, readSettings, warn };
}

describe("host shared preference controller", () => {
  it("applies the host snapshot without seeding once the host is initialized", async () => {
    const harness = createHarness({ settings: buildSettings({ initialized: true }) });

    await harness.controller.start();

    expect(harness.commit).not.toHaveBeenCalled();
    expect(harness.initializations).toEqual([]);
    expect(harness.applied).toEqual([HOST_SNAPSHOT]);
  });

  it("seeds old local values once on desktop while the host is not initialized", async () => {
    const seededSettings = buildSettings({
      initialized: true,
      preferences: LOCAL_SEED,
    });
    const harness = createHarness({
      canSeed: true,
      resolveSystemLocale: async () => "en-US",
      seedSettings: seededSettings,
      settings: buildSettings({ initialized: false }),
    });

    await harness.controller.start();

    expect(harness.initializations).toEqual([{ seed: LOCAL_SEED, resolvedLocale: "en-US" }]);
    // 应用的是提交后重读的 Host 快照，而不是本地种子对象本身。
    expect(harness.applied).toEqual([
      {
        themePreference: "system",
        localePreference: "en-US",
        taskNotificationEnabled: false,
        taskNotificationSoundEnabled: false,
      },
    ]);
  });

  it("keeps the device cache for paired phone or plain web when the host is not initialized", async () => {
    const harness = createHarness({
      canSeed: false,
      settings: buildSettings({ initialized: false }),
    });

    await harness.controller.start();

    expect(harness.commit).not.toHaveBeenCalled();
    expect(harness.initializations).toEqual([]);
    // 未初始化时的快照只是 schema 默认值；应用它会抹掉本机旧缓存（首次桌面初始化前）。
    expect(harness.applied).toEqual([]);
  });

  it("still applies the first authoritative event after skipping an uninitialized snapshot", async () => {
    const harness = createHarness({
      canSeed: false,
      settings: buildSettings({ initialized: false }),
    });
    await harness.controller.start();

    // 跳过快照不能占用 revision：桌面写入种子后的事件必须仍然生效。
    harness.controller.handleBroadcastMessage({
      channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
      payload: buildEvent(1, LOCAL_SEED),
    });

    expect(harness.applied).toEqual([LOCAL_SEED]);
  });

  it("keeps the device runtime untouched when seeding fails and the host stays uninitialized", async () => {
    const harness = createHarness({
      commitError: new Error("settings write failed"),
      seedSettings: buildSettings({ initialized: false }),
      settings: buildSettings({ initialized: false }),
    });

    await expect(harness.controller.start()).resolves.toBeUndefined();

    expect(harness.warn).toHaveBeenCalled(); // 初始化失败只报诊断，不伪装成已保存
    // 未初始化快照只是 schema 默认值：应用它会抹掉本机缓存的主题与通知偏好。
    expect(harness.applied).toEqual([]);
  });

  it("applies the authoritative snapshot when another commit initialized the host during seeding", async () => {
    const initializedByOtherWindow = buildSettings({
      initialized: true,
      preferences: { themePreference: "light" },
    });
    const harness = createHarness({
      commitError: new Error("host already initialized"),
      seedSettings: initializedByOtherWindow,
      settings: buildSettings({ initialized: false }),
    });

    await harness.controller.start();

    expect(harness.warn).toHaveBeenCalled();
    expect(harness.applied).toEqual([{ ...HOST_SNAPSHOT, themePreference: "light" }]);
  });

  it("ignores normal-save events published before the initialization marker", async () => {
    const harness = createHarness({
      canSeed: false,
      settings: buildSettings({ initialized: false }),
    });
    await harness.controller.start();

    // Host 未写入初始化标记时，普通保存的事件里其它键仍是 schema 默认值；
    // 应用它会抹掉手机/独立 Web 的本机缓存。
    expect(
      harness.controller.handleBroadcastMessage({
        channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
        payload: buildEvent(1, { themePreference: "light" }, { initialized: false }),
      }),
    ).toBe(true);
    expect(harness.applied).toEqual([]);
    expect(harness.warn).not.toHaveBeenCalled();

    // 被忽略的事件不占用 revision：桌面写入种子后的事件必须仍然生效。
    harness.controller.handleBroadcastMessage({
      channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
      payload: buildEvent(2, LOCAL_SEED),
    });
    expect(harness.applied).toEqual([LOCAL_SEED]);
  });

  it("keeps the runtime cache for a failed desktop seed until an initialized event arrives", async () => {
    const harness = createHarness({
      canSeed: true,
      commitError: new Error("settings write failed"),
      seedSettings: buildSettings({ initialized: false }),
      settings: buildSettings({ initialized: false }),
    });
    await harness.controller.start();

    harness.controller.handleBroadcastMessage({
      channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
      payload: buildEvent(1, HOST_SNAPSHOT, { initialized: false }),
    });
    expect(harness.applied).toEqual([]);

    harness.controller.handleBroadcastMessage({
      channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
      payload: buildEvent(2, LOCAL_SEED),
    });
    expect(harness.applied).toEqual([LOCAL_SEED]);
  });

  it("applies authoritative events monotonically and ignores stale revisions", async () => {
    const harness = createHarness({ settings: buildSettings({ initialized: true }) });
    await harness.controller.start();

    expect(
      harness.controller.handleBroadcastMessage({
        channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
        payload: buildEvent(2, { themePreference: "light" }),
      }),
    ).toBe(true);
    expect(
      harness.controller.handleBroadcastMessage({
        channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
        payload: buildEvent(2, { themePreference: "dark" }),
      }),
    ).toBe(true);
    expect(
      harness.controller.handleBroadcastMessage({
        channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
        payload: buildEvent(1, { themePreference: "zai-light" }),
      }),
    ).toBe(true);

    expect(harness.applied).toEqual([
      HOST_SNAPSHOT,
      { ...HOST_SNAPSHOT, themePreference: "light" },
    ]);
    // 重复应用同值也不会写回 Host。
    expect(harness.commit).not.toHaveBeenCalled();
  });

  it("does not let a delayed event roll back a newer reconnect snapshot", async () => {
    const harness = createHarness({
      settings: {
        ...buildSettings({ initialized: true, preferences: { themePreference: "dark" } }),
        hostSharedPreferencesRevision: 8,
      },
    });
    await harness.controller.start();
    harness.controller.handleBroadcastMessage({
      channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
      payload: buildEvent(7, { themePreference: "light" }),
    });
    expect(harness.applied).toEqual([{ ...HOST_SNAPSHOT, themePreference: "dark" }]);
    expect(harness.commit).not.toHaveBeenCalled();
  });

  it("ignores unrelated channels and broken payloads", async () => {
    const harness = createHarness({ settings: buildSettings({ initialized: true }) });
    await harness.controller.start();

    expect(
      harness.controller.handleBroadcastMessage({ channel: "state:theme", payload: "light" }),
    ).toBe(false);
    expect(
      harness.controller.handleBroadcastMessage({
        channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
        payload: { ...buildEvent(3, {}), changed: ["app.settings"] },
      }),
    ).toBe(true);
    expect(harness.warn).toHaveBeenCalledTimes(1);
    expect(harness.applied).toEqual([HOST_SNAPSHOT]);
  });

  it("prefers an authoritative event that arrives before the snapshot resolves", async () => {
    let resolveSnapshot: ((settings: AppSettings) => void) | undefined;
    const applied: HostSharedPreferences[] = [];
    const controller = createHostSharedPreferencesController({
      apply: (preferences) => applied.push(preferences),
      canSeed: () => false,
      port: { commit: vi.fn(async () => {}), initialize: vi.fn(async () => {}) },
      readLegacyLocalPreferences: () => LOCAL_SEED,
      readSettings: () =>
        new Promise<AppSettings>((resolve) => {
          resolveSnapshot = resolve;
        }),
      warn: vi.fn(),
    });

    const started = controller.start();
    controller.handleBroadcastMessage({
      channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
      payload: buildEvent(7, { themePreference: "light" }),
    });
    resolveSnapshot?.(buildSettings({ initialized: true }));
    await started;

    // 事件携带完整快照，晚到的读结果不能把它覆盖回旧值。
    expect(applied).toEqual([{ ...HOST_SNAPSHOT, themePreference: "light" }]);
  });

  it("stops applying after dispose", async () => {
    const harness = createHarness({ settings: buildSettings({ initialized: true }) });
    await harness.controller.start();
    harness.controller.dispose();

    harness.controller.handleBroadcastMessage({
      channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
      payload: buildEvent(4, { themePreference: "light" }),
    });

    expect(harness.applied).toEqual([HOST_SNAPSHOT]);
  });
});
