import { describe, expect, it, vi } from "vitest";
import { resolveNavigatorDeferredClipboard } from "@/plugin-host-services/pluginScopedPlatformPort.js";
import {
  buildNativePluginPageCopyTextAuthorizer,
  buildNativePluginPageCopyTextExecutor,
} from "./nativePluginPageCopyTextExecutor.js";
import type { NativePluginPageOpenedHandle } from "./nativePluginPageSelectFileExecutor.js";

const instance = {
  contributionId: "board",
  entry: "app/index.html",
  generation: 1,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  token: "a".repeat(43),
};

/**
 * 延迟表示的剪贴板替身：`write` 拿到 `{"text/plain": Promise<Blob>}` 之后才结算，
 * 与真实 `ClipboardItem` 一样「表示被拒 → 写入失败且剪贴板不变」。
 */
function clipboard(options: { reject?: Error } = {}) {
  const writes: string[] = [];
  const write = vi.fn(
    async (representations: Record<string, Promise<Blob>>) => {
      if (options.reject) throw options.reject;
      const blob = await representations["text/plain"]!;
      writes.push(await blob.text());
    },
  );
  return { write, writes };
}

const copyTextInstance: NativePluginPageOpenedHandle = {
  ...instance,
  scopedPlatformIntents: ["copy-text"],
};

describe("原生插件页 copy-text 执行器接线", () => {
  it("只在投影宣告、授权复核端口与延迟写入剪贴板都齐备时注入", () => {
    const authorize = async () => true;
    expect(
      buildNativePluginPageCopyTextExecutor({
        authorize,
        clipboard: clipboard(),
        instance,
      }),
    ).toBeUndefined();
    expect(
      buildNativePluginPageCopyTextExecutor({
        clipboard: clipboard(),
        instance: copyTextInstance,
      }),
    ).toBeUndefined();
    expect(
      buildNativePluginPageCopyTextExecutor({
        authorize,
        clipboard: clipboard(),
        instance: copyTextInstance,
      }),
    ).toBeDefined();
  });

  it("没有剪贴板端口时不注入（非安全上下文不新增 execCommand/writeText 回退）", () => {
    // `navigator.clipboard` 与 `ClipboardItem` 都只在安全上下文存在：配对手机走 LAN HTTP 时这里拿不到端口。
    expect(
      buildNativePluginPageCopyTextExecutor({
        authorize: async () => true,
        clipboard: null,
        instance: copyTextInstance,
      }),
    ).toBeUndefined();
    // 端口存在但没有 `write` 同样不可用：不用「调用成功」冒充可写。
    expect(
      buildNativePluginPageCopyTextExecutor({
        authorize: async () => true,
        clipboard: {} as never,
        instance: copyTextInstance,
      }),
    ).toBeUndefined();
  });

  it("受信点击同步开始写入：返回 promise 之前 write 已经拿到延迟表示", async () => {
    const port = clipboard();
    const executor = buildNativePluginPageCopyTextExecutor({
      authorize: async () => true,
      clipboard: port,
      instance: copyTextInstance,
    });
    const result = executor?.run({
      isCurrent: () => true,
      requestId: "req-1",
      text: "hi",
      trusted: true,
    });
    // 关键：还没有 await，写入调用已经发生（点击与 write 必须在同一个任务里）。
    expect(port.write).toHaveBeenCalledExactlyOnceWith({
      "text/plain": expect.any(Promise),
    });
    expect(port.writes).toEqual([]);
    await expect(result).resolves.toEqual({
      intent: "copy-text",
      status: "completed",
    });
    expect(port.writes).toEqual(["hi"]);
  });

  it("没有真实手势或请求已失效时既不写也不复核", async () => {
    const port = clipboard();
    const authorize = vi.fn(async () => true);
    const executor = buildNativePluginPageCopyTextExecutor({
      authorize,
      clipboard: port,
      instance: copyTextInstance,
    });
    await expect(
      executor?.run({
        isCurrent: () => true,
        requestId: "req-1",
        text: "hi",
        trusted: false,
      }),
    ).resolves.toEqual({
      intent: "copy-text",
      reason: "gesture-missing",
      status: "rejected",
    });
    await expect(
      executor?.run({
        isCurrent: () => false,
        requestId: "req-1",
        text: "hi",
        trusted: true,
      }),
    ).resolves.toEqual({
      intent: "copy-text",
      reason: "gesture-missing",
      status: "rejected",
    });
    expect(port.write).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });

  it("确认条显示后撤权：表示被拒，平台没有任何表示，结算 rejected/intent-unsupported", async () => {
    const port = clipboard();
    let granted = true;
    const authorize = vi.fn(async () => granted);
    const executor = buildNativePluginPageCopyTextExecutor({
      authorize,
      clipboard: port,
      instance: copyTextInstance,
    });
    // 显示确认条之前的复核通过。
    await expect(executor?.authorize()).resolves.toBe(true);
    // 确认条已显示，用户点击之前撤权。
    granted = false;
    const result = executor?.run({
      isCurrent: () => true,
      requestId: "req-1",
      text: "secret",
      trusted: true,
    });
    // 写入调用仍与点击同步发生，但字节要等第二次复核。
    expect(port.write).toHaveBeenCalledOnce();
    await expect(result).resolves.toEqual({
      intent: "copy-text",
      reason: "intent-unsupported",
      status: "rejected",
    });
    expect(authorize).toHaveBeenCalledTimes(2);
    // 表示 promise 被拒：剪贴板没有收到任何内容。
    expect(port.writes).toEqual([]);
  });

  it("确认条显示前撤权：复核不通过，点击不会发生也不开始写入", async () => {
    const port = clipboard();
    const executor = buildNativePluginPageCopyTextExecutor({
      authorize: async () => false,
      clipboard: port,
      instance: copyTextInstance,
    });
    await expect(executor?.authorize()).resolves.toBe(false);
    expect(port.write).not.toHaveBeenCalled();
    expect(port.writes).toEqual([]);
  });

  it("表示结算前请求已不是当前项：同样拒绝表示，不产生任何表示", async () => {
    const port = clipboard();
    let current = true;
    const executor = buildNativePluginPageCopyTextExecutor({
      authorize: async () => {
        // 复核期间文档被替换或通道关闭。
        current = false;
        return true;
      },
      clipboard: port,
      instance: copyTextInstance,
    });
    await expect(
      executor?.run({
        isCurrent: () => current,
        requestId: "req-1",
        text: "hi",
        trusted: true,
      }),
    ).resolves.toEqual({
      intent: "copy-text",
      reason: "intent-unsupported",
      status: "rejected",
    });
    expect(port.writes).toEqual([]);
  });

  it("授权复核抛错按未授权处理：表示被拒，不把异常传成授权", async () => {
    const port = clipboard();
    const executor = buildNativePluginPageCopyTextExecutor({
      authorize: () => Promise.reject(new Error("revoked")),
      clipboard: port,
      instance: copyTextInstance,
    });
    await expect(executor?.authorize()).resolves.toBe(false);
    await expect(
      executor?.run({
        isCurrent: () => true,
        requestId: "req-1",
        text: "hi",
        trusted: true,
      }),
    ).resolves.toEqual({
      intent: "copy-text",
      reason: "intent-unsupported",
      status: "rejected",
    });
    expect(port.writes).toEqual([]);
  });

  it("平台自己的写入失败按 clipboard-write-failed 结算，不冒充撤权", async () => {
    const rejecting = buildNativePluginPageCopyTextExecutor({
      authorize: async () => true,
      clipboard: clipboard({ reject: new Error("Document is not focused") }),
      instance: copyTextInstance,
    });
    await expect(
      rejecting?.run({
        isCurrent: () => true,
        requestId: "req-1",
        text: "hi",
        trusted: true,
      }),
    ).resolves.toEqual({
      intent: "copy-text",
      reason: "clipboard-write-failed",
      status: "failed",
    });

    const throwing = buildNativePluginPageCopyTextExecutor({
      authorize: async () => true,
      clipboard: {
        write: () => {
          throw new Error("Illegal invocation");
        },
      },
      instance: copyTextInstance,
    });
    await expect(
      throwing?.run({
        isCurrent: () => true,
        requestId: "req-1",
        text: "hi",
        trusted: true,
      }),
    ).resolves.toEqual({
      intent: "copy-text",
      reason: "clipboard-write-failed",
      status: "failed",
    });
  });
});

describe("原生插件页 copy-text 剪贴板能力探测", () => {
  const BlobCtor = class {
    constructor(readonly parts: unknown[]) {}
  };

  function fakeClipboard(overrides: Record<string, unknown> = {}) {
    const calls: unknown[][] = [];
    return {
      calls,
      clipboard: {
        writeText: vi.fn(async () => undefined),
        write: vi.fn(async (items: unknown[]) => {
          calls.push(items);
        }),
        ...overrides,
      },
    };
  }

  it("write 与 ClipboardItem 都可用时才给出端口，且端口自己构造 ClipboardItem", async () => {
    const { calls, clipboard } = fakeClipboard();
    const constructed: Record<string, Promise<unknown>>[] = [];
    class ClipboardItem {
      constructor(data: Record<string, Promise<unknown>>) {
        constructed.push(data);
      }
    }
    const port = resolveNavigatorDeferredClipboard(
      { clipboard },
      { ClipboardItem },
    );
    expect(port).toBeDefined();
    const data = {
      "text/plain": Promise.resolve(new BlobCtor(["hi"]) as unknown as Blob),
    };
    await port?.write(data);
    expect(constructed).toEqual([data]);
    expect(calls).toEqual([[expect.any(ClipboardItem)]]);
  });

  it("只有 writeText、没有 ClipboardItem 或没有 write 时失败关闭", () => {
    const { clipboard } = fakeClipboard();
    class ClipboardItem {}
    // 只有 writeText：旧实现不满足延迟表示，不能退回 writeText。
    expect(
      resolveNavigatorDeferredClipboard(
        { clipboard: { writeText: clipboard.writeText } },
        { ClipboardItem },
      ),
    ).toBeUndefined();
    // 有 write 但没有 ClipboardItem（例如被禁用或未实现）。
    expect(
      resolveNavigatorDeferredClipboard({ clipboard }, {}),
    ).toBeUndefined();
    expect(
      resolveNavigatorDeferredClipboard({ clipboard }, undefined),
    ).toBeUndefined();
    // 非安全上下文：连 clipboard 都没有（LAN HTTP）。
    expect(
      resolveNavigatorDeferredClipboard({}, { ClipboardItem }),
    ).toBeUndefined();
  });
});

describe("原生插件页 copy-text 活体复核接线", () => {
  const workspace = { workspacePath: "/work/acme" };
  const authorizer = (control: unknown) =>
    buildNativePluginPageCopyTextAuthorizer({
      instanceId: "pg-1",
      service: { control } as never,
      workspace,
    });

  it("只发本实例的只读复核操作，明确授权才返回 true", async () => {
    const control = vi.fn(async () => ({
      authorized: true,
      status: "copyTextRecheck" as const,
    }));
    await expect(authorizer(control)()).resolves.toBe(true);
    expect(control).toHaveBeenCalledExactlyOnceWith({
      instanceId: "pg-1",
      kind: "recheckCopyText",
      workspace,
    });
  });

  it("任何非授权回执都不授权（含别的控制结果）", async () => {
    for (const result of [
      { authorized: false, status: "copyTextRecheck" },
      { status: "closed" },
      { pages: [], status: "listed" },
    ]) {
      await expect(authorizer(vi.fn(async () => result))()).resolves.toBe(
        false,
      );
    }
  });

  it("控制面拒绝或超时不授权，也不把异常当成授权", async () => {
    const control = vi.fn(async () => {
      throw new Error("Plugin page is not available");
    });
    await expect(authorizer(control)()).resolves.toBe(false);
    const executor = buildNativePluginPageCopyTextExecutor({
      authorize: authorizer(control),
      clipboard: clipboard(),
      instance: copyTextInstance,
    });
    await expect(executor?.authorize()).resolves.toBe(false);
  });
});
