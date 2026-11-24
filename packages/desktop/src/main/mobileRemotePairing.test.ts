import type { NetworkInterfaceInfo } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  HostMessageTypes,
  MOBILE_REMOTE_DEFAULT_PORT,
  MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE,
} from "@picode/shared";
import { isLocalDesktopAttachment } from "@picode/services";
import { join } from "node:path";
import {
  createMobileRemotePairingController,
  mobileRemoteWebRootCandidates,
  selectLanIPv4,
  type MobileRemoteHostPort,
} from "./mobileRemotePairing.js";

const controllers: Array<{ stopAll(): void }> = [];

afterEach(() => {
  for (const controller of controllers) controller.stopAll();
  controllers.length = 0;
});

function ipv4(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    family: "IPv4",
    internal,
    netmask: "255.255.255.0",
    mac: "00:00:00:00:00:00",
    cidr: null,
  };
}

function fakePort() {
  return {
    addEventListener() {},
    removeEventListener() {},
    postMessage() {},
    start() {},
    close() {},
  };
}

function opened(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("waitFor timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("selectLanIPv4", () => {
  it("skips loopback and link-local addresses", () => {
    expect(
      selectLanIPv4({
        lo: [ipv4("127.0.0.1", true)],
        link: [ipv4("169.254.1.1")],
        lan: [ipv4("192.168.1.20")],
      }),
    ).toBe("192.168.1.20");
  });

  it("returns null when the machine has no LAN address", () => {
    expect(selectLanIPv4({ lo: [ipv4("127.0.0.1", true)] })).toBeNull();
  });
});

describe("mobile remote web root", () => {
  it("reads the packaged page before the repository dist", () => {
    expect(
      mobileRemoteWebRootCandidates({
        override: "override",
        packagedRoot: join("resources", "mobile-web"),
        appPath: "app.asar",
      }),
    ).toEqual([
      "override",
      join("resources", "mobile-web"),
      join("app.asar", "../web/dist"),
      join("app.asar", "web-dist"),
    ]);
  });

  it("does not invent a packaged directory for a development app", () => {
    expect(
      mobileRemoteWebRootCandidates({
        appPath: join("packages", "desktop"),
      }),
    ).toEqual([
      join("packages", "desktop", "../web/dist"),
      join("packages", "desktop", "web-dist"),
    ]);
  });
});

describe("mobile remote pairing", () => {
  it("rejects the old token after disconnect and does not spawn another host", async () => {
    const host: MobileRemoteHostPort & { messages: unknown[] } = {
      messages: [],
      postMessage(message) {
        this.messages.push(message);
      },
    };
    const hosts = new Set<MobileRemoteHostPort>();
    const remoteAttaches: Array<{ clientMode: string }> = [];
    const unavailable = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => null,
      listenHost: "127.0.0.1",
      getHost: () => host,
      attachRemote: () => {
        throw new Error("should not attach");
      },
      createChannel: () => ({ port1: fakePort(), port2: {} }),
      resolveWindow: () => ({ id: 7, webContentsId: 8, onClosed() {} }),
    });
    controllers.push(unavailable);
    expect(await unavailable.start(7)).toEqual({ status: "unavailable", reason: "no-lan-address" });

    const firewallPorts: number[][] = [];
    let allowPagePort = true;
    const ready = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => "192.168.1.20",
      listenHost: "127.0.0.1",
      readNativePluginPage: async () => null,
      ensureFirewall: async (port, pagePort) => {
        firewallPorts.push(pagePort === undefined ? [port] : [port, pagePort]);
        return allowPagePort || pagePort === undefined ? "allowed" : "blocked";
      },
      getHost() {
        hosts.add(host);
        return host;
      },
      attachRemote(params) {
        remoteAttaches.push(params);
        return { port: fakePort(), attachmentId: "remote-attachment" };
      },
      createChannel: () => ({ port1: fakePort(), port2: { transferred: true } }),
      resolveWindow: () => ({ id: 7, webContentsId: 8, onClosed() {} }),
    });
    controllers.push(ready);
    ready.setCatalog(7, [
      { workspacePath: "D:/local", label: "local" },
      {
        workspacePath: "/remote/repo",
        workspaceIdentity: "ssh://example/repo",
        remoteSessionId: "session-1",
        label: "remote",
      },
    ]);
    const started = await ready.start(7);
    expect(started.status).toBe("ready");
    if (started.status !== "ready") return;
    const url = new URL(started.url);
    expect(url.hostname).toBe("192.168.1.20");
    expect(url.hostname).not.toBe("127.0.0.1");
    expect(url.port).toBe(String(MOBILE_REMOTE_DEFAULT_PORT));
    const appPort = Number(url.port);
    const pagePort = firewallPorts[0]?.[1];
    expect(pagePort).toBeTypeOf("number");
    expect(pagePort).not.toBe(appPort);
    expect(firewallPorts).toEqual([[appPort, pagePort]]);
    expect(await ready.start(7)).toMatchObject({ status: "ready", firewall: "allowed" });
    expect(firewallPorts).toEqual([
      [appPort, pagePort],
      [appPort, pagePort],
    ]);
    const token = url.searchParams.get("pair");
    expect(token).toBeTruthy();
    const endpoint = `http://127.0.0.1:${url.port}`;
    const pageDiscovery = `${endpoint}/api/mobile-remote/native-plugin-page-origin`;
    const authenticatedDiscovery = `${pageDiscovery}?pair=${token}`;
    expect((await fetch(pageDiscovery)).status).toBe(401);
    expect((await fetch(authenticatedDiscovery)).status).toBe(404);
    const listed = await fetch(`${endpoint}/api/mobile-remote/workspaces?pair=${token}`);
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      workspaces: Array<{ workspaceKey: string; remoteSessionId?: string }>;
    };
    expect(body.workspaces.map((item) => item.workspaceKey)).toEqual([
      "D:/local",
      "ssh://example/repo",
    ]);

    const first = new WebSocket(
      `ws://127.0.0.1:${url.port}/ws?pair=${encodeURIComponent(token ?? "")}&workspaceKey=${encodeURIComponent("D:/local")}`,
    );
    await opened(first);
    const discovered = await fetch(authenticatedDiscovery);
    expect(discovered.status).toBe(200);
    expect(await discovered.json()).toEqual({ origin: `http://${url.hostname}:${pagePort}` });

    allowPagePort = false;
    expect(await ready.start(7)).toMatchObject({ status: "ready", firewall: "allowed" });
    expect(firewallPorts.slice(-2)).toEqual([[appPort, pagePort], [appPort]]);
    expect((await fetch(authenticatedDiscovery)).status).toBe(404);
    await expect(
      fetch(`http://127.0.0.1:${pagePort}`, { signal: AbortSignal.timeout(1000) }),
    ).rejects.toThrow();

    const attaches = () =>
      host.messages.filter(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === HostMessageTypes.AttachServicePort,
      );
    expect(attaches()).toHaveLength(1);
    expect(attaches()[0]).toMatchObject({
      clientMode: "web-remote-replayable",
      scope: { kind: "local" },
    });
    // 手机附件的 scope 是 local，但 clientMode 是 replayable：Host 据此不把成形状能力授权
    // 交给手机（服务端拒绝，见 services 的 pluginCapabilityMutationScope 测试）。
    const phoneAttachment = attaches()[0] as {
      clientMode: "web-remote-replayable";
      scope: { kind: "local" };
    };
    expect(
      isLocalDesktopAttachment({
        attachmentScopeKind: phoneAttachment.scope.kind,
        clientMode: phoneAttachment.clientMode,
      }),
    ).toBe(false);

    const second = new WebSocket(
      `ws://127.0.0.1:${url.port}/ws?pair=${encodeURIComponent(token ?? "")}&workspaceKey=${encodeURIComponent("ssh://example/repo")}`,
    );
    await opened(second);
    await new Promise((resolve) => first.once("close", resolve));
    expect(remoteAttaches).toEqual([
      expect.objectContaining({
        clientMode: "web-remote-replayable",
        remoteSessionId: "session-1",
        workspaceKey: "ssh://example/repo",
      }),
    ]);
    expect(hosts.size).toBe(1);
    expect(
      host.messages.some(
        (message) =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === HostMessageTypes.DetachServicePort,
      ),
    ).toBe(true);

    await ready.stop(7);
    const rejected = await fetch(`${endpoint}/api/mobile-remote/workspaces?pair=${token}`).catch(
      () => null,
    );
    expect(rejected == null || rejected.status === 401).toBe(true);
    second.close();
  });

  it("replaces the older phone with the superseded close code on the same host", async () => {
    const host: MobileRemoteHostPort & { messages: unknown[] } = {
      messages: [],
      postMessage(message) {
        this.messages.push(message);
      },
    };
    const hosts = new Set<MobileRemoteHostPort>();
    const controller = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => "192.168.1.20",
      listenHost: "127.0.0.1",
      getHost() {
        hosts.add(host);
        return host;
      },
      attachRemote: () => {
        throw new Error("should not attach");
      },
      createChannel: () => ({ port1: fakePort(), port2: {} }),
      resolveWindow: () => ({ id: 11, webContentsId: 12, onClosed() {} }),
    });
    controllers.push(controller);
    controller.setCatalog(11, [{ workspacePath: "D:/local", label: "local" }]);
    const started = await controller.start(11, 47325);
    expect(started.status).toBe("ready");
    if (started.status !== "ready") return;
    const endpoint = new URL(started.url);
    const token = endpoint.searchParams.get("pair") ?? "";
    const wsUrl = `ws://127.0.0.1:${endpoint.port}/ws?pair=${encodeURIComponent(token)}&workspaceKey=${encodeURIComponent("D:/local")}`;
    const messagesOf = (type: string) =>
      host.messages.filter(
        (message): message is { attachmentId: string; clientMode?: string } =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === type,
      );

    const first = new WebSocket(wsUrl);
    const firstClosed = new Promise<{ code: number; reason: string }>((resolve) => {
      first.once("close", (code, reason) => resolve({ code, reason: String(reason) }));
    });
    await opened(first);
    await waitFor(() => messagesOf(HostMessageTypes.AttachServicePort).length === 1);
    const firstAttachmentId = messagesOf(HostMessageTypes.AttachServicePort)[0]!.attachmentId;

    // 同一口令的第二条连接：只留最新一条附件，旧 socket 必须收到专用接管码。
    // 普通关闭会让被替换的一方当成网络抖动继续重连，两台设备就会互相顶替下去。
    const second = new WebSocket(wsUrl);
    await opened(second);
    expect(await firstClosed).toEqual({
      code: MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE,
      reason: "superseded",
    });
    await waitFor(() => messagesOf(HostMessageTypes.AttachServicePort).length === 2);

    const attachments = messagesOf(HostMessageTypes.AttachServicePort);
    expect(attachments[1]!.attachmentId).not.toBe(firstAttachmentId);
    for (const attachment of attachments) {
      expect(attachment).toMatchObject({ clientMode: "web-remote-replayable" });
    }
    // 换代只换附件，Host 仍是同一个窗口 Host。
    expect(hosts.size).toBe(1);

    // 旧附件只摘一次：dispose 里摘一次，旧 socket 迟到的 close 不能再摘第二次。
    const detachesFor = (attachmentId: string) =>
      messagesOf(HostMessageTypes.DetachServicePort).filter(
        (message) => message.attachmentId === attachmentId,
      );
    await waitFor(() => detachesFor(firstAttachmentId).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(detachesFor(firstAttachmentId)).toHaveLength(1);
    expect(detachesFor(attachments[1]!.attachmentId)).toHaveLength(0);

    second.close();
  });

  it("keeps the current phone open when the new attachment cannot be prepared", async () => {
    const host: MobileRemoteHostPort & { messages: unknown[] } = {
      messages: [],
      postMessage(message) {
        this.messages.push(message);
      },
    };
    const controller = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => "192.168.1.20",
      listenHost: "127.0.0.1",
      getHost: () => host,
      attachRemote: () => {
        // 远端会话离线：建立新附件这一步直接失败。
        throw new Error("remote session offline");
      },
      createChannel: () => ({ port1: fakePort(), port2: {} }),
      resolveWindow: () => ({ id: 13, webContentsId: 14, onClosed() {} }),
    });
    controllers.push(controller);
    controller.setCatalog(13, [
      { workspacePath: "D:/local", label: "local" },
      {
        workspacePath: "/remote/repo",
        workspaceIdentity: "ssh://example/repo",
        remoteSessionId: "session-1",
        label: "remote",
      },
    ]);
    const started = await controller.start(13, 47326);
    expect(started.status).toBe("ready");
    if (started.status !== "ready") return;
    const endpoint = new URL(started.url);
    const token = endpoint.searchParams.get("pair") ?? "";
    const wsUrl = (workspaceKey: string) =>
      `ws://127.0.0.1:${endpoint.port}/ws?pair=${encodeURIComponent(token)}&workspaceKey=${encodeURIComponent(workspaceKey)}`;
    const messagesOf = (type: string) =>
      host.messages.filter(
        (message): message is { attachmentId: string } =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === type,
      );
    const closedWith = (ws: WebSocket) =>
      new Promise<{ code: number; reason: string }>((resolve) => {
        ws.once("close", (code, reason) => resolve({ code, reason: String(reason) }));
      });

    const current = new WebSocket(wsUrl("D:/local"));
    await opened(current);
    await waitFor(() => messagesOf(HostMessageTypes.AttachServicePort).length === 1);
    const currentAttachmentId = messagesOf(HostMessageTypes.AttachServicePort)[0]!.attachmentId;

    // 建立阶段失败不能让旧手机被判「已被接管」：旧 socket 必须仍然打开且仍是当前附件。
    // 否则一次建立失败就让两台设备都掉线（旧设备 superseded 不再重试，新设备 1011 退出）。
    const failed = new WebSocket(wsUrl("ssh://example/repo"));
    const failedClosed = closedWith(failed);
    await opened(failed);
    expect(await failedClosed).toEqual({ code: 1011, reason: "workspace unavailable" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(current.readyState).toBe(WebSocket.OPEN);
    // 没有附件交付给 Host，因此也不该出现摘除消息。
    expect(messagesOf(HostMessageTypes.DetachServicePort)).toHaveLength(0);
    expect(messagesOf(HostMessageTypes.AttachServicePort)).toHaveLength(1);

    // 旧链接仍是当前附件：后续真正的替换还能给它发出接管码，Host 仍是同一个。
    const takeover = new WebSocket(wsUrl("D:/local"));
    const currentClosed = closedWith(current);
    await opened(takeover);
    expect(await currentClosed).toEqual({
      code: MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE,
      reason: "superseded",
    });
    await waitFor(
      () =>
        messagesOf(HostMessageTypes.DetachServicePort).filter(
          (message) => message.attachmentId === currentAttachmentId,
        ).length === 1,
    );
    takeover.close();
  });

  it("detaches only the partly created attachment when the bridge cannot be built", async () => {
    const host: MobileRemoteHostPort & { messages: unknown[] } = {
      messages: [],
      postMessage(message) {
        this.messages.push(message);
      },
    };
    let channels = 0;
    let closedPorts = 0;
    const controller = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => "192.168.1.20",
      listenHost: "127.0.0.1",
      getHost: () => host,
      attachRemote: () => {
        throw new Error("should not attach");
      },
      createChannel() {
        channels += 1;
        if (channels === 1) return { port1: fakePort(), port2: {} };
        // 第二条连接的端口在开始监听时抛错，模拟 RPC 桥建立失败。
        return {
          port1: {
            ...fakePort(),
            start() {
              throw new Error("port unavailable");
            },
            close() {
              closedPorts += 1;
            },
          },
          port2: {},
        };
      },
      resolveWindow: () => ({ id: 15, webContentsId: 16, onClosed() {} }),
    });
    controllers.push(controller);
    controller.setCatalog(15, [
      { workspacePath: "D:/a", label: "a" },
      { workspacePath: "D:/b", label: "b" },
    ]);
    const started = await controller.start(15, 47327);
    expect(started.status).toBe("ready");
    if (started.status !== "ready") return;
    const endpoint = new URL(started.url);
    const token = endpoint.searchParams.get("pair") ?? "";
    const wsUrl = (workspaceKey: string) =>
      `ws://127.0.0.1:${endpoint.port}/ws?pair=${encodeURIComponent(token)}&workspaceKey=${encodeURIComponent(workspaceKey)}`;
    const messagesOf = (type: string) =>
      host.messages.filter(
        (message): message is { attachmentId: string } =>
          typeof message === "object" &&
          message !== null &&
          (message as { type?: string }).type === type,
      );
    const closedWith = (ws: WebSocket) =>
      new Promise<{ code: number; reason: string }>((resolve) => {
        ws.once("close", (code, reason) => resolve({ code, reason: String(reason) }));
      });

    const current = new WebSocket(wsUrl("D:/a"));
    await opened(current);
    await waitFor(() => messagesOf(HostMessageTypes.AttachServicePort).length === 1);
    const currentAttachmentId = messagesOf(HostMessageTypes.AttachServicePort)[0]!.attachmentId;

    const failed = new WebSocket(wsUrl("D:/b"));
    const failedClosed = closedWith(failed);
    await opened(failed);
    expect(await failedClosed).toEqual({ code: 1011, reason: "workspace unavailable" });

    // 新附件已经交给 Host，按本端刚生成的 attachmentId 摘一次；端口也要关掉。
    await waitFor(() => messagesOf(HostMessageTypes.AttachServicePort).length === 2);
    const failedAttachmentId = messagesOf(HostMessageTypes.AttachServicePort)[1]!.attachmentId;
    expect(failedAttachmentId).not.toBe(currentAttachmentId);
    await waitFor(() => messagesOf(HostMessageTypes.DetachServicePort).length === 1);
    expect(messagesOf(HostMessageTypes.DetachServicePort)[0]!.attachmentId).toBe(
      failedAttachmentId,
    );
    expect(closedPorts).toBe(1);
    expect(current.readyState).toBe(WebSocket.OPEN);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(messagesOf(HostMessageTypes.DetachServicePort)).toHaveLength(1);

    current.close();
    failed.close();
  });

  it("keeps a requested port and refuses to move when that port is taken", async () => {
    const first = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => "192.168.1.20",
      listenHost: "127.0.0.1",
      getHost: () => ({ postMessage() {} }),
      attachRemote: () => {
        throw new Error("should not attach");
      },
      createChannel: () => ({ port1: fakePort(), port2: {} }),
      resolveWindow: () => ({ id: 1, webContentsId: 1, onClosed() {} }),
    });
    const second = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => "192.168.1.20",
      listenHost: "127.0.0.1",
      getHost: () => ({ postMessage() {} }),
      attachRemote: () => {
        throw new Error("should not attach");
      },
      createChannel: () => ({ port1: fakePort(), port2: {} }),
      resolveWindow: () => ({ id: 2, webContentsId: 2, onClosed() {} }),
    });
    controllers.push(first, second);
    const started = await first.start(1, 47322);
    expect(started).toMatchObject({ status: "ready" });
    expect(await second.start(2, 47322)).toEqual({
      status: "unavailable",
      reason: "port-in-use",
    });
    expect(await first.start(1, 0)).toEqual({ status: "unavailable", reason: "invalid-port" });
    const moved = await first.start(1, 47323);
    expect(moved.status).toBe("ready");
    if (moved.status !== "ready") return;
    expect(new URL(moved.url).port).toBe("47323");
    if (started.status !== "ready") return;
    expect(new URL(moved.url).searchParams.get("pair")).not.toBe(
      new URL(started.url).searchParams.get("pair"),
    );
  });

  it("keeps the phone cookie for 30 days and explains an expired pairing in HTML", async () => {
    const controller = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => "192.168.1.20",
      listenHost: "127.0.0.1",
      getHost: () => ({ postMessage() {} }),
      attachRemote: () => {
        throw new Error("should not attach");
      },
      createChannel: () => ({ port1: fakePort(), port2: {} }),
      resolveWindow: () => ({ id: 3, webContentsId: 3, onClosed() {} }),
    });
    controllers.push(controller);
    const started = await controller.start(3, 47324);
    expect(started.status).toBe("ready");
    if (started.status !== "ready") return;
    const endpoint = "http://127.0.0.1:47324";
    const token = new URL(started.url).searchParams.get("pair");

    // 扫码进入：下发持久 cookie，手机锁屏或浏览器进程被回收后回来还能带上。
    const scanned = await fetch(`${endpoint}/?pair=${token}`, { redirect: "manual" });
    expect(scanned.status).toBe(302);
    const setCookie = scanned.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("Max-Age=2592000");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");

    // 手机浏览器直接导航：给可读提示，不把 401 JSON 原文摊在页面上。
    const page = await fetch(`${endpoint}/mobile`, {
      headers: { accept: "text/html", "accept-language": "zh-CN" },
    });
    expect(page.status).toBe(401);
    expect(await page.text()).toContain("手机配对已失效");

    // 接口请求仍返回 JSON，调用方按状态码处理。
    const api = await fetch(`${endpoint}/api/mobile-remote/workspaces`, {
      headers: { accept: "application/json" },
    });
    expect(api.status).toBe(401);
    expect(await api.json()).toEqual({ error: "unauthorized" });

    // 畸形 cookie 只当作没有口令，不能让 Main 抛未捕获异常。
    const malformed = await fetch(`${endpoint}/api/mobile-remote/workspaces`, {
      headers: { accept: "application/json", cookie: "zcode_mobile_pair=%zz" },
    });
    expect(malformed.status).toBe(401);
  });
});
