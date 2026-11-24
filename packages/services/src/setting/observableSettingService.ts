import {
  HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
  assertHostSharedPreferenceValues,
  hostSharedPreferenceIdsForSettingsKeys,
  isHostSharedPreferencesInitialized,
  readHostSharedPreferences,
  type AppSettings,
  type HostSharedPreferencesChangedEvent,
} from "@picode/shared";
import type { ISettingService } from "./setting.js";

interface SettingServiceUpdatedEvent {
  readonly keys: readonly (keyof AppSettings)[];
}

export interface ObservableSettingService extends ISettingService {
  onDidUpdate(listener: (event: SettingServiceUpdatedEvent) => void): () => void;
  /**
   * Host 共享偏好（主题/语言/任务通知）提交后的权威快照事件。
   *
   * 只有白名单键会触发，且携带提交后重读的落盘结果；Host 装配层把它转成
   * desktop continuous 与配对手机 replayable 共用的广播，客户端只应用不写回。
   */
  onDidChangeHostSharedPreferences(
    listener: (event: HostSharedPreferencesChangedEvent) => void,
  ): () => void;
}

/**
 * 为 Host 内的设置服务增加提交后通知，不扩大 Setting RPC 契约。
 * 底层 update 失败时不会发布事件。
 */
export function createObservableSettingService(base: ISettingService): ObservableSettingService {
  const listeners = new Set<(event: SettingServiceUpdatedEvent) => void>();
  const hostSharedPreferenceListeners = new Set<
    (event: HostSharedPreferencesChangedEvent) => void
  >();
  let hostSharedPreferencesRevision = 0;
  let hostSharedPreferencesPublishQueue: Promise<void> = Promise.resolve();

  const publishHostSharedPreferences = async (
    keys: readonly (keyof AppSettings)[],
  ): Promise<void> => {
    const changed = hostSharedPreferenceIdsForSettingsKeys(keys);
    if (changed.length === 0) return;
    // 串行发布：保证 revision 与快照单调。并发提交时后一次重读不会让事件倒退，
    // 客户端按 revision 丢弃迟到/重复事件即可。
    const queued = hostSharedPreferencesPublishQueue.then(async () => {
      const settings = await base.get();
      // 磁盘设置服务提供跨 Host 的提交版本；内存实现只在自身进程内发布。
      const revision = settings.hostSharedPreferencesRevision ?? hostSharedPreferencesRevision + 1;
      if (revision <= hostSharedPreferencesRevision) return;
      hostSharedPreferencesRevision = revision;
      const event: HostSharedPreferencesChangedEvent = Object.freeze({
        changed: Object.freeze(changed),
        contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
        // 事件必须自带初始化标记：初始化前的普通保存快照里其余键仍是 schema 默认值，
        // 客户端不能把它当作偏好事实。
        initialized: isHostSharedPreferencesInitialized(settings),
        preferences: Object.freeze(readHostSharedPreferences(settings)),
        revision,
      });
      for (const listener of hostSharedPreferenceListeners) listener(event);
    });
    hostSharedPreferencesPublishQueue = queued.catch(() => {
      // 重读失败时不发布事件；下一次成功提交会带完整快照，客户端不会停在半更新态。
    });
    // 只有白名单键才等待发布，普通设置写入不额外读盘。
    await hostSharedPreferencesPublishQueue;
  };

  return {
    ...base,
    onDidUpdate(listener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onDidChangeHostSharedPreferences(listener): () => void {
      hostSharedPreferenceListeners.add(listener);
      return () => hostSharedPreferenceListeners.delete(listener);
    },
    async update(patch, expectedAccountSettings): Promise<void> {
      // 白名单键由共享目录复核：越界取值在进入写队列前就被拒绝，不静默丢弃。
      assertHostSharedPreferenceValues(patch);
      if (expectedAccountSettings) await base.update(patch, expectedAccountSettings);
      else await base.update(patch);
      const keys = Object.freeze(Object.keys(patch) as (keyof AppSettings)[]);
      if (keys.length === 0) return;
      const event = Object.freeze({ keys });
      for (const listener of listeners) listener(event);
      await publishHostSharedPreferences(keys);
    },
  };
}
