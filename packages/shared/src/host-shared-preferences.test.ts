import { describe, expect, it } from "vitest";
import { appSettingsSchema } from "./validationAppSettings.js";
import {
  HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
  HOST_SHARED_PREFERENCES_VERSION,
  HOST_SHARED_PREFERENCE_IDS,
  HOST_SHARED_PREFERENCE_SETTING_KEYS,
  HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
  HostSharedPreferenceError,
  buildHostSharedPreferencesInitializationPatch,
  buildHostSharedPreferencesSettingsPatch,
  getHostSharedPreferenceDescriptor,
  hostSharedPreferenceIdsForSettingsKeys,
  isHostSharedPreferencesInitialized,
  parseHostSharedPreferencesChangedEvent,
  parseHostSharedPreferencesPatch,
  readHostSharedPreferences,
} from "./host-shared-preferences.js";

/**
 * 共享偏好目录是唯一白名单：键集合、默认值、生效时机和「投递仍属本机」
 * 都在这里声明。这里只要一条漏声明，Host 侧校验与文档目录就会分叉。
 */

describe("host shared preference catalog", () => {
  it("declares every published id with host ownership and immediate effect", () => {
    expect(HOST_SHARED_PREFERENCES_CONTRACT_VERSION).toBe(1);
    for (const id of HOST_SHARED_PREFERENCE_IDS) {
      const descriptor = getHostSharedPreferenceDescriptor(id);
      expect(descriptor).toBeDefined();
      expect(descriptor?.scope).toBe("host");
      expect(descriptor?.access).toBe("read-write");
      expect(descriptor?.effect).toBe("immediate");
      expect(descriptor?.contractVersion).toBe(HOST_SHARED_PREFERENCES_CONTRACT_VERSION);
      expect(descriptor?.defaultValue === undefined).toBe(false);
    }
    const settingKeys = new Set(
      HOST_SHARED_PREFERENCE_IDS.map((id) => getHostSharedPreferenceDescriptor(id)!.settingKey),
    );
    expect(settingKeys.size).toBe(HOST_SHARED_PREFERENCE_IDS.length);
    expect([...settingKeys].sort()).toEqual([...HOST_SHARED_PREFERENCE_SETTING_KEYS].sort());
  });

  it("keeps notification delivery and permissions on the device", () => {
    for (const id of ["notifications.task.enabled", "notifications.task.soundEnabled"] as const) {
      const descriptor = getHostSharedPreferenceDescriptor(id);
      expect(descriptor?.deliveryScope).toBe("device");
      expect(descriptor?.deviceResolution).toBeNull();
    }
    // 跟随系统的两个键按设备解析，其余键不进入设备解析分支。
    expect(getHostSharedPreferenceDescriptor("appearance.theme")?.deviceResolution).toBe(
      "system-theme",
    );
    expect(getHostSharedPreferenceDescriptor("appearance.locale")?.deviceResolution).toBe(
      "system-locale",
    );
  });
});

describe("reading host shared preferences", () => {
  it("falls back to existing defaults while the host is not initialized", () => {
    const settings = appSettingsSchema.parse({});
    expect(readHostSharedPreferences(settings)).toEqual({
      themePreference: "zai-dark",
      localePreference: "system",
      taskNotificationEnabled: true,
      taskNotificationSoundEnabled: true,
    });
    expect(isHostSharedPreferencesInitialized(settings)).toBe(false);
  });

  it("reads stored values and marks the host initialized by version", () => {
    const settings = appSettingsSchema.parse({
      themePreference: "system",
      localePreference: "en-US",
      taskNotificationEnabled: false,
      taskNotificationSoundEnabled: false,
      hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION,
    });
    expect(readHostSharedPreferences(settings)).toEqual({
      themePreference: "system",
      localePreference: "en-US",
      taskNotificationEnabled: false,
      taskNotificationSoundEnabled: false,
    });
    expect(isHostSharedPreferencesInitialized(settings)).toBe(true);
  });

  it("treats unknown stored values as absent instead of failing the read", () => {
    expect(
      readHostSharedPreferences({
        themePreference: "neon" as never,
        localePreference: "fr-FR" as never,
        taskNotificationEnabled: "yes" as never,
        taskNotificationSoundEnabled: false,
      }),
    ).toEqual({
      themePreference: "zai-dark",
      localePreference: "system",
      taskNotificationEnabled: true,
      taskNotificationSoundEnabled: false,
    });
  });
});

describe("bounded patch validation", () => {
  it("accepts whitelisted keys only", () => {
    expect(parseHostSharedPreferencesPatch({ themePreference: "zai-light" })).toEqual({
      themePreference: "zai-light",
    });
    expect(
      parseHostSharedPreferencesPatch({
        localePreference: "system",
        taskNotificationEnabled: false,
        taskNotificationSoundEnabled: false,
      }),
    ).toEqual({
      localePreference: "system",
      taskNotificationEnabled: false,
      taskNotificationSoundEnabled: false,
    });
  });

  it("rejects unknown keys, invalid values and empty patches", () => {
    expect(() => parseHostSharedPreferencesPatch({ recentProjects: [] })).toThrow(
      HostSharedPreferenceError,
    );
    expect(() => parseHostSharedPreferencesPatch({ recentProjects: [] })).toThrow(/recentProjects/);
    expect(() => parseHostSharedPreferencesPatch({ themePreference: "neon" })).toThrow(
      HostSharedPreferenceError,
    );
    expect(() => parseHostSharedPreferencesPatch({ taskNotificationEnabled: "on" })).toThrow(
      HostSharedPreferenceError,
    );
    expect(() => parseHostSharedPreferencesPatch({})).toThrow(HostSharedPreferenceError);
    expect(() => parseHostSharedPreferencesPatch(null)).toThrow(HostSharedPreferenceError);
  });

  it("maps a typed patch onto the bounded settings subset only", () => {
    expect(
      buildHostSharedPreferencesSettingsPatch({
        themePreference: "system",
        taskNotificationEnabled: false,
      }),
    ).toEqual({ themePreference: "system", taskNotificationEnabled: false });

    // 语言偏好同时写入既有 locale 字段，但它们都必须来自同一白名单构造器。
    expect(
      buildHostSharedPreferencesSettingsPatch(
        { localePreference: "en-US" },
        { resolvedLocale: "en-US" },
      ),
    ).toEqual({ localePreference: "en-US", locale: "en-US" });
    expect(
      buildHostSharedPreferencesSettingsPatch(
        { localePreference: "system" },
        { resolvedLocale: "zh-CN" },
      ),
    ).toEqual({ localePreference: "system", locale: "zh-CN" });

    // 任意 AppSettings 补丁不能借道共享偏好入口下发。
    expect(() =>
      buildHostSharedPreferencesSettingsPatch({ recentProjects: ["/tmp"] } as never),
    ).toThrow(HostSharedPreferenceError);
  });

  it("adds the initialization marker only through the initialization builder", () => {
    const seed = {
      themePreference: "light",
      localePreference: "zh-CN",
      taskNotificationEnabled: true,
      taskNotificationSoundEnabled: false,
    } as const;
    expect(buildHostSharedPreferencesSettingsPatch(seed)).toEqual({
      themePreference: "light",
      localePreference: "zh-CN",
      locale: "zh-CN",
      taskNotificationEnabled: true,
      taskNotificationSoundEnabled: false,
    });
    expect(
      buildHostSharedPreferencesInitializationPatch(seed, { resolvedLocale: "zh-CN" }),
    ).toEqual({
      themePreference: "light",
      localePreference: "zh-CN",
      locale: "zh-CN",
      taskNotificationEnabled: true,
      taskNotificationSoundEnabled: false,
      hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION,
    });
  });
});

describe("changed events", () => {
  it("maps committed settings keys onto preference ids", () => {
    expect(hostSharedPreferenceIdsForSettingsKeys(["themePreference"])).toEqual([
      "appearance.theme",
    ]);
    expect(
      hostSharedPreferenceIdsForSettingsKeys([
        "localePreference",
        "taskNotificationEnabled",
        "taskNotificationSoundEnabled",
      ]),
    ).toEqual([
      "appearance.locale",
      "notifications.task.enabled",
      "notifications.task.soundEnabled",
    ]);
    // 无关设置键不产生共享偏好事件。
    expect(hostSharedPreferenceIdsForSettingsKeys(["keepAwakeWhileRunning", "locale"])).toEqual([]);
    expect(hostSharedPreferenceIdsForSettingsKeys([])).toEqual([]);
  });

  it("parses authoritative events and rejects broken payloads", () => {
    const event = {
      changed: ["appearance.theme" as const],
      contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
      initialized: true,
      preferences: {
        themePreference: "zai-dark" as const,
        localePreference: "system" as const,
        taskNotificationEnabled: true,
        taskNotificationSoundEnabled: true,
      },
      revision: 3,
    };
    expect(parseHostSharedPreferencesChangedEvent(event)).toEqual(event);
    expect(HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL).toBe(
      "settings:host-shared-preferences",
    );

    expect(parseHostSharedPreferencesChangedEvent({ ...event, contractVersion: 0 })).toBeNull();
    expect(parseHostSharedPreferencesChangedEvent({ ...event, revision: -1 })).toBeNull();
    // 初始化标记必填：客户端靠它区分「Host 事实」与初始化前的默认值快照。
    expect(parseHostSharedPreferencesChangedEvent({ ...event, initialized: undefined })).toBeNull();
    expect(
      parseHostSharedPreferencesChangedEvent({ ...event, changed: ["app.settings"] }),
    ).toBeNull();
    expect(
      parseHostSharedPreferencesChangedEvent({
        ...event,
        preferences: { ...event.preferences, themePreference: "neon" },
      }),
    ).toBeNull();
    expect(parseHostSharedPreferencesChangedEvent(null)).toBeNull();
    expect(parseHostSharedPreferencesChangedEvent("settings")).toBeNull();
  });
});
