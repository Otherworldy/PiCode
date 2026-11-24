/**
 * 把本地 store 绑定到「当前附件」的服务上。
 *
 * 配对手机重连会整体换掉 IServiceAccessor（新 socket、新 ChannelClient），但 store 必须保持
 * 同一实例，否则客户端 UI 状态会被重置。两条绑定都必须跟随换代：
 * - 广播订阅只在 store 创建时建立一次，这里用一层可换目标的代理把事件转发到当前附件；
 * - Host 共享偏好提交每次调用时读取当前 settingService，不能继续写已经断开的旧附件。
 *
 * 代理不缓存 accessor，也不在换代时重放任何调用：重连只重读 Host 状态。
 */
import { Emitter } from "@picode/rpc";
import type { BroadcastMessage, IBroadcastService, ISettingService } from "@picode/services";
import {
  buildHostSharedPreferencesSettingsPatch,
  type HostSharedPreferencesPatch,
} from "@picode/shared";
import { logger } from "@/logger.js";

export interface SwitchableBroadcastService {
  /** 交给 store 的稳定引用；换代时调用 setCurrent。 */
  service: IBroadcastService;
  setCurrent(next: IBroadcastService): void;
  dispose(): void;
}

export function createSwitchableBroadcastService(
  initial: IBroadcastService,
): SwitchableBroadcastService {
  const emitter = new Emitter<BroadcastMessage>();
  let current = initial;
  let currentSubscription = subscribeTo(initial);
  let disposed = false;

  function subscribeTo(service: IBroadcastService) {
    return service.onMessage((message) => emitter.fire(message));
  }

  const proxy: IBroadcastService = {
    send: (message) => current.send(message),
    acquireClaim: (key) => current.acquireClaim(key),
    commitClaim: (lease) => current.commitClaim(lease),
    releaseClaim: (lease) => current.releaseClaim(lease),
    tryClaim: (key) => current.tryClaim(key),
    onMessage: emitter.event,
  };

  return {
    service: proxy,
    setCurrent(next) {
      if (disposed || next === current) return;
      currentSubscription.dispose();
      current = next;
      currentSubscription = subscribeTo(next);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      currentSubscription.dispose();
      emitter.dispose();
    },
  };
}

/**
 * Host 共享偏好的唯一提交路径，绑定「调用时的当前附件」。
 * 没有设置服务时保持纯本地行为，不声明已同步到 Host。
 */
export function createHostSharedPreferencesPersister(
  getSettingService: () => ISettingService | undefined,
): (patch: HostSharedPreferencesPatch) => void {
  return (patch) => {
    const settingService = getSettingService();
    if (!settingService) return;
    void settingService.update(buildHostSharedPreferencesSettingsPatch(patch)).catch((error) => {
      logger.warn("[host-shared-preferences] 保存偏好失败", {
        error: error instanceof Error ? error.message : String(error),
        keys: Object.keys(patch),
      });
    });
  };
}
