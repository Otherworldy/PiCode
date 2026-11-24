import type {
  HostSharedPreferences,
  IPlatformService,
  Locale,
  LocalePreference,
} from "@picode/shared";
import {
  HOST_LOCALE_PREFERENCE_DEFAULT,
  HOST_THEME_PREFERENCE_DEFAULT,
  HOST_THEME_PREFERENCES,
  type HostThemePreference,
} from "@picode/shared";
import { readSafeLocalStorage } from "@/lib/browserEnvironment.js";
import {
  isTaskNotificationEnabled,
  isTaskNotificationSoundPreferenceEnabled,
} from "@/lib/taskNotificationPreferences.js";

/**
 * 旧设备本地值的读取口径。
 *
 * 这些 localStorage 键在 Host 完成共享偏好初始化前只作为「首次候选」，
 * 之后仅作为本机运行态缓存（首屏主题、提示音判定）继续写入，不再决定偏好事实。
 */
const THEME_STORAGE_KEY = "zcode-theme";
const LOCALE_PREFERENCE_STORAGE_KEY = "zcode-locale-preference";

function isHostThemePreference(value: unknown): value is HostThemePreference {
  return typeof value === "string" && (HOST_THEME_PREFERENCES as readonly string[]).includes(value);
}

function isLocalePreference(value: unknown): value is LocalePreference {
  return value === "system" || value === "zh-CN" || value === "en-US";
}

export function readLegacyHostSharedPreferences(): HostSharedPreferences {
  const storedTheme = readSafeLocalStorage(THEME_STORAGE_KEY);
  const storedLocalePreference = readSafeLocalStorage(LOCALE_PREFERENCE_STORAGE_KEY);
  return {
    localePreference: isLocalePreference(storedLocalePreference)
      ? storedLocalePreference
      : HOST_LOCALE_PREFERENCE_DEFAULT,
    taskNotificationEnabled: isTaskNotificationEnabled(),
    taskNotificationSoundEnabled: isTaskNotificationSoundPreferenceEnabled(),
    themePreference: isHostThemePreference(storedTheme)
      ? storedTheme
      : HOST_THEME_PREFERENCE_DEFAULT,
  };
}

/**
 * 只有桌面客户端可以提交旧值种子：手机远控与独立 Web 没有桌面专用平台端口。
 * 判断口径与 `useLocalDesktopHost` 一致，避免界面允许一个 Host 必然拒绝的写入。
 */
export function isDesktopHostSharedPreferencesClient(
  platform: Pick<IPlatformService, "pluginSandbox"> | null | undefined,
): boolean {
  return Boolean(platform?.pluginSandbox);
}

/**
 * 语言偏好解析：Host 初始化后以 Host 值为唯一权威（`system` 由各端本机解析）；
 * 未初始化时保留设备已有偏好，等桌面写入种子后由权威事件覆盖。
 */
export function resolveHostLocalePreference(input: {
  hostInitialized: boolean;
  hostLocalePreference: LocalePreference | undefined;
  storedPreference: LocalePreference | null;
}): LocalePreference | null {
  if (input.hostInitialized && isLocalePreference(input.hostLocalePreference)) {
    return input.hostLocalePreference;
  }
  return input.storedPreference ?? input.hostLocalePreference ?? null;
}

/** 实际语言：固定偏好直接生效，`system` 用本端系统语言（桌面宿主语言 / 浏览器语言）。 */
export function resolveHostLocale(preference: LocalePreference, systemLocale: Locale): Locale {
  return preference === "system" ? systemLocale : preference;
}
