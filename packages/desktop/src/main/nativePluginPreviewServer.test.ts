import { afterEach, describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_PREVIEW_GONE_PATH,
  buildNativePluginPreviewCsp,
  parseNativePluginPreviewPath,
  startNativePluginPreviewServer,
  type NativePluginPreviewServerHandle,
} from "./nativePluginPreviewServer.js";
import { buildNativePluginPageCsp } from "./nativePluginPageProtocol.js";

const DOC_TOKEN = "a".repeat(43);
const BRIDGE_TOKEN = "b".repeat(43);

describe("nativePluginPreviewServer", () => {
  const handles: NativePluginPreviewServerHandle[] = [];

  afterEach(() => {
    while (handles.length > 0) handles.pop()?.close();
  });

  it("parses desktop and mobile preview paths and allows query strings on doc only", () => {
    const docTarget = parseNativePluginPreviewPath(
      `/preview/window-7/2/inst-1/${DOC_TOKEN}/doc?__pnk=0123456789abcdef&variant=2`,
      "desktop",
    );
    expect(docTarget).toEqual({
      kind: "preview",
      webContentsId: 7,
      generation: 2,
      request: { kind: "readPreview", instanceId: "inst-1", token: DOC_TOKEN, asset: "doc" },
    });

    const bridgeTarget = parseNativePluginPreviewPath(
      `/preview/window-7/2/inst-1/${BRIDGE_TOKEN}/bridge.js`,
      "desktop",
    );
    expect(bridgeTarget).toEqual({
      kind: "preview",
      webContentsId: 7,
      generation: 2,
      request: { kind: "readPreview", instanceId: "inst-1", token: BRIDGE_TOKEN, asset: "bridge" },
    });
    expect(
      parseNativePluginPreviewPath(
        `/preview/window-7/2/inst-1/${BRIDGE_TOKEN}/bridge.js?x=1`,
        "desktop",
      ),
    ).toBeNull();
    expect(parseNativePluginPreviewPath(`/preview/mobile/2/inst-1/${DOC_TOKEN}/doc`, "desktop")).toBeNull();
    expect(parseNativePluginPreviewPath(`/preview/mobile/2/inst-1/${DOC_TOKEN}/doc`, "mobile")).toEqual({
      kind: "preview",
      generation: 2,
      request: { kind: "readPreview", instanceId: "inst-1", token: DOC_TOKEN, asset: "doc" },
    });
    expect(parseNativePluginPreviewPath(NATIVE_PLUGIN_PREVIEW_GONE_PATH, "desktop")).toEqual({
      kind: "gone-js",
    });
  });

  it("narrows plugin page frame-src/child-src only when a distinct HTTP previewOrigin is provided", () => {
    const strict = buildNativePluginPageCsp("picode-native-page://window-1", "http://localhost:5173");
    expect(strict).toContain("frame-src 'none'; child-src 'none'");

    const narrowed = buildNativePluginPageCsp(
      "picode-native-page://window-1",
      "http://localhost:5173",
      { previewOrigin: "http://127.0.0.1:43210" },
    );
    expect(narrowed).toContain("frame-src http://127.0.0.1:43210; child-src http://127.0.0.1:43210");
    expect(narrowed).toContain("script-src 'self' picode-native-page://window-1");
    expect(narrowed).toContain("style-src 'self' picode-native-page://window-1");
    expect(narrowed).toContain("connect-src 'none'");

    // 同源 previewOrigin 必须拒绝回退为 'none'
    const sameOrigin = buildNativePluginPageCsp(
      "http://192.168.1.5:4000",
      "http://192.168.1.5:3000",
      { previewOrigin: "http://192.168.1.5:4000" },
    );
    expect(sameOrigin).toContain("frame-src 'none'; child-src 'none'");
  });

  it("serves offline self-contained preview docs, bridge.js with CORP, and self-healing gone HTML", async () => {
    const docHtml = "<!doctype html><html><body><h1>Proto</h1></body></html>";
    const bridgeJs = "window.__plannotatorBridge = 2;\n";
    let gone = false;

    const server = await startNativePluginPreviewServer({
      mode: "desktop",
      listenHost: "127.0.0.1",
      publicOriginBase: "http://127.0.0.1",
      resolve(target) {
        return {
          isStillValid: () => true,
          async read() {
            if (target.request.asset === "doc") {
              if (gone) return { status: "previewGone" };
              const buf = Buffer.from(docHtml, "utf8");
              return {
                status: "resource",
                contentType: "text/html; charset=utf-8",
                contentLength: buf.byteLength,
                base64: buf.toString("base64"),
              };
            }
            if (target.request.token !== BRIDGE_TOKEN) return null;
            const buf = Buffer.from(bridgeJs, "utf8");
            return {
              status: "resource",
              contentType: "text/javascript; charset=utf-8",
              contentLength: buf.byteLength,
              base64: buf.toString("base64"),
            };
          },
        };
      },
    });
    handles.push(server);

    const docRes = await fetch(
      `${server.origin}/preview/window-7/1/inst-1/${DOC_TOKEN}/doc?__pnk=abcdef01`,
    );
    expect(docRes.status).toBe(200);
    expect(await docRes.text()).toBe(docHtml);
    const csp = docRes.headers.get("content-security-policy") ?? "";
    expect(csp).toBe(buildNativePluginPreviewCsp(server.origin));
    expect(csp).toContain("sandbox allow-scripts allow-modals");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).not.toContain("https:");
    expect(csp).toContain("connect-src 'none'");
    expect(docRes.headers.get("x-frame-options")).toBeNull();

    const bridgeRes = await fetch(
      `${server.origin}/preview/window-7/1/inst-1/${BRIDGE_TOKEN}/bridge.js`,
    );
    expect(bridgeRes.status).toBe(200);
    expect(bridgeRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(await bridgeRes.text()).toBe(bridgeJs);

    gone = true;
    const goneRes = await fetch(`${server.origin}/preview/window-7/1/inst-1/${DOC_TOKEN}/doc`);
    expect(goneRes.status).toBe(200);
    const goneBody = await goneRes.text();
    expect(goneBody).toContain(NATIVE_PLUGIN_PREVIEW_GONE_PATH);
    expect(goneRes.headers.get("content-security-policy")).not.toContain("'unsafe-inline'");

    const goneJsRes = await fetch(`${server.origin}${NATIVE_PLUGIN_PREVIEW_GONE_PATH}`);
    expect(goneJsRes.status).toBe(200);
    expect(await goneJsRes.text()).toContain("plannotator-frame-gone");
  });
});
