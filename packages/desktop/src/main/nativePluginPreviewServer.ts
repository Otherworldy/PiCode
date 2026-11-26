import { createServer } from "node:http";
import {
  zcodeNativePluginPageReadPreviewSchema,
  type ZCodeNativePluginPageReadPreview,
  type ZCodeNativePluginPageResult,
} from "@picode/shared";
import {
  NATIVE_PLUGIN_PAGE_DENIED_CSP,
  NATIVE_PLUGIN_PAGE_MAX_IN_FLIGHT,
} from "./nativePluginPageProtocol.js";

/**
 * 原生插件受控不可信 HTML 预览服务器（桌面与配对手机 Web 共用）。
 *
 * 独立第三 HTTP Origin：
 * - Desktop 仅绑定 `127.0.0.1:0`（不触及公网、不新增 App 级自定义 scheme）；
 * - Mobile 绑定配对 `listenHost:0`。
 * 字节与生命周期完全归 CLI Host 所有；这里只做路径校验、转发与严格离线自包含响应头封装。
 */

export const NATIVE_PLUGIN_PREVIEW_GONE_PATH = "/preview/gone.js";
const NATIVE_PLUGIN_PREVIEW_MAX_URL_CHARS = 4_096;
const WINDOW_SCOPE = /^window-([1-9]\d{0,8})$/;
const GENERATION_SEGMENT = /^[1-9]\d{0,8}$/;
const CONTROL_CHARS = /\p{Cc}/u;

export const NATIVE_PLUGIN_PREVIEW_GONE_JS =
  'try{window.parent.postMessage({type:"plannotator-frame-gone"},"*");}catch{}\n';

const PREVIEW_BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

export type NativePluginPreviewDelivery =
  | Extract<ZCodeNativePluginPageResult, { status: "resource" }>
  | Extract<ZCodeNativePluginPageResult, { status: "previewGone" }>;

export type ParsedNativePluginPreviewPath =
  | { kind: "gone-js" }
  | {
      kind: "preview";
      webContentsId?: number;
      generation: number;
      request: ZCodeNativePluginPageReadPreview;
    };

/**
 * 严格离线自包含预览文档 CSP：
 * - 头级 `sandbox allow-scripts allow-modals` 强制不透明 origin（绝不含 `allow-same-origin`）；
 * - 禁止所有外网 `https:` 图片/字体/样式/脚本与 `connect-src`，防止批注文本经 URL 外泄；
 * - 仅允许 `<previewOrigin>` 加载白名单桥脚本，绝不将插件包 `<frameOrigin>` 放入预览 CSP；
 * - 不设 `frame-ancestors` / `X-Frame-Options`（外层插件页本身为不透明 origin，由 256-bit 短生命周期令牌与头级 sandbox 兜底）。
 */
export function buildNativePluginPreviewCsp(previewOrigin: string): string {
  return [
    "sandbox allow-scripts allow-modals",
    "default-src 'none'",
    `script-src 'unsafe-inline' ${previewOrigin} data: blob:`,
    "style-src 'unsafe-inline' data:",
    "img-src data: blob:",
    "font-src data:",
    "media-src data: blob:",
    "connect-src 'none'",
    "worker-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export function buildNativePluginPreviewGoneCsp(previewOrigin: string): string {
  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src ${previewOrigin}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export const NATIVE_PLUGIN_PREVIEW_GONE_HTML =
  '<!doctype html><meta charset="utf-8"><script src="/preview/gone.js"></script>\n';

function decodeSegments(pathname: string): string[] | null {
  if (!pathname.startsWith("/")) return null;
  const segments: string[] = [];
  for (const raw of pathname.slice(1).split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (
      decoded.length === 0 ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      CONTROL_CHARS.test(decoded)
    ) {
      return null;
    }
    segments.push(decoded);
  }
  return segments;
}

/**
 * 解析预览路径：
 * - Desktop: `/preview/window-<wcId>/<gen>/<instanceId>/<token>/(doc|bridge.js)`
 * - Mobile:  `/preview/mobile/<gen>/<instanceId>/<token>/(doc|bridge.js)`
 * 仅 `doc` 允许携带查询串（供 HtmlViewer `?__pnk=...` / `?variant=...` 链接守卫与导航使用）；
 * `bridge.js` 与 `gone.js` 均禁止查询串。
 */
export function parseNativePluginPreviewPath(
  rawUrl: string,
  mode: "desktop" | "mobile",
): ParsedNativePluginPreviewPath | null {
  if (rawUrl.length > NATIVE_PLUGIN_PREVIEW_MAX_URL_CHARS) return null;
  let url: URL;
  try {
    url = new URL(rawUrl, "http://localhost");
  } catch {
    return null;
  }
  if (url.pathname === NATIVE_PLUGIN_PREVIEW_GONE_PATH) {
    return url.search || url.hash ? null : { kind: "gone-js" };
  }
  const segments = decodeSegments(url.pathname);
  if (!segments || segments.length !== 6) return null;
  const [prefix, scope, generation, instanceId, token, tail] = segments;
  if (prefix !== "preview" || !generation || !GENERATION_SEGMENT.test(generation)) return null;

  let webContentsId: number | undefined;
  if (mode === "desktop") {
    const match = scope ? WINDOW_SCOPE.exec(scope) : null;
    if (!match) return null;
    webContentsId = Number(match[1]);
  } else if (scope !== "mobile") {
    return null;
  }

  let asset: "doc" | "bridge";
  if (tail === "doc") {
    asset = "doc";
  } else if (tail === "bridge.js") {
    if (url.search) return null;
    asset = "bridge";
  } else {
    return null;
  }

  const parsed = zcodeNativePluginPageReadPreviewSchema.safeParse({
    kind: "readPreview",
    instanceId,
    token,
    asset,
  });
  if (!parsed.success) return null;
  return {
    kind: "preview",
    ...(webContentsId === undefined ? {} : { webContentsId }),
    generation: Number(generation),
    request: parsed.data,
  };
}

export interface NativePluginPreviewServerHandle {
  origin: string;
  port: number;
  isListening(): boolean;
  close(): void;
}

export async function startNativePluginPreviewServer(input: {
  mode: "desktop" | "mobile";
  listenHost: string;
  publicOriginBase: string;
  resolve(target: Extract<ParsedNativePluginPreviewPath, { kind: "preview" }>): {
    read(): Promise<NativePluginPreviewDelivery | null>;
    isStillValid(): boolean;
  } | null;
}): Promise<NativePluginPreviewServerHandle> {
  const baseUrl = new URL(input.publicOriginBase);
  if (baseUrl.protocol !== "http:") {
    throw new Error("Invalid preview server origin base");
  }
  let previewOrigin: string | undefined;
  let closed = false;
  let inFlight = 0;

  const goneJsBytes = Buffer.from(NATIVE_PLUGIN_PREVIEW_GONE_JS, "utf8");
  const goneHtmlBytes = Buffer.from(NATIVE_PLUGIN_PREVIEW_GONE_HTML, "utf8");

  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000 }, (req, res) => {
    const deny = () => {
      if (res.destroyed) return;
      res
        .writeHead(404, {
          ...PREVIEW_BASE_HEADERS,
          "Content-Security-Policy": NATIVE_PLUGIN_PAGE_DENIED_CSP,
        })
        .end();
    };
    const sendGoneHtml = (origin: string) => {
      if (res.destroyed) return;
      res
        .writeHead(200, {
          ...PREVIEW_BASE_HEADERS,
          "Content-Security-Policy": buildNativePluginPreviewGoneCsp(origin),
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": goneHtmlBytes.byteLength,
        })
        .end(goneHtmlBytes);
    };

    const origin = previewOrigin;
    if (req.method !== "GET" || req.headers.range || closed || !origin) {
      deny();
      return;
    }
    const target = parseNativePluginPreviewPath(req.url ?? "", input.mode);
    if (!target) {
      deny();
      return;
    }
    if (target.kind === "gone-js") {
      res
        .writeHead(200, {
          ...PREVIEW_BASE_HEADERS,
          "Cross-Origin-Resource-Policy": "cross-origin",
          "Content-Security-Policy": NATIVE_PLUGIN_PAGE_DENIED_CSP,
          "Content-Type": "text/javascript; charset=utf-8",
          "Content-Length": goneJsBytes.byteLength,
        })
        .end(goneJsBytes);
      return;
    }

    const resolved = input.resolve(target);
    if (!resolved) {
      if (target.request.asset === "doc") sendGoneHtml(origin);
      else deny();
      return;
    }
    if (inFlight >= NATIVE_PLUGIN_PAGE_MAX_IN_FLIGHT) {
      deny();
      return;
    }
    inFlight += 1;
    void (async () => {
      try {
        const delivery = await resolved.read();
        if (closed || !resolved.isStillValid() || res.destroyed) {
          deny();
          return;
        }
        if (!delivery) {
          deny();
          return;
        }
        if (delivery.status === "previewGone") {
          if (target.request.asset === "doc") sendGoneHtml(origin);
          else deny();
          return;
        }
        const bytes = Buffer.from(delivery.base64, "base64");
        if (bytes.byteLength !== delivery.contentLength) {
          deny();
          return;
        }
        if (target.request.asset === "bridge") {
          res
            .writeHead(200, {
              ...PREVIEW_BASE_HEADERS,
              "Cross-Origin-Resource-Policy": "cross-origin",
              "Content-Security-Policy": NATIVE_PLUGIN_PAGE_DENIED_CSP,
              "Content-Type": "text/javascript; charset=utf-8",
              "Content-Length": bytes.byteLength,
            })
            .end(bytes);
          return;
        }
        res
          .writeHead(200, {
            ...PREVIEW_BASE_HEADERS,
            "Content-Security-Policy": buildNativePluginPreviewCsp(origin),
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": bytes.byteLength,
          })
          .end(bytes);
      } catch {
        if (!res.headersSent) deny();
        else res.destroy();
      } finally {
        inFlight -= 1;
      }
    })();
  });
  server.maxConnections = 32;

  const close = () => {
    if (closed) return;
    closed = true;
    server.close();
    server.closeAllConnections();
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, input.listenHost, () => {
      server.off("error", reject);
      server.on("error", close);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    close();
    throw new Error("Preview listener has no port");
  }
  baseUrl.port = String(address.port);
  previewOrigin = baseUrl.origin;

  return {
    origin: previewOrigin,
    port: address.port,
    isListening: () => !closed && server.listening,
    close,
  };
}
