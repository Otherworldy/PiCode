import { createServer } from "node:http";
import type {
  HostNativePluginPageResourceRequest,
  ZCodeNativePluginPageResult,
} from "@picode/shared";
import { HostMessageTypes } from "@picode/shared";
import {
  NATIVE_PLUGIN_PAGE_BASE_HEADERS,
  NATIVE_PLUGIN_PAGE_DENIED_CSP,
  NATIVE_PLUGIN_PAGE_MAX_IN_FLIGHT,
  buildNativePluginPageCsp,
  parseNativePluginPageResourcePath,
} from "./nativePluginPageProtocol.js";
import {
  startNativePluginPreviewServer,
  type NativePluginPreviewDelivery,
  type NativePluginPreviewServerHandle,
} from "./nativePluginPreviewServer.js";

interface PageAttachment {
  attachmentId: string;
}

type PageResource = Extract<ZCodeNativePluginPageResult, { status: "resource" }>;

export async function startMobileRemoteNativePluginPages<Link extends PageAttachment>(input: {
  appOrigin: string;
  listenHost: string;
  getAttachment(): Link | undefined;
  getPreviewOrigin?(): string | undefined;
  read(
    attachment: Link,
    request: HostNativePluginPageResourceRequest,
  ): Promise<PageResource | null>;
}) {
  const url = new URL(input.appOrigin);
  if (url.protocol !== "http:" || url.origin !== input.appOrigin)
    throw new Error("Invalid LAN app origin");
  let resourceOrigin: string | undefined;
  let closed = false;
  let inFlight = 0;
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000 }, (req, res) => {
    const deny = () => {
      if (res.destroyed) return;
      res
        .writeHead(404, {
          ...NATIVE_PLUGIN_PAGE_BASE_HEADERS,
          "Content-Security-Policy": NATIVE_PLUGIN_PAGE_DENIED_CSP,
        })
        .end();
    };
    const origin = resourceOrigin;
    const target =
      req.method === "GET" && !req.headers.range && !closed && origin
        ? parseNativePluginPageResourcePath(req.url ?? "")
        : null;
    const link = target && input.getAttachment();
    if (!target || !link || !origin || inFlight >= NATIVE_PLUGIN_PAGE_MAX_IN_FLIGHT) {
      deny();
      return;
    }
    inFlight += 1;
    void (async () => {
      try {
        const resource = await input.read(link, {
          type: HostMessageTypes.NativePluginPageResourceRequest,
          delivery: "mobile",
          attachmentId: link.attachmentId,
          ...target,
        });
        // 接管和关闭立即失效，不等待 Host 异步 detach 赶上在途回执。
        if (!resource || closed || input.getAttachment() !== link || res.destroyed) {
          deny();
          return;
        }
        const bytes = Buffer.from(resource.base64, "base64");
        if (bytes.byteLength !== resource.contentLength) {
          deny();
          return;
        }
        res
          .writeHead(200, {
            ...NATIVE_PLUGIN_PAGE_BASE_HEADERS,
            "Content-Security-Policy": buildNativePluginPageCsp(
              origin,
              input.appOrigin,
              resource.allowUntrustedHtmlPreview
                ? { previewOrigin: input.getPreviewOrigin?.() }
                : undefined,
            ),
            "Content-Type": resource.contentType,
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
    throw new Error("LAN page listener has no port");
  }
  url.port = String(address.port);
  resourceOrigin = url.origin;
  return {
    origin: resourceOrigin,
    port: address.port,
    isListening: () => !closed && server.listening,
    close,
  };
}

export async function startMobileNativePluginServers<
  Host,
  Link extends PageAttachment & { host: Host },
>(input: {
  sessionUrl: string;
  listenHost: string;
  logger: { warn(...args: unknown[]): void };
  isSessionActive(): boolean;
  getAttachment(): Link | undefined;
  readNativePluginPage(
    host: Host,
    request: HostNativePluginPageResourceRequest,
  ): Promise<PageResource | null>;
  readNativePluginPreview?: (
    host: Host,
    request: HostNativePluginPageResourceRequest,
  ) => Promise<NativePluginPreviewDelivery | null>;
}): Promise<{
  nativePages?: Awaited<ReturnType<typeof startMobileRemoteNativePluginPages<Link>>>;
  nativePreview?: NativePluginPreviewServerHandle;
}> {
  let nativePages:
    | Awaited<ReturnType<typeof startMobileRemoteNativePluginPages<Link>>>
    | undefined;
  let nativePreview: NativePluginPreviewServerHandle | undefined;
  try {
    const appOrigin = new URL(input.sessionUrl).origin;
    const pages = await startMobileRemoteNativePluginPages({
      appOrigin,
      listenHost: input.listenHost,
      getAttachment: input.getAttachment,
      getPreviewOrigin: () => (nativePreview?.isListening() ? nativePreview.origin : undefined),
      read: (phone, request) => input.readNativePluginPage(phone.host, request),
    });
    if (!input.isSessionActive()) {
      pages.close();
      return {};
    }
    nativePages = pages;

    const readPreview = input.readNativePluginPreview;
    if (readPreview && input.isSessionActive()) {
      try {
        const preview = await startNativePluginPreviewServer({
          mode: "mobile",
          listenHost: input.listenHost,
          publicOriginBase: appOrigin,
          resolve(target) {
            const phone = input.getAttachment();
            if (!phone) return null;
            return {
              read: () =>
                readPreview(phone.host, {
                  type: HostMessageTypes.NativePluginPageResourceRequest,
                  delivery: "mobile",
                  attachmentId: phone.attachmentId,
                  generation: target.generation,
                  request: target.request,
                }),
              isStillValid: () => input.getAttachment() === phone,
            };
          },
        });
        if (input.isSessionActive()) nativePreview = preview;
        else preview.close();
      } catch {
        input.logger.warn("[mobile-remote] native plugin preview listener unavailable");
      }
    }
  } catch {
    input.logger.warn("[mobile-remote] native plugin page listener unavailable");
  }
  return { nativePages, nativePreview };
}
