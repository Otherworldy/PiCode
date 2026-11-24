import {
  HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
  HOST_SHARED_PREFERENCES_DESCRIPTORS,
  buildHostSharedPreferencesSettingsPatch,
  isHostSharedPreferencesInitialized,
  pluginHostPreferencesEventSchema,
  pluginHostPreferencesPatchSchema,
  readHostSharedPreferences,
  toPluginHostPreferenceValues,
  type HostSharedPreferencesChangedEvent,
  type PluginHostPreferenceValues,
  type PluginHostPreferencesEvent,
  type PluginHostPreferencesPatch,
  type PluginHostPreferencesSnapshot,
} from "@picode/shared";
import type { ObservableSettingService } from "./observableSettingService.js";

export type PluginHostPreferencesCapability = "app.settings.read" | "app.settings.write";

type PluginHostPreferencesErrorCode =
  | "invalid-key"
  | "invalid-input"
  | "gesture-missing"
  | "host-settings-not-initialized";

function error(code: PluginHostPreferencesErrorCode): Error {
  return Object.assign(new Error(code), { code });
}

export function projectPluginHostPreferencesEvent(
  event: HostSharedPreferencesChangedEvent,
): PluginHostPreferencesEvent | undefined {
  if (!event.initialized) return undefined;
  const { changed, contractVersion, preferences, revision } = event;
  try {
    return pluginHostPreferencesEventSchema.parse({
      changed,
      contractVersion,
      revision,
      values: toPluginHostPreferenceValues(preferences),
    });
  } catch {
    // 坏载荷只丢这次事件，保留后续已提交的快照。
    return undefined;
  }
}

function pluginPreferencesPatch(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw error("invalid-input");
  const patch: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const descriptor = HOST_SHARED_PREFERENCES_DESCRIPTORS.find(({ id }) => id === key);
    if (!descriptor) throw error("invalid-key");
    if (entry === undefined) throw error("invalid-input");
    patch[descriptor.settingKey] = entry;
  }
  try {
    return buildHostSharedPreferencesSettingsPatch(patch);
  } catch {
    throw error("invalid-input");
  }
}

/** Host 内部适配器；`requireCapability` 必须匹配宿主签发的 app 作用域及具体授权 ID。 */
export function createPluginHostPreferences<Binding>(input: {
  requireCapability(binding: Binding, capability: PluginHostPreferencesCapability): void;
  settings: Pick<ObservableSettingService, "get" | "update" | "onDidChangeHostSharedPreferences">;
}) {
  const { requireCapability, settings } = input;
  return {
    async read(binding: Binding): Promise<PluginHostPreferenceValues> {
      requireCapability(binding, "app.settings.read");
      const snapshot = await settings.get();
      requireCapability(binding, "app.settings.read");
      if (!isHostSharedPreferencesInitialized(snapshot)) {
        // 初始化前的默认值不是已提交的 Host 偏好，不能交给插件作为事实。
        throw error("host-settings-not-initialized");
      }
      return toPluginHostPreferenceValues(readHostSharedPreferences(snapshot));
    },
    async write(
      binding: Binding,
      patch: unknown,
      consumeGesture: () => boolean | Promise<boolean>,
    ) {
      requireCapability(binding, "app.settings.write");
      const validated = pluginPreferencesPatch(patch);
      if ((await consumeGesture()) !== true) throw error("gesture-missing");
      const settingsSnapshot = await settings.get();
      requireCapability(binding, "app.settings.write");
      // 首次旧值迁移不是插件能力，避免新写入被随后到达的桌面种子覆盖。
      if (!isHostSharedPreferencesInitialized(settingsSnapshot)) {
        throw error("host-settings-not-initialized");
      }
      await settings.update(validated);
      return { effect: "immediate", status: "saved" } as const;
    },
    subscribe(binding: Binding, listener: (event: PluginHostPreferencesEvent) => void): () => void {
      requireCapability(binding, "app.settings.read");
      let closed = false;
      let unsubscribe: (() => void) | undefined;
      const dispose = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
      };
      unsubscribe = settings.onDidChangeHostSharedPreferences((event) => {
        if (closed) return;
        try {
          requireCapability(binding, "app.settings.read");
        } catch {
          dispose();
          return;
        }
        const payload = projectPluginHostPreferencesEvent(event);
        if (!payload) return;
        try {
          listener(payload);
        } catch {
          // 消费者异常不得污染已提交的设置事件，或阻断其他客户端。
          dispose();
        }
      });
      // 设置源若在注册时同步回调，关闭发生在注销函数可用之前。
      if (closed) unsubscribe();
      return dispose;
    },
  };
}

/**
 * 私有 stdio `nativePlugin/requestHostPreferences` 的读取端口（由窗口 Host 注入）。
 *
 * 只投影已提交快照：未初始化时 schema 默认值不是 Host 偏好事实，返回 `undefined`（不可用）。
 * revision 取同一次设置读取里的落盘版本，旧文件没有版本号时按 0。
 */
export type PluginHostPreferencesSnapshotReader = () => Promise<
  PluginHostPreferencesSnapshot | undefined
>;

export function createPluginHostPreferencesSnapshotReader(
  settings: Pick<ObservableSettingService, "get">,
): PluginHostPreferencesSnapshotReader {
  return async () => {
    const snapshot = await settings.get();
    if (!isHostSharedPreferencesInitialized(snapshot)) return undefined;
    return {
      contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
      revision: snapshot.hostSharedPreferencesRevision ?? 0,
      values: toPluginHostPreferenceValues(readHostSharedPreferences(snapshot)),
    };
  };
}

export type PluginHostPreferencesWriter = (patch: PluginHostPreferencesPatch) => Promise<void>;

/** 本地窗口 Host 的私有端口。CLI 已消耗设置区块的一次提交授权。 */
export function createPluginHostPreferencesWriter(
  settings: Pick<ObservableSettingService, "get" | "update">,
): PluginHostPreferencesWriter {
  return async (raw) => {
    const validated = pluginPreferencesPatch(pluginHostPreferencesPatchSchema.parse(raw));
    if (!isHostSharedPreferencesInitialized(await settings.get())) throw error("host-settings-not-initialized");
    await settings.update(validated);
  };
}
