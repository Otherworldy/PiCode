import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChannelClient,
  ChannelServer,
  MessagePortProtocol,
  ProxyChannel,
  type IChannelServer,
  type IServerChannel,
  type MessagePortLike,
  type MessagePortPayload,
} from "@picode/rpc";
import { ServiceCollection } from "@picode/services";
import { getManagedProjectCatalog } from "@picode/services/node";
import type { PersistedWorkspaceSessionEntry } from "@picode/shared";
import {
  IProjectCatalogActionsService,
  IProjectCatalogReadService,
  type IProjectCatalogService,
  type ProjectCatalogChangeEvent,
} from "./contract.js";
import {
  exposeProjectCatalogActionsChannel,
  exposeProjectCatalogReadChannel,
  mountProjectCatalog,
  shouldMountProjectCatalog,
} from "./node.js";

/**
 * 项目目录附件只读面（OpenSpec task 3.1 切片）验收，见
 * `docs/specs/project-catalog-attachment-read.md`：
 * - 桌面窗口与配对手机是同一窗口 Host 的两条受信附件，读同一份所有者快照与事件；
 * - facade 不复制 revision，也不自己订阅：监听按端口由 RPC 层建立与释放；
 * - 没有目录所有者的 Host（SSH/远端 scoped 集合、standalone Web Host）不注册该频道；
 * - 端口上只有 `getSnapshot` / `onChanged`，写入口不在这一面。
 */

interface PortSide {
  listeners: Set<(event: { data: MessagePortPayload }) => void>;
  peer: PortSide | null;
  closed: boolean;
}

/** 一对内存 MessagePort：投递异步、接收端关闭后丢弃，语义与真实端口一致。 */
function createLinkedPorts(): [MessagePortLike, MessagePortLike] {
  const createSide = (): PortSide => ({ closed: false, listeners: new Set(), peer: null });
  const left = createSide();
  const right = createSide();
  left.peer = right;
  right.peer = left;
  const wrap = (side: PortSide): MessagePortLike => ({
    addEventListener(_type, listener) {
      side.listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      side.listeners.delete(listener);
    },
    postMessage(message) {
      if (side.closed) return;
      const target = side.peer;
      queueMicrotask(() => {
        if (!target || target.closed) return;
        // 快照后分发：处理函数可能在分发期间退订。
        for (const listener of Array.from(target.listeners)) listener({ data: message });
      });
    },
    start() {},
    close() {
      side.closed = true;
      side.listeners.clear();
    },
  });
  return [wrap(left), wrap(right)];
}

type Owner = Pick<IProjectCatalogService, "getSnapshot" | "onChanged" | "dispose">;

/** 统计所有者监听数：清理是否真的发生必须看所有者侧，不能只看客户端。 */
function countingOwner(catalog: IProjectCatalogService): {
  owner: Owner;
  listenerCount(): number;
} {
  const listeners = new Set<(event: ProjectCatalogChangeEvent) => void>();
  return {
    owner: {
      getSnapshot: () => catalog.getSnapshot(),
      onChanged(listener) {
        listeners.add(listener);
        const subscription = catalog.onChanged(listener);
        return {
          dispose() {
            listeners.delete(listener);
            subscription.dispose();
          },
        };
      },
      dispose: () => catalog.dispose(),
    },
    listenerCount: () => listeners.size,
  };
}

/** 一条实际附件端口：Host 侧 ChannelServer + 客户端 ChannelClient，与 Host 装配同形。 */
function attachPort(owner: Owner | undefined, actionsOwner?: IProjectCatalogActionsService) {
  const [hostPort, clientPort] = createLinkedPorts();
  const server = new ChannelServer(new MessagePortProtocol(hostPort), "host", 20);
  const exposed = exposeProjectCatalogReadChannel(server, owner);
  exposeProjectCatalogActionsChannel(server, actionsOwner);
  const client = new ChannelClient(new MessagePortProtocol(clientPort));
  const channel = client.getChannel(IProjectCatalogReadService.channelName);
  const service = ProxyChannel.toService<IProjectCatalogReadService>(channel);
  return {
    exposed,
    channel,
    service,
    actions: ProxyChannel.toService<IProjectCatalogActionsService>(
      client.getChannel(IProjectCatalogActionsService.channelName),
    ),
    dispose() {
      server.dispose();
      client.dispose();
      hostPort.close();
      clientPort.close();
    },
  };
}

/** 直接拿到挂到频道上的 facade，用来验证 RPC 客户端观察不到的 listen 拒绝。 */
function captureFacade(owner: Owner | undefined): {
  exposed: boolean;
  channel: IServerChannel | undefined;
} {
  const channels = new Map<string, IServerChannel>();
  const server: IChannelServer = {
    registerChannel(name, channel) {
      channels.set(name, channel);
    },
  };
  const exposed = exposeProjectCatalogReadChannel(server, owner);
  return { exposed, channel: channels.get(IProjectCatalogReadService.channelName) };
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const WORKSPACE = "/work/demo";

async function mountOwnedCatalog() {
  const homeDir = await mkdtemp(join(tmpdir(), "project-catalog-attachment-"));
  cleanup.push(() => rm(homeDir, { recursive: true, force: true }));
  const settings = {
    async get(): Promise<{ lastWorkspaceSession: PersistedWorkspaceSessionEntry[] }> {
      return {
        lastWorkspaceSession: [
          { kind: "local", workspacePath: WORKSPACE, workspacePurpose: "project" },
        ],
      };
    },
  };
  const catalog = mountProjectCatalog({ settings, homeDir });
  cleanup.push(async () => catalog.dispose());
  return catalog;
}

describe("项目目录附件只读面", () => {
  it("两条附件读同一份所有者快照，并按真实 revision 收到同一次提交", async () => {
    const catalog = await mountOwnedCatalog();
    const counting = countingOwner(catalog);
    const desktop = attachPort(counting.owner, catalog);
    const phone = attachPort(counting.owner, catalog);
    cleanup.push(
      async () => desktop.dispose(),
      async () => phone.dispose(),
    );
    expect(desktop.exposed).toBe(true);
    expect(phone.exposed).toBe(true);

    const desktopSeeded = await desktop.service.getSnapshot();
    const phoneSeeded = await phone.service.getSnapshot();
    expect(desktopSeeded).toEqual(phoneSeeded);
    expect(desktopSeeded.revision).toBe(1);
    expect(desktopSeeded.members.map((member) => member.workspaceKey)).toEqual([WORKSPACE]);

    const desktopEvents: ProjectCatalogChangeEvent[] = [];
    const phoneEvents: ProjectCatalogChangeEvent[] = [];
    const desktopSub = desktop.service.onChanged((event) => desktopEvents.push(event));
    const phoneSub = phone.service.onChanged((event) => phoneEvents.push(event));
    // 事件订阅先到领导者才建立监听；提交前先确认两条附件都已在所有者上登记。
    await vi.waitFor(() => expect(counting.listenerCount()).toBe(2));

    const member = desktopSeeded.members[0]!;
    await desktop.actions.setMemberAlias({ memberId: member.id, alias: "改名后" });

    await vi.waitFor(() => expect(desktopEvents).toHaveLength(1));
    await vi.waitFor(() => expect(phoneEvents).toHaveLength(1));
    // revision 来自所有者，不按端口各自编号；两条附件看到同一次提交。
    expect(desktopEvents[0]!.revision).toBe(2);
    expect(phoneEvents[0]!.revision).toBe(2);
    expect(desktopEvents[0]).toEqual(phoneEvents[0]);
    const afterCommit = await phone.service.getSnapshot();
    expect(afterCommit.revision).toBe(2);
    expect(afterCommit.members[0]!.alias).toBe("改名后");

    desktopSub.dispose();
    phoneSub.dispose();
    await vi.waitFor(() => expect(counting.listenerCount()).toBe(0));
  });

  it("断开一条附件只释放该端口的监听，另一条继续收事件", async () => {
    const catalog = await mountOwnedCatalog();
    const counting = countingOwner(catalog);
    const desktop = attachPort(counting.owner);
    const phone = attachPort(counting.owner);
    const desktopEvents: ProjectCatalogChangeEvent[] = [];
    const phoneEvents: ProjectCatalogChangeEvent[] = [];
    desktop.service.onChanged((event) => desktopEvents.push(event));
    phone.service.onChanged((event) => phoneEvents.push(event));
    await vi.waitFor(() => expect(counting.listenerCount()).toBe(2));

    const member = (await desktop.service.getSnapshot()).members[0]!;
    phone.dispose();
    // 端口关闭就走 ChannelServer.dispose()：所有者监听必须随之释放，不留在别的连接上。
    await vi.waitFor(() => expect(counting.listenerCount()).toBe(1));

    await catalog.setMemberAlias({ memberId: member.id, alias: "只剩桌面" });
    await vi.waitFor(() => expect(desktopEvents).toHaveLength(1));
    expect(desktopEvents[0]!.revision).toBe(2);
    expect(desktopEvents[0]!.change.type).toBe("member-alias-changed");
    // 已断开的手机端口收不到任何后续事件。
    expect(phoneEvents).toHaveLength(0);

    desktop.dispose();
    await vi.waitFor(() => expect(counting.listenerCount()).toBe(0));
  });

  it("端口只放行 getSnapshot 调用，事件名与 dispose 不能当方法调用", async () => {
    const catalog = await mountOwnedCatalog();
    const counting = countingOwner(catalog);
    const dispose = vi.spyOn(catalog, "dispose");
    const desktop = attachPort(counting.owner);
    cleanup.push(async () => desktop.dispose());
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(desktop.channel.call("getSnapshot")).resolves.toMatchObject({ revision: 1 });
    // ProxyChannel.fromService 会把 onChanged 当普通方法调用并顺手登记监听；显式清单必须拒绝。
    await expect(desktop.channel.call("onChanged")).rejects.toThrow(/Method not found: onChanged/);
    // 所有者身上的 dispose 不属于只读面，即使客户端知道名字也不能触达。
    await expect(desktop.channel.call("dispose")).rejects.toThrow(/Method not found: dispose/);
    expect(dispose).not.toHaveBeenCalled();
    // 非法方法没有在所有者上留下监听。
    expect(counting.listenerCount()).toBe(0);
  });

  it("频道只接受 onChanged 事件，其他事件名直接拒绝", async () => {
    const catalog = await mountOwnedCatalog();
    const counting = countingOwner(catalog);
    const facade = captureFacade(counting.owner);
    expect(facade.exposed).toBe(true);
    const channel = facade.channel!;
    expect(() => channel.listen("host", "getSnapshot")).toThrow(/Event not found: getSnapshot/);
    expect(counting.listenerCount()).toBe(0);

    const events: ProjectCatalogChangeEvent[] = [];
    const subscription = channel.listen<ProjectCatalogChangeEvent>(
      "host",
      "onChanged",
    )((event) => events.push(event));
    expect(counting.listenerCount()).toBe(1);
    const member = (await catalog.getSnapshot()).members[0]!;
    await catalog.setMemberAlias({ memberId: member.id, alias: "允许事件" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]!.revision).toBe(2);
    subscription.dispose();
    expect(counting.listenerCount()).toBe(0);
  });

  it("没有目录所有者的端口不注册频道，也不回退到别的窗口目录", async () => {
    // desktop-local 才挂载目录；standalone Web Host 与 desktop-attached-remote（SSH/远端工作区）都不挂。
    expect(shouldMountProjectCatalog("desktop-local")).toBe(true);
    expect(shouldMountProjectCatalog("standalone-server")).toBe(false);
    expect(shouldMountProjectCatalog("desktop-attached-remote")).toBe(false);
    expect(shouldMountProjectCatalog(undefined)).toBe(false);
    // remote scope 附件拿到的是独立集合：SSH 走 activeServices.fork()，WSL / Docker 走新建的
    // scoped 集合，都不是持有目录的窗口宿主集合。
    expect(getManagedProjectCatalog(new ServiceCollection())).toBeUndefined();
    expect(getManagedProjectCatalog(new ServiceCollection().fork())).toBeUndefined();

    vi.spyOn(console, "error").mockImplementation(() => {});
    const unowned = attachPort(getManagedProjectCatalog(new ServiceCollection()));
    cleanup.push(async () => unowned.dispose());
    expect(unowned.exposed).toBe(false);
    // 未注册的频道不能静默回退到别的窗口目录：RPC 侧以 unknown channel 超时收尾。
    await expect(unowned.service.getSnapshot()).rejects.toThrow(
      /Channel name 'project-catalog' timed out/,
    );
  });

  it("端口上只有只读成员，写入口不在这一面", async () => {
    const catalog = await mountOwnedCatalog();
    const counting = countingOwner(catalog);
    const desktop = attachPort(counting.owner);
    cleanup.push(async () => desktop.dispose());
    vi.spyOn(console, "error").mockImplementation(() => {});

    const writeAttempt = desktop.service as unknown as {
      registerMember(input: unknown): Promise<unknown>;
    };
    await expect(
      writeAttempt.registerMember({ kind: "local", workspacePath: "/work/other" }),
    ).rejects.toThrow(/Method not found: registerMember/);
    // 写尝试没有改变所有者的目录。
    expect((await catalog.getSnapshot()).revision).toBe(1);
  });
});
