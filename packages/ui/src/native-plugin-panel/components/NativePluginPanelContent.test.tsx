import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import enUS from "@/i18n/locales/en-US.js";
import type { NativePluginPanelSnapshot } from "../contract.js";
import { NativePluginPanelContent } from "./NativePluginPanelContent.js";

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<ZCodeIntlProvider initialLocale="en-US">{node}</ZCodeIntlProvider>);
}

const staticSnapshot: NativePluginPanelSnapshot = {
  actionIds: ["refresh"],
  panel: { contributionId: "panel", pluginId: "sample", title: "Sample panel" },
  runner: null,
  view: {
    items: [
      { text: "Build finished", type: "text" },
      { action: "refresh", title: "Refresh", type: "button" },
    ],
    type: "list",
  },
};

const runnerSnapshot: NativePluginPanelSnapshot = {
  ...staticSnapshot,
  runner: { enabledActionIds: ["refresh"], instanceId: "instance-1" },
};

describe("原生插件面板呈现", () => {
  it("静态面板的声明保留文案但全部禁用，且渲染不触发任何调用", () => {
    const markup = render(<NativePluginPanelContent snapshot={staticSnapshot} status="ready" />);
    expect(markup).toContain("Build finished");
    expect(markup).toContain("Refresh");
    expect(markup).toContain(enUS["pluginUi.native.blocked.notAuthorized"]);
    expect(markup).toContain("disabled");
  });

  it("runner 面板只把快照授权的动作渲染成可触发", () => {
    const onInvoke = vi.fn();
    const markup = render(
      <NativePluginPanelContent onInvoke={onInvoke} snapshot={runnerSnapshot} status="ready" />,
    );
    expect(onInvoke).not.toHaveBeenCalled();
    expect(markup).toContain("Refresh");
    expect(markup).not.toContain(enUS["pluginUi.native.blocked.notAuthorized"]);
    expect(markup).not.toMatch(/<button[^>]*disabled=""[^>]*>Refresh<\/button>/);
  });

  it("runner 快照没有执行端口时回到全禁用", () => {
    const markup = render(<NativePluginPanelContent snapshot={runnerSnapshot} status="ready" />);
    expect(markup).toContain(enUS["pluginUi.native.blocked.notAuthorized"]);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Refresh<\/button>/);
  });

  it("视树校验失败时没有任何插件节点，也没有可触发动作", () => {
    const markup = render(<NativePluginPanelContent snapshot={null} status="invalid-view" />);
    expect(markup).toContain("cannot render");
    expect(markup).not.toContain("Build finished");
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("native-plugin-ui-view");
  });

  it("声明式输入上下文只在注入本地端口时启用，且不走执行端口", () => {
    const withAdds: NativePluginPanelSnapshot = {
      actionIds: ["add-conventions"],
      panel: { contributionId: "toolbar", pluginId: "sample", title: "Team rules" },
      runner: null,
      view: {
        action: "add-conventions",
        adds: "composer-context",
        text: "Follow AGENTS.md.",
        title: "Add conventions",
        type: "button",
      },
    };
    const withoutPort = render(<NativePluginPanelContent snapshot={withAdds} status="ready" />);
    expect(withoutPort).toMatch(/<button[^>]*disabled=""[^>]*>Add conventions<\/button>/);

    const onAddComposerContext = vi.fn(() => true);
    const withPort = render(
      <NativePluginPanelContent
        onAddComposerContext={onAddComposerContext}
        onInvoke={vi.fn()}
        snapshot={withAdds}
        status="ready"
      />,
    );
    expect(withPort).not.toMatch(/<button[^>]*disabled=""[^>]*>Add conventions<\/button>/);
    expect(withPort).not.toContain(enUS["pluginUi.native.blocked.notAuthorized"]);
    expect(onAddComposerContext).not.toHaveBeenCalled();
  });

  it("只对宿主已授权的冷面板显示历史入口，渲染时不读取", () => {
    const onReadHistory = vi.fn();
    const authorized = render(
      <NativePluginPanelContent
        onReadHistory={onReadHistory}
        snapshot={{ ...staticSnapshot, coldHistoryAvailable: true }}
        status="ready"
      />,
    );
    expect(authorized).toContain('data-testid="native-plugin-cold-history"');
    const unauthorized = render(
      <NativePluginPanelContent
        onReadHistory={onReadHistory}
        snapshot={staticSnapshot}
        status="ready"
      />,
    );
    expect(unauthorized).not.toContain('data-testid="native-plugin-cold-history"');
    expect(onReadHistory).not.toHaveBeenCalled();
  });
});
