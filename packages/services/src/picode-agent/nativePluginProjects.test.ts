import { NATIVE_PLUGIN_PROJECTS_LIMITS, zcodeNativePluginProjectsViewSchema } from "@picode/shared";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IProjectCatalogReadService } from "#src/project-catalog/contract.js";
import { mountProjectCatalog } from "#src/project-catalog/node.js";
import {
  createPluginProjectsReadReader,
  projectNativePluginProjects,
  projectNativePluginProjectsPage,
  respondToNativePluginProjectsRequest,
  type NativePluginProjectsFailureReason,
} from "./nativePluginProjects.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readProjects` 的 Host 侧验收（OpenSpec 3.1 的插件项目目录读面）。
 *
 * 只覆盖应答边界与投影：严格空参数、受信私有 stdio、Host 侧托管工作区、远端身份、
 * 「读到就有界投影 / 其余一律不可用且只回答一次」，以及投影里没有路径、身份键或别名。
 * 显式分页（`projects.list`）的页边界与修订号冲突也在这一层验收。
 * 目录所有者自身的提交与事件顺序由 `project-catalog` 的测试覆盖。
 */

type Snapshot = Awaited<ReturnType<IProjectCatalogReadService["getSnapshot"]>>;

const snapshot: Snapshot = {
  revision: 9,
  members: [
    {
      id: "member-alpha",
      kind: "local",
      workspacePath: "D:/workspace/alpha",
      workspaceKey: "D:/workspace/alpha",
      alias: "Alpha Private Label",
    },
    {
      id: "member-beta",
      kind: "remote",
      workspacePath: "/srv/beta",
      workspaceIdentity: "remote:ssh-beta",
      workspaceKey: "remote:ssh-beta",
    },
  ],
};

describe("projectNativePluginProjects", () => {
  it("delivers only member ids and kinds, in committed order", () => {
    const view = projectNativePluginProjects(snapshot);
    expect(zcodeNativePluginProjectsViewSchema.parse(view)).toEqual({
      revision: 9,
      projects: [
        { memberId: "member-alpha", kind: "local" },
        { memberId: "member-beta", kind: "remote" },
      ],
      truncated: false,
    });
    // 路径、身份键与别名都不进投影；插件拿不到可拼地址的字段。
    const serialized = JSON.stringify(view);
    for (const secret of [
      "D:/workspace/alpha",
      "/srv/beta",
      "remote:ssh-beta",
      "Alpha Private Label",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("bounds the delivery and says so instead of silently dropping members", () => {
    const many: Snapshot = {
      revision: 3,
      members: Array.from({ length: 205 }, (_, index) => ({
        id: `member-${index}`,
        kind: "local" as const,
        workspacePath: `/workspace/${index}`,
        workspaceKey: `/workspace/${index}`,
      })),
    };
    const view = projectNativePluginProjects(many);
    expect(view.projects).toHaveLength(200);
    expect(view.truncated).toBe(true);
    expect(zcodeNativePluginProjectsViewSchema.safeParse(view).success).toBe(true);
  });
});

describe("projectNativePluginProjectsPage", () => {
  const many: Snapshot = {
    revision: 4,
    members: Array.from({ length: 205 }, (_, index) => ({
      id: `member-${index}`,
      kind: index % 2 === 0 ? ("local" as const) : ("remote" as const),
      workspacePath: `/workspace/${index}`,
      workspaceKey: `/workspace/${index}`,
      alias: `Private ${index}`,
    })),
  };

  it("delivers the requested window of the committed order without paths", () => {
    const page = projectNativePluginProjectsPage(many, { revision: 4, offset: 2, limit: 3 });
    expect(page).toEqual({
      status: "page",
      view: {
        revision: 4,
        projects: [
          { memberId: "member-2", kind: "local" },
          { memberId: "member-3", kind: "remote" },
          { memberId: "member-4", kind: "local" },
        ],
        offset: 2,
        hasMore: true,
        nextOffset: 5,
      },
    });
    const serialized = JSON.stringify(page);
    for (const secret of ["/workspace/2", "Private 2"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("defaults the page size and ends at the bounded window", () => {
    const first = projectNativePluginProjectsPage(many, { revision: 4, offset: 0 });
    expect(first.status).toBe("page");
    // 缺省页大小与整份快照的交付上限同一套常量：分页不扩大可见规模。
    expect(first.status === "page" ? first.view.projects.length : -1).toBe(
      NATIVE_PLUGIN_PROJECTS_LIMITS.defaultPageSize,
    );
    const last = projectNativePluginProjectsPage(many, { revision: 4, offset: 190, limit: 50 });
    expect(last).toEqual({
      status: "page",
      view: {
        revision: 4,
        projects: many.members
          .slice(190, 200)
          .map((member) => ({ memberId: member.id, kind: member.kind })),
        offset: 190,
        hasMore: false,
      },
    });
    // 超出有界窗口的偏移交付空页且不再声称有下一页，不重读也不换修订号。
    expect(projectNativePluginProjectsPage(many, { revision: 4, offset: 200 })).toEqual({
      status: "page",
      view: { revision: 4, projects: [], offset: 200, hasMore: false },
    });
  });

  it("rejects the page when the committed revision moved on", () => {
    // 修订号不一致时整页拒绝：不交付成员，也不把旧成员混进新修订号。
    expect(projectNativePluginProjectsPage(many, { revision: 3, offset: 0 })).toEqual({
      status: "failed",
      code: "revision_conflict",
    });
    expect(projectNativePluginProjectsPage(snapshot, { revision: 10, offset: 0 })).toEqual({
      status: "failed",
      code: "revision_conflict",
    });
  });
});

describe("createPluginProjectsReadReader", () => {
  it("reads the window owner lazily and re-checks the attachment around the read", async () => {
    const order: string[] = [];
    const getSnapshot = vi.fn(async () => {
      order.push("read");
      return snapshot;
    });
    const reader = createPluginProjectsReadReader(() => ({ getSnapshot }));
    const outcome = await reader({ authorize: () => order.push("authorize") });

    expect(getSnapshot).toHaveBeenCalledTimes(1);
    // 读取前后各复核一次：读取期间撤权、断开或换代的结果不得交付。
    expect(order).toEqual(["authorize", "read", "authorize"]);
    expect(outcome).toMatchObject({ status: "available", view: { projects: [{}, {}] } });
  });

  it("answers undefined without a mounted window project directory", async () => {
    const reader = createPluginProjectsReadReader(() => undefined);
    expect(await reader({ authorize: () => {} })).toBeUndefined();
  });

  it("serves the paged branch from the same owner snapshot", async () => {
    const order: string[] = [];
    const getSnapshot = vi.fn(async () => {
      order.push("read");
      return snapshot;
    });
    const reader = createPluginProjectsReadReader(() => ({ getSnapshot }));

    await expect(
      reader({ authorize: () => order.push("authorize"), page: { offset: 1, revision: 9 } }),
    ).resolves.toEqual({
      status: "page",
      view: {
        revision: 9,
        projects: [{ memberId: "member-beta", kind: "remote" }],
        offset: 1,
        hasMore: false,
      },
    });
    // 每次分页都是一次新的所有者读取：没有游标缓存，也不另建第二份目录。
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["authorize", "read", "authorize"]);

    await expect(
      reader({ authorize: () => {}, page: { offset: 0, revision: 8 } }),
    ).resolves.toEqual({ status: "failed", code: "revision_conflict" });
  });

  it("drops the snapshot when the attachment changed during the read", async () => {
    let managed = true;
    const reader = createPluginProjectsReadReader(() => ({ getSnapshot: async () => snapshot }));
    await expect(
      reader({
        authorize: () => {
          if (!managed) throw new Error("attachment is no longer current");
        },
      }),
    ).resolves.toBeTruthy();
    managed = false;
    await expect(
      reader({
        authorize: () => {
          if (!managed) throw new Error("attachment is no longer current");
        },
      }),
    ).rejects.toThrow("no longer current");
  });
});

type TransportKind = "stdio" | "websocket" | "memory";

interface HarnessOptions {
  params?: unknown;
  withRead?: boolean;
  readResult?: "view" | "throws" | "none" | "overshared";
  transportKind?: TransportKind;
  workspace?: { workspaceIdentity?: string; remoteSessionId?: string; workspacePath?: string };
  /** 该 client 从一开始就不是本工作区的托管主客户端。 */
  unmanaged?: boolean;
  /** 读取过程中该 client 不再是本工作区的托管主客户端。 */
  detachedDuringRead?: boolean;
  respondThrows?: Error;
}

const managedWorkspace = { workspacePath: "D:/workspace/alpha" };

async function run(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginProjectsFailureReason[] = [];
  let managed: typeof managedWorkspace | undefined = overrides.unmanaged
    ? undefined
    : managedWorkspace;
  const getSnapshot = vi.fn(async () => {
    if (overrides.detachedDuringRead) managed = undefined;
    return snapshot;
  });
  const read = vi.fn(
    async (call: {
      authorize(): void;
      page?: { revision: number; offset: number; limit?: number };
    }) => {
      call.authorize();
      if (overrides.readResult === "throws") throw new Error("catalog read failed");
      if (overrides.readResult === "none") return undefined;
      const current = await getSnapshot();
      const outcome = call.page
        ? projectNativePluginProjectsPage(current, call.page)
        : { status: "available" as const, view: projectNativePluginProjects(current) };
      call.authorize();
      if (overrides.readResult === "overshared") {
        // 越过 wire 契约（夹带路径）的投影不交付。
        return {
          status: "available",
          view: {
            ...projectNativePluginProjects(current),
            projects: [{ memberId: "m", kind: "local", workspacePath: "/secret" }],
          },
        } as never;
      }
      return outcome;
    },
  );
  const client = {
    transportKind: overrides.transportKind ?? "stdio",
    async respond(_id: unknown, result: unknown) {
      if (overrides.respondThrows) throw overrides.respondThrows;
      responses.push(result);
    },
  } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;

  await expect(
    respondToNativePluginProjectsRequest({
      client,
      requestId: 43,
      params: "params" in overrides ? overrides.params : {},
      workspace: overrides.workspace ?? managedWorkspace,
      ...(overrides.withRead === false ? {} : { read }),
      resolveManagedWorkspace: () => managed,
      onFailure: (failure) => failures.push(failure.reason),
    }),
  ).resolves.toBeUndefined();

  return { failures, getSnapshot, read, responses };
}

describe("nativePlugin/readProjects", () => {
  it("answers the committed path-free projection over the trusted private stdio client", async () => {
    const { failures, read, responses } = await run();
    expect(read).toHaveBeenCalledTimes(1);
    expect(failures).toEqual([]);
    expect(responses).toHaveLength(1);
    expect(
      zcodeNativePluginProjectsViewSchema.safeParse((responses[0] as { view: unknown }).view)
        .success,
    ).toBe(true);
    expect(responses[0]).toEqual({
      status: "available",
      view: {
        revision: 9,
        projects: [
          { memberId: "member-alpha", kind: "local" },
          { memberId: "member-beta", kind: "remote" },
        ],
        truncated: false,
      },
    });
  });

  it("delivers one page of the same snapshot for an explicit page selector", async () => {
    const { failures, read, responses } = await run({
      params: { page: { limit: 1, offset: 1, revision: 9 } },
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(failures).toEqual([]);
    expect(responses).toEqual([
      {
        status: "page",
        view: {
          revision: 9,
          projects: [{ memberId: "member-beta", kind: "remote" }],
          offset: 1,
          hasMore: false,
        },
      },
    ]);
  });

  it("answers a stale page with the stable conflict code and no members", async () => {
    const { failures, responses } = await run({ params: { page: { offset: 0, revision: 8 } } });
    expect(failures).toEqual([]);
    expect(responses).toEqual([{ status: "failed", code: "revision_conflict" }]);
  });

  it("never reads the directory for forged page selectors", async () => {
    for (const params of [
      { page: { offset: 0, revision: 9, workspacePath: "/workspace" } },
      { page: { memberId: "member-alpha", offset: 0, revision: 9 } },
      { page: { offset: -1, revision: 9 } },
      { page: { offset: 0, revision: 9, limit: 0 } },
      { page: { offset: 0 } },
      { page: { offset: 0, revision: 9 }, workspace: { workspacePath: "/workspace" } },
      { page: { offset: 0, revision: 9 }, cursor: "next" },
    ]) {
      const { failures, read, responses } = await run({ params });
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["invalid-params"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("never reads the directory for params that carry a target", async () => {
    for (const params of [
      undefined,
      null,
      [],
      { workspace: managedWorkspace },
      { memberId: "member-alpha" },
      { input: {} },
      { path: "D:/workspace/alpha" },
    ]) {
      const { failures, read, responses } = await run({ params });
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["invalid-params"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("fails closed without a window project directory or a trusted attachment", async () => {
    const cases: HarnessOptions[] = [
      // 没有挂载目录的 Host（独立 CLI、standalone Web、远端）不注入读口。
      { withRead: false },
      { transportKind: "websocket" },
      { transportKind: "memory" },
      { workspace: { remoteSessionId: "fixture" } },
      { workspace: { workspaceIdentity: "remote:ssh-beta" } },
      // 该 client 不是本工作区的托管主客户端（已换代或断开）。
      { unmanaged: true },
      // 帧绑定的工作区与 Host 托管的工作区不是同一个。
      { workspace: { workspacePath: "D:/workspace/other" } },
    ];
    for (const overrides of cases) {
      const { failures, responses } = await run(overrides);
      expect(failures).toEqual(["untrusted-client"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("collapses read failures and unwired owners into one unavailable answer", async () => {
    const expected: Record<"throws" | "none" | "overshared", NativePluginProjectsFailureReason[]> =
      {
        // 读取抛错与越界投影各自留下分类原因，但插件只看到同一种不可用。
        throws: ["read-failed"],
        overshared: ["invalid-view"],
        // 装配完成前没有目录所有者：不是失败，只是不可用。
        none: [],
      };
    for (const readResult of ["throws", "none", "overshared"] as const) {
      const { failures, responses } = await run({ readResult });
      expect(responses).toHaveLength(1);
      expect(responses).toEqual([{ status: "unavailable" }]);
      expect(failures).toEqual(expected[readResult]);
    }
  });

  it("delivers nothing when the attachment is replaced while the directory is read", async () => {
    const { failures, read, responses } = await run({ detachedDuringRead: true });
    expect(read).toHaveBeenCalledTimes(1);
    expect(responses).toEqual([{ status: "unavailable" }]);
    expect(failures).toEqual(["read-failed"]);
  });

  it("records a respond failure and never sends a second response", async () => {
    const { failures, responses } = await run({ respondThrows: new Error("transport closed") });
    expect(responses).toEqual([]);
    expect(failures).toEqual(["respond-failed"]);
  });
});

/**
 * 真实所有者接线：同一个 `mountProjectCatalog` 实例既服务受信附件只读面，也回答这条私有帧。
 * 自带的投影实现不允许在帧这一层另建一份目录或另一套 revision。
 */
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

describe("nativePlugin/readProjects over the real window project catalog", () => {
  it("follows the committed directory of the mounted owner", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "native-plugin-projects-home-"));
    cleanup.push(() => rm(homeDir, { recursive: true, force: true }));
    const catalog = mountProjectCatalog({
      settings: { get: async () => ({}) },
      homeDir,
      readWindowWorkspaces: () => [
        { workspacePath: join(homeDir, "alpha"), label: "alpha", workspacePurpose: "project" },
        {
          workspacePath: "/srv/beta",
          workspaceIdentity: "remote:docker:first:/srv/beta",
          remoteSessionId: "active",
          label: "beta",
          workspacePurpose: "project",
        },
      ],
    });
    cleanup.push(async () => catalog.dispose());
    const alpha = await catalog.registerMember({
      kind: "local",
      workspacePath: join(homeDir, "alpha"),
      alias: "Alpha Private Label",
    });
    const beta = await catalog.registerMember({
      kind: "remote",
      workspacePath: "/srv/beta",
      workspaceIdentity: "remote:docker:first:/srv/beta",
    });

    const responses: unknown[] = [];
    const reader = createPluginProjectsReadReader(() => catalog);
    const request = () =>
      respondToNativePluginProjectsRequest({
        client: {
          transportKind: "stdio",
          respond: async (_id: unknown, result: unknown) => {
            responses.push(result);
          },
        } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">,
        requestId: 45,
        params: {},
        workspace: managedWorkspace,
        resolveManagedWorkspace: () => managedWorkspace,
        read: reader,
      });

    await request();
    expect(responses).toEqual([
      {
        status: "available",
        view: {
          revision: (await catalog.getSnapshot()).revision,
          projects: [
            { memberId: alpha.member.id, kind: "local" },
            { memberId: beta.member.id, kind: "remote" },
          ],
          truncated: false,
        },
      },
    ]);
    expect(JSON.stringify(responses[0])).not.toContain(homeDir);
    expect(JSON.stringify(responses[0])).not.toContain("Alpha Private Label");

    // 目录提交后重读：帧交付的是同一个所有者的新已提交快照，不是启动时的副本。
    await catalog.removeMember({ memberId: alpha.member.id });
    await request();
    expect(responses[1]).toMatchObject({
      status: "available",
      view: { projects: [{ memberId: beta.member.id, kind: "remote" }] },
    });
    expect((responses[1] as { view: { revision: number } }).view.revision).toBe(
      (await catalog.getSnapshot()).revision,
    );
  });

  it("pages the same committed owner and rejects a revision that already moved on", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "native-plugin-projects-page-home-"));
    cleanup.push(() => rm(homeDir, { recursive: true, force: true }));
    const names = ["alpha", "beta", "gamma"];
    const catalog = mountProjectCatalog({
      settings: { get: async () => ({}) },
      homeDir,
      readWindowWorkspaces: () =>
        names.map((name) => ({
          label: name,
          workspacePath: join(homeDir, name),
          workspacePurpose: "project",
        })),
    });
    cleanup.push(async () => catalog.dispose());
    const registered = [];
    for (const name of names) {
      registered.push(
        await catalog.registerMember({ kind: "local", workspacePath: join(homeDir, name) }),
      );
    }

    const responses: unknown[] = [];
    const request = (page: { offset: number; limit?: number; revision: number }) =>
      respondToNativePluginProjectsRequest({
        client: {
          transportKind: "stdio",
          respond: async (_id: unknown, result: unknown) => {
            responses.push(result);
          },
        } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">,
        requestId: 47,
        params: { page },
        workspace: managedWorkspace,
        resolveManagedWorkspace: () => managedWorkspace,
        read: createPluginProjectsReadReader(() => catalog),
      });

    const seeded = await catalog.getSnapshot();
    await request({ offset: 0, limit: 2, revision: seeded.revision });
    expect(responses[0]).toEqual({
      status: "page",
      view: {
        hasMore: true,
        offset: 0,
        projects: registered.slice(0, 2).map((entry) => ({
          kind: "local",
          memberId: entry.member.id,
        })),
        nextOffset: 2,
        revision: seeded.revision,
      },
    });
    await request({ offset: 2, limit: 2, revision: seeded.revision });
    expect(responses[1]).toMatchObject({
      status: "page",
      view: {
        hasMore: false,
        offset: 2,
        projects: [{ memberId: registered[2]!.member.id, kind: "local" }],
      },
    });
    expect(JSON.stringify(responses)).not.toContain(homeDir);

    // 目录已提交新修订号：带着旧修订号的下一页整页拒绝，不交付混版本的成员。
    await catalog.removeMember({ memberId: registered[0]!.member.id });
    await request({ offset: 0, limit: 2, revision: seeded.revision });
    expect(responses[2]).toEqual({ status: "failed", code: "revision_conflict" });
    const current = await catalog.getSnapshot();
    await request({ offset: 0, limit: 2, revision: current.revision });
    expect(responses[3]).toMatchObject({
      status: "page",
      view: {
        hasMore: false,
        revision: current.revision,
        projects: registered.slice(1).map((entry) => ({
          kind: "local",
          memberId: entry.member.id,
        })),
      },
    });
  });
});
