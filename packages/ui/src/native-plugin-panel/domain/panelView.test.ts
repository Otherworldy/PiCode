import { describe, expect, it } from "vitest";
import { parseNativePluginPanelView } from "./panelView.js";

function viewJson(value: unknown): string {
  return JSON.stringify(value);
}

describe("原生插件面板视树校验", () => {
  it("接受只引用已声明动作的获批节点树", () => {
    const view = parseNativePluginPanelView({
      actionIds: ["refresh"],
      viewJson: viewJson({
        items: [
          { text: "Build finished", type: "text" },
          { action: "refresh", title: "Refresh", type: "button" },
        ],
        type: "list",
      }),
    });
    expect(view).toEqual({
      items: [
        { text: "Build finished", type: "text" },
        { action: "refresh", title: "Refresh", type: "button" },
      ],
      type: "list",
    });
  });

  it("视树引用未在快照声明的动作时不给任何授权", () => {
    expect(
      parseNativePluginPanelView({
        actionIds: ["refresh"],
        viewJson: viewJson({ action: "deploy", title: "Deploy", type: "button" }),
      }),
    ).toBeNull();
  });

  it("非法 JSON、未知节点类型与超限列表都按无效视图拒绝", () => {
    const cases = [
      "{ not json",
      viewJson({ type: "html", html: "<b>x</b>" }),
      viewJson({
        items: Array.from({ length: 40 }, () => ({ text: "x", type: "text" })),
        type: "list",
      }),
    ];
    for (const json of cases) {
      expect(parseNativePluginPanelView({ actionIds: [], viewJson: json })).toBeNull();
    }
  });
});
