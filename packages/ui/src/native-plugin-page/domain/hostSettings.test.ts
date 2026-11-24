import type {
  PluginHostPreferencesEvent,
  ZCodeNativePluginPageSettingsTarget,
} from "@picode/shared";
import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  type NativePluginPageBinding,
  type NativePluginPageChannel,
  type NativePluginPageHostSettingsEvent,
  type NativePluginPageHostSettingsPort,
  type NativePluginPageHostSettingsService,
  type NativePluginPageMessageEvent,
} from "../contract.js";
import { createNativePluginPageChannel } from "./channel.js";
import { createNativePluginPageHostSettingsBridge } from "./hostSettings.js";

const binding: NativePluginPageBinding = {
  contributionId: "board",
  installGeneration: 2,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  scopeKey: "/work/acme",
};
const token = "a".repeat(43);
const frameWindow = { name: "frame" };

const preferencesEvent: PluginHostPreferencesEvent = {
  changed: ["appearance.theme"],
  contractVersion: 1,
  revision: 7,
  values: {
    "appearance.locale": "system",
    "appearance.theme": "light",
    "notifications.task.enabled": true,
    "notifications.task.soundEnabled": false,
  },
};

function readyEvent(hostSettingsEvents?: true): NativePluginPageMessageEvent {
  return {
    data: {
      channel: token,
      instanceId: binding.instanceId,
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      type: "ready",
      version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      ...(hostSettingsEvents === undefined ? {} : { hostSettingsEvents }),
    },
    origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
    source: frameWindow,
  };
}

function createChannel(negotiate = true): NativePluginPageChannel {
  const channel = createNativePluginPageChannel({ binding, token });
  if (negotiate) {
    expect(channel.accept({ event: readyEvent(true), expectedSource: frameWindow }).accepted).toBe(
      true,
    );
  }
  return channel;
}

const ackEnvelope = {
  channel: token,
  instanceId: binding.instanceId,
  protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
  type: "hostSettingsEventAck",
  version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
};

class FakePort implements NativePluginPageHostSettingsPort {
  closeCount = 0;
  messages: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  startCount = 0;
  throwOnClose = false;
  throwOnPost = false;

  close(): void {
    this.closeCount += 1;
    if (this.throwOnClose) throw new Error("port already closed");
  }

  postMessage(message: unknown): void {
    if (this.throwOnPost) throw new Error("port is detached");
    this.messages.push(message);
  }

  start(): void {
    this.startCount += 1;
  }

  receive(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

interface ServiceHarness {
  service: NativePluginPageHostSettingsService;
  requests: ZCodeNativePluginPageSettingsTarget[];
  trace: string[];
  readonly active: number;
  emit(event: NativePluginPageHostSettingsEvent): void;
}

function createService(options: { failSubscribe?: boolean } = {}): ServiceHarness {
  const listeners = new Set<(event: NativePluginPageHostSettingsEvent) => void>();
  const requests: ZCodeNativePluginPageSettingsTarget[] = [];
  const trace: string[] = [];
  let active = 0;
  const service: NativePluginPageHostSettingsService = {
    onHostSettings(instanceId) {
      expect(instanceId).toBe(binding.instanceId);
      return (listener) => {
        trace.push("listener");
        active += 1;
        listeners.add(listener);
        return {
          dispose() {
            active -= 1;
            listeners.delete(listener);
          },
        };
      };
    },
    requestSettings(target) {
      requests.push(target);
      trace.push(`request:${target.action}`);
      return target.action === "subscribe" && options.failSubscribe
        ? Promise.reject(new Error("lease closed"))
        : Promise.resolve();
    },
  };
  return {
    emit(event) {
      for (const listener of listeners) listener(event);
    },
    get active() {
      return active;
    },
    requests,
    service,
    trace,
  };
}

function createBridge(
  channel: NativePluginPageChannel,
  service: NativePluginPageHostSettingsService,
  schedule?: (dispose: () => void) => () => void,
) {
  return createNativePluginPageHostSettingsBridge({
    channel,
    instanceId: binding.instanceId,
    schedule,
    service,
  });
}

function createScheduler() {
  let pending: (() => void) | null = null;
  return {
    flush() {
      const run = pending;
      pending = null;
      run?.();
    },
    schedule(dispose: () => void) {
      pending = dispose;
      return () => {
        if (pending === dispose) pending = null;
      };
    },
  };
}

describe("native plugin page host settings bridge", () => {
  it("只在已协商的 ready 后接管首个端口，并先订阅再申请租约", () => {
    const pendingHarness = createService();
    const pendingPort = new FakePort();
    createBridge(createChannel(false), pendingHarness.service).adoptPort(pendingPort);
    expect(pendingPort.closeCount).toBe(1);
    expect(pendingHarness.trace).toEqual([]);

    const legacyChannel = createChannel(false);
    expect(
      legacyChannel.accept({ event: readyEvent(), expectedSource: frameWindow }).accepted,
    ).toBe(true);
    expect(legacyChannel.hostSettingsEvents).toBe(false);
    const legacyHarness = createService();
    const legacyPort = new FakePort();
    createBridge(legacyChannel, legacyHarness.service).adoptPort(legacyPort);
    expect(legacyPort.closeCount).toBe(1);
    expect(legacyHarness.trace).toEqual([]);

    const harness = createService();
    const port = new FakePort();
    createBridge(createChannel(), harness.service).adoptPort(port);
    expect(port.closeCount).toBe(0);
    expect(port.startCount).toBe(1);
    expect(harness.trace).toEqual(["listener", "request:subscribe"]);
    expect(harness.requests).toEqual([{ action: "subscribe", instanceId: binding.instanceId }]);
  });

  it("重复或迟到的端口直接关闭，不替换已接管的端口", () => {
    const harness = createService();
    const bridge = createBridge(createChannel(), harness.service);
    const first = new FakePort();
    const duplicate = new FakePort();
    bridge.adoptPort(first);
    bridge.adoptPort(duplicate);
    expect(first.closeCount).toBe(0);
    expect(duplicate.closeCount).toBe(1);
    expect(harness.trace).toEqual(["listener", "request:subscribe"]);

    harness.emit({ payload: preferencesEvent, sequence: 1, status: "delivery" });
    expect(first.messages).toHaveLength(1);
    expect(duplicate.messages).toHaveLength(0);
  });

  it("交付回调同步写出已校验帧，非法载荷只跳过该次事件", () => {
    const harness = createService();
    const bridge = createBridge(createChannel(), harness.service);
    const port = new FakePort();
    bridge.adoptPort(port);

    harness.emit({ payload: preferencesEvent, sequence: 4, status: "delivery" });
    expect(port.messages).toEqual([
      {
        channel: token,
        instanceId: binding.instanceId,
        payload: preferencesEvent,
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        sequence: 4,
        type: "hostSettingsEvent",
        version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      },
    ]);

    harness.emit({ payload: {} as PluginHostPreferencesEvent, sequence: 5, status: "delivery" });
    expect(port.messages).toHaveLength(1);
    expect(port.closeCount).toBe(0);
    expect(harness.requests).toEqual([{ action: "subscribe", instanceId: binding.instanceId }]);
  });

  it("通道关闭后不再写出帧，并释放端口与租约", () => {
    const harness = createService();
    const channel = createChannel();
    const bridge = createBridge(channel, harness.service);
    const port = new FakePort();
    bridge.adoptPort(port);
    channel.close();

    harness.emit({ payload: preferencesEvent, sequence: 1, status: "delivery" });
    expect(port.messages).toEqual([]);
    expect(port.closeCount).toBe(1);
    expect(harness.active).toBe(0);
    expect(harness.requests).toEqual([
      { action: "subscribe", instanceId: binding.instanceId },
      { action: "release", instanceId: binding.instanceId },
    ]);
  });

  it("只转发同一端口上的精确 ACK，畸形 ACK 不释放租约", () => {
    const harness = createService();
    const bridge = createBridge(createChannel(), harness.service);
    const port = new FakePort();
    bridge.adoptPort(port);

    port.receive({ ...ackEnvelope, sequence: 2 });
    expect(harness.requests).toEqual([{ action: "subscribe", instanceId: binding.instanceId }]);
    harness.emit({ payload: preferencesEvent, sequence: 2, status: "delivery" });
    port.receive({ ...ackEnvelope, sequence: 2 });
    port.receive({ ...ackEnvelope, sequence: 2 });
    expect(harness.requests).toEqual([
      { action: "subscribe", instanceId: binding.instanceId },
      { action: "ack", instanceId: binding.instanceId, sequence: 2 },
    ]);

    port.receive({ ...ackEnvelope, payload: preferencesEvent, sequence: 3 });
    port.receive({ ...ackEnvelope, sequence: 0 });
    port.receive({ ...ackEnvelope, channel: "b".repeat(43), sequence: 4 });
    port.receive({ ...ackEnvelope, instanceId: "pg-2", sequence: 5 });
    expect(harness.requests).toHaveLength(2);
    expect(port.closeCount).toBe(0);
  });

  it("租约关闭事件释放端口、退订并交还租约", () => {
    const harness = createService();
    const bridge = createBridge(createChannel(), harness.service);
    const port = new FakePort();
    bridge.adoptPort(port);

    harness.emit({ status: "closed" });
    expect(port.closeCount).toBe(1);
    expect(harness.active).toBe(0);
    expect(harness.requests).toEqual([
      { action: "subscribe", instanceId: binding.instanceId },
      { action: "release", instanceId: binding.instanceId },
    ]);
  });

  it("dispose 幂等，关闭后不再为同一实例开第二份租约", () => {
    const harness = createService();
    const bridge = createBridge(createChannel(), harness.service);
    const port = new FakePort();
    bridge.adoptPort(port);

    bridge.dispose();
    bridge.dispose();
    expect(port.closeCount).toBe(1);
    expect(harness.requests).toEqual([
      { action: "subscribe", instanceId: binding.instanceId },
      { action: "release", instanceId: binding.instanceId },
    ]);

    const later = new FakePort();
    bridge.adoptPort(later);
    expect(later.closeCount).toBe(1);
    expect(harness.trace).toEqual(["listener", "request:subscribe", "request:release"]);
  });

  it("Strict Mode 同步重跑 effect 时取消挂起的释放，保留有效端口", () => {
    const scheduler = createScheduler();
    const harness = createService();
    const bridge = createBridge(createChannel(), harness.service, scheduler.schedule);
    const port = new FakePort();
    bridge.adoptPort(port);

    bridge.release();
    bridge.retain();
    scheduler.flush();
    expect(port.closeCount).toBe(0);
    expect(harness.active).toBe(1);

    harness.emit({ payload: preferencesEvent, sequence: 1, status: "delivery" });
    expect(port.messages).toHaveLength(1);

    bridge.release();
    harness.emit({ payload: preferencesEvent, sequence: 2, status: "delivery" });
    expect(port.messages).toHaveLength(1);
    scheduler.flush();
    expect(port.closeCount).toBe(1);
    expect(harness.active).toBe(0);
    expect(harness.requests.at(-1)).toEqual({ action: "release", instanceId: binding.instanceId });
  });

  it("订阅注册期间同步收到 closed 时不申请第二份租约", () => {
    const harness = createService();
    const original = harness.service.onHostSettings;
    harness.service.onHostSettings = (instanceId) => (listener) => {
      const disposable = original(instanceId)(listener);
      listener({ status: "closed" });
      return disposable;
    };
    const port = new FakePort();
    createBridge(createChannel(), harness.service).adoptPort(port);
    expect(port.closeCount).toBe(1);
    expect(harness.active).toBe(0);
    expect(harness.requests).toEqual([]);
  });

  it("订阅失败或端口写失败时立即释放，不重试", async () => {
    const failing = createService({ failSubscribe: true });
    const failingBridge = createBridge(createChannel(), failing.service);
    const failingPort = new FakePort();
    failingBridge.adoptPort(failingPort);
    await Promise.resolve();
    await Promise.resolve();
    expect(failingPort.closeCount).toBe(1);
    expect(failing.active).toBe(0);
    expect(failing.requests).toEqual([
      { action: "subscribe", instanceId: binding.instanceId },
      { action: "release", instanceId: binding.instanceId },
    ]);

    const harness = createService();
    const bridge = createBridge(createChannel(), harness.service);
    const port = new FakePort();
    bridge.adoptPort(port);
    port.throwOnPost = true;
    harness.emit({ payload: preferencesEvent, sequence: 1, status: "delivery" });
    expect(port.closeCount).toBe(1);
    expect(harness.requests.at(-1)).toEqual({ action: "release", instanceId: binding.instanceId });
  });

});
