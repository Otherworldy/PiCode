import {
  HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
  type HostSharedPreferencesChangedEvent,
} from "@picode/shared";
import type { IBroadcastService } from "../broadcast/broadcast.js";
import type { ObservableSettingService } from "./observableSettingService.js";

/**
 * 把 Host 设置服务发布的共享偏好权威事件转发到广播频道。
 *
 * 装配位置在 Host 服务集合（`createLocalServices`）：桌面窗口经 Main 中转收到同一频道，
 * 配对手机连到该 Host 后直接收到 RPC 事件。转发只是传输，不缓存、不比较值，
 * 事实仍由设置服务持有。
 */
export function bindHostSharedPreferencesBroadcast(params: {
  settingService: Pick<ObservableSettingService, "onDidChangeHostSharedPreferences">;
  broadcastService: Pick<IBroadcastService, "send">;
}): () => void {
  return params.settingService.onDidChangeHostSharedPreferences(
    (event: HostSharedPreferencesChangedEvent) => {
      void params.broadcastService
        .send({ channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL, payload: event })
        .catch(() => {
          // 广播失败不影响已提交的 Host 事实；客户端重连后读取快照即可收敛。
        });
    },
  );
}
