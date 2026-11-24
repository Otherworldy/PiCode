import { describe, expect, it, vi } from "vitest";
import {
  HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
  HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
  HostMessageTypes,
  HostResponseTypes,
  type HostSharedPreferencesChangedEvent,
} from "@picode/shared";
import type { BroadcastMessage } from "./broadcast.js";
import { createBroadcastService } from "./broadcastService.js";
import {
  RESERVED_BROADCAST_CHANNEL_MESSAGE,
  guardReservedBroadcastChannels,
  isReservedBroadcastChannel,
} from "./reservedBroadcastChannels.js";

/**
 * 权威广播频道只能由 Host 所有者发出。
 *
 * Renderer 与配对手机只能拿到客户端侧的广播服务；它们发出的同一频道必须被拒绝，
 * 既不能落到本窗口 Renderer，也不能经 Main 转发给其他窗口。
 */

type FakeParentPort = {
  postMessage: (message: unknown) => void;
  posted: unknown[];
  on: (event: "message", listener: (e: { data: unknown }) => void) => void;
  deliver: (data: unknown) => void;
};

function createFakeParentPort(): FakeParentPort {
  let listener: ((e: { data: unknown }) => void) | null = null;
  const posted: unknown[] = [];
  return {
    postMessage(message) {
      posted.push(message);
    },
    posted,
    on(event, next) {
      if (event === "message") listener = next;
    },
    deliver(data) {
      listener?.({ data });
    },
  };
}

const forgedEvent: HostSharedPreferencesChangedEvent = {
  changed: ["appearance.theme"],
  contractVersion: HOST_SHARED_PREFERENCES_CONTRACT_VERSION,
  initialized: true,
  preferences: {
    themePreference: "light",
    localePreference: "system",
    taskNotificationEnabled: true,
    taskNotificationSoundEnabled: true,
  },
  revision: 9_999,
};

describe("reserved broadcast channels", () => {
  it("classifies the authoritative host preferences channel and keeps others open", () => {
    expect(isReservedBroadcastChannel(HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL)).toBe(
      true,
    );
    expect(isReservedBroadcastChannel("state:theme")).toBe(false);
  });

  it("rejects reserved channels from the client-facing service before any fan-out", async () => {
    const parentPort = createFakeParentPort();
    const hostOwnerService = createBroadcastService(parentPort);
    const clientListening = vi.fn();
    const hostOwnerListening = vi.fn();
    hostOwnerService.onMessage(hostOwnerListening);
    const clientService = guardReservedBroadcastChannels(hostOwnerService);
    clientService.onMessage(clientListening);

    await expect(
      clientService.send({
        channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
        payload: forgedEvent,
      }),
    ).rejects.toThrow(RESERVED_BROADCAST_CHANNEL_MESSAGE);

    // 伪造事件既不能发给本窗口 Renderer，也不能经 Main 广播给其他窗口。
    expect(clientListening).not.toHaveBeenCalled();
    expect(hostOwnerListening).not.toHaveBeenCalled();
    expect(parentPort.posted).toEqual([]);
  });

  it("keeps non-reserved client broadcasts on the existing fan-out path", async () => {
    const parentPort = createFakeParentPort();
    const hostOwnerService = createBroadcastService(parentPort);
    const clientListening = vi.fn();
    const clientService = guardReservedBroadcastChannels(hostOwnerService);
    clientService.onMessage(clientListening);

    await clientService.send({ channel: "state:theme", payload: { theme: "dark" } });

    expect(clientListening).toHaveBeenCalledTimes(1);
    expect(parentPort.posted).toEqual([
      {
        type: HostResponseTypes.Broadcast,
        message: { channel: "state:theme", payload: { theme: "dark" } },
      },
    ]);
  });

  it("still delivers host-owner events forwarded by Main to clients", () => {
    const parentPort = createFakeParentPort();
    const clientService = guardReservedBroadcastChannels(createBroadcastService(parentPort));
    const received: BroadcastMessage[] = [];
    clientService.onMessage((message) => received.push(message));

    // 其他窗口 Host 所有者提交的权威事件经 Main 到达；接收方向不设限。
    parentPort.deliver({
      type: HostMessageTypes.Broadcast,
      message: {
        channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
        payload: forgedEvent,
        sourceWindowId: 2,
      },
    });

    expect(received).toEqual([
      {
        channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
        payload: forgedEvent,
        sourceWindowId: 2,
      },
    ]);
  });

  it("keeps the Host owner path able to emit the authoritative channel", async () => {
    const parentPort = createFakeParentPort();
    const hostOwnerService = createBroadcastService(parentPort);
    const clientListening = vi.fn();
    guardReservedBroadcastChannels(hostOwnerService).onMessage(clientListening);

    await hostOwnerService.send({
      channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
      payload: forgedEvent,
    });

    expect(clientListening).toHaveBeenCalledTimes(1);
    expect(parentPort.posted).toEqual([
      {
        type: HostResponseTypes.Broadcast,
        message: {
          channel: HOST_SHARED_PREFERENCES_CHANGED_BROADCAST_CHANNEL,
          payload: forgedEvent,
        },
      },
    ]);
  });

  it("delegates the claim surface unchanged to the wrapped service", async () => {
    const clientService = guardReservedBroadcastChannels(createBroadcastService(null));

    await expect(clientService.tryClaim("quota-reset:window")).resolves.toBe(true);
    await expect(clientService.tryClaim("quota-reset:window")).resolves.toBe(false);
  });
});
