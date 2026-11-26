import { describe, expect, it } from "vitest";
import { assertNativePluginPageCsp, buildNativePluginPageCsp } from "./csp.js";

const frameOrigin = "http://127.0.0.1:7311";
const appOrigin = "http://127.0.0.1:7310";

function issuesOf(csp: string, appOrigins: string[] = [appOrigin]) {
  return assertNativePluginPageCsp(csp, { appOrigins, frameOrigin }).map(
    (issue) => issue.directive,
  );
}

describe("native plugin page csp", () => {
  it("生成的 CSP 默认拒绝外部资源，只放行帧自身 origin", () => {
    const csp = buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin });
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("worker-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain(`frame-ancestors ${appOrigin}`);
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("blob:");
    expect(issuesOf(csp)).toEqual([]);
  });

  it("没有宿主 origin 时直接拒绝生成，不产出自己都无法嵌入的文档", () => {
    expect(() => buildNativePluginPageCsp({ appOrigins: [], frameOrigin })).toThrow(
      /frame-ancestors/,
    );
    expect(() => buildNativePluginPageCsp({ appOrigins: ["null"], frameOrigin })).toThrow(
      /frame-ancestors/,
    );
  });

  it("脚本指令不允许内联、eval、通配与外部 origin", () => {
    for (const value of [
      "'self' 'unsafe-inline'",
      "'self' 'unsafe-eval'",
      "'self' 'wasm-unsafe-eval'",
      "'self' *",
      "'self' https://cdn.example",
      "'self' data:",
      "'self' blob:",
    ]) {
      const csp = buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin }).replace(
        `script-src 'self' ${frameOrigin}`,
        `script-src ${value}`,
      );
      expect(issuesOf(csp)).toEqual(["script-src"]);
    }
  });

  it("样式指令同样不接受内联与外部 origin", () => {
    const csp = buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin }).replace(
      `style-src 'self' ${frameOrigin}`,
      "style-src 'self' 'unsafe-inline'",
    );
    expect(issuesOf(csp)).toEqual(["style-src"]);
  });

  it("资源指令只额外允许 data:（内嵌图片与字体）", () => {
    const base = buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin });
    expect(
      issuesOf(base.replace(`img-src 'self' ${frameOrigin} data:`, "img-src 'self' data:")),
    ).toEqual([]);
    expect(
      issuesOf(
        base.replace(`img-src 'self' ${frameOrigin} data:`, "img-src 'self' https://cdn.example"),
      ),
    ).toEqual(["img-src"]);
    expect(issuesOf(base.replace(`font-src 'self' ${frameOrigin} data:`, "font-src *"))).toEqual([
      "font-src",
    ]);
  });

  it("网络、子框架与 worker 指令必须显式为 none", () => {
    const base = buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin });
    for (const [from, to, directive] of [
      ["connect-src 'none'", "connect-src https://api.example", "connect-src"],
      ["frame-src 'none'", "frame-src https://embed.example", "frame-src"],
      ["child-src 'none'", "child-src 'self'", "child-src"],
      ["worker-src 'none'", "worker-src blob:", "worker-src"],
      ["object-src 'none'", "object-src 'self'", "object-src"],
    ] as const) {
      expect(issuesOf(base.replace(from, to))).toEqual([directive]);
    }
  });

  it("缺少 base-uri、form-action 或 default-src 视为放宽", () => {
    const base = buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin });
    expect(issuesOf(base.replace("base-uri 'none'; ", ""))).toEqual(["base-uri"]);
    expect(issuesOf(base.replace("form-action 'none'; ", ""))).toEqual(["form-action"]);
    expect(issuesOf(base.replace("default-src 'none'; ", ""))).toEqual(["default-src"]);
  });

  it("frame-ancestors 不接受通配、none 或未声明的宿主 origin", () => {
    const base = buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin });
    expect(issuesOf(base.replace(`frame-ancestors ${appOrigin}`, "frame-ancestors *"))).toEqual([
      "frame-ancestors",
    ]);
    expect(
      issuesOf(base.replace(`frame-ancestors ${appOrigin}`, "frame-ancestors 'none'")),
    ).toEqual(["frame-ancestors"]);
    expect(
      issuesOf(base.replace(`frame-ancestors ${appOrigin}`, "frame-ancestors http://other.test")),
    ).toEqual(["frame-ancestors"]);
  });

  it("打包 Electron 的 file: 祖先可生成也可校验，但只接受显式声明", () => {
    const csp = buildNativePluginPageCsp({ appOrigins: ["file:"], frameOrigin });
    expect(csp).toContain("frame-ancestors file:");
    expect(assertNativePluginPageCsp(csp, { appOrigins: ["file:"], frameOrigin })).toEqual([]);
    // 没用 file: 声明的宿主不接受它；`file:` 以外的 opaque 值仍然不可用。
    expect(issuesOf(csp)).toEqual(["frame-ancestors"]);
    expect(
      issuesOf(csp.replace("frame-ancestors file:", "frame-ancestors null")),
    ).toEqual(["frame-ancestors"]);
    expect(() => buildNativePluginPageCsp({ appOrigins: ["null"], frameOrigin })).toThrow(
      /frame-ancestors/,
    );
  });

  it("未审阅的新指令同样被拒绝", () => {
    const csp = `${buildNativePluginPageCsp({ appOrigins: [appOrigin], frameOrigin })}; report-to default`;
    expect(issuesOf(csp)).toEqual(["report-to"]);
  });

  it("空 CSP 不可用", () => {
    expect(assertNativePluginPageCsp("")).toEqual([{ directive: "csp", value: "" }]);
    expect(assertNativePluginPageCsp(undefined)).toEqual([{ directive: "csp", value: "" }]);
  });

  it("仅在显式提供独立第三 HTTP previewOrigin 时允许收窄 frame-src 与 child-src", () => {
    const previewOrigin = "http://127.0.0.1:45678";
    const narrowed = buildNativePluginPageCsp({
      appOrigins: [appOrigin],
      frameOrigin,
      previewOrigin,
    });
    expect(narrowed).toContain(`frame-src ${previewOrigin}`);
    expect(narrowed).toContain(`child-src ${previewOrigin}`);
    expect(narrowed).toContain("connect-src 'none'");
    expect(
      assertNativePluginPageCsp(narrowed, { appOrigins: [appOrigin], frameOrigin, previewOrigin }),
    ).toEqual([]);
    // 未显式允许 previewOrigin 时必须被拒绝
    expect(issuesOf(narrowed)).toEqual(["frame-src", "child-src"]);
    // 同源 previewOrigin 被拒回 'none'
    const sameOrigin = buildNativePluginPageCsp({
      appOrigins: [appOrigin],
      frameOrigin,
      previewOrigin: frameOrigin,
    });
    expect(sameOrigin).toContain("frame-src 'none'; child-src 'none'");
  });
});
