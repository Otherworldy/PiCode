import { describe, expect, it, vi } from "vitest";
import {
  NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN,
  NATIVE_PLUGIN_PAGE_PROTOCOL,
  NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
} from "../contract.js";
import { createNativePluginPageChannel } from "./channel.js";
import {
  dismissNativePluginPageCopyText,
  runNativePluginPageCopyText,
  settleNativePluginPageCopyText,
} from "./copyText.js";
import { binding, envelope, fixture, frameWindow, token } from "./copyText.testFixture.js";

const completed = { intent: "copy-text", status: "completed" } as const;

describe("原生插件页 copy-text 帧与结算", () => {
  it("只在 ready 之后受理，载荷只有关联号与有界文本", () => {
    const channel = createNativePluginPageChannel({ binding, token });
    const accept = (data: unknown) =>
      channel.accept({
        event: { data, origin: NATIVE_PLUGIN_PAGE_OPAQUE_ORIGIN, source: frameWindow },
        expectedSource: frameWindow,
      });
    // 未握手：不受理，也不占待处理项。
    expect(accept(envelope({ requestId: "req-1", text: "a", type: "copyTextRequest" }))).toEqual({
      accepted: false,
      code: "not-ready",
    });
    expect(channel.copyText.request).toBeNull();
    expect(accept(envelope({ type: "ready" })).accepted).toBe(true);

    // 多写任意字段（设备、来源、目标、身份）整帧畸形：插件不能自带执行参数。
    for (const extra of [{ device: "client-device" }, { source: "workspace" }, { path: "D:/x" }]) {
      expect(
        accept(envelope({ requestId: "req-1", text: "a", type: "copyTextRequest", ...extra })),
      ).toEqual({ accepted: false, code: "malformed" });
    }
    expect(channel.copyText.request).toBeNull();

    // 关联号形状仍然是 base64url 关联键。
    expect(accept(envelope({ requestId: "req/1", text: "a", type: "copyTextRequest" }))).toEqual({
      accepted: false,
      code: "malformed",
    });
    // 空文本与超上限文本都不截断：截断会悄悄改变插件要求复制的内容。
    expect(accept(envelope({ requestId: "req-1", text: "", type: "copyTextRequest" }))).toEqual({
      accepted: false,
      code: "malformed",
    });
    expect(
      accept(envelope({ requestId: "req-1", text: "a".repeat(64_001), type: "copyTextRequest" })),
    ).toEqual({ accepted: false, code: "malformed" });
    expect(
      accept(envelope({ requestId: "req-1", text: "a".repeat(64_000), type: "copyTextRequest" }))
        .accepted,
    ).toBe(true);
    expect(channel.copyText.request).toBe("req-1");
  });

  it("同一实例只保留一条待处理复制请求，且不顶掉在途的选择请求", () => {
    const { accept, channel } = fixture("hello", "req-1");
    expect(accept(envelope({ requestId: "req-2", text: "b", type: "copyTextRequest" }))).toEqual({
      accepted: false,
      code: "request-pending",
    });
    expect(channel.copyText.request).toBe("req-1");
    // 两种意图各有自己的待处理项：选择请求仍可受理。
    expect(accept(envelope({ requestId: "pick-1", type: "selectFileRequest" })).accepted).toBe(
      true,
    );
    expect(channel.fileSelection.request).toBe("pick-1");
    expect(channel.copyText.request).toBe("req-1");
    channel.close();
    expect(channel.copyText.request).toBeNull();
    expect(channel.fileSelection.request).toBeNull();
  });

  it("只接受 copy-text 回执，本地 detail 与别的意图都被共享 schema 拒绝", () => {
    const { channel, requestId } = fixture();
    expect(
      channel.copyText.prepareResult({
        requestId,
        result: { intent: "copy-text", status: "failed", reason: "clipboard-write-failed" },
      }),
    ).toMatchObject({ requestId, type: "copyTextResult" });
    // 成功即消费待处理项：第二次不再构造帧。
    expect(
      channel.copyText.prepareResult({
        requestId,
        result: { intent: "copy-text", status: "completed" },
      }),
    ).toBeNull();

    const other = fixture();
    // 别的意图的终态不能借这条通道发出。
    expect(
      other.channel.copyText.prepareResult({
        requestId: other.requestId,
        result: {
          intent: "select-file",
          reference: { displayName: "a", referenceId: "c".repeat(43), source: "workspace" },
          status: "selected",
        },
      }),
    ).toBeNull();
    // 共享帧没有 `detail`：本地诊断不能被投递出去。
    expect(
      other.channel.copyText.prepareResult({
        requestId: other.requestId,
        result: {
          detail: "boom",
          intent: "copy-text",
          reason: "clipboard-write-failed",
          status: "failed",
        },
      }),
    ).toBeNull();
    expect(other.channel.copyText.request).toBe(other.requestId);
  });

  it("脚本派发的点击不写剪贴板、不投递，待处理请求保持", async () => {
    const { channel, post, posted, requestId } = fixture();
    const execute = vi.fn(async () => completed);
    expect(
      await runNativePluginPageCopyText({
        channel,
        execute,
        isDocumentCurrent: () => true,
        post,
        requestId,
        text: "hello",
        trusted: false,
      }),
    ).toBe("ignored");
    expect(execute).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    expect(channel.copyText.request).toBe(requestId);
  });

  it("受信点击在返回 promise 之前就调用写入，结果经专用端口投递一次", async () => {
    const { channel, post, posted, requestId } = fixture();
    const writes: string[] = [];
    const execute = vi.fn(({ isCurrent, text }: { isCurrent: () => boolean; text: string }) => {
      writes.push(text);
      expect(isCurrent()).toBe(true);
      return Promise.resolve(completed);
    });
    const run = runNativePluginPageCopyText({
      channel,
      execute,
      isDocumentCurrent: () => true,
      post,
      requestId,
      text: "hello",
      trusted: true,
    });
    // 关键：还没有 await，写入已经发生——点击与 writeText 必须在同一个任务里。
    expect(writes).toEqual(["hello"]);
    expect(posted).toEqual([]);
    expect(await run).toBe("posted");
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ requestId, text: "hello", trusted: true }),
    );
    expect(posted).toHaveLength(1);
    expect(posted[0]).toEqual({
      channel: token,
      instanceId: binding.instanceId,
      protocol: NATIVE_PLUGIN_PAGE_PROTOCOL,
      requestId,
      result: completed,
      type: "copyTextResult",
      version: NATIVE_PLUGIN_PAGE_PROTOCOL_VERSION,
    });
    expect(channel.copyText.request).toBeNull();
    // 一次性：同一请求第二次结算不再发帧。
    expect(
      await runNativePluginPageCopyText({
        channel,
        execute,
        isDocumentCurrent: () => true,
        post,
        requestId,
        text: "hello",
        trusted: true,
      }),
    ).toBe("ignored");
    expect(posted).toHaveLength(1);
  });

  it("执行器抛错或拒绝按 clipboard-write-failed 结算，不冒充取消", async () => {
    const syncFailure = fixture();
    expect(
      await runNativePluginPageCopyText({
        channel: syncFailure.channel,
        execute: () => {
          throw new Error("no clipboard");
        },
        isDocumentCurrent: () => true,
        post: syncFailure.post,
        requestId: syncFailure.requestId,
        text: "hello",
        trusted: true,
      }),
    ).toBe("posted");
    expect(syncFailure.posted[0]?.result).toEqual({
      intent: "copy-text",
      reason: "clipboard-write-failed",
      status: "failed",
    });

    const asyncFailure = fixture();
    expect(
      await runNativePluginPageCopyText({
        channel: asyncFailure.channel,
        execute: () => Promise.reject(new Error("denied")),
        isDocumentCurrent: () => true,
        post: asyncFailure.post,
        requestId: asyncFailure.requestId,
        text: "hello",
        trusted: true,
      }),
    ).toBe("posted");
    expect(asyncFailure.posted[0]?.result).toEqual({
      intent: "copy-text",
      reason: "clipboard-write-failed",
      status: "failed",
    });
  });

  it("写入期间文档被替换或通道关闭时不投递", async () => {
    const replaced = fixture();
    let current = true;
    const run = runNativePluginPageCopyText({
      channel: replaced.channel,
      execute: () => {
        current = false;
        return Promise.resolve(completed);
      },
      isDocumentCurrent: () => current,
      post: replaced.post,
      requestId: replaced.requestId,
      text: "hello",
      trusted: true,
    });
    expect(await run).toBe("ignored");
    expect(replaced.posted).toEqual([]);
    // 换代由端口持有者释放待处理项；旧结算不消费新文档的同号请求。
    expect(replaced.channel.copyText.request).toBe(replaced.requestId);

    const closed = fixture();
    const closing = runNativePluginPageCopyText({
      channel: closed.channel,
      execute: () => {
        closed.channel.close();
        return Promise.resolve(completed);
      },
      isDocumentCurrent: () => true,
      post: closed.post,
      requestId: closed.requestId,
      text: "hello",
      trusted: true,
    });
    expect(await closing).toBe("ignored");
    expect(closed.posted).toEqual([]);
  });

  it("取消即没有接纳手势：结算 rejected/gesture-missing 并消费待处理项", () => {
    const { channel, post, posted, requestId } = fixture();
    expect(
      dismissNativePluginPageCopyText({
        channel,
        isDocumentCurrent: () => true,
        post,
        requestId,
      }),
    ).toBe(true);
    expect(posted[0]?.result).toEqual({
      intent: "copy-text",
      reason: "gesture-missing",
      status: "rejected",
    });
    expect(channel.copyText.request).toBeNull();
    // 已经结算的请求不能被迟到结果再投递一次。
    expect(
      settleNativePluginPageCopyText({
        channel,
        isDocumentCurrent: () => true,
        post,
        requestId,
        result: completed,
      }),
    ).toBe(false);
    expect(posted).toHaveLength(1);
  });
});
