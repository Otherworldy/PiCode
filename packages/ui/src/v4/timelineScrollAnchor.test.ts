import assert from "node:assert/strict";
import test from "node:test";
import {
  historyPrefetchTriggerPx,
  isViewportUnderfilled,
  shouldTriggerLoadOlder,
} from "./timelineScrollAnchor.js";

test("内容不足一屏时判为欠满", () => {
  assert.equal(isViewportUnderfilled({ scrollHeight: 206, clientHeight: 320 }), true);
});

test("刚好一屏也算欠满：滚动条不存在，onScroll 不会触发", () => {
  assert.equal(isViewportUnderfilled({ scrollHeight: 320, clientHeight: 320 }), true);
});

test("溢出容差以内仍按欠满处理，避免测高抖动漏掉补拉", () => {
  assert.equal(isViewportUnderfilled({ scrollHeight: 330, clientHeight: 320 }), true);
  assert.equal(isViewportUnderfilled({ scrollHeight: 340, clientHeight: 320 }), false);
});

test("已有一屏以上内容不判欠满，正常会话不会被反复拉历史", () => {
  assert.equal(isViewportUnderfilled({ scrollHeight: 4_704, clientHeight: 320 }), false);
});

test("视口还没测出高度时不判欠满", () => {
  assert.equal(isViewportUnderfilled({ scrollHeight: 0, clientHeight: 0 }), false);
  assert.equal(isViewportUnderfilled({ scrollHeight: 200, clientHeight: 0 }), false);
  assert.equal(isViewportUnderfilled({ scrollHeight: Number.NaN, clientHeight: 320 }), false);
});

test("欠满判定与「贴顶预取」是两件事：欠满即便 scrollTop 为 0 也不是预取阈值判定", () => {
  // 预取阈值是两屏高，欠满时它永远成立——拿它做开窗补拉会在大会话里狂拉历史。
  const viewportHeight = 320;
  assert.equal(historyPrefetchTriggerPx(viewportHeight), 640);
  assert.equal(
    shouldTriggerLoadOlder({
      scrollTop: 0,
      canLoadOlder: true,
      loadingOlder: false,
      triggerPx: historyPrefetchTriggerPx(viewportHeight),
    }),
    true,
  );
  assert.equal(isViewportUnderfilled({ scrollHeight: 4_704, clientHeight: viewportHeight }), false);
});
