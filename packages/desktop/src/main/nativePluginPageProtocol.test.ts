import { describe, expect, it, vi } from "vitest";
import {
  HostMessageTypes,
  hostNativePluginPageResourceRequestSchema,
  type ZCodeNativePluginPageResult,
} from "@picode/shared";
import {
  NATIVE_PLUGIN_PAGE_MAX_IN_FLIGHT,
  NATIVE_PLUGIN_PAGE_PRIVILEGED_SCHEME,
  NATIVE_PLUGIN_PAGE_RESOURCE_TIMEOUT_MS,
  NATIVE_PLUGIN_PAGE_SCHEME,
  buildNativePluginPageUrl,
  createNativePluginPageProtocolHandler,
  installNativePluginPageProtocol,
  parseNativePluginPageUrl,
  resolveNativePluginPageFrameAncestors,
  type NativePluginPageMessagePort,
} from "./nativePluginPageProtocol.js";

/**
 * 桌面 Main 原生插件页面交付（OpenSpec 2.3 desktop Main 切片）。
 * 覆盖 docs/specs/picode-native-plugin-page-electron.md：URL 选择子、一次性 Host 端口、
 * 在途/超时/清理、统一 404 与固定安全头。Host 侧复核由 nativePluginPageRoutes.test.ts 覆盖。
 */

const TOKEN = "A".repeat(43);
const WINDOW_ID = 7;
const TARGET = {
  webContentsId: WINDOW_ID,
  generation: 3,
  instanceId: "page-1",
  token: TOKEN,
  relativePath: "assets/app.js",
} as const;
const PAGE_URL = `picode-native-page://window-${WINDOW_ID}/page/3/page-1/${TOKEN}/assets/app.js`;
const DEV_APP_URL = "http://localhost:5173/";
const BODY = Buffer.from("console.log(1);", "utf8");
const RESOURCE: ZCodeNativePluginPageResult = {
  status: "resource",
  contentType: "text/javascript; charset=utf-8",
  contentLength: BODY.byteLength,
  base64: BODY.toString("base64"),
};

type Listener = (payload: unknown) => void;

function createFakeChannel() {
  const messageListeners: Listener[] = [];
  const closeListeners: Listener[] = [];
  const state = { closed: false };
  const port1 = {
    on(event: string, listener: Listener) {
      (event === "message" ? messageListeners : closeListeners).push(listener);
    },
    removeListener(event: string, listener: Listener) {
      const list = event === "message" ? messageListeners : closeListeners;
      const index = list.indexOf(listener);
      if (index >= 0) list.splice(index, 1);
    },
    start() {},
    close() {
      state.closed = true;
      // 与 MessagePortMain 一致：关闭后不再派发 close，避免结算路径递归。
      closeListeners.length = 0;
    },
  };
  const port2 = { on() {}, removeListener() {}, start() {}, close() {} };
  return {
    port1: port1 as unknown as NativePluginPageMessagePort,
    port2: port2 as unknown as NativePluginPageMessagePort,
    state,
    messageListenerCount: () => messageListeners.length,
    deliver(data: unknown) {
      for (const listener of messageListeners.slice()) listener({ data });
    },
    closeRemote() {
      for (const listener of closeListeners.slice()) listener(undefined);
    },
  };
}

function createHarness(
  options: {
    appUrl?: string;
    timeoutMs?: number;
    maxInFlight?: number;
    getPreviewOrigin?: () => string | undefined;
  } = {},
) {
  const channels: Array<ReturnType<typeof createFakeChannel>> = [];
  const posted: Array<{ message: unknown; transfer: unknown[] }> = [];
  let child: { postMessage: (message: unknown, transfer?: unknown[]) => void } | undefined = {
    postMessage(message, transfer = []) {
      posted.push({ message, transfer });
    },
  };
  const hostProcesses = new Map([[WINDOW_ID, child]]);
  const windowUrls = new Map<number, string>([[WINDOW_ID, options.appUrl ?? DEV_APP_URL]]);
  const warn = vi.fn();
  const handler = createNativePluginPageProtocolHandler({
    getWindowUrl: (webContentsId) => windowUrls.get(webContentsId),
    getHostProcess: (webContentsId) => hostProcesses.get(webContentsId),
    ...(options.getPreviewOrigin ? { getPreviewOrigin: options.getPreviewOrigin } : {}),
    createMessageChannel: () => {
      const channel = createFakeChannel();
      channels.push(channel);
      return channel;
    },
    logger: { warn },
    ...(options.timeoutMs == null ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.maxInFlight == null ? {} : { maxInFlightPerWindow: options.maxInFlight }),
  });
  return {
    handler,
    posted,
    channels,
    warn,
    windowUrls,
    get child() {
      return child;
    },
    replaceChild() {
      child = { postMessage: () => {} };
      hostProcesses.set(WINDOW_ID, child);
    },
    dropHost() {
      child = undefined;
      hostProcesses.delete(WINDOW_ID);
    },
  };
}

const get = (url = PAGE_URL) => new Request(url);

describe("native plugin page URL", () => {
  it("round-trips the window-scoped URL", () => {
    expect(buildNativePluginPageUrl(TARGET)).toBe(PAGE_URL);
    expect(parseNativePluginPageUrl(PAGE_URL)).toEqual(TARGET);
  });

  it("keeps nested asset directories inside the relative path", () => {
    const nested = { ...TARGET, relativePath: "dist/ui/panel.css" };
    expect(parseNativePluginPageUrl(buildNativePluginPageUrl(nested))).toEqual(nested);
  });

  it.each([
    ["placeholder host", `picode-native-page://page/page/3/page-1/${TOKEN}/index.html`],
    ["unknown host", `picode-native-page://other/page/3/page-1/${TOKEN}/index.html`],
    ["no window id", `picode-native-page://window-/page/3/page-1/${TOKEN}/index.html`],
    ["zero generation", `picode-native-page://window-7/page/0/page-1/${TOKEN}/index.html`],
    ["padded generation", `picode-native-page://window-7/page/03/page-1/${TOKEN}/index.html`],
    ["missing asset", `picode-native-page://window-7/page/3/page-1/${TOKEN}`],
    ["missing token", `picode-native-page://window-7/page/3/page-1`],
    ["empty segment", `picode-native-page://window-7/page/3//${TOKEN}/index.html`],
    ["parent segment", `picode-native-page://window-7/page/3/page-1/${TOKEN}/../secret`],
    ["encoded parent", `picode-native-page://window-7/page/3/page-1/${TOKEN}/%2e%2e/secret`],
    ["encoded slash", `picode-native-page://window-7/page/3/page-1/${TOKEN}/a%2Fb.js`],
    ["backslash", `picode-native-page://window-7/page/3/page-1/${TOKEN}/a%5Cb.js`],
    ["search", `${PAGE_URL}?x=1`],
    ["fragment", `${PAGE_URL}#top`],
    ["port", `picode-native-page://window-7:8443/page/3/page-1/${TOKEN}/assets/app.js`],
    ["credentials", `picode-native-page://user@window-7/page/3/page-1/${TOKEN}/assets/app.js`],
    ["short token", `picode-native-page://window-7/page/3/page-1/abc/assets/app.js`],
    ["control character", `picode-native-page://window-7/page/3/page-1/${TOKEN}/a%00b.js`],
    ["other scheme", `zcode-media://window-7/page/3/page-1/${TOKEN}/assets/app.js`],
  ])("rejects %s", (_label, url) => {
    expect(parseNativePluginPageUrl(url)).toBeNull();
  });
});

describe("frame ancestors", () => {
  it("uses the exact dev origin including the port", () => {
    expect(resolveNativePluginPageFrameAncestors("http://localhost:5173/index.html?x=1")).toBe(
      "http://localhost:5173",
    );
  });

  it("falls back to file: only when the window URL really is file:", () => {
    expect(resolveNativePluginPageFrameAncestors("file:///C:/app/renderer/index.html")).toBe(
      "file:",
    );
  });

  it.each([
    ["absent", undefined],
    ["empty", ""],
    ["blank", "about:blank"],
    ["devtools", "devtools://devtools/bundled/inspector.html"],
    ["credentials", "http://user:pw@localhost:5173/"],
  ])("rejects %s window URLs", (_label, url) => {
    expect(resolveNativePluginPageFrameAncestors(url)).toBeNull();
  });
});

describe("native plugin page protocol handler", () => {
  it("hands one port to the window host and returns the host bytes", async () => {
    const harness = createHarness();
    const responsePromise = harness.handler(get());
    await Promise.resolve();
    expect(harness.posted).toHaveLength(1);
    const [first] = harness.posted;
    // Main 发出的帧必须仍是共享 schema 认可的形状。
    expect(hostNativePluginPageResourceRequestSchema.safeParse(first?.message).success).toBe(true);
    expect(first?.message).toEqual({
      type: HostMessageTypes.NativePluginPageResourceRequest,
      delivery: "desktop",
      generation: 3,
      request: {
        kind: "read",
        instanceId: "page-1",
        token: TOKEN,
        relativePath: "assets/app.js",
      },
    });
    expect(first?.transfer).toEqual([harness.channels[0]?.port2]);

    harness.channels[0]?.deliver(RESOURCE);
    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(BODY);
    expect(response.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect(response.headers.get("Content-Length")).toBe(String(BODY.byteLength));
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("null");
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self' picode-native-page://window-7");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("unsafe-");
    expect(csp).toContain(`frame-ancestors ${DEV_APP_URL.replace(/\/$/, "")}`);
    expect(harness.channels[0]?.state.closed).toBe(true);
    expect(harness.channels[0]?.messageListenerCount()).toBe(0);
  });

  it("uses file: frame ancestors for a packaged file window", async () => {
    const harness = createHarness({ appUrl: "file:///C:/app/renderer/index.html" });
    const responsePromise = harness.handler(get());
    await Promise.resolve();
    harness.channels[0]?.deliver(RESOURCE);
    const csp = (await responsePromise).headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("frame-ancestors file:");
  });

  it.each([
    ["non-GET", new Request(PAGE_URL, { method: "POST" })],
    ["range", new Request(PAGE_URL, { headers: { Range: "bytes=0-1" } })],
    ["placeholder host", new Request(`picode-native-page://page/page/3/page-1/${TOKEN}/a.js`)],
    ["missing window", get(`picode-native-page://window-99/page/3/page-1/${TOKEN}/a.js`)],
  ])("denies %s with the uniform 404", async (_label, request) => {
    const harness = createHarness();
    const response = await harness.handler(request);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("null");
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(harness.posted).toHaveLength(0);
  });

  it("denies when the window has no URL yet", async () => {
    const harness = createHarness();
    harness.windowUrls.clear();
    expect((await harness.handler(get())).status).toBe(404);
    expect(harness.posted).toHaveLength(0);
  });

  it("denies when the window URL cannot anchor a safe CSP", async () => {
    const harness = createHarness({ appUrl: "about:blank" });
    expect((await harness.handler(get())).status).toBe(404);
    expect(harness.posted).toHaveLength(0);
  });

  it("denies when the window has no host process", async () => {
    const harness = createHarness();
    harness.dropHost();
    expect((await harness.handler(get())).status).toBe(404);
    expect(harness.channels).toHaveLength(0);
  });

  it.each([
    ["null reply", null],
    ["control reply", { status: "closed" }],
    ["malformed reply", { status: "resource", contentType: "text/html", contentLength: 3 }],
  ])("denies a %s", async (_label, reply) => {
    const harness = createHarness();
    const responsePromise = harness.handler(get());
    await Promise.resolve();
    harness.channels[0]?.deliver(reply);
    expect((await responsePromise).status).toBe(404);
  });

  it("denies bytes that do not match the declared length", async () => {
    const harness = createHarness();
    const responsePromise = harness.handler(get());
    await Promise.resolve();
    harness.channels[0]?.deliver({ ...RESOURCE, contentLength: BODY.byteLength - 1 });
    expect((await responsePromise).status).toBe(404);
  });

  it("drops the reply when the host process is replaced while awaiting", async () => {
    const harness = createHarness();
    const responsePromise = harness.handler(get());
    await Promise.resolve();
    harness.replaceChild();
    harness.channels[0]?.deliver(RESOURCE);
    expect((await responsePromise).status).toBe(404);
  });

  it("drops the reply when the window navigates to another URL while awaiting", async () => {
    const harness = createHarness();
    const responsePromise = harness.handler(get());
    await Promise.resolve();
    harness.windowUrls.set(WINDOW_ID, "https://example.test/");
    harness.channels[0]?.deliver(RESOURCE);
    expect((await responsePromise).status).toBe(404);
  });

  it("denies on timeout and releases the in-flight slot", async () => {
    vi.useFakeTimers();
    try {
      const harness = createHarness({ timeoutMs: 1_000 });
      const responsePromise = harness.handler(get());
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await responsePromise).status).toBe(404);
      expect(harness.channels[0]?.state.closed).toBe(true);

      const retry = harness.handler(get());
      await vi.advanceTimersByTimeAsync(0);
      harness.channels[1]?.deliver(RESOURCE);
      expect((await retry).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("denies when the host closes the port without replying", async () => {
    const harness = createHarness();
    const responsePromise = harness.handler(get());
    await Promise.resolve();
    harness.channels[0]?.closeRemote();
    expect((await responsePromise).status).toBe(404);
  });

  it("bounds concurrent in-flight requests per window", async () => {
    const harness = createHarness({ maxInFlight: 2 });
    const first = harness.handler(get());
    const second = harness.handler(get());
    await Promise.resolve();
    expect(harness.posted).toHaveLength(2);
    expect((await harness.handler(get())).status).toBe(404);
    harness.channels[0]?.deliver(RESOURCE);
    harness.channels[1]?.deliver(RESOURCE);
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(NATIVE_PLUGIN_PAGE_MAX_IN_FLIGHT).toBeGreaterThan(0);
    expect(NATIVE_PLUGIN_PAGE_RESOURCE_TIMEOUT_MS).toBeGreaterThan(15_000);
  });

  it("never logs the page URL", async () => {
    const harness = createHarness();
    await harness.handler(new Request(PAGE_URL, { method: "POST" }));
    await harness.handler(get(`picode-native-page://window-99/page/3/page-1/${TOKEN}/a.js`));
    const logged = JSON.stringify(harness.warn.mock.calls);
    expect(harness.warn).toHaveBeenCalled();
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain("assets/app.js");
    expect(logged).not.toContain(NATIVE_PLUGIN_PAGE_SCHEME);
  });

  it("narrows frame-src/child-src to previewOrigin only when resource grants allowUntrustedHtmlPreview", async () => {
    const previewOrigin = "http://127.0.0.1:49200";
    const harness = createHarness({ getPreviewOrigin: () => previewOrigin });

    // 未带 allowUntrustedHtmlPreview：严格保持 'none'
    const lockedPromise = harness.handler(get());
    await Promise.resolve();
    harness.channels[0]?.deliver(RESOURCE);
    const lockedRes = await lockedPromise;
    expect(lockedRes.headers.get("Content-Security-Policy")).toContain("frame-src 'none'");
    expect(lockedRes.headers.get("Content-Security-Policy")).toContain("child-src 'none'");

    // 带 allowUntrustedHtmlPreview：仅收窄 frame-src 与 child-src 到 previewOrigin
    const previewPromise = harness.handler(get());
    await Promise.resolve();
    harness.channels[1]?.deliver({ ...RESOURCE, allowUntrustedHtmlPreview: true });
    const previewRes = await previewPromise;
    const csp = previewRes.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain(`frame-src ${previewOrigin}`);
    expect(csp).toContain(`child-src ${previewOrigin}`);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("'unsafe-inline'");

    // 若 previewOrigin 与 appOrigin 同源，仍拒绝放行 frame-src
    const sameAppHarness = createHarness({
      appUrl: DEV_APP_URL,
      getPreviewOrigin: () => new URL(DEV_APP_URL).origin,
    });
    const sameAppPromise = sameAppHarness.handler(get());
    await Promise.resolve();
    sameAppHarness.channels[0]?.deliver({ ...RESOURCE, allowUntrustedHtmlPreview: true });
    const sameAppRes = await sameAppPromise;
    expect(sameAppRes.headers.get("Content-Security-Policy")).toContain("frame-src 'none'");
  });
});

describe("scheme registration", () => {
  it("registers the privileged scheme once without bypass or broad permissions", () => {
    expect(NATIVE_PLUGIN_PAGE_SCHEME).toBe("picode-native-page");
    expect(NATIVE_PLUGIN_PAGE_PRIVILEGED_SCHEME).toEqual({
      scheme: "picode-native-page",
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    });

    const registrations: string[] = [];
    const protocol = {
      handle(scheme: string) {
        registrations.push(scheme);
      },
    };
    const handler = vi.fn(async () => new Response(null, { status: 404 }));
    installNativePluginPageProtocol(protocol, handler);
    installNativePluginPageProtocol(protocol, handler);
    expect(registrations).toEqual([NATIVE_PLUGIN_PAGE_SCHEME]);
  });
});
