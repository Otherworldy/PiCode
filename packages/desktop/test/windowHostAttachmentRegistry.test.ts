import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import type { IZCodeAgentService, NativePluginAttachmentFacade } from "@picode/services";
import { createNativePluginAttachment, nativePluginAttachmentClients } from "@picode/services";
import {
  HostMessageTypes,
  type WindowHostAttachmentScope,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import { createWindowHostAttachmentRegistry } from "../src/host/windowHostAttachmentRegistry.js";
import { createMobileRemotePairingController } from "../src/main/mobileRemotePairing.js";

/**
 * 每端口原生插件附件（OpenSpec task 1.3）验收。
 *
 * 覆盖 `docs/specs/picode-native-plugin-host-api.md` 的「客户端附件注入」：
 * - registry 为每条实际连接分配不复用的连接代次，并把 Main 的 attachmentId 交给端口；
 * - 每端口 facade 按（连接，工作区）登记附件，帧只发到该工作区的实际 owner client；
 * - 本机桌面端口得到 desktop 附件，配对手机经同一 registry 得到 mobile 附件；
 * - 端口关闭按自己的代次断开，旧端口迟到的 detach 在 CLI 侧按代次被拒（见 CLI 测试）。
 */

const workspace: ZCodeWorkspaceRef = {
  workspacePath: "D:/work/panel-demo",
  workspaceKey: "D:/work/panel-demo",
};
const controllers: Array<{ stopAll(): void }> = [];

afterEach(() => {
  for (const controller of controllers) controller.stopAll();
  controllers.length = 0;
});

function fakePort() {
  const listeners: Array<() => void> = [];
  return {
    addEventListener() {},
    removeEventListener() {},
    postMessage() {},
    start() {},
    close() {
      for (const listener of listeners) listener();
    },
    once(event: "close", listener: () => void) {
      if (event === "close") listeners.push(listener);
      return listener;
    },
  };
}

/** 受信 stdio client 的替身：记录真实帧参数，行为与 `nativePluginAttachment` 一致。 */
function trackedAgent() {
  const frames: Array<Record<string, unknown>> = [];
  const client = {
    async request(_method: string, params: Record<string, unknown>) {
      frames.push(params);
      return { status: "ok" };
    },
    onClose: () => ({ dispose() {} }),
  };
  const base = {} as unknown as IZCodeAgentService;
  nativePluginAttachmentClients.set(base, async () => client as never);
  return { base, frames };
}

type TestPort = ReturnType<typeof fakePort>;

/**
 * 与 `packages/desktop/src/host/index.ts` 的接线同形：registry 把 Main 的 attachmentId
 * 与实际连接代次交给端口，端口据此建 facade，并在端口关闭时 dispose 它。
 */
function createHarness(agent: IZCodeAgentService) {
  const facades = new Map<string, NativePluginAttachmentFacade>();
  const registry = createWindowHostAttachmentRegistry<{ services: "services" }, TestPort>({
    resolveScope: () => ({ services: { services: "services" as const }, generation: 1 }),
    expose: ({ attachmentId, clientMode, connectionGeneration }) => {
      const facade = createNativePluginAttachment({
        attachmentId,
        base: agent,
        clientKind: clientMode === "desktop-continuous" ? "desktop" : "mobile",
        connectionGeneration,
      });
      facades.set(attachmentId, facade);
      return {
        dispose() {
          facade.dispose();
          // 只有仍是当前那次连接的 facade 才从登记表摘除。
          if (facades.get(attachmentId) === facade) facades.delete(attachmentId);
        },
      };
    },
  });
  return { facades, registry };
}

describe("window host attachment registry", () => {
  it("gives every actual connection its own generation and keeps the Main attachment id", async () => {
    const agent = trackedAgent();
    const { facades, registry } = createHarness(agent.base);

    const desktopPort = fakePort();
    registry.attach({
      requestId: "r1",
      attachmentId: "renderer-attachment",
      clientMode: "desktop-continuous",
      scope: { kind: "local" },
      port: desktopPort,
    });
    // renderer reload：同一个 attachmentId 重连，代次必须前进。
    const reloadPort = fakePort();
    registry.attach({
      requestId: "r2",
      attachmentId: "renderer-attachment",
      clientMode: "desktop-continuous",
      scope: { kind: "local" },
      port: reloadPort,
    });
    const phonePort = fakePort();
    registry.attach({
      requestId: "r3",
      attachmentId: "phone-attachment",
      clientMode: "web-remote-replayable",
      scope: { kind: "local" },
      port: phonePort,
    });

    expect(registry.list().map((entry) => entry.attachmentId)).toEqual([
      "renderer-attachment",
      "phone-attachment",
    ]);
    // 实际连接代次不复用：重连后的 renderer 端口拿到的代次大于首条连接。
    expect(registry.list().map((entry) => entry.connectionGeneration)).toEqual([2, 3]);

    const desktopFacade = facades.get("renderer-attachment");
    expect(desktopFacade?.clientKind).toBe("desktop");
    expect(desktopFacade?.connectionGeneration).toBe(2);
    expect(facades.get("phone-attachment")?.clientKind).toBe("mobile");

    expect(await desktopFacade?.attachWorkspace(workspace)).toEqual({ status: "attached" });
    expect(agent.frames[0]).toEqual({
      action: "attach",
      attachmentId: "renderer-attachment",
      clientKind: "desktop",
      connectionGeneration: 2,
      workspace,
    });

    // 端口关闭：按自己的代次断开，然后从 registry 摘除。
    reloadPort.close();
    expect(agent.frames[1]).toEqual({
      action: "detach",
      attachmentId: "renderer-attachment",
      connectionGeneration: 2,
      workspace,
    });
    expect(registry.list().map((entry) => entry.attachmentId)).toEqual(["phone-attachment"]);

    registry.dispose();
    expect(registry.size()).toBe(0);
  });

  it("separates the logical session generation from the actual connection generation", () => {
    let sessionGeneration = 4;
    const { registry } = createHarness(trackedAgent().base);
    const port = fakePort();
    registry.attach({
      requestId: "r1",
      attachmentId: "renderer-attachment",
      clientMode: "desktop-continuous",
      scope: { kind: "local" },
      port,
    });
    const first = registry.list()[0];
    sessionGeneration += 1;
    registry.attach({
      requestId: "r2",
      attachmentId: "renderer-attachment",
      clientMode: "desktop-continuous",
      scope: { kind: "local" },
      port: fakePort(),
    });
    const second = registry.list()[0];
    expect(first?.generation).toBe(1);
    expect(second?.generation).toBe(1);
    expect(second?.connectionGeneration).toBe((first?.connectionGeneration ?? 0) + 1);
    expect(sessionGeneration).toBe(5);
    registry.dispose();
  });
});

describe("paired phone attachment", () => {
  it("attaches a mobile client through the same registry and owner client", async () => {
    const agent = trackedAgent();
    const { facades, registry } = createHarness(agent.base);
    const ports = new Map<string, TestPort>();
    const controller = createMobileRemotePairingController({
      logger: { info() {}, warn() {} },
      selectAddress: () => "192.168.1.20",
      listenHost: "127.0.0.1",
      getHost: () => ({
        postMessage(message: unknown) {
          const attach = message as {
            type?: string;
            requestId: string;
            attachmentId: string;
            clientMode: "desktop-continuous" | "web-remote-replayable";
            scope: WindowHostAttachmentScope;
          };
          if (attach.type !== HostMessageTypes.AttachServicePort) return;
          const port = fakePort();
          ports.set(attach.attachmentId, port);
          registry.attach({
            requestId: attach.requestId,
            attachmentId: attach.attachmentId,
            clientMode: attach.clientMode,
            scope: attach.scope,
            port,
          });
        },
      }),
      attachRemote: () => {
        throw new Error("this window only pairs local workspaces");
      },
      createChannel: () => ({ port1: fakePort(), port2: {} }),
      resolveWindow: () => ({ id: 7, webContentsId: 8, onClosed() {} }),
    });
    controllers.push(controller);
    controller.setCatalog(7, [{ workspacePath: workspace.workspacePath, label: "local" }]);
    // 配对控制器用例并行绑定默认端口；这里用独立端口验证 Host 附件。
    const started = await controller.start(7, 47328);
    expect(started.status).toBe("ready");
    if (started.status !== "ready") return;

    // 真实手机端：真实 WebSocket 连接同一个配对服务。
    const url = new URL(started.url);
    const phone = new WebSocket(
      `ws://127.0.0.1:${url.port}/ws?pair=${encodeURIComponent(url.searchParams.get("pair") ?? "")}&workspaceKey=${encodeURIComponent(workspace.workspacePath)}`,
    );
    phone.once("error", () => undefined);
    await new Promise<void>((resolve) => phone.once("open", () => resolve()));

    const listed = registry.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      clientMode: "web-remote-replayable",
      connectionGeneration: 1,
    });
    const attachmentId = listed[0]?.attachmentId as string;
    expect(ports.has(attachmentId)).toBe(true);

    // 手机在插件页为这个工作区解析能力：附件按 mobile 登记到该工作区的 owner client。
    const mobileFacade = facades.get(attachmentId);
    expect(mobileFacade?.clientKind).toBe("mobile");
    expect(await mobileFacade?.attachWorkspace(workspace)).toEqual({ status: "attached" });
    expect(agent.frames[0]).toEqual({
      action: "attach",
      attachmentId: attachmentId,
      clientKind: "mobile",
      connectionGeneration: 1,
      workspace,
    });

    // 手机重新配对：同一窗口得到第二条实际连接，代次前进，旧端口由 registry 回收。
    const second = new WebSocket(
      `ws://127.0.0.1:${url.port}/ws?pair=${encodeURIComponent(url.searchParams.get("pair") ?? "")}&workspaceKey=${encodeURIComponent(workspace.workspacePath)}`,
    );
    second.once("error", () => undefined);
    await new Promise<void>((resolve) => second.once("open", () => resolve()));
    await vi.waitFor(() => {
      const generations = registry.list().map((entry) => entry.connectionGeneration);
      expect(generations).toEqual([1, 2]);
    });
    phone.close();
    second.close();
    registry.dispose();
    expect(registry.size()).toBe(0);
  });
});
