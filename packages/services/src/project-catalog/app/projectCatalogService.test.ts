import { describe, expect, it } from "vitest";
import {
  ProjectCatalogError,
  type IProjectCatalogService,
  type ProjectCatalogChangeEvent,
  type ProjectCatalogMember,
  type ProjectCatalogSnapshot,
} from "../contract.js";
import type { ProjectCatalogBootstrapSource, ProjectCatalogStore } from "./ports.js";
import type { ProjectCatalogRestoredWorkspace } from "../domain/bootstrap.js";
import { createProjectCatalogService } from "./projectCatalogService.js";

interface MemoryStore extends ProjectCatalogStore {
  readonly writes: ProjectCatalogSnapshot[];
  read(): ProjectCatalogSnapshot | null;
  failNextSave(message: string): void;
  delayNextSave(): () => void;
}

function createMemoryStore(initial: ProjectCatalogSnapshot | null = null): MemoryStore {
  const writes: ProjectCatalogSnapshot[] = [];
  let current = initial;
  let failure: string | undefined;
  let gate: { promise: Promise<void>; release: () => void } | undefined;
  return {
    writes,
    read: () => current,
    async load() {
      return current;
    },
    async transact(operation) {
      const { snapshot, result } = await operation(current);
      if (snapshot) await this.save(snapshot);
      return result;
    },
    async save(snapshot) {
      if (failure) {
        const message = failure;
        failure = undefined;
        throw new Error(message);
      }
      if (gate) {
        const pending = gate;
        gate = undefined;
        await pending.promise;
      }
      current = snapshot;
      writes.push(snapshot);
    },
    failNextSave(message) {
      failure = message;
    },
    delayNextSave() {
      let release: () => void = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      gate = { promise, release };
      return release;
    },
  };
}

function createBootstrapSource(
  entries: readonly ProjectCatalogRestoredWorkspace[],
): ProjectCatalogBootstrapSource & { readonly reads: number } {
  const source = {
    reads: 0,
    async readRestoredWorkspaces() {
      source.reads += 1;
      return entries;
    },
  };
  return source;
}

function createIds(): () => string {
  let next = 0;
  return () => `member-${++next}`;
}

function createService(
  options: {
    store?: MemoryStore;
    bootstrap?: readonly ProjectCatalogRestoredWorkspace[];
  } = {},
) {
  const store = options.store ?? createMemoryStore();
  const bootstrap = createBootstrapSource(
    options.bootstrap ?? [{ kind: "local", workspacePath: "/w/demo", displayName: "演示项目" }],
  );
  const service = createProjectCatalogService({ store, bootstrap, createId: createIds() });
  return { service, store, bootstrap };
}

function collectEvents(service: IProjectCatalogService): ProjectCatalogChangeEvent[] {
  const events: ProjectCatalogChangeEvent[] = [];
  service.onChanged((event) => events.push(event));
  return events;
}

const paths = (members: readonly ProjectCatalogMember[]) =>
  members.map((member) => member.workspacePath);

it("rejects a reorder based on a stale directory revision without committing", async () => {
  const { service, store } = createService();
  const first = await service.getSnapshot();
  await service.registerMember({ kind: "local", workspacePath: "/w/second" });
  const events = collectEvents(service);

  await expect(
    service.reorderMember({
      memberId: first.members[0]!.id,
      toIndex: 1,
      expectedRevision: first.revision,
    }),
  ).rejects.toMatchObject({ code: "revision-conflict" });
  expect(events).toEqual([]);
  expect(store.writes).toHaveLength(2);
  expect(paths((await service.getSnapshot()).members)).toEqual(["/w/demo", "/w/second"]);
});

describe("初始化", () => {
  it("首次初始化按恢复记录落盘，重启后不再回读恢复记录", async () => {
    const { service, store, bootstrap } = createService();
    const snapshot = await service.getSnapshot();

    expect(snapshot.revision).toBe(1);
    expect(paths(snapshot.members)).toEqual(["/w/demo"]);
    expect(store.writes).toHaveLength(1);
    expect(bootstrap.reads).toBe(1);

    // 同一个持久化记录上的新实例：恢复记录不再是来源。
    const restarted = createProjectCatalogService({
      store,
      bootstrap,
      createId: createIds(),
    });
    const restored = await restarted.getSnapshot();
    expect(paths(restored.members)).toEqual(["/w/demo"]);
    expect(restored.revision).toBe(1);
    expect(bootstrap.reads).toBe(1);
    expect(store.writes).toHaveLength(1);
  });

  it("成员全部移除后，空目录不会在重启时被恢复记录重新填满", async () => {
    const { service, store, bootstrap } = createService();
    const seeded = await service.getSnapshot();
    await service.removeMember({ memberId: seeded.members[0]!.id });
    expect(store.read()?.members).toEqual([]);

    const restarted = createProjectCatalogService({ store, bootstrap, createId: createIds() });
    expect((await restarted.getSnapshot()).members).toEqual([]);
    expect(bootstrap.reads).toBe(1);
  });
});

describe("查询与订阅", () => {
  it("同路径不同身份分别登记、排序和移除", async () => {
    const { service } = createService({ bootstrap: [] });
    const local = await service.registerMember({ kind: "local", workspacePath: "/w/demo" });
    const remote = await service.registerMember({
      kind: "remote",
      workspacePath: "/w/demo",
      workspaceIdentity: "ssh://host:/w/demo",
    });

    expect(local.created).toBe(true);
    expect(remote.created).toBe(true);
    expect(remote.member.id).not.toBe(local.member.id);

    await service.reorderMember({ memberId: remote.member.id, toIndex: 0 });
    const snapshot = await service.getSnapshot();
    expect(snapshot.members.map((member) => member.workspaceKey)).toEqual([
      "ssh://host:/w/demo",
      "/w/demo",
    ]);

    const removed = await service.removeMember({ memberId: remote.member.id });
    expect(removed.member.id).toBe(remote.member.id);
    expect(paths((await service.getSnapshot()).members)).toEqual(["/w/demo"]);
  });

  it("并发登记同一身份只产生一条成员、一次落盘和一个事件", async () => {
    const { service, store } = createService({ bootstrap: [] });
    const events = collectEvents(service);

    const [first, second] = await Promise.all([
      service.registerMember({ kind: "local", workspacePath: "/w/demo" }),
      service.registerMember({ kind: "local", workspacePath: "/w/demo" }),
    ]);

    expect([first.created, second.created].filter(Boolean)).toHaveLength(1);
    expect((await service.getSnapshot()).members).toHaveLength(1);
    // 首次登记在同一跨进程事务内完成初始化与成员写入，重复登记不再写。
    expect(store.writes).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0]?.change.type).toBe("member-registered");
  });

  it("重复别名与同位置排序不产生新版本或事件", async () => {
    const { service } = createService({ bootstrap: [] });
    const { member } = await service.registerMember({ kind: "local", workspacePath: "/w/demo" });
    const before = await service.getSnapshot();
    const events = collectEvents(service);

    const unchangedAlias = await service.setMemberAlias({ memberId: member.id, alias: "  " });
    expect(unchangedAlias.alias).toBeUndefined();
    await service.setMemberAlias({ memberId: member.id, alias: "演示" });
    const renamed = await service.getSnapshot();
    expect(renamed.revision).toBe(before.revision + 1);

    await service.setMemberAlias({ memberId: member.id, alias: "演示" });
    await service.reorderMember({ memberId: member.id, toIndex: 0 });
    expect((await service.getSnapshot()).revision).toBe(renamed.revision);
    expect(events.map((event) => event.change.type)).toEqual(["member-alias-changed"]);
  });
});

describe("写入时序", () => {
  it("事件按提交顺序广播，revision 严格递增且在快照之后", async () => {
    const { service, store } = createService({ bootstrap: [] });
    // 先完成首次初始化落盘，只观察命令提交的写入顺序。
    await service.getSnapshot();
    const events = collectEvents(service);
    const revisionsAtWrite: number[] = [];
    const originalSave = store.save.bind(store);
    store.save = async (snapshot) => {
      await originalSave(snapshot);
      revisionsAtWrite.push(snapshot.revision);
    };

    const registered = await service.registerMember({ kind: "local", workspacePath: "/w/a" });
    await Promise.all([
      service.registerMember({ kind: "local", workspacePath: "/w/b" }),
      service.setMemberAlias({ memberId: registered.member.id, alias: "A" }),
      service.reorderMember({ memberId: registered.member.id, toIndex: 1 }),
    ]);

    const revisions = events.map((event) => event.revision);
    expect(revisions).toHaveLength(4);
    expect(revisions).toEqual([...revisions].sort((left, right) => left - right));
    expect(new Set(revisions).size).toBe(revisions.length);
    expect(revisionsAtWrite).toEqual(revisions);
    expect((await service.getSnapshot()).revision).toBe(revisions.at(-1));
  });

  it("落盘失败时不广播、不改变已提交状态", async () => {
    const { service, store } = createService({ bootstrap: [] });
    const events = collectEvents(service);
    await service.registerMember({ kind: "local", workspacePath: "/w/a" });
    const before = await service.getSnapshot();

    store.failNextSave("disk full");
    await expect(service.registerMember({ kind: "local", workspacePath: "/w/b" })).rejects.toThrow(
      "disk full",
    );

    const after = await service.getSnapshot();
    expect(paths(after.members)).toEqual(["/w/a"]);
    expect(after.revision).toBe(before.revision);
    expect(events).toHaveLength(1);
  });

  it("读快照等待在途写入，客户端不读到已提交之前的状态", async () => {
    const { service, store } = createService({ bootstrap: [] });
    await service.getSnapshot();
    const release = store.delayNextSave();
    const pending = service.registerMember({ kind: "local", workspacePath: "/w/a" });
    const snapshot = service.getSnapshot();
    release();

    await pending;
    expect(paths((await snapshot).members)).toEqual(["/w/a"]);
  });

  it("另一个 Host 已提交的成员不会被本实例旧快照覆盖", async () => {
    const { service, store } = createService({ bootstrap: [] });
    const mine = await service.registerMember({ kind: "local", workspacePath: "/w/mine" });
    const before = await service.getSnapshot();

    // 模拟另一个窗口 Host 在同一个持久化记录上提交。
    await store.save({
      revision: before.revision + 1,
      members: [
        ...before.members,
        {
          id: "member-other",
          kind: "local",
          workspacePath: "/w/other",
          workspaceKey: "/w/other",
        },
      ],
    });

    expect(paths((await service.getSnapshot()).members)).toEqual(["/w/mine", "/w/other"]);

    await service.setMemberAlias({ memberId: mine.member.id, alias: "我的" });
    const after = await service.getSnapshot();
    expect(paths(after.members)).toEqual(["/w/mine", "/w/other"]);
    expect(after.revision).toBe(before.revision + 2);
  });

  it("两端投影收敛：快照加递增增量得到与 Host 相同的目录", async () => {
    const { service } = createService({ bootstrap: [{ kind: "local", workspacePath: "/w/demo" }] });

    const desktopEvents = collectEvents(service);
    const mobileBase = await service.getSnapshot();
    let mobileMembers = mobileBase.members;
    const mobileEvents = collectEvents(service);

    const registered = await service.registerMember({ kind: "local", workspacePath: "/w/other" });
    await service.setMemberAlias({ memberId: registered.member.id, alias: "另一个" });
    await service.reorderMember({ memberId: registered.member.id, toIndex: 0 });

    mobileMembers = mobileEvents.reduce((members, event) => {
      const change = event.change;
      if (change.type === "member-registered") return [...members, change.member];
      if (change.type === "member-alias-changed")
        return members.map((member) => (member.id === change.member.id ? change.member : member));
      if (change.type === "member-removed")
        return members.filter((member) => member.id !== change.member.id);
      const next = [...members];
      const [moved] = next.splice(change.fromIndex, 1);
      next.splice(change.toIndex, 0, moved!);
      return next;
    }, mobileMembers);

    const host = await service.getSnapshot();
    expect(mobileMembers).toEqual(host.members);
    expect(desktopEvents.map((event) => event.revision)).toEqual(
      mobileEvents.map((event) => event.revision),
    );
  });
});

describe("移除与打开", () => {
  it("移除只改目录，返回 directory-only 影响", async () => {
    const { service, store } = createService({
      bootstrap: [{ kind: "local", workspacePath: "/w/demo" }],
    });
    const [member] = (await service.getSnapshot()).members;
    const events = collectEvents(service);
    const writesBefore = store.writes.length;

    const result = await service.removeMember({ memberId: member!.id });

    expect(result.effect).toBe("directory-only");
    expect(result.member.workspacePath).toBe("/w/demo");
    expect(store.writes).toHaveLength(writesBefore + 1);
    expect(events.map((event) => event.change.type)).toEqual(["member-removed"]);
    expect((await service.getSnapshot()).members).toEqual([]);
  });

  it("打开只解析寻址信息，不改变目录版本或顺序", async () => {
    const { service } = createService({ bootstrap: [] });
    const { member } = await service.registerMember({
      kind: "remote",
      workspacePath: "/srv/app",
      workspaceIdentity: "ssh://host:/srv/app",
    });
    const before = await service.getSnapshot();
    const events = collectEvents(service);

    const target = await service.resolveOpenTarget(member.id);

    expect(target).toEqual({
      memberId: member.id,
      kind: "remote",
      workspacePath: "/srv/app",
      workspaceIdentity: "ssh://host:/srv/app",
      workspaceKey: "ssh://host:/srv/app",
    });
    expect(await service.getSnapshot()).toEqual(before);
    expect(events).toEqual([]);
  });

  it("移除后打开返回 member-not-found，未知成员同样报错", async () => {
    const { service } = createService({ bootstrap: [{ kind: "local", workspacePath: "/w/demo" }] });
    const [member] = (await service.getSnapshot()).members;
    await service.removeMember({ memberId: member!.id });

    await expect(service.resolveOpenTarget(member!.id)).rejects.toMatchObject({
      code: "member-not-found",
    });
    await expect(service.removeMember({ memberId: "missing" })).rejects.toBeInstanceOf(
      ProjectCatalogError,
    );
  });
});
