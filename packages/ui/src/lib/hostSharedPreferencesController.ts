import {
  HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
  isHostSharedPreferencesInitialized,
  parseHostSharedPreferencesChangedEvent,
  readHostSharedPreferences,
  type AppSettings,
  type HostSharedPreferences,
  type HostSharedPreferencesPatch,
  type Locale,
} from "@picode/shared";
import type { BroadcastMessage } from "@picode/services";

/**
 * Host 共享偏好同步控制器（主题 + 任务通知偏好）。
 *
 * 三个职责互相独立：
 * 1. `start` 读取 Host 快照；Host 尚未初始化时，只有桌面客户端把旧本地值写成种子，
 *    其余客户端（手机远控 / 独立 Web）以及种子提交失败的桌面都保持本机缓存，
 *    不应用快照里的 schema 默认值。
 * 2. `handleBroadcastMessage` 按 revision 应用 Host 所有者的权威快照。
 * 3. 应用路径（`apply`）不回调提交端口，因此不会形成「应用 → 落盘 → 应用」的回环。
 *
 * 语言偏好在 `IntlProvider` 内用同一频道与同一白名单构造器处理，
 * 因为实际语言解析发生在 i18n 层而不是 store。
 */

export interface HostSharedPreferencesCommitPort {
  /** 类型化补丁 → `ISettingService.update`（唯一提交路径）。 */
  commit(patch: HostSharedPreferencesPatch, options?: { resolvedLocale?: Locale }): Promise<void>;
  /** 首次初始化：完整种子 + 初始化标记；调用方必须已确认 Host 未初始化。 */
  initialize(seed: HostSharedPreferences, options?: { resolvedLocale?: Locale }): Promise<void>;
}

export interface HostSharedPreferencesControllerOptions {
  port: HostSharedPreferencesCommitPort;
  readSettings(): Promise<AppSettings>;
  /** 当前客户端是否有权写入旧值种子（仅桌面）。 */
  canSeed(): boolean;
  readLegacyLocalPreferences(): HostSharedPreferences;
  /** 本机系统语言；`system` 语言偏好在发起设备上解析。 */
  resolveSystemLocale?(): Promise<Locale> | Locale;
  /** 只应用运行态；实现方不得回调提交端口。 */
  apply(preferences: HostSharedPreferences): void;
  warn(message: string, details?: Record<string, unknown>): void;
}

export interface HostSharedPreferencesController {
  start(): Promise<void>;
  /** 返回 true 表示该消息属于共享偏好频道（无论是否被采纳）。 */
  handleBroadcastMessage(message: Pick<BroadcastMessage, "channel" | "payload">): boolean;
  dispose(): void;
}

export function createHostSharedPreferencesController(
  options: HostSharedPreferencesControllerOptions,
): HostSharedPreferencesController {
  let disposed = false;
  let lastRevision = -1;

  const applySettings = (settings: AppSettings): void => {
    if (disposed) return;
    const revision = settings.hostSharedPreferencesRevision;
    // 重连快照和增量共用落盘版本；旧 Host 的无版本响应不得覆盖已应用的事件。
    if (revision === undefined ? lastRevision >= 0 : revision <= lastRevision) return;
    if (revision !== undefined) lastRevision = revision;
    options.apply(readHostSharedPreferences(settings));
  };

  const resolveResolvedLocale = async (
    preference: HostSharedPreferences["localePreference"],
  ): Promise<Locale | undefined> => {
    if (preference !== "system") return preference;
    try {
      return await options.resolveSystemLocale?.();
    } catch {
      // 系统语言解析失败不影响偏好保存；`locale` 只是非浏览器上下文的辅助值。
      return undefined;
    }
  };

  const seed = async (): Promise<void> => {
    const localPreferences = options.readLegacyLocalPreferences();
    const resolvedLocale = await resolveResolvedLocale(localPreferences.localePreference);
    if (disposed) return;
    try {
      await options.port.initialize(localPreferences, { resolvedLocale });
    } catch (error) {
      // 初始化失败不能把本地值伪装成 Host 事实，也不能把未初始化快照里的 schema
      // 默认值写进运行态：那会把本机缓存的主题与通知偏好抹成默认值。只有 Host 确实
      // 已初始化（例如另一窗口已提交标记）时才应用重读的快照。
      options.warn("host shared preferences initialization failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      const current = await options.readSettings();
      if (isHostSharedPreferencesInitialized(current)) applySettings(current);
      return;
    }
    if (disposed) return;
    // 提交后重读：应用的是落盘后的权威快照，而不是种子对象。事件也会到达，这里是幂等兜底。
    applySettings(await options.readSettings());
  };

  return {
    async start(): Promise<void> {
      try {
        const settings = await options.readSettings();
        if (disposed) return;
        if (isHostSharedPreferencesInitialized(settings)) {
          applySettings(settings);
          return;
        }
        if (!options.canSeed()) {
          // Host 尚未初始化时公开快照只是 schema 默认值（初始化前的用户保存仍在 Host
          // 私有元数据里），应用它会把手机/独立 Web 的本机缓存抹成默认值。保持本机缓存，
          // 等桌面完成初始化后由权威事件覆盖；这里也不能占用 revision，否则后续事件会被丢弃。
          return;
        }
        await seed();
      } catch (error) {
        // 读失败时保持现有运行态（本地缓存），下一次启动或重连再试。
        options.warn("host shared preferences read failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },

    handleBroadcastMessage(message): boolean {
      if (message.channel !== HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL) return false;
      const event = parseHostSharedPreferencesChangedEvent(message.payload);
      if (!event) {
        options.warn("invalid host shared preferences event payload");
        return true;
      }
      if (disposed || event.revision <= lastRevision) return true;
      // 初始化标记缺失期间的普通保存也会发事件，但公开快照里未保存的键仍是 schema
      // 默认值。应用它会抹掉本机缓存，所以既不改运行态，也不占用 revision：
      // 桌面写入种子后的事件必须仍然生效。
      if (!event.initialized) return true;
      lastRevision = event.revision;
      options.apply(event.preferences);
      return true;
    },

    dispose(): void {
      disposed = true;
    },
  };
}
