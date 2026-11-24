import { describe, expect, it } from "vitest";
import type { NativePluginPageFrameSource } from "../contract.js";
import { buildNativePluginPageCsp } from "./csp.js";
import {
  NATIVE_PLUGIN_PAGE_FRAME_SANDBOX,
  resolveNativePluginPageFrameSource,
} from "./frameSource.js";

const appOrigin = "http://127.0.0.1:7310";
const frameOrigin = "http://127.0.0.1:7311";
const token = "a".repeat(43);

function source(overrides: Partial<NativePluginPageFrameSource> = {}): NativePluginPageFrameSource {
  return {
    csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin }),
    origin: frameOrigin,
    url: `${frameOrigin}/page/2/pg-1/${token}/index.html`,
    ...overrides,
  };
}

function resolve(
  overrides: Partial<Parameters<typeof resolveNativePluginPageFrameSource>[0]> = {},
) {
  return resolveNativePluginPageFrameSource({ appOrigin, source: source(), ...overrides });
}

describe("native plugin page frame source", () => {
  it("接受与宿主不同源的隔离帧，并返回固定的 sandbox 令牌集合", () => {
    const resolution = resolve();
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) return;
    expect(resolution.sandbox).toBe(NATIVE_PLUGIN_PAGE_FRAME_SANDBOX);
    expect(resolution.sandbox).toBe("allow-scripts");
    // 没有 allow-same-origin：帧永远是不透明 origin，自导航后也拿不到宿主 DOM。
    expect(resolution.sandbox).not.toContain("allow-same-origin");
    expect(resolution.sandbox).not.toContain("allow-top-navigation");
    expect(resolution.sandbox).not.toContain("allow-popups");
    expect(resolution.source.url).toBe(source().url);
  });

  it("宿主没有隔离 origin 时明确不可用，不回退到同源或内联文档", () => {
    expect(resolve({ source: null })).toEqual({ ok: false, issue: "unavailable" });
    expect(resolve({ source: undefined })).toEqual({ ok: false, issue: "unavailable" });
  });

  it("拒绝与宿主应用同源的帧", () => {
    const resolution = resolve({
      appOrigin: frameOrigin,
      source: source({ csp: buildNativePluginPageCsp({ appOrigins: [frameOrigin], frameOrigin }) }),
    });
    expect(resolution).toEqual({ ok: false, issue: "same-origin" });
  });

  it("拒绝 blob: / data: / javascript: / about: 文档", () => {
    for (const origin of [
      "blob:http://127.0.0.1:7310",
      "data:",
      "javascript:",
      "about:",
      "null",
      "",
    ]) {
      expect(resolve({ source: source({ origin }) })).toEqual({
        ok: false,
        issue: "invalid-origin",
      });
    }
  });

  it("origin 里带路径、查询或凭据一律拒绝", () => {
    for (const origin of [
      "http://127.0.0.1:7311/page",
      "http://127.0.0.1:7311/?x=1",
      "http://user:pass@127.0.0.1:7311",
    ]) {
      expect(resolve({ source: source({ origin }) })).toEqual({
        ok: false,
        issue: "invalid-origin",
      });
    }
  });

  it("缺省只允许 https/http，桌面私有 scheme 必须由宿主显式声明", () => {
    const privateOrigin = "zcode-native-page://page-abc";
    const privateSource = source({
      csp: buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin: privateOrigin }),
      origin: privateOrigin,
      url: `${privateOrigin}/instance/pg-1/${token}/index.html`,
    });
    expect(resolve({ source: privateSource })).toEqual({
      ok: false,
      issue: "unsupported-scheme",
      detail: "zcode-native-page",
    });
    expect(resolve({ allowedSchemes: ["zcode-native-page"], source: privateSource }).ok).toBe(true);
  });

  it("文档 URL 必须与声明的 origin 同源", () => {
    expect(
      resolve({ source: source({ url: `http://other.test/page/${token}/index.html` }) }),
    ).toEqual({
      ok: false,
      issue: "url-mismatch",
    });
    expect(resolve({ source: source({ url: `blob:${frameOrigin}/${token}` }) })).toEqual({
      ok: false,
      issue: "url-mismatch",
    });
    expect(
      resolve({ source: source({ url: `${frameOrigin.replace("http", "https")}/x` }) }),
    ).toEqual({
      ok: false,
      issue: "url-mismatch",
    });
  });

  it("宿主应用 origin 未知时拒绝挂载：无法证明隔离", () => {
    expect(resolve({ appOrigin: "" })).toEqual({ ok: false, issue: "opaque-app-origin" });
    expect(resolve({ appOrigin: undefined })).toEqual({ ok: false, issue: "opaque-app-origin" });
  });

  it("file:// 宿主（origin 为 null）仍可嵌入，但只接受具体祖先 origin", () => {
    const resolution = resolve({ appOrigin: "null" });
    expect(resolution.ok).toBe(true);
    expect(resolve({ appOrigin: "null", source: source({ csp: "default-src 'none'" }) })).toEqual({
      ok: false,
      issue: "csp-relaxed",
      detail: "base-uri",
    });
  });

  it("放宽的 CSP 让帧来源不可用，并指出第一条问题指令", () => {
    const csp = buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin }).replace(
      `script-src 'self' ${frameOrigin}`,
      "script-src 'self' 'unsafe-eval'",
    );
    expect(resolve({ source: source({ csp }) })).toEqual({
      ok: false,
      issue: "csp-relaxed",
      detail: "script-src",
    });
  });
});
