import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { NativePluginPanelRef } from "../contract.js";
import {
  buildNativePluginPanelLauncherItemId,
  NativePluginPanelLauncherList,
} from "./NativePluginPanelLauncherList.js";

const ITEM_CLASS = "side-pane-open-tab-button flex h-12 min-w-0 items-center";

const panels: NativePluginPanelRef[] = [
  { contributionId: "panel", pluginId: "sample", title: "Sample panel" },
  {
    contributionId: "second",
    pluginId: "com.example.a-very-long-plugin-identifier",
    title: "A very long translated panel title that must not overflow",
  },
];

describe("原生插件面板入口", () => {
  it("每个贡献一个入口，窄宽度下标题可收缩且截断", () => {
    const markup = renderToStaticMarkup(
      <NativePluginPanelLauncherList itemClassName={ITEM_CLASS} onOpen={vi.fn()} panels={panels} />,
    );
    // 入口与内建项共用同一个按钮样式，父级列表负责单列/多列响应式。
    expect(markup.match(/data-side-pane-open-tab-item=/g)).toHaveLength(2);
    expect(markup.match(/side-pane-open-tab-button flex/g)).toHaveLength(2);
    expect(markup).toContain(
      `data-side-pane-open-tab-item="${buildNativePluginPanelLauncherItemId(panels[0]!)}"`,
    );
    expect(markup).toContain("min-w-0 flex-1 truncate");
    expect(markup).toContain("max-w-[45%] shrink truncate");
    expect(markup).toContain("A very long translated panel title");
  });

  it("没有贡献时不渲染空分组", () => {
    expect(
      renderToStaticMarkup(
        <NativePluginPanelLauncherList itemClassName={ITEM_CLASS} onOpen={vi.fn()} panels={[]} />,
      ),
    ).toBe("");
  });
});
