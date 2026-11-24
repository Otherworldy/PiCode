import { describe, expect, it, vi } from "vitest";
import {
  NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
  type NativePluginPageBinding,
  type NativePluginPageSelectFileResultFrame,
} from "../contract.js";
import { createNativePluginPageChannel } from "./channel.js";
import {
  dismissNativePluginPageSelectFile,
  runNativePluginPageSelectFile,
  settleNativePluginPageSelectFile,
} from "./fileSelection.js";

const binding: NativePluginPageBinding = {
  contributionId: "board",
  installGeneration: 2,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  scopeKey: "/work/acme",
};
const token = "d".repeat(43);
const frameWindow = { name: "frame" };
const reference = {
  displayName: "demo.txt",
  referenceId: "c".repeat(43),
  source: "workspace",
} as const;
const selected = { intent: "select-file", reference, status: "selected" } as const;

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    channel: token,
    instanceId: binding.instanceId,
    protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
    version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
    ...overrides,
  };
}

function fixture(requestId = "req-1") {
  const channel = createNativePluginPageChannel({ binding, token });
  const send = (data: unknown) =>
    channel.accept({
      event: { data, origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN, source: frameWindow },
      expectedSource: frameWindow,
    });
  expect(send(envelope({ type: "ready" })).accepted).toBe(true);
  expect(send(envelope({ requestId, type: "selectFileRequest" })).accepted).toBe(true);
  const posted: NativePluginPageSelectFileResultFrame[] = [];
  return {
    channel,
    post: (frame: NativePluginPageSelectFileResultFrame) => posted.push(frame),
    posted,
    requestId,
  };
}

describe("原生插件页 select-file 结算", () => {
  it("脚本派发的点击不执行、不投递，待处理请求保持", async () => {
    const { channel, post, posted, requestId } = fixture();
    const execute = vi.fn(async () => selected);
    expect(
      await runNativePluginPageSelectFile({
        channel,
        execute,
        isDocumentCurrent: () => true,
        post,
        requestId,
        trusted: false,
      }),
    ).toBe("ignored");
    expect(execute).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    expect(channel.fileSelection.request).toBe(requestId);
  });

  it("受信点击只执行一次，结果按当前实例通道投递", async () => {
    const { channel, post, posted, requestId } = fixture();
    const execute = vi.fn(async ({ isCurrent }: { isCurrent: () => boolean }) => {
      expect(isCurrent()).toBe(true);
      return selected;
    });
    expect(
      await runNativePluginPageSelectFile({
        channel,
        execute,
        isDocumentCurrent: () => true,
        post,
        requestId,
        trusted: true,
      }),
    ).toBe("posted");
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ requestId, trusted: true }),
    );
    expect(posted).toHaveLength(1);
    expect(posted[0]).toEqual({
      channel: token,
      instanceId: binding.instanceId,
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      requestId,
      result: selected,
      type: "selectFileResult",
      version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
    });
    expect(channel.fileSelection.request).toBeNull();
    // 一次性：同一请求第二次结算不再发帧。
    expect(
      await runNativePluginPageSelectFile({
        channel,
        execute,
        isDocumentCurrent: () => true,
        post,
        requestId,
        trusted: true,
      }),
    ).toBe("ignored");
    expect(posted).toHaveLength(1);
  });

  it("执行器抛错按 file-selection-failed 结算，不冒充取消", async () => {
    const { channel, post, posted, requestId } = fixture();
    expect(
      await runNativePluginPageSelectFile({
        channel,
        execute: async () => {
          throw new Error("picker exploded");
        },
        isDocumentCurrent: () => true,
        post,
        requestId,
        trusted: true,
      }),
    ).toBe("posted");
    expect(posted[0]?.result).toEqual({
      intent: "select-file",
      reason: "file-selection-failed",
      status: "failed",
    });
  });

  it("选择框打开期间文档被替换：旧结算不消费新文档的同名请求", async () => {
    const { channel, post, posted, requestId } = fixture();
    let current = true;
    expect(
      await runNativePluginPageSelectFile({
        channel,
        execute: async () => {
          current = false;
          return selected;
        },
        isDocumentCurrent: () => current,
        post,
        requestId,
        trusted: true,
      }),
    ).toBe("ignored");
    expect(posted).toEqual([]);
    expect(channel.fileSelection.request).toBe(requestId);
  });

  it("选择框打开期间通道关闭：不投递，渠道保持关闭", async () => {
    const { channel, post, posted, requestId } = fixture();
    expect(
      await runNativePluginPageSelectFile({
        channel,
        execute: async () => {
          channel.close();
          return selected;
        },
        isDocumentCurrent: () => true,
        post,
        requestId,
        trusted: true,
      }),
    ).toBe("ignored");
    expect(posted).toEqual([]);
    expect(channel.state).toBe("closed");
  });

  it("未宣告可用的实例把请求结算成 file-selection-unavailable", () => {
    const { channel, post, posted, requestId } = fixture();
    expect(
      settleNativePluginPageSelectFile({
        channel,
        isDocumentCurrent: () => true,
        post,
        requestId,
        result: {
          intent: "select-file",
          reason: "file-selection-unavailable",
          status: "unavailable",
        },
      }),
    ).toBe(true);
    expect(posted[0]?.result).toEqual({
      intent: "select-file",
      reason: "file-selection-unavailable",
      status: "unavailable",
    });
    expect(channel.fileSelection.request).toBeNull();
    // 已结算：第二次结算与迟到结果都不再发帧。
    expect(
      settleNativePluginPageSelectFile({
        channel,
        isDocumentCurrent: () => true,
        post,
        requestId,
        result: { intent: "select-file", stage: "selection", status: "cancelled" },
      }),
    ).toBe(false);
    expect(posted).toHaveLength(1);
  });

  it("宿主取消入口结算为 cancelled(selection)", () => {
    const { channel, post, posted, requestId } = fixture();
    expect(
      dismissNativePluginPageSelectFile({
        channel,
        isDocumentCurrent: () => true,
        post,
        requestId,
      }),
    ).toBe(true);
    expect(posted[0]?.result).toEqual({
      intent: "select-file",
      stage: "selection",
      status: "cancelled",
    });
    expect(channel.fileSelection.request).toBeNull();
  });

  it("请求号对不上时既不结算也不释放别人的待处理项", () => {
    const { channel, post, posted } = fixture();
    expect(
      settleNativePluginPageSelectFile({
        channel,
        isDocumentCurrent: () => true,
        post,
        requestId: "req-2",
        result: selected,
      }),
    ).toBe(false);
    expect(posted).toEqual([]);
    expect(channel.fileSelection.request).toBe("req-1");
  });
});
