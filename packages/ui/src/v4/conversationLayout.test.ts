import { describe, expect, it } from "vitest";
import { isConversationStatusPanelExpanded } from "./conversationLayout.js";

/**
 * 状态面板「此刻是否真的展开」（见 docs/specs/picode-native-plugin-session-capsule.md）：
 * 插件入口与自动区块只在这份判断为真时列举、打开与观察，否则窄屏上被容器查询隐藏的
 * 胶囊仍会占住 runner 实例与观察，而用户根本看不到它们。
 */
describe("状态面板的真实展开态", () => {
  it("显式展开不需要测量宽度", () => {
    expect(isConversationStatusPanelExpanded({ autoExpandedWidth: 0, variant: "panel" })).toBe(
      true,
    );
  });

  it("显式收起即使测到宽度也不算展开", () => {
    expect(isConversationStatusPanelExpanded({ autoExpandedWidth: 320, variant: "mini" })).toBe(
      false,
    );
  });

  it("自动模式按实测布局宽度裁决：窄屏隐藏时宽度为 0", () => {
    expect(isConversationStatusPanelExpanded({ autoExpandedWidth: 0, variant: "auto" })).toBe(
      false,
    );
    expect(isConversationStatusPanelExpanded({ autoExpandedWidth: 320, variant: "auto" })).toBe(
      true,
    );
  });
});
