import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  type NativePluginPageBinding,
  type NativePluginPageMessageEvent,
} from "../contract.js";
import { createNativePluginPageChannel } from "./channel.js";

const binding: NativePluginPageBinding = {
  contributionId: "board",
  installGeneration: 2,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  scopeKey: "/work/acme",
};
const token = "a".repeat(43);
const frameWindow = { name: "frame" };
const attackerWindow = { name: "top" };

function createChannel() {
  return createNativePluginPageChannel({ binding, token });
}

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    channel: token,
    instanceId: binding.instanceId,
    protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
    version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
    ...overrides,
  };
}

function event(data: unknown, overrides: Partial<NativePluginPageMessageEvent> = {}) {
  return {
    data,
    origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
    source: frameWindow,
    ...overrides,
  };
}

function accept(channel: ReturnType<typeof createChannel>, payload: NativePluginPageMessageEvent) {
  return channel.accept({ event: payload, expectedSource: frameWindow });
}

describe("native plugin page host settings port acks", () => {
  const preferencesEvent = {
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

  function readyWithFeature(channel: ReturnType<typeof createChannel>, feature?: unknown) {
    return accept(
      channel,
      event(
        feature === undefined
          ? envelope({ type: "ready" })
          : envelope({ hostSettingsEvents: feature, type: "ready" }),
      ),
    );
  }

  function negotiatedChannel() {
    const channel = createChannel();
    expect(readyWithFeature(channel, true).accepted).toBe(true);
    expect(channel.hostSettingsEvents).toBe(true);
    return channel;
  }

  function ackPayload(sequence: unknown, extra: Record<string, unknown> = {}) {
    return envelope({ sequence, type: "hostSettingsEventAck", ...extra });
  }

  it("端口 ACK 复用信封与序号校验，窗口控制帧仍要求来源与不透明 origin", () => {
    const channel = negotiatedChannel();
    expect(channel.acceptHostSettingsEventAck(ackPayload(1))).toEqual({
      channel: token,
      instanceId: binding.instanceId,
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      sequence: 1,
      type: "hostSettingsEventAck",
      version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
    });
    expect(channel.acceptHostSettingsEventAck(ackPayload(Number.MAX_SAFE_INTEGER))).not.toBeNull();

    for (const extra of [
      { payload: preferencesEvent },
      { values: preferencesEvent.values },
      { pluginId: "acme.tools" },
      { applied: true },
    ]) {
      expect(channel.acceptHostSettingsEventAck(ackPayload(1, extra))).toBeNull();
    }
    for (const sequence of [
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "1",
      null,
      undefined,
    ]) {
      expect(channel.acceptHostSettingsEventAck(ackPayload(sequence))).toBeNull();
    }
    expect(
      channel.acceptHostSettingsEventAck(ackPayload(1, { channel: "b".repeat(43) })),
    ).toBeNull();
    expect(channel.acceptHostSettingsEventAck(ackPayload(1, { instanceId: "pg-2" }))).toBeNull();
    expect(channel.acceptHostSettingsEventAck(ackPayload(1, { protocol: "mcp-apps" }))).toBeNull();
    expect(channel.acceptHostSettingsEventAck(ackPayload(1, { version: 2 }))).toBeNull();
    expect(channel.acceptHostSettingsEventAck(null)).toBeNull();

    // 端口入口不削弱窗口控制帧的来源判定。
    expect(
      accept(channel, {
        data: ackPayload(1),
        origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
        source: attackerWindow,
      }),
    ).toEqual({ accepted: false, code: "sender-mismatch" });
    expect(accept(channel, event(ackPayload(1), { origin: "http://evil.test" }))).toEqual({
      accepted: false,
      code: "origin-mismatch",
    });
    expect(channel.state).toBe("ready");
  });

  it("未协商、未 ready 或已关闭时端口 ACK 一律返回 null", () => {
    const pending = createChannel();
    expect(pending.acceptHostSettingsEventAck(ackPayload(1))).toBeNull();

    const legacy = createChannel();
    expect(readyWithFeature(legacy).accepted).toBe(true);
    expect(legacy.hostSettingsEvents).toBe(false);
    expect(legacy.acceptHostSettingsEventAck(ackPayload(1))).toBeNull();

    const closed = negotiatedChannel();
    closed.close();
    expect(closed.acceptHostSettingsEventAck(ackPayload(1))).toBeNull();
  });
});
