import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import type { NativePluginPageBinding, NativePluginPageFrameSource } from "../contract.js";
import { buildNativePluginPageCsp } from "../domain/csp.js";
import { NativePluginPageView } from "./NativePluginPageView.js";

const appOrigin = "http://127.0.0.1:7310";
const frameOrigin = "http://127.0.0.1:7311";
const token = "e".repeat(43);

const binding: NativePluginPageBinding = {
  contributionId: "release-board",
  installGeneration: 3,
  instanceId: "pg-7f1c2d9e4b6a4c8f9d0e",
  pluginId: "acme.release-tools",
  scopeKey: "/work/acme",
};

const source: NativePluginPageFrameSource = {
  csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin }),
  origin: frameOrigin,
  url: `${frameOrigin}/page/3/${binding.instanceId}/${token}/pages/release%20board.html`,
};

function render(overrides: Partial<Parameters<typeof NativePluginPageView>[0]> = {}): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <NativePluginPageView
        appAncestor={appOrigin}
        binding={binding}
        channelToken={token}
        onClose={() => {}}
        source={source}
        title="Release board"
        {...overrides}
      />
    </ZCodeIntlProvider>,
  );
}

describe("原生插件页面全内容视图", () => {
  it("覆盖视口的独立表面，标题与关闭按钮可读", () => {
    const markup = render();
    expect(markup).toContain('data-testid="native-plugin-page-view"');
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('aria-label="Release board"');
    expect(markup).toContain("fixed inset-0 z-50 flex flex-col");
    expect(markup).toContain("Release board");
    expect(markup).toContain('aria-label="Close plugin page"');
    expect(markup).toContain('data-testid="native-plugin-page-close"');
    // 只使用设计系统的字号刻度。
    expect(markup).not.toMatch(/text-(?:xs|sm|base|lg)\b/);
  });

  it("挂载宿主交付的隔离文档，sandbox 只有 allow-scripts", () => {
    const markup = render();
    expect(markup).toContain('data-testid="native-plugin-page-frame"');
    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).toContain(`src="${source.url}"`);
    expect(markup).toContain(`data-instance-id="${binding.instanceId}"`);
    expect(markup).not.toContain("allow-same-origin");
    expect(markup).not.toContain("srcdoc");
    expect(markup).not.toContain("blob:");
  });

  it("帧来源不合法时只显示既有不可用诊断，不挂载 iframe", () => {
    // 同源帧：视图本身不降级，交给帧组件的严格校验拒绝。
    const markup = render({
      appAncestor: frameOrigin,
      source: {
        csp: buildNativePluginPageCsp({ appOrigins: [frameOrigin], frameOrigin }),
        origin: frameOrigin,
        url: `${frameOrigin}/page/3/${binding.instanceId}/${token}/index.html`,
      },
    });
    expect(markup).toContain('data-testid="native-plugin-page-unavailable"');
    expect(markup).toContain('data-issue="same-origin"');
    expect(markup).not.toContain("<iframe");
    // 外壳仍可关闭，用户不会卡在没有出口的视图里。
    expect(markup).toContain('data-testid="native-plugin-page-close"');
  });
});