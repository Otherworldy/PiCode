import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { type MessagePortLike } from "@picode/rpc";
import {
  HostMessageTypes,
  type HostNativePluginPageResourceRequest,
  type ZCodeNativePluginPageResult,
  MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE,
  resolveMobileRemoteListenPort,
  type MobileRemoteFirewallState,
  type MobileRemotePairingStatus,
  type MobileRemoteWorkspaceListItem,
  type WindowWorkspaceCatalogEntry,
} from "@picode/shared";
import {
  bridgeMobileRemoteRpc,
  listMobileRemoteWorkspaces,
  mobileRemoteTokensMatch,
  readMobileRemoteToken,
  selectLanIPv4,
  sendMobileRemoteJson as sendJson,
  sendMobileRemotePairCookieRedirect,
  sendMobileRemotePairingExpired,
  wantsMobileRemoteHtml,
} from "./mobileRemoteTransport.js";

import { startMobileRemoteNativePluginPages } from "./mobileRemoteNativePluginPages.js";
import { serveMobileRemoteStatic } from "./mobileRemoteStaticWeb.js";

export { selectLanIPv4 } from "./mobileRemoteTransport.js";
export {
  MOBILE_REMOTE_PACKAGED_WEB_DIR,
  mobileRemoteWebRootCandidates,
} from "./mobileRemoteStaticWeb.js";

export interface MobileRemoteHostPort {
  postMessage(message: unknown, transfer?: readonly unknown[]): void;
}

export interface MobileRemoteWindowBinding {
  id: number;
  webContentsId: number;
  onClosed(listener: () => void): void;
}

export interface MobileRemoteRemoteAttachment {
  port: MessagePortLike;
  attachmentId: string;
}

interface MobileRemotePairingControllerOptions {
  logger: { info(...args: unknown[]): void; warn(...args: unknown[]): void };
  selectAddress?: () => string | null | Promise<string | null>;
  ensureFirewall?: (
    port: number,
    pagePort?: number,
  ) => Promise<MobileRemoteFirewallState | undefined>;
  listenHost?: string;
  resolveWebRoot?: () => string | null;
  getHost(webContentsId: number): MobileRemoteHostPort | undefined;
  attachRemote(params: {
    windowId: number;
    remoteSessionId: string;
    workspacePath: string;
    workspaceIdentity: string;
    workspaceKey: string;
    clientMode: "web-remote-replayable";
  }): MobileRemoteRemoteAttachment;
  createChannel(): { port1: MessagePortLike; port2: unknown };
  readNativePluginPage?(
    host: MobileRemoteHostPort,
    request: HostNativePluginPageResourceRequest,
  ): Promise<Extract<ZCodeNativePluginPageResult, { status: "resource" }> | null>;
  resolveWindow(windowId: number): MobileRemoteWindowBinding | null;
}

interface PhoneLink {
  generation: number;
  attachmentId: string;
  host: MobileRemoteHostPort;
  local: boolean;
  /** 不传关闭码就是普通关闭（如配对停止）；替换旧手机时必须传接管码。 */
  dispose(closeCode?: number): void;
}

interface PairingSession {
  windowId: number;
  token: string;
  url: string;
  server: ReturnType<typeof createServer>;
  nativePages?: Awaited<ReturnType<typeof startMobileRemoteNativePluginPages>>;
  nativePagesReady?: boolean;
  phone: PhoneLink | null;
  phoneGeneration: number;
  closePhone(closeCode?: number): void;
}

export function createMobileRemotePairingController(options: MobileRemotePairingControllerOptions) {
  const sessions = new Map<number, PairingSession>();
  const catalogs = new Map<number, WindowWorkspaceCatalogEntry[]>();
  const closeHooks = new Set<number>();
  const selectAddress = options.selectAddress ?? selectLanIPv4;
  const listenHost = options.listenHost ?? "0.0.0.0";
  const logger = options.logger;

  function watchClose(windowId: number): void {
    if (closeHooks.has(windowId)) return;
    closeHooks.add(windowId);
    options.resolveWindow(windowId)?.onClosed(() => {
      closeHooks.delete(windowId);
      stop(windowId);
    });
  }

  function workspacesFor(windowId: number): MobileRemoteWorkspaceListItem[] {
    return listMobileRemoteWorkspaces(catalogs.get(windowId) ?? []);
  }

  async function handleHttp(
    session: PairingSession,
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ) {
    if (request.method !== "GET") {
      sendJson(response, 405, { error: "method not allowed" });
      return;
    }
    if (url.pathname === "/" && url.searchParams.get("pair")) {
      sendMobileRemotePairCookieRedirect(response, session.token);
      return;
    }
    if (url.pathname === "/api/mobile-remote/native-plugin-page-origin") {
      const pages = session.nativePages;
      const origin = session.nativePagesReady && pages?.isListening() && pages.origin;
      if (!origin || !session.phone?.local) sendJson(response, 404, { error: "unavailable" });
      else sendJson(response, 200, { origin });
      return;
    }
    if (url.pathname === "/api/mobile-remote/workspaces") {
      sendJson(response, 200, { workspaces: workspacesFor(session.windowId) });
      return;
    }
    const served = await serveMobileRemoteStatic(
      response,
      options.resolveWebRoot?.() ?? null,
      url.pathname,
    );
    if (served) return;
    if (url.pathname === "/mobile" || url.pathname === "/") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(
        "<!doctype html><meta charset=utf-8><title>PiCode</title><p>手机页面还没有构建。先在仓库里构建 Web 后再扫码。</p>",
      );
      return;
    }
    response.writeHead(404, { "Cache-Control": "no-store" });
    response.end();
  }

  function detachAttachment(host: MobileRemoteHostPort, attachmentId: string): void {
    try {
      host.postMessage({ type: HostMessageTypes.DetachServicePort, attachmentId });
    } catch (error) {
      logger.warn("[mobile-remote] detach failed", {
        attachmentId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function attachPhone(session: PairingSession, ws: WebSocket, workspaceKey: string): void {
    const windowBinding = options.resolveWindow(session.windowId);
    const workspace = workspaceKey
      ? workspacesFor(session.windowId).find((item) => item.workspaceKey === workspaceKey)
      : undefined;
    // 不带 workspaceKey 时挂本地 Host，手机可以在已有界面里切换本地工作区。
    if (!windowBinding || (workspaceKey && !workspace)) {
      ws.close(4404, "workspace unavailable");
      return;
    }
    const host = options.getHost(windowBinding.webContentsId);
    if (!host) {
      ws.close(1011, "host unavailable");
      return;
    }
    // 先建后换：准备期间不碰旧手机。以前先关旧 socket 再建新附件，新附件一旦建立失败，
    // 旧设备收到接管码判定 superseded 不再重试，新设备拿 1011 退出，两台同时掉线。
    const attachmentId = randomBytes(16).toString("hex");
    let port: MessagePortLike | null = null;
    // 只记录真正交付给该窗口 Host 的附件：交付失败时不能凭 id 去摘一个不存在的附件。
    let deliveredId: string | null = null;
    let bridge: { dispose(): void };
    try {
      if (workspace?.kind === "remote") {
        const workspaceIdentity = workspace.workspaceIdentity?.trim() || workspace.workspacePath;
        const attached = options.attachRemote({
          windowId: session.windowId,
          remoteSessionId: workspace.remoteSessionId ?? "",
          workspacePath: workspace.workspacePath,
          workspaceIdentity,
          workspaceKey: workspaceIdentity,
          clientMode: "web-remote-replayable",
        });
        port = attached.port;
        deliveredId = attached.attachmentId;
      } else {
        const channel = options.createChannel();
        port = channel.port1;
        host.postMessage(
          {
            type: HostMessageTypes.AttachServicePort,
            requestId: randomBytes(16).toString("hex"),
            attachmentId,
            clientMode: "web-remote-replayable",
            scope: { kind: "local" },
          },
          [channel.port2],
        );
        deliveredId = attachmentId;
      }
      bridge = bridgeMobileRemoteRpc(port, ws);
    } catch (error) {
      // 失败只回收本端确切的资源：关掉刚建的端口，已交付的附件按刚生成的 id 摘一次。
      // attachRemote 抛错时没有任何交付，不摘除，也不猜远端会话内部状态、不碰旧手机。
      if (deliveredId) detachAttachment(host, deliveredId);
      port?.close();
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("[mobile-remote] attach failed", { windowId: session.windowId, message });
      ws.close(1011, "workspace unavailable");
      return;
    }

    // 同步交接 Main 的唯一当前链接；Host 仍分别处理新附件登记与旧附件摘除。
    // 旧 socket 迟到的 close 由 generation 拦住。
    const generation = ++session.phoneGeneration;
    const link: PhoneLink = {
      generation,
      attachmentId: deliveredId ?? attachmentId,
      host,
      local: workspace?.kind !== "remote",
      dispose(closeCode) {
        // 先带码关 socket：bridge.dispose() 让挂起 RPC fail-closed，它之后的任何关闭动作
        // 都只会发出无码关闭，对端会当成网络抖动继续重连。
        if (closeCode === undefined) ws.close();
        else ws.close(closeCode, "superseded");
        bridge.dispose();
        detachAttachment(this.host, this.attachmentId);
      },
    };
    session.closePhone(MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE);
    session.phone = link;
    ws.once("close", () => {
      bridge.dispose();
      if (session.phone?.generation !== generation) return;
      detachAttachment(link.host, link.attachmentId);
      session.phone = null;
    });
  }

  function stop(windowId: number): void {
    const session = sessions.get(windowId);
    if (!session) return;
    sessions.delete(windowId);
    session.closePhone();
    session.nativePages?.close();
    session.server.closeAllConnections?.();
    session.server.close();
    logger.info(`[mobile-remote] pairing stopped windowId=${windowId}`);
  }

  async function firewallFor(
    session: PairingSession,
  ): Promise<MobileRemoteFirewallState | undefined> {
    const listened = session.server.address();
    const port = listened && typeof listened === "object" ? listened.port : null;
    if (!port) return undefined;
    const pages = session.nativePages;
    const pagePort = pages?.isListening() ? pages.port : undefined;
    const ensure = options.ensureFirewall;
    const state = await ensure?.(port, pagePort).catch(() => "blocked" as const);
    if (sessions.get(session.windowId) !== session || !pages) return state;
    session.nativePagesReady = state !== "blocked" && pages.isListening();
    if (session.nativePagesReady) return state;
    delete session.nativePages;
    pages.close();
    return pagePort === undefined ? state : ensure?.(port).catch(() => "blocked" as const);
  }

  async function start(
    windowId: number,
    requestedPort?: unknown,
  ): Promise<MobileRemotePairingStatus> {
    const port = resolveMobileRemoteListenPort(requestedPort);
    if (port == null) return { status: "unavailable", reason: "invalid-port" };
    const existing = sessions.get(windowId);
    if (existing) {
      const listened = existing.server.address();
      const current = listened && typeof listened === "object" ? listened.port : null;
      if (current === port) {
        const firewall = await firewallFor(existing);
        return { status: "ready", url: existing.url, ...(firewall ? { firewall } : {}) };
      }
    }
    const address = await selectAddress();
    if (!address || address === "127.0.0.1" || address === "::1") {
      return { status: "unavailable", reason: "no-lan-address" };
    }
    if (existing) stop(windowId);
    const token = randomBytes(32).toString("base64url");
    const session: PairingSession = {
      windowId,
      token,
      url: "",
      server: undefined as unknown as PairingSession["server"],
      phone: null,
      phoneGeneration: 0,
      closePhone(closeCode) {
        const phone = this.phone;
        this.phone = null;
        phone?.dispose(closeCode);
      },
    };
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const session = sessions.get(windowId);
      const presented = readMobileRemoteToken(request, url);
      if (!session || !presented || !mobileRemoteTokensMatch(session.token, presented)) {
        if (wantsMobileRemoteHtml(request)) sendMobileRemotePairingExpired(response, request);
        else sendJson(response, 401, { error: "unauthorized" });
        return;
      }
      void handleHttp(session, request, response, url).catch((error) => {
        logger.warn("[mobile-remote] http failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        if (!response.headersSent) sendJson(response, 500, { error: "unavailable" });
      });
    });
    const sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const session = sessions.get(windowId);
      const presented = readMobileRemoteToken(request, url);
      if (
        !session ||
        url.pathname !== "/ws" ||
        !presented ||
        !mobileRemoteTokensMatch(session.token, presented)
      ) {
        socket.destroy();
        return;
      }
      const workspaceKey = url.searchParams.get("workspaceKey")?.trim() ?? "";
      sockets.handleUpgrade(request, socket, head, (ws) => {
        attachPhone(session, ws, workspaceKey);
      });
    });
    session.server = server;
    sessions.set(windowId, session);
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);
        server.listen(port, listenHost, () => {
          server.off("error", onError);
          resolve();
        });
      });
    } catch (error) {
      sessions.delete(windowId);
      server.close();
      if ((error as NodeJS.ErrnoException | null)?.code === "EADDRINUSE")
        return { status: "unavailable", reason: "port-in-use" };
      throw error;
    }
    const listened = server.address() as AddressInfo;
    session.url = `http://${address}:${listened.port}/?pair=${encodeURIComponent(token)}`;
    watchClose(windowId);
    const readNativePluginPage = options.readNativePluginPage;
    if (readNativePluginPage) {
      try {
        const nativePages = await startMobileRemoteNativePluginPages({
          appOrigin: new URL(session.url).origin,
          listenHost,
          getAttachment() {
            const binding = options.resolveWindow(windowId);
            const phone = session.phone;
            return sessions.get(windowId) === session &&
              session.nativePagesReady &&
              phone?.local &&
              binding &&
              options.getHost(binding.webContentsId) === phone.host
              ? phone
              : undefined;
          },
          read: (phone, request) => readNativePluginPage(phone.host, request),
        });
        if (sessions.get(windowId) === session) session.nativePages = nativePages;
        else nativePages.close();
      } catch {
        logger.warn("[mobile-remote] native plugin page listener unavailable");
      }
    }
    logger.info(`[mobile-remote] pairing listening windowId=${windowId} port=${listened.port}`);
    const firewall = await firewallFor(session);
    return { status: "ready", url: session.url, ...(firewall ? { firewall } : {}) };
  }

  return {
    start,
    stop,
    stopAll() {
      for (const windowId of Array.from(sessions.keys())) stop(windowId);
    },
    setCatalog(windowId: number, entries: WindowWorkspaceCatalogEntry[]) {
      catalogs.set(windowId, entries);
    },
    clearCatalog(windowId: number) {
      catalogs.delete(windowId);
    },
  };
}
