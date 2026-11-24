import { describe, expect, it } from "vitest";
import { applyNativePluginPageCopyTextAuthorization } from "./copyText.js";
import { fixture } from "./copyText.testFixture.js";

describe("原生插件页 copy-text 授权复核的失效", () => {
  const settlement = () => {
    const current = fixture();
    return { ...current, isDocumentCurrent: () => true };
  };

  it("授权且仍是当前项时只进入确认条，不提前投递任何帧", () => {
    const current = settlement();
    expect(applyNativePluginPageCopyTextAuthorization({ ...current, authorized: true })).toBe(
      "pending",
    );
    expect(current.posted).toEqual([]);
    // 待处理项仍在：确认条上的点击才知道要结算哪一条。
    expect(current.channel.copyText.request).toBe(current.requestId);
  });

  it("复核未通过时结算一次 rejected / intent-unsupported", () => {
    const current = settlement();
    expect(applyNativePluginPageCopyTextAuthorization({ ...current, authorized: false })).toBe(
      "settled",
    );
    expect(current.posted).toHaveLength(1);
    expect(current.posted[0]?.result).toEqual({
      intent: "copy-text",
      reason: "intent-unsupported",
      status: "rejected",
    });
    // 一次性：待处理项已消费，重复复核不会再发第二帧。
    expect(current.channel.copyText.request).toBeNull();
    expect(applyNativePluginPageCopyTextAuthorization({ ...current, authorized: false })).toBe(
      "dropped",
    );
    expect(current.posted).toHaveLength(1);
  });

  it.each([
    [
      "请求被释放",
      (current: ReturnType<typeof settlement>) => current.channel.copyText.release("req-1"),
    ],
    ["通道关闭", (current: ReturnType<typeof settlement>) => current.channel.close()],
  ])("复核返回时%s：结论失效，不渲染确认条也不发帧", (_label, invalidate) => {
    const current = settlement();
    invalidate(current);
    expect(applyNativePluginPageCopyTextAuthorization({ ...current, authorized: true })).toBe(
      "dropped",
    );
    expect(current.posted).toEqual([]);
  });

  it("复核返回时文档已被替换：结论同样失效", () => {
    const current = settlement();
    expect(
      applyNativePluginPageCopyTextAuthorization({
        ...current,
        authorized: true,
        isDocumentCurrent: () => false,
      }),
    ).toBe("dropped");
    expect(current.posted).toEqual([]);
    // 未授权的迟到结论也走同一条丢弃路径：旧文档的请求不能再被结算。
    expect(
      applyNativePluginPageCopyTextAuthorization({
        ...current,
        authorized: false,
        isDocumentCurrent: () => false,
      }),
    ).toBe("dropped");
    expect(current.posted).toEqual([]);
    // 新文档可以复用同一关联号，旧结论不得动它。
    expect(current.channel.copyText.request).toBe(current.requestId);
  });
});
