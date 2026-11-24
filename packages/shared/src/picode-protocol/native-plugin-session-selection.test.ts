import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_SELECTION_MAX_ENTRIES,
  zcodeNativePluginSessionSelectionResultSchema,
} from "./native-plugin-session-selection.js";

/**
 * 公开 DTO 的边界：结果只有两种形状，且不接受任何未发布字段。
 * 路径、行号与思考/工具字段发不出去，是因为 schema 里根本没有它们。
 */
const selection = {
  kind: "selection",
  sessionId: "session-1",
  delivery: { messageId: "msg-user-2", createdAt: 3_000 },
  selections: [
    { messageId: "msg-assistant-1", role: "assistant", text: "chosen", truncated: false },
  ],
  excludedCount: 1,
} as const;

describe("native plugin session selection result", () => {
  it("accepts the two published shapes", () => {
    expect(zcodeNativePluginSessionSelectionResultSchema.parse({ kind: "empty" })).toEqual({
      kind: "empty",
    });
    expect(zcodeNativePluginSessionSelectionResultSchema.parse(selection)).toEqual(selection);
  });

  it("rejects entries that carry unpublished fields", () => {
    const withPath = {
      ...selection,
      selections: [{ ...selection.selections[0], path: "src/index.ts" }],
    };
    expect(zcodeNativePluginSessionSelectionResultSchema.safeParse(withPath).success).toBe(false);
    const withDeliveryText = {
      ...selection,
      delivery: { ...selection.delivery, text: "why the user asked" },
    };
    expect(zcodeNativePluginSessionSelectionResultSchema.safeParse(withDeliveryText).success).toBe(
      false,
    );
    const withReasoning = { ...selection, reasoning: "hidden" };
    expect(zcodeNativePluginSessionSelectionResultSchema.safeParse(withReasoning).success).toBe(
      false,
    );
  });

  it("bounds the published entries", () => {
    const tooMany = {
      ...selection,
      selections: Array.from({ length: NATIVE_PLUGIN_SELECTION_MAX_ENTRIES + 1 }, (_, index) => ({
        messageId: `msg-${index}`,
        role: "user" as const,
        text: `text-${index}`,
        truncated: false,
      })),
    };
    expect(zcodeNativePluginSessionSelectionResultSchema.safeParse(tooMany).success).toBe(false);
    expect(
      zcodeNativePluginSessionSelectionResultSchema.safeParse({ ...selection, excludedCount: -1 })
        .success,
    ).toBe(false);
  });
});
