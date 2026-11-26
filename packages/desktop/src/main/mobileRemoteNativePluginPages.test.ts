import { expect, it, vi } from "vitest";
import {
  startMobileNativePluginServers,
  startMobileRemoteNativePluginPages,
} from "./mobileRemoteNativePluginPages.js";

const appOrigin = "http://127.0.0.1:47380";
const path = `/page/2/page-one/${"A".repeat(43)}/ui/page.js`;
const resource = {
  status: "resource",
  contentType: "text/javascript; charset=utf-8",
  contentLength: 1,
  base64: "eA==",
} as const;

it("serves only resource requests for the current attachment and drops a late reply after takeover", async () => {
  const first = { attachmentId: "mobile-first", postMessage() {} };
  const next = { ...first, attachmentId: "mobile-next" };
  let current: typeof first | undefined = undefined;
  const read = vi.fn(async () => resource);
  const pages = await startMobileRemoteNativePluginPages({
    appOrigin,
    listenHost: "127.0.0.1",
    getAttachment: () => current,
    read,
  });
  try {
    await expect(fetch(`${pages.origin}${path}`).then((r) => r.status)).resolves.toBe(404);
    expect(read).not.toHaveBeenCalled();
    current = first;
    await expect(
      fetch(`${pages.origin}/api/mobile-remote/workspaces`).then((r) => r.status),
    ).resolves.toBe(404);
    await expect(
      fetch(`${pages.origin}${path}`, { headers: { Range: "bytes=0-1" } }).then((r) => r.status),
    ).resolves.toBe(404);
    expect(read).not.toHaveBeenCalled();
    const response = await fetch(`${pages.origin}${path}`, { headers: { Origin: "null" } });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("x");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("null");
    expect(response.headers.get("Content-Security-Policy")).toContain(
      `frame-ancestors ${appOrigin}`,
    );
    expect(read).toHaveBeenCalledWith(
      first,
      expect.objectContaining({
        delivery: "mobile",
        attachmentId: first.attachmentId,
        generation: 2,
      }),
    );
    const started = Promise.withResolvers<void>();
    const wait = Promise.withResolvers<typeof resource>();
    read.mockImplementationOnce(() => {
      started.resolve();
      return wait.promise;
    });
    const startedBeforeTakeover = fetch(`${pages.origin}${path}`);
    await started.promise;
    current = next;
    wait.resolve(resource);
    const retired = await startedBeforeTakeover;
    expect(retired.status).toBe(404);
    expect(await retired.text()).toBe("");
  } finally {
    pages.close();
  }
  await expect(fetch(`${pages.origin}${path}`)).rejects.toThrow();
});

it("starts mobile page + preview servers together and narrows frame-src only for authorized pages", async () => {
  const link = { attachmentId: "mobile-preview", host: "host-1" };
  const previewDoc = "<!doctype html><html><body>mobile-preview</body></html>";
  const previewBytes = Buffer.from(previewDoc, "utf8");
  const servers = await startMobileNativePluginServers({
    sessionUrl: `${appOrigin}/?pair=secret`,
    listenHost: "127.0.0.1",
    logger: { warn: () => undefined },
    isSessionActive: () => true,
    getAttachment: () => link,
    readNativePluginPage: async () => ({
      ...resource,
      allowUntrustedHtmlPreview: true,
    }),
    readNativePluginPreview: async () => ({
      status: "resource",
      contentType: "text/html; charset=utf-8",
      contentLength: previewBytes.byteLength,
      base64: previewBytes.toString("base64"),
    }),
  });
  try {
    expect(servers.nativePages?.isListening()).toBe(true);
    expect(servers.nativePreview?.isListening()).toBe(true);
    const pageRes = await fetch(`${servers.nativePages!.origin}${path}`);
    expect(pageRes.status).toBe(200);
    const csp = pageRes.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain(`frame-src ${servers.nativePreview!.origin}`);
    expect(csp).toContain(`child-src ${servers.nativePreview!.origin}`);

    const previewRes = await fetch(
      `${servers.nativePreview!.origin}/preview/mobile/2/page-one/${"P".repeat(43)}/doc`,
    );
    expect(previewRes.status).toBe(200);
    expect(await previewRes.text()).toBe(previewDoc);
    expect(previewRes.headers.get("Content-Security-Policy")).toContain("connect-src 'none'");
  } finally {
    servers.nativePages?.close();
    servers.nativePreview?.close();
  }
});
