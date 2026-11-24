import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_PAGE_MAX_HEIGHT_PX,
  NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  type NativePluginPageBinding,
  type NativePluginPageMessageEvent,
} from "../contract.js";
import { createNativePluginPageChannel, createNativePluginPageChannelToken } from "./channel.js";

const binding: NativePluginPageBinding = {
  contributionId: "board",
  installGeneration: 2,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  scopeKey: "/work/acme",
};
const frameOrigin = "http://127.0.0.1:7311";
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

describe("native plugin page channel", () => {
  it("checks the strict opaque workspace open request after ready", () => {
    const channel = createChannel();
    const request = { type: "openWorkspaceFileRequest", requestId: "open-1", referenceId: "workspace-ref-0001" };
    expect(accept(channel, event(envelope(request)))).toEqual({ accepted: false, code: "not-ready" });
    accept(channel, event(envelope({ type: "ready" })));
    for (const extra of [{ referenceId: "/file" }, { requestId: "open:1" }, { path: "/file" }, { displayName: "untrusted" }]) {
      expect(accept(channel, event(envelope({ ...request, ...extra })))).toEqual({ accepted: false, code: "malformed" });
    }
    expect(accept(channel, event(envelope(request)))).toEqual({ accepted: true, message: envelope(request) });
  });

  it("生成 43 字符 base64url 令牌，且每次不同", () => {
    const first = createNativePluginPageChannelToken();
    const second = createNativePluginPageChannelToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
  });

  it("拒绝形状不合法的注入令牌，不回退到弱随机", () => {
    expect(() => createNativePluginPageChannel({ binding, token: "short" })).toThrow(/base64url/);
  });

  it("首个 ready 完成握手，之后重复 ready 不改变状态", () => {
    const channel = createChannel();
    expect(channel.state).toBe("pending");
    const first = accept(channel, event(envelope({ type: "ready" })));
    expect(first).toEqual({
      accepted: true,
      message: {
        channel: token,
        instanceId: "pg-1",
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        type: "ready",
        version: 1,
      },
    });
    expect(channel.state).toBe("ready");
    expect(accept(channel, event(envelope({ type: "ready" }))).accepted).toBe(true);
    expect(channel.state).toBe("ready");
  });

  it("伪造来源窗口被拒：宿主窗口拿不到本次实例的窗口引用", () => {
    const channel = createChannel();
    const forged = {
      data: envelope({ type: "ready" }),
      origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
      source: attackerWindow,
    };
    expect(accept(channel, forged)).toEqual({ accepted: false, code: "sender-mismatch" });
    expect(channel.state).toBe("pending");
  });

  it("窗口引用缺失时一律拒绝，不做「只有令牌就算合法」的降级", () => {
    const channel = createChannel();
    expect(
      channel.accept({
        event: event(envelope({ type: "ready" })),
        expectedSource: null,
      }),
    ).toEqual({ accepted: false, code: "sender-mismatch" });
  });

  it("来源 origin 必须是不透明值：真实 origin 说明 sandbox 没生效", () => {
    const channel = createChannel();
    for (const origin of [frameOrigin, "http://evil.test", "", "NULL-x"]) {
      expect(accept(channel, event(envelope({ type: "ready" }), { origin }))).toEqual({
        accepted: false,
        code: "origin-mismatch",
      });
    }
    expect(channel.state).toBe("pending");
  });

  it("拒绝协议标识与版本不匹配的消息", () => {
    const channel = createChannel();
    expect(accept(channel, event(envelope({ protocol: "mcp-apps", type: "ready" })))).toEqual({
      accepted: false,
      code: "protocol-mismatch",
    });
    expect(accept(channel, event(envelope({ type: "ready", version: 2 })))).toEqual({
      accepted: false,
      code: "protocol-mismatch",
    });
  });

  it("拒绝另一实例的通道令牌与实例 ID", () => {
    const channel = createChannel();
    expect(accept(channel, event(envelope({ channel: "b".repeat(43), type: "ready" })))).toEqual({
      accepted: false,
      code: "channel-mismatch",
    });
    expect(accept(channel, event(envelope({ instanceId: "pg-2", type: "ready" })))).toEqual({
      accepted: false,
      code: "instance-mismatch",
    });
  });

  it("拒绝未登记的消息类型与非对象载荷", () => {
    const channel = createChannel();
    expect(accept(channel, event(envelope({ type: "invoke" })))).toEqual({
      accepted: false,
      code: "unsupported-type",
    });
    expect(accept(channel, event("ready"))).toEqual({ accepted: false, code: "malformed" });
    expect(accept(channel, event([envelope({ type: "ready" })]))).toEqual({
      accepted: false,
      code: "malformed",
    });
  });

  it("校验顺序固定：关闭 → 来源窗口 → 不透明 origin → 协议 → 令牌 → 实例", () => {
    const channel = createChannel();
    expect(
      accept(
        channel,
        event(envelope({ channel: "b".repeat(43), protocol: "other", type: "ready" }), {
          origin: "http://evil.test",
        }),
      ),
    ).toEqual({ accepted: false, code: "origin-mismatch" });
    expect(
      accept(
        channel,
        event(envelope({ channel: "b".repeat(43), protocol: "other", type: "ready" })),
      ),
    ).toEqual({ accepted: false, code: "protocol-mismatch" });
  });

  it("页面自报高度只接受有限数，超上限截断", () => {
    const channel = createChannel();
    const resize = (height: unknown) =>
      accept(channel, event(envelope({ height, type: "resize" })));
    expect(resize(320.4)).toEqual({
      accepted: true,
      message: expect.objectContaining({ height: 320, type: "resize" }),
    });
    expect(resize(1e9)).toEqual({
      accepted: true,
      message: expect.objectContaining({ height: NATIVE_PLUGIN_PAGE_MAX_HEIGHT_PX }),
    });
    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY, "320", null]) {
      expect(resize(invalid)).toEqual({ accepted: false, code: "malformed" });
    }
  });

  it("关闭消息带上稳定原因并截断长度", () => {
    const channel = createChannel();
    expect(accept(channel, event(envelope({ reason: "user", type: "close" })))).toEqual({
      accepted: true,
      message: expect.objectContaining({ reason: "user", type: "close" }),
    });
    const long = accept(channel, event(envelope({ reason: "x".repeat(200), type: "close" })));
    expect(long.accepted && long.message.type === "close" ? long.message.reason?.length : 0).toBe(
      64,
    );
  });

  it("通道关闭后旧令牌的迟到帧一律丢弃", () => {
    const channel = createChannel();
    expect(accept(channel, event(envelope({ type: "ready" }))).accepted).toBe(true);
    channel.close();
    expect(channel.state).toBe("closed");
    expect(accept(channel, event(envelope({ type: "ready" })))).toEqual({
      accepted: false,
      code: "channel-closed",
    });
    // 关闭优先于来源校验：伪造来源也只会得到 channel-closed，不会走到后续判定。
    expect(
      accept(channel, {
        data: envelope({ type: "ready" }),
        origin: "http://evil.test",
        source: attackerWindow,
      }),
    ).toEqual({ accepted: false, code: "channel-closed" });
  });
});

describe("native plugin page select-file request", () => {
  const reference = {
    displayName: "demo.txt",
    referenceId: "c".repeat(43),
    source: "workspace",
  } as const;

  function readyChannel() {
    const channel = createChannel();
    expect(accept(channel, event(envelope({ type: "ready" }))).accepted).toBe(true);
    return channel;
  }

  function request(channel: ReturnType<typeof createChannel>, requestId: string) {
    return accept(channel, event(envelope({ requestId, type: "selectFileRequest" })));
  }

  function selectedResult() {
    return { intent: "select-file", reference, status: "selected" } as const;
  }

  it("首个 ready 之前不受理请求，也不改变通道状态", () => {
    const channel = createChannel();
    expect(request(channel, "req-1")).toEqual({ accepted: false, code: "not-ready" });
    expect(channel.state).toBe("pending");
    expect(channel.fileSelection.request).toBeNull();
  });

  it("只接受 requestId：路径、字节、身份与来源字段一律按畸形拒绝", () => {
    const channel = readyChannel();
    for (const extra of [
      { path: "D:/secret.txt" },
      { base64: "AQI=" },
      { displayName: "demo.txt" },
      { pluginId: "other" },
      { bindingId: "binding:other:1" },
      { workspaceKey: "/other" },
      { source: "client-device" },
      { device: "workspace-host" },
      { requestId: "with/slash" },
      { requestId: "x".repeat(65) },
      { requestId: "" },
    ]) {
      expect(
        accept(
          channel,
          event(envelope({ requestId: "req-1", type: "selectFileRequest", ...extra })),
        ),
      ).toEqual({ accepted: false, code: "malformed" });
    }
    // 换掉实例号不是「多写字段」而是错实例：与既有 ready 一样先被实例复核拒绝。
    expect(
      accept(
        channel,
        event(envelope({ instanceId: "pg-2", requestId: "req-1", type: "selectFileRequest" })),
      ),
    ).toEqual({ accepted: false, code: "instance-mismatch" });
    expect(channel.fileSelection.request).toBeNull();
    expect(request(channel, "req-1")).toEqual({
      accepted: true,
      message: {
        channel: token,
        instanceId: "pg-1",
        protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
        requestId: "req-1",
        type: "selectFileRequest",
        version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
      },
    });
  });

  it("同一实例只保留一条待处理请求", () => {
    const channel = readyChannel();
    expect(request(channel, "req-1").accepted).toBe(true);
    expect(request(channel, "req-2")).toEqual({ accepted: false, code: "request-pending" });
    expect(channel.fileSelection.request).toBe("req-1");
    // 第二条被拒不影响第一条：宿主仍能为它结算。
    expect(
      channel.fileSelection.prepareResult({ requestId: "req-2", result: selectedResult() }),
    ).toBeNull();
    expect(
      channel.fileSelection.prepareResult({ requestId: "req-1", result: selectedResult() }),
    ).not.toBeNull();
  });

  it("结果帧只回给当前待处理请求，成功后消费待处理项", () => {
    const channel = readyChannel();
    expect(request(channel, "req-1").accepted).toBe(true);
    const frame = channel.fileSelection.prepareResult({
      requestId: "req-1",
      result: selectedResult(),
    });
    expect(frame).toEqual({
      channel: token,
      instanceId: "pg-1",
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      requestId: "req-1",
      result: selectedResult(),
      type: "selectFileResult",
      version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
    });
    expect(channel.fileSelection.request).toBeNull();
    // 一次性：同一请求不能结算第二次。
    expect(
      channel.fileSelection.prepareResult({ requestId: "req-1", result: selectedResult() }),
    ).toBeNull();
  });

  it("拒绝不合规的共享回执，且不消费待处理项", () => {
    const channel = readyChannel();
    expect(request(channel, "req-1").accepted).toBe(true);
    for (const result of [
      {
        intent: "select-file",
        reference: { ...reference, referenceId: "short" },
        status: "selected",
      },
      {
        intent: "select-file",
        reference: { ...reference, displayName: "../demo.txt" },
        status: "selected",
      },
      {
        intent: "select-file",
        reference: { ...reference, displayName: "a\nb.txt" },
        status: "selected",
      },
      { detail: "local", intent: "select-file", reason: "file-handover-failed", status: "failed" },
      { intent: "select-file", reason: "target-file-outside-workspace", status: "rejected" },
      { intent: "select-file", stage: "selection", status: "cancelled", detail: "local" },
      { intent: "copy-text", status: "completed" },
      { intent: "select-file", status: "dispatched" },
      "selected",
    ]) {
      expect(channel.fileSelection.prepareResult({ requestId: "req-1", result })).toBeNull();
    }
    expect(channel.fileSelection.request).toBe("req-1");
    expect(
      channel.fileSelection.prepareResult({
        requestId: "req-1",
        result: { intent: "select-file", stage: "selection", status: "cancelled" },
      }),
    ).not.toBeNull();
  });

  it("关闭通道清空待处理项，结果不再构造", () => {
    const channel = readyChannel();
    expect(request(channel, "req-1").accepted).toBe(true);
    channel.close();
    expect(channel.fileSelection.request).toBeNull();
    expect(
      channel.fileSelection.prepareResult({ requestId: "req-1", result: selectedResult() }),
    ).toBeNull();
  });

  it("待处理的旧请求可被显式释放（文档替换），释放不影响后续请求", () => {
    const channel = readyChannel();
    expect(request(channel, "req-1").accepted).toBe(true);
    expect(channel.fileSelection.release("req-1")).toBe(true);
    expect(channel.fileSelection.request).toBeNull();
    expect(channel.fileSelection.release("req-1")).toBe(false);
    expect(request(channel, "req-2").accepted).toBe(true);
    expect(channel.fileSelection.release("req-1")).toBe(false);
    expect(channel.fileSelection.request).toBe("req-2");
  });
});
