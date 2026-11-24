import { describe, expect, it, vi } from "vitest";
import type { BroadcastMessage, IBroadcastService, ISettingService } from "@picode/services";
import {
  createHostSharedPreferencesPersister,
  createSwitchableBroadcastService,
} from "./storeServiceBinding.js";

/**
 * 配对手机重连会换掉整个 IServiceAccessor，但 store 实例与广播订阅必须保持：
 * - 换代后广播发送与接收都走新附件，旧附件的订阅被摘掉；
 * - Host 共享偏好提交读取「调用时的」settingService，不留在断开的旧附件上。
 */

function createFakeBroadcastService() {
  const listeners = new Set<(message: BroadcastMessage) => void>();
  const sent: BroadcastMessage[] = [];
  const service: IBroadcastService = {
    send: async (message) => {
      sent.push(message);
    },
    acquireClaim: async () => ({ status: "unavailable" }),
    commitClaim: async () => {},
    releaseClaim: async () => {},
    tryClaim: async () => true,
    onMessage: (listener) => {
      listeners.add(listener);
      return {
        dispose() {
          listeners.delete(listener);
        },
      };
    },
  };
  return {
    service,
    sent,
    emit(message: BroadcastMessage) {
      for (const listener of Array.from(listeners)) {
        listener(message);
      }
    },
    listenerCount: () => listeners.size,
  };
}

function broadcastMessage(channel: string): BroadcastMessage {
  return { channel, payload: null };
}

describe("store 服务绑定", () => {
  it("换代后广播发送与接收都跟随新附件", () => {
    const first = createFakeBroadcastService();
    const second = createFakeBroadcastService();
    const switchable = createSwitchableBroadcastService(first.service);
    const received: BroadcastMessage[] = [];
    switchable.service.onMessage((message) => received.push(message));

    void switchable.service.send(broadcastMessage("state:theme"));
    expect(first.sent).toHaveLength(1);

    switchable.setCurrent(second.service);
    // 旧附件的订阅必须摘掉，否则会继续把死连接上的事件当成当前状态。
    expect(first.listenerCount()).toBe(0);

    void switchable.service.send(broadcastMessage("state:locale"));
    expect(first.sent).toHaveLength(1);
    expect(second.sent).toHaveLength(1);

    first.emit(broadcastMessage("state:stale"));
    second.emit(broadcastMessage("state:live"));
    expect(received.map((message) => message.channel)).toEqual(["state:live"]);

    switchable.dispose();
    expect(second.listenerCount()).toBe(0);
  });

  it("dispose 后不再转发，也不再接受新的目标", () => {
    const first = createFakeBroadcastService();
    const second = createFakeBroadcastService();
    const switchable = createSwitchableBroadcastService(first.service);
    const received: BroadcastMessage[] = [];
    switchable.service.onMessage((message) => received.push(message));

    switchable.dispose();
    switchable.setCurrent(second.service);
    first.emit(broadcastMessage("state:theme"));
    second.emit(broadcastMessage("state:theme"));

    expect(received).toEqual([]);
    expect(second.listenerCount()).toBe(0);
  });

  it("提交路径每次读取当前设置服务，不缓存首个附件", () => {
    const first = { update: vi.fn(async () => ({}) as never) };
    const second = { update: vi.fn(async () => ({}) as never) };
    let current: ISettingService | undefined = first as unknown as ISettingService;
    const persist = createHostSharedPreferencesPersister(() => current);

    persist({ themePreference: "dark" });
    expect(first.update).toHaveBeenCalledTimes(1);
    expect(first.update).toHaveBeenCalledWith(expect.objectContaining({ themePreference: "dark" }));

    current = second as unknown as ISettingService;
    persist({ taskNotificationEnabled: false });
    expect(first.update).toHaveBeenCalledTimes(1);
    expect(second.update).toHaveBeenCalledTimes(1);
    expect(second.update).toHaveBeenCalledWith(
      expect.objectContaining({ taskNotificationEnabled: false }),
    );

    // 没有设置服务时保持纯本地行为，不产生新的落盘路径。
    current = undefined;
    persist({ themePreference: "system" });
    expect(first.update).toHaveBeenCalledTimes(1);
    expect(second.update).toHaveBeenCalledTimes(1);
  });
});
