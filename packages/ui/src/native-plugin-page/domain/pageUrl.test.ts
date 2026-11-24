import { describe, expect, it } from "vitest";
import { resolveNativePluginPageFrameSource } from "./frameSource.js";
import {
  buildNativePluginPageDocumentUrl,
  createNativePluginPageFrameSource,
  NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES,
  resolveNativePluginPageAppAncestor,
  type NativePluginPageAppLocation,
  type NativePluginPageOpenedInstance,
} from "./pageUrl.js";

const token = "a".repeat(43);
const desktopOrigin = "picode-native-page://window-7";
const httpOrigin = "http://127.0.0.1:7311";

const instance: NativePluginPageOpenedInstance = {
  contributionId: "release-board",
  entry: "index.html",
  generation: 3,
  instanceId: "pg-7f1c2d9e4b6a4c8f9d0e",
  pluginId: "acme.release-tools",
  token,
};

const localApp: NativePluginPageAppLocation = { origin: "http://127.0.0.1:7310", protocol: "http:" };
const packagedApp: NativePluginPageAppLocation = { origin: "null", protocol: "file:" };

describe("原生插件页面文档 URL", () => {
  it("固定形状：origin/page/generation/instance/token/entry", () => {
    expect(buildNativePluginPageDocumentUrl({ instance, origin: desktopOrigin })).toBe(
      `${desktopOrigin}/page/3/pg-7f1c2d9e4b6a4c8f9d0e/${token}/index.html`,
    );
    expect(buildNativePluginPageDocumentUrl({ instance, origin: `${httpOrigin}/` })).toBe(
      `${httpOrigin}/page/3/pg-7f1c2d9e4b6a4c8f9d0e/${token}/index.html`,
    );
    // 多级入口保留 `/` 分隔，每段单独编码。
    expect(
      buildNativePluginPageDocumentUrl({
        instance: { ...instance, entry: "pages/release board.html" },
        origin: httpOrigin,
      }),
    ).toBe(`${httpOrigin}/page/3/pg-7f1c2d9e4b6a4c8f9d0e/${token}/pages/release%20board.html`);
  });

  it("不安全的段一律拒绝，不修补也不归一", () => {
    for (const unsafe of [".", "..", "", "pages//index.html", "/index.html"]) {
      expect(
        buildNativePluginPageDocumentUrl({ instance: { ...instance, entry: unsafe }, origin: httpOrigin }),
      ).toBeNull();
    }
    for (const unsafe of ["..\\index.html", "pages\\index.html", "index\u0000.html", "index\n.html"]) {
      expect(
        buildNativePluginPageDocumentUrl({ instance: { ...instance, entry: unsafe }, origin: httpOrigin }),
      ).toBeNull();
    }
    expect(
      buildNativePluginPageDocumentUrl({
        instance: { ...instance, entry: `${"a/".repeat(300)}index.html` },
        origin: httpOrigin,
      }),
    ).toBeNull();
    for (const bad of [
      { ...instance, instanceId: "" },
      { ...instance, token: "short" },
      { ...instance, generation: 0 },
      { ...instance, generation: 1.5 },
      { ...instance, generation: -1 },
    ]) {
      expect(buildNativePluginPageDocumentUrl({ instance: bad, origin: httpOrigin })).toBeNull();
    }
  });

  it("origin 必须是纯 origin：带路径、查询、片段、凭据或 opaque 值都不接受", () => {
    for (const bad of [
      "http://127.0.0.1:7311/page",
      "http://127.0.0.1:7311?x=1",
      "http://127.0.0.1:7311#x",
      "http://user:pass@127.0.0.1:7311",
      "null",
      "",
      "blob:http://127.0.0.1:7311",
    ]) {
      expect(buildNativePluginPageDocumentUrl({ instance, origin: bad })).toBeNull();
    }
  });
});

describe("宿主应用 frame 祖先", () => {
  it("http(s) 应用取精确 origin", () => {
    expect(resolveNativePluginPageAppAncestor(localApp)).toBe("http://127.0.0.1:7310");
    expect(
      resolveNativePluginPageAppAncestor({ origin: "http://127.0.0.1:7310/page", protocol: "http:" }),
    ).toBeNull();
  });

  it("只有打包 Electron（location.protocol 是 file:）才取 file: 祖先", () => {
    expect(resolveNativePluginPageAppAncestor(packagedApp)).toBe("file:");
    // 不透明应用 origin 不能因为 protocol 是别的值就放宽成 file:。
    for (const protocol of ["http:", "https:", "chrome-extension:", "devtools:"]) {
      expect(resolveNativePluginPageAppAncestor({ origin: "null", protocol })).toBeNull();
    }
  });
});

describe("隔离帧来源", () => {
  it("桌面私有 scheme 可挂载，CSP 通过严格校验且祖先按应用位置推导", () => {
    const appAncestor = resolveNativePluginPageAppAncestor(packagedApp);
    const source = createNativePluginPageFrameSource({ appAncestor, instance, origin: desktopOrigin });
    expect(source).not.toBeNull();
    expect(source!.origin).toBe(desktopOrigin);
    expect(source!.url).toBe(
      `${desktopOrigin}/page/3/pg-7f1c2d9e4b6a4c8f9d0e/${token}/index.html`,
    );
    expect(source!.csp).toContain("frame-ancestors file:");
    expect(source!.csp).toContain("default-src 'none'");
    const resolution = resolveNativePluginPageFrameSource({
      allowedSchemes: NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES,
      appOrigin: appAncestor,
      source,
    });
    expect(resolution).toMatchObject({ ok: true, sandbox: "allow-scripts" });
  });

  it("配对 HTTP(S) origin 同样可挂载，祖先取应用精确 origin", () => {
    const appAncestor = resolveNativePluginPageAppAncestor(localApp)!;
    const source = createNativePluginPageFrameSource({ appAncestor, instance, origin: httpOrigin });
    expect(source!.csp).toContain(`frame-ancestors ${localApp.origin}`);
    expect(
      resolveNativePluginPageFrameSource({
        allowedSchemes: NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES,
        appOrigin: appAncestor,
        source,
      }).ok,
    ).toBe(true);
  });

  it("帧 scheme 只允许 http(s) 与桌面私有 scheme", () => {
    expect(NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES).toEqual([
      "https",
      "http",
      "picode-native-page",
    ]);
    const appAncestor = resolveNativePluginPageAppAncestor(localApp)!;
    for (const origin of ["file:///C:/pages", "data:text/html,hi", "ms-appx://acme"]) {
      expect(createNativePluginPageFrameSource({ appAncestor, instance, origin })).toBeNull();
    }
  });

  it("没有可用应用祖先时不产出帧来源（不猜 origin、不用通配兜底）", () => {
    expect(
      createNativePluginPageFrameSource({ appAncestor: null, instance, origin: desktopOrigin }),
    ).toBeNull();
    expect(
      createNativePluginPageFrameSource({ appAncestor: "", instance, origin: desktopOrigin }),
    ).toBeNull();
    expect(
      createNativePluginPageFrameSource({ appAncestor: "null", instance, origin: desktopOrigin }),
    ).toBeNull();
  });
});