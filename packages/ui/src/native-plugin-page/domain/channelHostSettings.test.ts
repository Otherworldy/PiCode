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

function createChannel(overrides: { token?: string; binding?: NativePluginPageBinding } = {}) {
  return createNativePluginPageChannel({
    binding: overrides.binding ?? binding,
    token: overrides.token ?? token,
  });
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
describe("native plugin page host settings events", () => {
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

  function prepare(
    channel: ReturnType<typeof createChannel>,
    sequence: unknown = 1,
    payload: unknown = preferencesEvent,
  ) {
    return channel.prepareHostSettingsEvent({ payload, sequence: sequence as number });
  }

  it("缺省 ready 保持旧页面语义：不协商能力，不构造也不接受设置事件", () => {
    const channel = createChannel();
    expect(prepare(channel)).toBeNull();
    expect(readyWithFeature(channel).accepted).toBe(true);
    expect(channel.state).toBe("ready");
    expect(channel.hostSettingsEvents).toBe(false);
    expect(prepare(channel)).toBeNull();
    expect(accept(channel, event(ackPayload(1)))).toEqual({
      accepted: false,
      code: "not-negotiated",
    });
  });

  it("首个精确 true 的 ready 固定能力，重复 ready 不能升级或降级", () => {
    const upgraded = createChannel();
    expect(readyWithFeature(upgraded, true).accepted).toBe(true);
    expect(readyWithFeature(upgraded).accepted).toBe(true);
    expect(upgraded.hostSettingsEvents).toBe(true);
    expect(prepare(upgraded)).not.toBeNull();

    const downgraded = createChannel();
    expect(readyWithFeature(downgraded).accepted).toBe(true);
    expect(readyWithFeature(downgraded, true).accepted).toBe(true);
    expect(downgraded.hostSettingsEvents).toBe(false);
    expect(prepare(downgraded)).toBeNull();
  });

  it("拒绝畸形的新特性字段，且不改变通道状态", () => {
    for (const feature of [false, 0, 1, "true", null, {}]) {
      const channel = createChannel();
      expect(readyWithFeature(channel, feature)).toEqual({
        accepted: false,
        code: "malformed",
      });
      expect(channel.state).toBe("pending");
      expect(channel.hostSettingsEvents).toBe(false);
      expect(prepare(channel)).toBeNull();
      expect(readyWithFeature(channel, true).accepted).toBe(true);
      expect(channel.hostSettingsEvents).toBe(true);
    }
  });

  it("协商后按共享公开载荷构造出站帧，保留正安全整数序号", () => {
    const channel = negotiatedChannel();
    expect(
      channel.prepareHostSettingsEvent({
        payload: preferencesEvent,
        sequence: Number.MAX_SAFE_INTEGER,
      }),
    ).toEqual({
      channel: token,
      instanceId: binding.instanceId,
      payload: preferencesEvent,
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      sequence: Number.MAX_SAFE_INTEGER,
      type: "hostSettingsEvent",
      version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
    });
    expect(channel.state).toBe("ready");
    expect(channel.hostSettingsEvents).toBe(true);
  });

  it("拒绝非法序号与非公开/不完整的设置载荷", () => {
    const channel = negotiatedChannel();
    for (const sequence of [
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      "1",
      null,
    ]) {
      expect(prepare(channel, sequence)).toBeNull();
    }
    expect(
      channel.prepareHostSettingsEvent({
        payload: preferencesEvent,
        sequence: undefined as unknown as number,
      }),
    ).toBeNull();
    for (const payload of [
      null,
      {},
      { ...preferencesEvent, initialized: true },
      { ...preferencesEvent, contractVersion: 2 },
      { ...preferencesEvent, revision: -1 },
      { ...preferencesEvent, revision: 1.5 },
      { ...preferencesEvent, revision: Number.MAX_SAFE_INTEGER + 1 },
      { ...preferencesEvent, revision: Number.POSITIVE_INFINITY },
      { ...preferencesEvent, changed: [] },
      { ...preferencesEvent, changed: ["appearance.theme", "appearance.theme"] },
      { ...preferencesEvent, changed: ["locale"] },
      { ...preferencesEvent, values: { "appearance.theme": "light" } },
      {
        ...preferencesEvent,
        values: { ...preferencesEvent.values, "appearance.locale": "en-GB" },
      },
      { ...preferencesEvent, values: { ...preferencesEvent.values, token: "synthetic" } },
      { ...preferencesEvent, values: { ...preferencesEvent.values, pluginId: "acme.tools" } },
    ]) {
      expect(prepare(channel, 1, payload)).toBeNull();
    }
    expect(channel.prepareHostSettingsEvent({ payload: undefined, sequence: 1 })).toBeNull();
    expect(channel.state).toBe("ready");
  });

  it("未 ready 或已关闭时不能构造出站帧", () => {
    const pending = createChannel();
    expect(prepare(pending)).toBeNull();

    const closed = negotiatedChannel();
    closed.close();
    expect(closed.state).toBe("closed");
    expect(prepare(closed)).toBeNull();
  });

  it("旧 peer 的 ready/resize/close 保持原语义，但收不到设置事件", () => {
    const channel = createChannel();
    expect(readyWithFeature(channel).accepted).toBe(true);
    expect(accept(channel, event(envelope({ height: 320, type: "resize" }))).accepted).toBe(true);
    expect(accept(channel, event(ackPayload(1)))).toEqual({
      accepted: false,
      code: "not-negotiated",
    });
    expect(accept(channel, event(envelope({ reason: "user", type: "close" }))).accepted).toBe(true);
    // 通道自身的 close 由宿主在收到页面 close 后调用；这里保持既有语义。
    expect(channel.state).toBe("ready");
    channel.close();
    expect(channel.state).toBe("closed");
    expect(prepare(channel)).toBeNull();
  });

  it("协商后的 ACK 只接受正安全整数序号，且不关闭通道", () => {
    const channel = negotiatedChannel();
    const first = accept(channel, event(ackPayload(1)));
    expect(first).toEqual({
      accepted: true,
      message: {
        channel: token,
        instanceId: binding.instanceId,
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        sequence: 1,
        type: "hostSettingsEventAck",
        version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      },
    });
    expect(accept(channel, event(ackPayload(Number.MAX_SAFE_INTEGER))).accepted).toBe(true);
    expect(channel.state).toBe("ready");
    expect(channel.hostSettingsEvents).toBe(true);
    // ACK 不是关闭信号：后续 resize 仍按 ready 通道接受。
    expect(accept(channel, event(envelope({ height: 200, type: "resize" }))).accepted).toBe(true);
  });

  it("ACK 拒绝额外字段与既有信封以外的身份声明", () => {
    const channel = negotiatedChannel();
    for (const extra of [
      { payload: preferencesEvent },
      { values: preferencesEvent.values },
      { pluginId: "acme.tools" },
      { scopeKey: "/work/acme" },
      { installGeneration: 2 },
      { pluginId: undefined },
    ]) {
      expect(accept(channel, event(ackPayload(1, extra)))).toEqual({
        accepted: false,
        code: "malformed",
      });
    }
    expect(channel.state).toBe("ready");
  });

  it("ACK 拒绝错误序号形状与缺失序号", () => {
    const channel = negotiatedChannel();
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
      {},
    ]) {
      expect(accept(channel, event(ackPayload(sequence)))).toEqual({
        accepted: false,
        code: "malformed",
      });
    }
    expect(accept(channel, event(envelope({ type: "hostSettingsEventAck" })))).toEqual({
      accepted: false,
      code: "malformed",
    });
    expect(channel.state).toBe("ready");
  });

  it("未协商的 ACK 被拒，其余伪造来源与迟到帧仍走既有拒绝码", () => {
    const pending = createChannel();
    expect(accept(pending, event(ackPayload(1)))).toEqual({
      accepted: false,
      code: "not-negotiated",
    });

    const channel = negotiatedChannel();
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
    expect(
      accept(
        channel,
        event(envelope({ channel: "b".repeat(43), sequence: 1, type: "hostSettingsEventAck" })),
      ),
    ).toEqual({
      accepted: false,
      code: "channel-mismatch",
    });
    expect(accept(channel, event(ackPayload(1, { instanceId: "pg-2" })))).toEqual({
      accepted: false,
      code: "instance-mismatch",
    });
    expect(accept(channel, event(ackPayload(1, { protocol: "mcp-apps" })))).toEqual({
      accepted: false,
      code: "protocol-mismatch",
    });
    expect(channel.state).toBe("ready");

    channel.close();
    expect(accept(channel, event(ackPayload(1)))).toEqual({
      accepted: false,
      code: "channel-closed",
    });
  });
});
