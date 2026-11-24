import { describe, expect, it } from "vitest";
import { isTrustedGesture } from "./gesture.js";

describe("原生插件组件的手势来源", () => {
  it("只把原生事件标记为真实的点击/提交当作受信手势", () => {
    expect(isTrustedGesture({ nativeEvent: { isTrusted: true } })).toBe(true);
  });

  it("程序化事件、缺失事件对象或缺少 isTrusted 时都不算受信", () => {
    expect(isTrustedGesture({ nativeEvent: { isTrusted: false } })).toBe(false);
    expect(isTrustedGesture({ nativeEvent: {} })).toBe(false);
    expect(isTrustedGesture({ nativeEvent: null })).toBe(false);
    expect(isTrustedGesture({})).toBe(false);
    expect(isTrustedGesture(undefined)).toBe(false);
  });
});
