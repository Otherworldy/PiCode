import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isDesktopHostSharedPreferencesClient,
  readLegacyHostSharedPreferences,
  resolveHostLocale,
  resolveHostLocalePreference,
} from "./hostSharedPreferences.js";

/**
 * 旧设备的本地值只是首个初始化候选，不是偏好事实来源。
 * 这里锁定读取口径：缺省值与现有实现一致，未知主题回落默认，语言跟随系统沿用本机已有偏好。
 */

const storage = new Map<string, string>();

function installFakeLocalStorage(): void {
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem(key: string): string | null {
      return storage.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      storage.set(key, value);
    },
  };
}

beforeEach(() => {
  storage.clear();
  installFakeLocalStorage();
});

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("legacy local values", () => {
  it("falls back to the existing defaults when nothing is stored", () => {
    expect(readLegacyHostSharedPreferences()).toEqual({
      themePreference: "zai-dark",
      localePreference: "system",
      taskNotificationEnabled: true,
      taskNotificationSoundEnabled: true,
    });
  });

  it("maps the stored local values one to one", () => {
    storage.set("zcode-theme", "system");
    storage.set("zcode-locale-preference", "en-US");
    storage.set("zcode-notification-enabled", "false");
    storage.set("zcode-notification-sound-enabled", "false");

    expect(readLegacyHostSharedPreferences()).toEqual({
      themePreference: "system",
      localePreference: "en-US",
      taskNotificationEnabled: false,
      taskNotificationSoundEnabled: false,
    });
  });

  it("keeps the legacy defaults for unknown values", () => {
    storage.set("zcode-theme", "neon");
    storage.set("zcode-locale-preference", "fr-FR");

    expect(readLegacyHostSharedPreferences()).toEqual({
      themePreference: "zai-dark",
      localePreference: "system",
      taskNotificationEnabled: true,
      taskNotificationSoundEnabled: true,
    });
  });
});

describe("locale preference resolution", () => {
  it("lets the initialized host own the preference on every device", () => {
    expect(
      resolveHostLocalePreference({
        hostInitialized: true,
        hostLocalePreference: "system",
        storedPreference: "en-US",
      }),
    ).toBe("system");
    expect(
      resolveHostLocalePreference({
        hostInitialized: true,
        hostLocalePreference: "zh-CN",
        storedPreference: "system",
      }),
    ).toBe("zh-CN");
  });

  it("falls back to the device value before the host is initialized", () => {
    expect(
      resolveHostLocalePreference({
        hostInitialized: false,
        hostLocalePreference: "system",
        storedPreference: "en-US",
      }),
    ).toBe("en-US");
    expect(
      resolveHostLocalePreference({
        hostInitialized: false,
        hostLocalePreference: "system",
        storedPreference: null,
      }),
    ).toBe("system");
    expect(
      resolveHostLocalePreference({
        hostInitialized: false,
        hostLocalePreference: undefined,
        storedPreference: null,
      }),
    ).toBeNull();
  });
});

describe("device system resolution", () => {
  it("resolves the system preference per device", () => {
    const desktopHost = resolveHostLocale("system", "zh-CN");
    const phoneBrowser = resolveHostLocale("system", "en-US");
    expect(desktopHost).toBe("zh-CN");
    expect(phoneBrowser).toBe("en-US");
    // 固定语言不受设备系统影响。
    expect(resolveHostLocale("en-US", "zh-CN")).toBe("en-US");
  });
});

describe("desktop client detection", () => {
  it("only seeds from a platform that exposes the desktop-only port", () => {
    expect(isDesktopHostSharedPreferencesClient(null)).toBe(false);
    expect(isDesktopHostSharedPreferencesClient({})).toBe(false);
    expect(
      isDesktopHostSharedPreferencesClient({
        pluginSandbox: {} as never,
      }),
    ).toBe(true);
  });
});
