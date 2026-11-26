import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import type { NativePluginPageBinding, NativePluginPageFrameSource } from "../contract.js";
import { buildNativePluginPageCsp } from "../domain/csp.js";
import { NativePluginPageFrame } from "./NativePluginPageFrame.js";

const appOrigin = "http://127.0.0.1:7310";
const frameOrigin = "http://127.0.0.1:7311";

const binding: NativePluginPageBinding = {
  contributionId: "board",
  installGeneration: 2,
  instanceId: "pg-1",
  pluginId: "acme.tools",
  scopeKey: "/work/acme",
};

function source(token: string): NativePluginPageFrameSource {
  return {
    csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin }),
    origin: frameOrigin,
    url: `${frameOrigin}/page/2/pg-1/${token}/index.html`,
  };
}

function render(
  createFrameSource: (token: string) => NativePluginPageFrameSource | null,
  channelToken?: string,
): string {
  return renderToStaticMarkup(
    <ZCodeIntlProvider initialLocale="en-US">
      <NativePluginPageFrame
        appOrigin={appOrigin}
        binding={binding}
        channelToken={channelToken}
        createFrameSource={createFrameSource}
        title="Release board"
      />
    </ZCodeIntlProvider>,
  );
}

describe("NativePluginPageFrame", () => {
  it("挂载宿主交付的隔离文档，sandbox 只有固定令牌集合", () => {
    const markup = render((token) => source(token));
    expect(markup).toContain('data-testid="native-plugin-page-frame"');
    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).toContain('title="Release board"');
    expect(markup).toContain('referrerPolicy="no-referrer"');
    expect(markup).toContain('data-instance-id="pg-1"');
    expect(markup).toContain(`${frameOrigin}/page/2/pg-1/`);
    // 没有同源文档、内联文档或 blob 回退。
    expect(markup).not.toContain("srcdoc");
    expect(markup).not.toContain("blob:");
    // 不吃 allow-same-origin：帧保持不透明 origin，自导航后也读不到宿主。
    expect(markup).not.toContain("allow-same-origin");
    expect(markup).not.toContain('sandbox="allow-scripts allow-');
  });

  it("每次渲染用不可猜的通道令牌换出文档 URL", () => {
    const first = render((token) => source(token));
    const second = render((token) => source(token));
    const tokenOf = (markup: string) => /\/page\/2\/pg-1\/([A-Za-z0-9_-]{43})\//.exec(markup)?.[1];
    expect(tokenOf(first)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokenOf(first)).not.toBe(tokenOf(second));
  });

  it("使用宿主签发的令牌构造文档 URL，格式无效时不挂载", () => {
    const hostToken = "A".repeat(43);
    expect(render(source, hostToken)).toContain(`${frameOrigin}/page/2/pg-1/${hostToken}/`);
    expect(render(source, "bad")).not.toContain("<iframe");
  });

  it("宿主没有隔离 origin 时只报不可用，不渲染 iframe", () => {
    const markup = render(() => null);
    expect(markup).toContain('data-testid="native-plugin-page-unavailable"');
    expect(markup).toContain('data-issue="unavailable"');
    expect(markup).toContain('role="alert"');
    expect(markup).not.toContain("<iframe");
  });

  it("同源帧被拒绝，页面不会退化成宿主同源文档", () => {
    const markup = render((token) => ({
      csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin: appOrigin }),
      origin: appOrigin,
      url: `${appOrigin}/page/${token}/index.html`,
    }));
    expect(markup).toContain('data-issue="same-origin"');
    expect(markup).not.toContain("<iframe");
  });

  it("Csp 放宽时拒绝挂载并指出问题指令", () => {
    const markup = render((token) => ({
      csp: "default-src *; script-src 'self' 'unsafe-eval'",
      origin: frameOrigin,
      url: `${frameOrigin}/page/${token}/index.html`,
    }));
    expect(markup).toContain('data-issue="csp-relaxed"');
    expect(markup).not.toContain("<iframe");
  });

  it("仅在允许 previewOrigin 且不越权放宽时挂载带受限 frame-src 的隔离页面", () => {
    const previewOrigin = "http://127.0.0.1:7312";
    const valid = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="en-US">
        <NativePluginPageFrame
          allowedPreviewOrigin={previewOrigin}
          appOrigin={appOrigin}
          binding={binding}
          createFrameSource={(token) => ({
            csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin, previewOrigin }),
            origin: frameOrigin,
            url: `${frameOrigin}/page/2/pg-1/${token}/index.html`,
          })}
          title="Design Preview"
        />
      </ZCodeIntlProvider>,
    );
    expect(valid).toContain('data-testid="native-plugin-page-frame"');
    expect(valid).toContain("<iframe");

    const mismatch = renderToStaticMarkup(
      <ZCodeIntlProvider initialLocale="en-US">
        <NativePluginPageFrame
          appOrigin={appOrigin}
          binding={binding}
          createFrameSource={(token) => ({
            csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin, previewOrigin }),
            origin: frameOrigin,
            url: `${frameOrigin}/page/2/pg-1/${token}/index.html`,
          })}
          title="Design Preview"
        />
      </ZCodeIntlProvider>,
    );
    expect(mismatch).toContain('data-issue="csp-relaxed"');
    expect(mismatch).not.toContain("<iframe");
  });
});
