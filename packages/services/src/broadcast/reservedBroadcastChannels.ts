// Host 权威广播频道的客户端边界。
//
// `settings:host-shared-preferences` 的事实由设置服务持有，只经
// `bindHostSharedPreferencesBroadcast` 用 Host 所有者实例发出。Renderer 与配对手机
// 拿到的是 RPC 暴露的广播服务；若同一个 `send` 接受该频道，任意客户端都能伪造
// 更高 revision 的「Host 事件」，覆盖其他窗口与手机的运行态。因此保留频道只在
// 客户端可见的这一层拒绝：Host 所有者仍用未包装实例发送，Main 的跨窗口转发
// 只走接收方向（`onMessage`），不受影响。

import { HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL } from "@picode/shared";
import type { IBroadcastService } from "./broadcast.js";

/** Host 所有者独占的广播频道；客户端只能接收，不能发送。 */
const RESERVED_BROADCAST_CHANNELS: ReadonlySet<string> = new Set([
  HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
]);

/** 客户端提交保留频道时的错误文案；UI 与测试按同一句判断。 */
export const RESERVED_BROADCAST_CHANNEL_MESSAGE =
  "This broadcast channel is reserved for the Host owner";

export function isReservedBroadcastChannel(channel: string): boolean {
  return RESERVED_BROADCAST_CHANNELS.has(channel.trim());
}

/**
 * 包装客户端可见的广播服务：保留频道在进入本窗口 emitter 与 Main 中转之前就被拒绝。
 * 其余频道、跨窗口 claim 与 `onMessage` 接收方向保持原语义。
 */
export function guardReservedBroadcastChannels(service: IBroadcastService): IBroadcastService {
  return {
    ...service,
    async send(message) {
      if (isReservedBroadcastChannel(message.channel)) {
        throw new Error(RESERVED_BROADCAST_CHANNEL_MESSAGE);
      }
      return service.send(message);
    },
  };
}
