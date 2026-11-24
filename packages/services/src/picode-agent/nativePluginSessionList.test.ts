import {
  NATIVE_PLUGIN_SESSION_LIST_KINDS,
  NATIVE_PLUGIN_SESSION_LIST_LIMITS,
  NATIVE_PLUGIN_SESSION_LIST_SORT_BY,
  zcodeNativePluginSessionListResultSchema,
  type ZCodeNativePluginSessionListResult,
  type ZCodeTaskMeta,
} from "@picode/shared";
import { describe, expect, it } from "vitest";
import {
  PLUGIN_TASK_METADATA_MAX_LIMIT,
  PLUGIN_TASK_METADATA_MAX_SCAN,
  PLUGIN_TASK_METADATA_MAX_TITLE_LENGTH,
  type PluginTaskMetadataTaskPort,
} from "#src/plugin-session-metadata/index.js";
import type { ZCodeTaskListKind, ZCodeTaskListSortBy } from "#src/session/picodeTaskListTypes.js";
import {
  createNativePluginSessionListOwner,
  createPluginSessionListReadReader,
  respondToNativePluginSessionListRequest,
  type NativePluginSessionListBinding,
  type NativePluginSessionListFailureReason,
} from "./nativePluginSessionList.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readSessionList` 的 Host 侧验收（OpenSpec 3.2 的会话列表读面）。
 *
 * 覆盖三件事：读取只落在绑定工作区的元数据所有者上（分页位置保持、不做客户端筛选）、
 * 作用域由 owner 端口复核（不能借载荷扩到别的工作区）、以及应答边界（受信私有 stdio、
 * 严格帧、有界页或一次不可用）。领域提交、订阅与写动作由 `plugin-session-metadata` 覆盖。
 */

const WORKSPACE = { workspacePath: "D:/workspace/alpha" };

function meta(index: number, overrides: Partial<ZCodeTaskMeta> = {}): ZCodeTaskMeta {
  return {
    createdAt: 1_700_000_000_000 + index,
    mode: "build",
    taskId: `session-${index}`,
    title: `标题 ${index}`,
    traceId: `trace-${index}`,
    updatedAt: 1_700_000_100_000 + index,
    workspacePath: WORKSPACE.workspacePath,
    ...overrides,
  } as ZCodeTaskMeta;
}

type ListParams = Parameters<PluginTaskMetadataTaskPort["listTaskList"]>[0];
type ListResult = Awaited<ReturnType<PluginTaskMetadataTaskPort["listTaskList"]>>;

interface FakeTasks {
  port: PluginTaskMetadataTaskPort;
  /** 每次领域调用按方法名记录入参；读帧只允许 `listTaskList`。 */
  calls: Record<string, unknown[]>;
  listTaskList(params: ListParams): Promise<ListResult>;
}

function createFakeTasks(): FakeTasks {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, params: unknown) => {
    (calls[name] ??= []).push(params);
  };
  // 写动作与批量删除不在这条帧上：被调用即测试失败。
  const forbidden = (name: string) => async () => {
    record(name, undefined);
    throw new Error(`${name} is not part of the session.list read frame`);
  };
  const fakes: FakeTasks = {
    calls,
    async listTaskList(params) {
      const rows = Array.from({ length: 3 }, (_, index) => meta(index));
      const limit = params.limit ?? rows.length;
      return { hasMore: limit < rows.length, items: rows.slice(0, limit), total: rows.length };
    },
    port: undefined as unknown as PluginTaskMetadataTaskPort,
  };
  fakes.port = {
    archiveTask: forbidden("archiveTask"),
    createTask: forbidden("createTask"),
    deleteArchivedTasks: forbidden("deleteArchivedTasks"),
    listTaskList: async (params: ListParams) => {
      record("listTaskList", params);
      return fakes.listTaskList(params);
    },
    renameTask: forbidden("renameTask"),
    setTaskPinned: forbidden("setTaskPinned"),
    setTaskUnread: forbidden("setTaskUnread"),
    unarchiveTask: forbidden("unarchiveTask"),
  } as unknown as PluginTaskMetadataTaskPort;
  return fakes;
}

function page(total: number, limit: number) {
  const rows = Array.from({ length: total }, (_, index) =>
    meta(index, index === 2 ? { titleRevision: 4, unreadAt: 9 } : {}),
  );
  return { hasMore: limit < rows.length, items: rows.slice(0, limit), total: rows.length };
}

describe("session.list wire mirrors the adapter authority", () => {
  it("keeps the frame limits and enum values equal to the adapter's", () => {
    expect(NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxItems).toBe(PLUGIN_TASK_METADATA_MAX_LIMIT);
    expect(NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxScanRows).toBe(PLUGIN_TASK_METADATA_MAX_SCAN);
    expect(NATIVE_PLUGIN_SESSION_LIST_LIMITS.maxTitleChars).toBe(
      PLUGIN_TASK_METADATA_MAX_TITLE_LENGTH,
    );
    // 两边都是穷举字面量：领域 union 增删时这里编译失败，帧不会漏掉或多收一个值。
    const kinds: Record<ZCodeTaskListKind, true> = {
      active: true,
      archived: true,
      pinned: true,
      timeline: true,
    };
    const sortBy: Record<ZCodeTaskListSortBy, true> = { created: true, updated: true };
    expect([...NATIVE_PLUGIN_SESSION_LIST_KINDS].sort()).toEqual(Object.keys(kinds).sort());
    expect([...NATIVE_PLUGIN_SESSION_LIST_SORT_BY].sort()).toEqual(Object.keys(sortBy).sort());
  });
});

describe("createPluginSessionListReadReader", () => {
  it("reads only the bound workspace and keeps the page position", async () => {
    const tasks = createFakeTasks();
    tasks.listTaskList = async (params) => page(120, params.limit ?? 120);
    const read = createPluginSessionListReadReader(() => tasks.port);

    const result = await read({
      authorize: () => {},
      commandId: "session.list:43",
      input: { limit: 50 },
      workspace: WORKSPACE,
    });

    // 领域查询没有 offset：适配器按 offset + limit 有限扫描后切片，帧只交付页位置。
    expect(tasks.calls.listTaskList).toEqual([
      {
        kind: "timeline",
        limit: 50,
        sortBy: "updated",
        workspaceScopes: [{ workspacePath: WORKSPACE.workspacePath }],
      },
    ]);
    expect(result).toMatchObject({
      status: "available",
      view: { kind: "timeline", total: 120, offset: 0, hasMore: true, nextOffset: 50 },
    });
    const view = (result as { view: { items: Array<Record<string, unknown>> } }).view;
    expect(view.items).toHaveLength(50);
    expect(view.items[0]).toEqual({
      createdAt: 1_700_000_000_000,
      sessionId: "session-0",
      title: "标题 0",
      updatedAt: 1_700_000_100_000,
    });
    // 显式标题版本与未读时刻原样透传，缺省时不出现在键里。
    expect(view.items[2]).toEqual({
      createdAt: 1_700_000_000_002,
      sessionId: "session-2",
      title: "标题 2",
      titleRevision: 4,
      unreadAt: 9,
      updatedAt: 1_700_000_100_002,
    });
    expect(zcodeNativePluginSessionListResultSchema.safeParse(result).success).toBe(true);
    // 只读帧不碰写动作，也不读历史正文：调用记录里只有列表查询。
    expect(Object.keys(tasks.calls)).toEqual(["listTaskList"]);
    expect(JSON.stringify(result)).not.toContain(WORKSPACE.workspacePath);
    expect(JSON.stringify(result)).not.toContain("trace-");
  });

  it("passes filters through and slices deeper pages from one bounded scan", async () => {
    const tasks = createFakeTasks();
    tasks.listTaskList = async (params) => page(120, params.limit ?? 120);
    const read = createPluginSessionListReadReader(() => tasks.port);

    const result = await read({
      authorize: () => {},
      commandId: "session.list:44",
      input: { kind: "archived", limit: 50, offset: 100, search: "周报", sortBy: "created" },
      workspace: WORKSPACE,
    });

    // 过滤条件原样交给领域，桥内不做二次筛选或排序。
    expect(tasks.calls.listTaskList).toEqual([
      {
        kind: "archived",
        limit: 150,
        search: "周报",
        sortBy: "created",
        workspaceScopes: [{ workspacePath: WORKSPACE.workspacePath }],
      },
    ]);
    expect(result).toMatchObject({
      status: "available",
      view: { kind: "archived", offset: 100, total: 120, hasMore: false },
    });
    expect((result as { view: { items: unknown[] } }).view.items).toHaveLength(20);
    expect((result as { view: { nextOffset?: number } }).view.nextOffset).toBeUndefined();
  });

  it("rejects deep paging and malformed payloads without touching the domain", async () => {
    const tasks = createFakeTasks();
    const read = createPluginSessionListReadReader(() => tasks.port);

    for (const input of [
      { limit: 100, offset: PLUGIN_TASK_METADATA_MAX_SCAN - 99 },
      { offset: -1 },
      { kind: "everything" },
      { sortBy: "alphabetical" },
      { search: "x".repeat(201) },
      { kind: "timeline", limit: 1, workspacePath: "D:/workspace/other" },
      { kind: "timeline", workspaceKey: "other" },
      { unexpected: true },
      "payload",
    ]) {
      const result = await read({
        authorize: () => {},
        commandId: "session.list:45",
        input,
        workspace: WORKSPACE,
      });
      expect(result).toEqual({ status: "failed", code: "invalid_request" });
    }
    expect(tasks.calls.listTaskList).toBeUndefined();
  });

  it("answers undefined while the metadata owner is not wired", async () => {
    const read = createPluginSessionListReadReader(() => undefined);
    await expect(
      read({ authorize: () => {}, commandId: "session.list:46", input: {}, workspace: WORKSPACE }),
    ).resolves.toBeUndefined();
  });

  it("keeps domain failures opaque and re-checks the attachment around the read", async () => {
    const tasks = createFakeTasks();
    tasks.listTaskList = async () => {
      throw new Error("E:/workspace/alpha/sessions.sqlite is locked");
    };
    const read = createPluginSessionListReadReader(() => tasks.port);
    const failed = await read({
      authorize: () => {},
      commandId: "session.list:47",
      input: {},
      workspace: WORKSPACE,
    });
    expect(failed).toEqual({ status: "failed", code: "list_failed" });
    expect(JSON.stringify(failed)).not.toContain("sqlite");

    tasks.listTaskList = async (params) => page(1, params.limit ?? 1);
    // 读取前已换代：不查领域。
    const checks: string[] = [];
    const beforeRead = createPluginSessionListReadReader(() => tasks.port);
    await expect(
      beforeRead({
        authorize: () => {
          checks.push("authorize");
          throw new Error("Native plugin session list binding is no longer current");
        },
        commandId: "session.list:48",
        input: {},
        workspace: WORKSPACE,
      }),
    ).rejects.toThrow("no longer current");
    expect(tasks.calls.listTaskList).toHaveLength(1);

    // 读取期间换代：结果作废，不交付旧页。
    let managed = true;
    const duringRead = createPluginSessionListReadReader(() => ({
      ...tasks.port,
      listTaskList: async (params) => {
        managed = false;
        return page(1, params.limit ?? 1);
      },
    }));
    await expect(
      duringRead({
        authorize: () => {
          if (!managed) throw new Error("Native plugin session list binding is no longer current");
        },
        commandId: "session.list:49",
        input: {},
        workspace: WORKSPACE,
      }),
    ).rejects.toThrow("no longer current");
  });
});

describe("createNativePluginSessionListOwner", () => {
  function binding(authorize: () => void = () => {}): NativePluginSessionListBinding {
    return {
      authorize,
      bindingId: "native-plugin/readSessionList#D:/workspace/alpha",
      workspaceKey: WORKSPACE.workspacePath,
      workspacePath: WORKSPACE.workspacePath,
    };
  }

  it("re-checks the attachment around the produced value", async () => {
    const scope = { kind: "workspace", workspaceKey: WORKSPACE.workspacePath } as const;
    const scopedOrder: string[] = [];
    const scoped = createNativePluginSessionListOwner(
      binding(() => {
        scopedOrder.push("authorize");
      }),
    );
    await expect(scoped.deliver(binding(), { produce: async () => "page", scope })).resolves.toBe(
      "page",
    );
    // 读取前、产出后各复核一次：读取期间换代的结果不得交付。
    expect(scopedOrder).toEqual(["authorize", "authorize"]);

    // 没有作用域声明时不额外比对工作区，但读取方仍会在交付前后各查一次绑定。
    const unscopedOrder: string[] = [];
    const unscoped = createNativePluginSessionListOwner(
      binding(() => {
        unscopedOrder.push("authorize");
      }),
    );
    await expect(unscoped.deliver(binding(), { produce: async () => "page" })).resolves.toBe(
      "page",
    );
    expect(unscopedOrder).toEqual(["authorize", "authorize"]);
  });

  it("refuses any scope outside the bound workspace and every write", async () => {
    const owner = createNativePluginSessionListOwner(binding());
    const produce = async () => "leak";

    // 跨工作区、单会话作用域与缺失的绑定都不是这条帧能扩出去的方向。
    for (const scope of [
      { kind: "workspace", workspaceKey: "D:/workspace/other" },
      { kind: "session", sessionId: "session-1", workspaceKey: WORKSPACE.workspacePath },
      { kind: "workspace" },
    ]) {
      await expect(owner.deliver(binding(), { produce, scope } as never)).rejects.toThrow(
        "outside the bound workspace",
      );
    }

    // 读帧没有写动作：commit 明确拒绝，不把写悄悄落到领域。
    await expect(
      owner.commit(binding(), {
        prepare: async () => undefined,
        write: () => "written",
      }),
    ).rejects.toThrow("cannot write");
  });
});

type TransportKind = "stdio" | "websocket" | "memory";

const managedWorkspace = { ...WORKSPACE };

/** 帧里只有 identity/path；`remoteSessionId` 是 Host 侧连接事实，不进载荷。 */
function wireWorkspace(workspace: { workspacePath: string; workspaceIdentity?: string }): {
  workspacePath: string;
  workspaceIdentity?: string;
} {
  return {
    workspacePath: workspace.workspacePath,
    ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
  };
}

interface HarnessOptions {
  params?: unknown;
  withRead?: boolean;
  readResult?: "page" | "failed" | "throws" | "none" | "overshared";
  transportKind?: TransportKind;
  workspace?: { workspacePath: string; workspaceIdentity?: string; remoteSessionId?: string };
  /** 该 client 从一开始就不是本工作区的托管主客户端。 */
  unmanaged?: boolean;
  /** 读取过程中该 client 不再是本工作区的托管主客户端。 */
  detachedDuringRead?: boolean;
  respondThrows?: Error;
}

async function run(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginSessionListFailureReason[] = [];
  const commandIds: string[] = [];
  let managed: typeof managedWorkspace | undefined = overrides.unmanaged
    ? undefined
    : managedWorkspace;
  const read = async (call: {
    authorize(): void;
    commandId: string;
    input: unknown;
  }): Promise<ZCodeNativePluginSessionListResult | undefined> => {
    commandIds.push(call.commandId);
    call.authorize();
    if (overrides.detachedDuringRead) managed = undefined;
    if (overrides.readResult === "throws") throw new Error("session index read failed");
    if (overrides.readResult === "none") return undefined;
    if (overrides.readResult === "failed") return { status: "failed", code: "list_failed" };
    if (overrides.readResult === "overshared") {
      // 越过 wire 契约（夹带路径、页位置不自洽）的投影不交付。
      return {
        status: "available",
        view: {
          kind: "timeline",
          items: [{ ...meta(0), workspacePath: WORKSPACE.workspacePath }],
          total: 1,
          offset: 0,
          hasMore: false,
        },
      } as never;
    }
    return {
      status: "available",
      view: {
        kind: "timeline",
        items: [{ createdAt: 1, sessionId: "session-0", title: "标题 0", updatedAt: 2 }],
        total: 1,
        offset: 0,
        hasMore: false,
      },
    };
  };
  const client = {
    async respond(_id: unknown, result: unknown) {
      if (overrides.respondThrows) throw overrides.respondThrows;
      responses.push(result);
    },
    transportKind: overrides.transportKind ?? "stdio",
  } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;

  await expect(
    respondToNativePluginSessionListRequest({
      client,
      ...(overrides.withRead === false ? {} : { read }),
      onFailure: (failure) => failures.push(failure.reason),
      params:
        "params" in overrides
          ? overrides.params
          : {
              input: { limit: 10 },
              workspace: wireWorkspace(overrides.workspace ?? managedWorkspace),
            },
      requestId: 43,
      resolveManagedWorkspace: () => managed,
      workspace: overrides.workspace ?? managedWorkspace,
    }),
  ).resolves.toBeUndefined();

  return { commandIds, failures, responses };
}

describe("nativePlugin/readSessionList", () => {
  it("answers the committed bounded page over the trusted private stdio client", async () => {
    const { commandIds, failures, responses } = await run();
    expect(failures).toEqual([]);
    expect(responses).toHaveLength(1);
    expect(zcodeNativePluginSessionListResultSchema.safeParse(responses[0]).success).toBe(true);
    expect(responses[0]).toMatchObject({ status: "available", view: { hasMore: false, total: 1 } });
    // commandId 只用于适配器的回执口径：读路径不记忆、不重放，按请求号派生。
    expect(commandIds).toEqual(["session.list:43"]);
  });

  it("delivers the adapter's stable failure code instead of the response text", async () => {
    const { failures, responses } = await run({ readResult: "failed" });
    expect(failures).toEqual([]);
    expect(responses).toEqual([{ status: "failed", code: "list_failed" }]);
  });

  it("never reads for params that carry a target or a second workspace", async () => {
    for (const params of [
      undefined,
      null,
      [],
      { workspace: { workspacePath: "  " }, input: {} },
      { input: {} },
      { sessionId: "session-1", workspace: managedWorkspace, input: {} },
      { attachmentId: "attachment-1", workspace: managedWorkspace, input: {} },
    ]) {
      const { commandIds, failures, responses } = await run({ params });
      expect(commandIds).toEqual([]);
      expect(failures).toEqual(["invalid-params"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("fails closed without a wired owner or a trusted attachment", async () => {
    const cases: HarnessOptions[] = [
      // 没有元数据所有者的 Host（独立 CLI、standalone Web、远端）不注入读口。
      { withRead: false },
      { transportKind: "websocket" },
      { transportKind: "memory" },
      { workspace: { remoteSessionId: "fixture", workspacePath: WORKSPACE.workspacePath } },
      {
        workspace: {
          workspaceIdentity: "remote:ssh-beta",
          workspacePath: WORKSPACE.workspacePath,
        },
      },
      // 该 client 不是本工作区的托管主客户端（已换代或断开）。
      { unmanaged: true },
      // wireClient 绑定的工作区与 Host 托管的工作区不是同一个。
      { workspace: { workspacePath: "D:/workspace/other" } },
    ];
    for (const overrides of cases) {
      const { commandIds, failures, responses } = await run(overrides);
      expect(commandIds).toEqual([]);
      expect(failures).toEqual(["untrusted-client"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("refuses a frame that names another workspace than the managed one", async () => {
    const { commandIds, failures, responses } = await run({
      params: { input: {}, workspace: { workspacePath: "D:/workspace/other" } },
    });
    expect(commandIds).toEqual([]);
    expect(failures).toEqual(["workspace-mismatch"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("collapses read failures, detachments and oversized projections into one answer", async () => {
    const expected: Partial<Record<string, NativePluginSessionListFailureReason[]>> = {
      none: [],
      overshared: ["invalid-view"],
      throws: ["read-failed"],
    };
    for (const readResult of ["none", "overshared", "throws"] as const) {
      const { failures, responses } = await run({ readResult });
      expect(responses).toEqual([{ status: "unavailable" }]);
      expect(failures).toEqual(expected[readResult]);
    }
  });

  it("delivers nothing when the attachment is replaced while the page is read", async () => {
    const { commandIds, failures, responses } = await run({ detachedDuringRead: true });
    expect(commandIds).toHaveLength(1);
    expect(responses).toEqual([{ status: "unavailable" }]);
    expect(failures).toEqual(["read-failed"]);
  });

  it("records a respond failure and never sends a second response", async () => {
    const { failures, responses } = await run({ respondThrows: new Error("transport closed") });
    expect(responses).toEqual([]);
    expect(failures).toEqual(["respond-failed"]);
  });
});
