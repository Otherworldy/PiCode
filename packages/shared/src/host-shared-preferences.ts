import { z } from "zod";
import type { AppSettings, Locale, LocalePreference } from "./protocol.js";

/**
 * Host 共享偏好目录：主题、界面语言与任务通知偏好。
 *
 * 这是唯一的键白名单与契约描述来源：客户端/Host 校验、默认值、生效时机和
 * 「投递仍属本机」的边界都在这里声明，UI 与文档不再各自手写键名。
 * 只暴露 `AppSettings` 的受控子集，任何调用方都拿不到「任意设置补丁」入口。
 */

/** 键集合或语义发生不兼容变化时递增；已发布 ID 只做追加。 */
export const HOST_SHARED_PREFERENCES_CONTRACT_VERSION = 1;

/** 初始化标记版本：写入后该 Host 的共享偏好即唯一权威，旧设备本地值只作为首次候选。 */
export const HOST_SHARED_PREFERENCES_VERSION = 1;

/** Host 所有者提交后发布权威快照的广播频道（桌面 continuous 与配对手机共用）。 */
export const HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL = "settings:host-shared-preferences";

export const HOST_THEME_PREFERENCES = ["light", "dark", "zai-light", "zai-dark", "system"] as const;
export type HostThemePreference = (typeof HOST_THEME_PREFERENCES)[number];

/** 缺省值沿用现有实现：主题收敛到 Zai dark、语言跟随系统、任务通知与提示音默认开启。 */
export const HOST_THEME_PREFERENCE_DEFAULT: HostThemePreference = "zai-dark";
export const HOST_LOCALE_PREFERENCE_DEFAULT: LocalePreference = "system";
export const HOST_TASK_NOTIFICATION_DEFAULT = true;

export const HOST_SHARED_PREFERENCE_IDS = [
  "appearance.theme",
  "appearance.locale",
  "notifications.task.enabled",
  "notifications.task.soundEnabled",
] as const;
export type HostSharedPreferenceId = (typeof HOST_SHARED_PREFERENCE_IDS)[number];

/** 共享偏好只映射到这些既有（或新增）`AppSettings` 字段，不再扩散。 */
export const HOST_SHARED_PREFERENCE_SETTING_KEYS = [
  "themePreference",
  "localePreference",
  "taskNotificationEnabled",
  "taskNotificationSoundEnabled",
] as const;
export type HostSharedPreferenceSettingKey = (typeof HOST_SHARED_PREFERENCE_SETTING_KEYS)[number];

export interface HostSharedPreferences {
  themePreference: HostThemePreference;
  localePreference: LocalePreference;
  taskNotificationEnabled: boolean;
  taskNotificationSoundEnabled: boolean;
}

export type HostSharedPreferencesPatch = Partial<HostSharedPreferences>;

/** 首期所有键都在提交后立即生效；声明保留为字段，后续追加不同时机的键不必改接口。 */
export type HostSharedPreferenceEffect = "immediate";

export interface HostSharedPreferenceDescriptor {
  id: HostSharedPreferenceId;
  settingKey: HostSharedPreferenceSettingKey;
  contractVersion: number;
  /** 由 Host 设置服务唯一持有并在设备间共享。 */
  scope: "host";
  access: "read-write";
  effect: HostSharedPreferenceEffect;
  /** 跟随系统的键按各端本机系统解析；null 表示取值与系统无关。 */
  deviceResolution: "system-theme" | "system-locale" | null;
  /** 通知投递与系统/浏览器权限留本机；null 表示该键不涉及投递。 */
  deliveryScope: "device" | null;
  defaultValue: HostSharedPreferences[HostSharedPreferenceSettingKey];
  description: string;
}

const hostThemePreferenceSchema = z.enum(HOST_THEME_PREFERENCES);
const hostLocalePreferenceSchema = z.enum(["system", "zh-CN", "en-US"]);
const hostBooleanSchema = z.boolean();
const hostPreferenceValueSchemas: Record<HostSharedPreferenceSettingKey, z.ZodType> = {
  themePreference: hostThemePreferenceSchema,
  localePreference: hostLocalePreferenceSchema,
  taskNotificationEnabled: hostBooleanSchema,
  taskNotificationSoundEnabled: hostBooleanSchema,
};

export const HOST_SHARED_PREFERENCES_DESCRIPTORS: readonly HostSharedPreferenceDescriptor[] = [
  {
    access: "read-write",
    contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
    defaultValue: HOST_THEME_PREFERENCE_DEFAULT,
    deliveryScope: null,
    description: "界面主题偏好；跟随系统时由各端本机系统亮暗解析。",
    deviceResolution: "system-theme",
    effect: "immediate",
    id: "appearance.theme",
    scope: "host",
    settingKey: "themePreference",
  },
  {
    access: "read-write",
    contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
    defaultValue: HOST_LOCALE_PREFERENCE_DEFAULT,
    deliveryScope: null,
    description: "界面语言偏好；跟随系统时由各端本机系统语言解析。",
    deviceResolution: "system-locale",
    effect: "immediate",
    id: "appearance.locale",
    scope: "host",
    settingKey: "localePreference",
  },
  {
    access: "read-write",
    contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
    defaultValue: HOST_TASK_NOTIFICATION_DEFAULT,
    deliveryScope: "device",
    description: "任务终态通知偏好；权限与投递仍由本机决定。",
    deviceResolution: null,
    effect: "immediate",
    id: "notifications.task.enabled",
    scope: "host",
    settingKey: "taskNotificationEnabled",
  },
  {
    access: "read-write",
    contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
    defaultValue: HOST_TASK_NOTIFICATION_DEFAULT,
    deliveryScope: "device",
    description: "任务通知提示音偏好，依附总开关；投递仍由本机决定。",
    deviceResolution: null,
    effect: "immediate",
    id: "notifications.task.soundEnabled",
    scope: "host",
    settingKey: "taskNotificationSoundEnabled",
  },
];

export function getHostSharedPreferenceDescriptor(
  id: HostSharedPreferenceId,
): HostSharedPreferenceDescriptor | undefined {
  return HOST_SHARED_PREFERENCES_DESCRIPTORS.find((descriptor) => descriptor.id === id);
}

export const hostSharedPreferencesSchema = z
  .object({
    themePreference: hostThemePreferenceSchema,
    localePreference: hostLocalePreferenceSchema,
    taskNotificationEnabled: hostBooleanSchema,
    taskNotificationSoundEnabled: hostBooleanSchema,
  })
  .strict();

export const hostSharedPreferencesPatchSchema = z
  .object({
    themePreference: hostThemePreferenceSchema.optional(),
    localePreference: hostLocalePreferenceSchema.optional(),
    taskNotificationEnabled: hostBooleanSchema.optional(),
    taskNotificationSoundEnabled: hostBooleanSchema.optional(),
  })
  .strict();

export type HostSharedPreferenceErrorCode = "unknown-key" | "invalid-value" | "empty-patch";

/** 白名单校验失败：调用方必须拿到具体键名，不能静默丢弃。 */
export class HostSharedPreferenceError extends Error {
  readonly code: HostSharedPreferenceErrorCode;

  constructor(code: HostSharedPreferenceErrorCode, message: string) {
    super(message);
    this.name = "HostSharedPreferenceError";
    this.code = code;
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "<patch>"}: ${issue.message}`)
    .join("; ");
}

function isSettingKey(value: string): value is HostSharedPreferenceSettingKey {
  return (HOST_SHARED_PREFERENCE_SETTING_KEYS as readonly string[]).includes(value);
}

/**
 * 解析类型化补丁：拒绝未知键、越界取值与空补丁。
 * 这是「不直接暴露任意设置补丁」的入口校验，客户端与 Host 都用它。
 */
export function parseHostSharedPreferencesPatch(value: unknown): HostSharedPreferencesPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HostSharedPreferenceError(
      "invalid-value",
      "host shared preferences patch must be an object",
    );
  }
  const keys = Object.keys(value);
  if (keys.length === 0) {
    throw new HostSharedPreferenceError("empty-patch", "host shared preferences patch is empty");
  }
  for (const key of keys) {
    if (!isSettingKey(key)) {
      throw new HostSharedPreferenceError(
        "unknown-key",
        `unknown host shared preference key: ${key}`,
      );
    }
  }
  const parsed = hostSharedPreferencesPatchSchema.safeParse(value);
  if (!parsed.success) {
    throw new HostSharedPreferenceError("invalid-value", formatIssues(parsed.error));
  }
  return parsed.data;
}

/**
 * Host 侧复核：任何写 `AppSettings` 的路径都不得给白名单键写入越界值。
 * 无关键不在这里判定，继续交给既有 `AppSettings` 校验。
 */
export function assertHostSharedPreferenceValues(patch: Partial<AppSettings>): void {
  for (const settingKey of HOST_SHARED_PREFERENCE_SETTING_KEYS) {
    if (!Object.hasOwn(patch, settingKey)) {
      continue;
    }
    const value = (patch as Record<string, unknown>)[settingKey];
    const parsed = hostPreferenceValueSchemas[settingKey].safeParse(value);
    if (!parsed.success) {
      throw new HostSharedPreferenceError(
        "invalid-value",
        `${settingKey}: ${formatIssues(parsed.error)}`,
      );
    }
  }
}

function readPreference<T>(schema: z.ZodType, value: unknown, fallback: T): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? (parsed.data as T) : fallback;
}

/** 读取共享偏好快照；未知存值按缺省值回落，不让损坏的旧值阻断启动。 */
export function readHostSharedPreferences(
  settings: Partial<Record<HostSharedPreferenceSettingKey, unknown>> & Partial<AppSettings>,
): HostSharedPreferences {
  return {
    localePreference: readPreference(
      hostLocalePreferenceSchema,
      settings.localePreference,
      HOST_LOCALE_PREFERENCE_DEFAULT,
    ),
    taskNotificationEnabled: readPreference(
      hostBooleanSchema,
      settings.taskNotificationEnabled,
      HOST_TASK_NOTIFICATION_DEFAULT,
    ),
    taskNotificationSoundEnabled: readPreference(
      hostBooleanSchema,
      settings.taskNotificationSoundEnabled,
      HOST_TASK_NOTIFICATION_DEFAULT,
    ),
    themePreference: readPreference(
      hostThemePreferenceSchema,
      settings.themePreference,
      HOST_THEME_PREFERENCE_DEFAULT,
    ),
  };
}

/** Host 是否已经由共享偏好初始化过；未初始化时只有桌面客户端可以写入旧值种子。 */
export function isHostSharedPreferencesInitialized(
  settings: Pick<AppSettings, "hostSharedPreferencesVersion">,
): boolean {
  return (settings.hostSharedPreferencesVersion ?? 0) >= HOST_SHARED_PREFERENCES_VERSION;
}

export interface HostSharedPreferencesWriteOptions {
  /**
   * 发起设备按自身系统解析出的实际语言。只在写 `localePreference` 时一起落盘，
   * 供 main 菜单等非浏览器上下文使用；它不能单独作为共享偏好提交。
   */
  resolvedLocale?: Locale;
}

/** 把类型化补丁转成受控的 `AppSettings` 子集，作为唯一提交路径的载荷。 */
export function buildHostSharedPreferencesSettingsPatch(
  patch: HostSharedPreferencesPatch,
  options: HostSharedPreferencesWriteOptions = {},
): Partial<AppSettings> {
  const validated = parseHostSharedPreferencesPatch(patch);
  const settingsPatch: Partial<AppSettings> = {};
  if (validated.themePreference !== undefined) {
    settingsPatch.themePreference = validated.themePreference;
  }
  if (validated.localePreference !== undefined) {
    settingsPatch.localePreference = validated.localePreference;
    const resolvedLocale =
      validated.localePreference === "system" ? options.resolvedLocale : validated.localePreference;
    if (resolvedLocale) {
      settingsPatch.locale = resolvedLocale;
    }
  }
  if (validated.taskNotificationEnabled !== undefined) {
    settingsPatch.taskNotificationEnabled = validated.taskNotificationEnabled;
  }
  if (validated.taskNotificationSoundEnabled !== undefined) {
    settingsPatch.taskNotificationSoundEnabled = validated.taskNotificationSoundEnabled;
  }
  return settingsPatch;
}

/** 首次初始化载荷：完整种子 + 初始化标记，只允许桌面客户端在未初始化时提交。 */
export function buildHostSharedPreferencesInitializationPatch(
  seed: HostSharedPreferences,
  options: HostSharedPreferencesWriteOptions = {},
): Partial<AppSettings> {
  return {
    ...buildHostSharedPreferencesSettingsPatch(seed, options),
    hostSharedPreferencesVersion: HOST_SHARED_PREFERENCES_VERSION,
  };
}

export function hostSharedPreferenceIdsForSettingsKeys(
  keys: readonly (keyof AppSettings)[],
): HostSharedPreferenceId[] {
  const ids: HostSharedPreferenceId[] = [];
  for (const key of keys) {
    const descriptor = HOST_SHARED_PREFERENCES_DESCRIPTORS.find(
      (candidate) => candidate.settingKey === key,
    );
    if (descriptor) {
      ids.push(descriptor.id);
    }
  }
  return ids;
}

/** Host 提交后的权威事件：完整快照 + 单调 revision。 */
export interface HostSharedPreferencesChangedEvent {
  contractVersion: number;
  /** Host 设置服务实例内单调递增；客户端据此丢弃迟到/重复事件。 */
  revision: number;
  /**
   * 该 Host 是否已写入初始化标记。初始化前的普通保存也会发事件，但公开快照里
   * 未保存的键仍是 schema 默认值，客户端不得据此覆盖本机缓存。
   */
  initialized: boolean;
  changed: readonly HostSharedPreferenceId[];
  preferences: HostSharedPreferences;
}

export const hostSharedPreferencesChangedEventSchema = z
  .object({
    contractVersion: z.number().int().positive(),
    revision: z.number().int().nonnegative(),
    initialized: z.boolean(),
    changed: z.array(z.enum([...HOST_SHARED_PREFERENCE_IDS])),
    preferences: hostSharedPreferencesSchema,
  })
  .strict();

/** 解析事件载荷；不合法返回 null，客户端忽略该消息而不改动运行态。 */
export function parseHostSharedPreferencesChangedEvent(
  value: unknown,
): HostSharedPreferencesChangedEvent | null {
  const parsed = hostSharedPreferencesChangedEventSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
