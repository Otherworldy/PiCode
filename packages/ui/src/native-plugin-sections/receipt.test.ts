import { describe, expect, it } from "vitest";
import { sectionActionReceiptFeedback } from "./receipt.js";

/**
 * 会话行单会话写的有界回执 → 渲染器反馈（见
 * docs/specs/picode-native-plugin-task-services.md 与
 * openspec/changes/add-native-plugin-platform/session-metadata-write-slice.md）：
 * 只有领域确实派发过写才会有回执；`ok` 由领域事件收敛，`stale`/`unknown` 只给固定文案并要求
 * 既有列表所有者重读一次，渲染器不重试动作、也不猜领域结果。
 */
describe("native plugin section action receipt feedback", () => {
  it("stays silent when the action carried no receipt", () => {
    expect(sectionActionReceiptFeedback(undefined)).toBeNull();
  });

  it("does not prompt or reload after a confirmed write", () => {
    expect(sectionActionReceiptFeedback({ status: "ok" })).toEqual({
      messageId: null,
      refresh: false,
    });
  });

  it("prompts and asks the list owner to reload when the unread CAS missed", () => {
    expect(sectionActionReceiptFeedback({ status: "stale" })).toEqual({
      messageId: "nativePluginSection.receipt.stale",
      refresh: true,
    });
  });

  it("prompts and asks the list owner to reload when the outcome is unconfirmed", () => {
    expect(sectionActionReceiptFeedback({ status: "unknown" })).toEqual({
      messageId: "nativePluginSection.receipt.unknown",
      refresh: true,
    });
  });
});
