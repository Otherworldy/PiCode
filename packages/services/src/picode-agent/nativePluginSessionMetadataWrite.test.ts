import { buildRemoteWorkspaceIdentity, type ZCodeTaskMeta } from "@picode/shared";
import { describe, expect, it } from "vitest";
import type { PluginTaskMetadataTaskPort } from "#src/plugin-session-metadata/index.js";
import {
  createNativePluginSessionMetadataWriteDispatcher,
  createNativePluginSessionMetadataWriteOwner,
  type NativePluginSessionMetadataWriteBinding,
  type NativePluginSessionMetadataWriteGrant,
  type NativePluginSessionMetadataWriteReader,
  type NativePluginSessionMetadataWriteWorkspace,
} from "./nativePluginSessionMetadataWrite.js";

/**
 * 选中会话元数据写入的 Host 侧验收（OpenSpec 3.2 的单会话写切片）。
 *
 * 覆盖四件事：写入目标只取 Host 已复核的工作区与选中会话（载荷改不了目标）、
 * 写动作必须落在本切片放行的动作与已授权能力上、每次提交消费一次真实用户手势，
 * 以及回执的口径（领域确认值、已读 CAS 的 stale、同一绑定重发与换代后不复用回执）。
 */

const WORKSPACE: NativePluginSessionMetadataWriteWorkspace = {
  workspaceIdentity: "identity-alpha",
  workspacePath: "D:/workspace/alpha",
};
const SESSION_ID = "session-9";

function meta(overrides: Partial<ZCodeTaskMeta> = {}): ZCodeTaskMeta {
  return {
    createdAt: 1_700_000_000_000,
    mode: "build",
    taskId: SESSION_ID,
    title: "原标题",
    titleRevision: 4,
    traceId: "trace-9",
    updatedAt: 1_700_000_100_000,
    workspacePath: WORKSPACE.workspacePath,
    workspaceIdentity: WORKSPACE.workspaceIdentity,
    ...overrides,
  } as ZCodeTaskMeta;
}

type RenameParams = Parameters<PluginTaskMetadataTaskPort["renameTask"]>[0];
type UnreadParams = Parameters<PluginTaskMetadataTaskPort["setTaskUnread"]>[0];
type UnreadCasParams = Parameters<PluginTaskMetadataTaskPort["clearTaskUnreadIfMatches"]>[0];
type DeleteParams = Parameters<PluginTaskMetadataTaskPort["deleteArchivedTasks"]>[0];
type DeleteResult = Awaited<ReturnType<PluginTaskMetadataTaskPort["deleteArchivedTasks"]>>;

function createFakeTasks() {
  /** 每次领域调用按方法名记录入参；本切片之外的写接口被调用即记录为越界。 */
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, params: unknown) => {
    (calls[name] ??= []).push(params);
  };
  const handlers = {
    archiveTask: async (): Promise<ZCodeTaskMeta> => meta(),
    clearTaskUnreadIfMatches: async (
      params: UnreadCasParams,
    ): Promise<{ cleared: boolean; meta: ZCodeTaskMeta }> => ({
      cleared: true,
      meta: params.expectedUnreadAt === 42 ? meta() : meta({ unreadAt: params.expectedUnreadAt }),
    }),
    // 删除已归档只走批量接口：归档 guard + tombstone 把目标记进 deleted/skipped 而不是物理删历史。
    deleteArchivedTasks: async (params: DeleteParams): Promise<DeleteResult> => ({
      deletedTaskIds: params.taskIds,
      failedTaskIds: [],
      skippedTaskIds: [],
    }),
    renameTask: async (params: RenameParams): Promise<ZCodeTaskMeta> =>
      meta({ title: params.title, titleRevision: 5 }),
    // 端口把入参交给领域派发：假件同样接收参数（本切片不校验它），否则调用处类型不成立。
    setTaskPinned: async (_params: unknown): Promise<ZCodeTaskMeta> => meta(),
    setTaskUnread: async (params: UnreadParams): Promise<ZCodeTaskMeta> =>
      params.unread ? meta({ unreadAt: 42 }) : meta(),
    unarchiveTask: async (_params: unknown): Promise<ZCodeTaskMeta> => meta(),
  };
  const forbidden = (name: string) => async () => {
    record(name, undefined);
    throw new Error(`${name} is not part of the selected-session write slice`);
  };
  const port: PluginTaskMetadataTaskPort = {
    archiveTask: async () => {
      record("archiveTask", undefined);
      return handlers.archiveTask();
    },
    clearTaskUnreadIfMatches: async (params) => {
      record("clearTaskUnreadIfMatches", params);
      return handlers.clearTaskUnreadIfMatches(params);
    },
    createTask: forbidden("createTask"),
    deleteArchivedTasks: async (params) => {
      record("deleteArchivedTasks", params);
      return handlers.deleteArchivedTasks(params);
    },
    listTaskList: forbidden("listTaskList"),
    renameTask: async (params) => {
      record("renameTask", params);
      return handlers.renameTask(params);
    },
    setTaskPinned: async (params) => {
      record("setTaskPinned", params);
      return handlers.setTaskPinned(params);
    },
    setTaskUnread: async (params) => {
      record("setTaskUnread", params);
      return handlers.setTaskUnread(params);
    },
    unarchiveTask: async (params) => {
      record("unarchiveTask", params);
      return handlers.unarchiveTask(params);
    },
  };
  return { calls, handlers, port };
}

function createGrant(
  overrides: Partial<NativePluginSessionMetadataWriteGrant> = {},
): NativePluginSessionMetadataWriteGrant {
  return {
    authorize: () => {},
    bindingId: "binding:demo:1",
    capabilities: ["session.rename"],
    consumeUserGesture: () => true,
    generation: 1,
    sessionId: SESSION_ID,
    ...overrides,
  };
}

function createDispatcher(
  tasks: PluginTaskMetadataTaskPort | undefined,
  options: { maxBindings?: number; maxRememberedCommands?: number } = {},
): NativePluginSessionMetadataWriteReader {
  return createNativePluginSessionMetadataWriteDispatcher({
    resolveTasks: () => tasks,
    ...options,
  });
}

async function write(
  dispatcher: NativePluginSessionMetadataWriteReader,
  overrides: {
    action?: string;
    commandId?: string;
    grant?: NativePluginSessionMetadataWriteGrant;
    input?: unknown;
    workspace?: NativePluginSessionMetadataWriteWorkspace;
  } = {},
) {
  return dispatcher({
    action: overrides.action ?? "session.rename",
    commandId: overrides.commandId ?? "command-1",
    grant: overrides.grant ?? createGrant(),
    input: "input" in overrides ? overrides.input : { title: "新标题" },
    workspace: overrides.workspace ?? WORKSPACE,
  });
}

describe("createNativePluginSessionMetadataWriteDispatcher", () => {
  it("renames the selected session and answers with the confirmed metadata", async () => {
    const fakes = createFakeTasks();
    const result = await write(createDispatcher(fakes.port));

    expect(fakes.calls.renameTask).toEqual([
      {
        taskId: SESSION_ID,
        title: "新标题",
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    expect(result).toEqual({
      retryable: false,
      session: {
        createdAt: 1_700_000_000_000,
        sessionId: SESSION_ID,
        title: "新标题",
        titleRevision: 5,
        updatedAt: 1_700_000_100_000,
      },
      status: "ok",
    });
  });

  it("keeps the domain-confirmed title instead of echoing the requested one", async () => {
    const fakes = createFakeTasks();
    fakes.handlers.renameTask = async () => meta({ title: "另一端的标题", titleRevision: 7 });

    const result = await write(createDispatcher(fakes.port));

    expect(result).toMatchObject({
      session: { title: "另一端的标题", titleRevision: 7 },
      status: "ok",
    });
  });

  it("does not let the payload redirect the write", async () => {
    const fakes = createFakeTasks();
    const result = await write(createDispatcher(fakes.port), {
      input: {
        sessionId: "session-other",
        title: "新标题",
        workspacePath: "D:/workspace/beta",
      },
    });

    expect(result.status).toBe("ok");
    expect(fakes.calls.renameTask).toEqual([
      {
        taskId: SESSION_ID,
        title: "新标题",
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
  });

  it("rejects writes that are not part of this slice", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);

    for (const action of ["session.group", "session.list", "session.unknown"]) {
      const result = await write(dispatcher, {
        action,
        grant: createGrant({ capabilities: [action] }),
        input: {},
      });
      expect(result).toEqual({
        code: "plugin_capability_unsupported",
        retryable: false,
        status: "rejected",
      });
    }
    expect(fakes.calls).toEqual({});
  });

  it("requires a workspace binding and consumes one gesture before creating", async () => {
    const fakes = createFakeTasks();
    let gestures = 0;
    const bound = createGrant({
      capabilities: ["session.create"],
      consumeUserGesture: () => { gestures += 1; return false; },
    });
    const dispatcher = createDispatcher(fakes.port);
    for (const [grant, input, code] of [
      [bound, {}, "invalid-target"],
      [{ ...bound, sessionId: undefined }, { title: "injected" }, "invalid-input"],
      [{ ...bound, sessionId: undefined }, {}, "gesture-missing"],
    ] as const) {
      expect(await write(dispatcher, { action: "session.create", grant, input })).toEqual({
        code, retryable: false, status: "rejected",
      });
    }
    expect(gestures).toBe(1);
    expect(fakes.calls).toEqual({});
  });

  it("requires the reviewed capability of the action", async () => {
    const fakes = createFakeTasks();
    const result = await write(createDispatcher(fakes.port), {
      grant: createGrant({ capabilities: ["session.unread"] }),
    });

    expect(result).toEqual({
      code: "plugin_capability_unsupported",
      retryable: false,
      status: "rejected",
    });
    expect(fakes.calls).toEqual({});
  });

  it("writes nothing without an admitted user gesture", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);

    for (const consumeUserGesture of [
      () => false,
      async () => false,
      () => {
        throw new Error("gesture bridge is gone");
      },
      undefined as unknown as () => boolean,
    ]) {
      const result = await write(dispatcher, { grant: createGrant({ consumeUserGesture }) });
      expect(result).toEqual({ code: "gesture-missing", retryable: false, status: "rejected" });
    }
    expect(fakes.calls).toEqual({});
  });

  it("pins the frozen session and keeps the receipt free of list membership", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);
    const grant = createGrant({ capabilities: ["session.pin"] });

    const pinned = await write(dispatcher, {
      action: "session.pin",
      commandId: "command-pin",
      grant,
      input: { pinned: true },
    });

    expect(fakes.calls.setTaskPinned).toEqual([
      {
        pinned: true,
        taskId: SESSION_ID,
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    // 回执只有领域确认后的元数据：`pinned` 是列表成员关系，由列表 `kind` 与领域事件决定。
    expect(pinned).toEqual({
      retryable: false,
      session: {
        createdAt: 1_700_000_000_000,
        sessionId: SESSION_ID,
        title: "原标题",
        titleRevision: 4,
        updatedAt: 1_700_000_100_000,
      },
      status: "ok",
    });
    expect(pinned).not.toHaveProperty("session.pinned");

    const unpinned = await write(dispatcher, {
      action: "session.pin",
      commandId: "command-unpin",
      grant,
      input: { pinned: false },
    });
    expect(fakes.calls.setTaskPinned?.[1]).toMatchObject({ pinned: false });
    expect(unpinned).toMatchObject({ status: "ok" });
  });

  it("archives and restores through their own single write entry", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);
    const grant = createGrant({ capabilities: ["session.archive"] });

    const archived = await write(dispatcher, {
      action: "session.archive",
      commandId: "command-archive",
      grant,
      input: { archived: true },
    });
    expect(fakes.calls.archiveTask).toHaveLength(1);
    expect(fakes.calls.unarchiveTask).toBeUndefined();
    expect(archived).toMatchObject({ status: "ok", session: { sessionId: SESSION_ID } });
    expect(archived).not.toHaveProperty("session.archived");

    const restored = await write(dispatcher, {
      action: "session.archive",
      commandId: "command-restore",
      grant,
      input: { archived: false },
    });
    expect(fakes.calls.unarchiveTask).toEqual([
      {
        taskId: SESSION_ID,
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    expect(fakes.calls.archiveTask).toHaveLength(1);
    expect(restored).toMatchObject({ status: "ok" });
  });

  it("deletes the archived row through the batch guard and answers with a deletion projection", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);
    const grant = createGrant({ capabilities: ["session.deleteArchived"] });

    const deleted = await write(dispatcher, {
      action: "session.deleteArchived",
      commandId: "command-delete",
      grant,
      input: { confirmDelete: true },
    });

    // 只走批量归档删除：单条 `deleteArchivedTask` 会先删 Pi 会话文件再检查归档状态。
    expect(fakes.calls.deleteArchivedTasks).toEqual([
      {
        taskIds: [SESSION_ID],
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    // 删除回执不带会话元数据：那一行已经不在列表里，只回有界删除投影。
    expect(deleted).toEqual({
      deletion: { outcome: "deleted", sessionId: SESSION_ID },
      retryable: true,
      status: "deleted",
    });
    expect(deleted).not.toHaveProperty("session");
  });

  it("reports a guarded no-op as conflict when the target left the archive", async () => {
    const fakes = createFakeTasks();
    fakes.handlers.deleteArchivedTasks = async (params) => ({
      deletedTaskIds: [],
      failedTaskIds: [],
      skippedTaskIds: params.taskIds,
    });

    const result = await write(createDispatcher(fakes.port), {
      action: "session.deleteArchived",
      commandId: "command-delete-conflict",
      grant: createGrant({ capabilities: ["session.deleteArchived"] }),
      input: { confirmDelete: true },
    });

    // 已恢复的会话既没删也没报错：回执是 `conflict`，`retryable` 仍为 true（重发同样安全）。
    expect(result).toEqual({
      code: "task-state-conflict",
      deletion: { outcome: "conflict", sessionId: SESSION_ID },
      retryable: true,
      status: "conflict",
    });
    expect(result).not.toHaveProperty("session");
  });

  it("reports a deletion failure with a failed projection instead of success", async () => {
    const fakes = createFakeTasks();
    fakes.handlers.deleteArchivedTasks = async (params) => ({
      deletedTaskIds: [],
      failedTaskIds: params.taskIds,
      skippedTaskIds: [],
    });

    const result = await write(createDispatcher(fakes.port), {
      action: "session.deleteArchived",
      commandId: "command-delete-failed",
      grant: createGrant({ capabilities: ["session.deleteArchived"] }),
      input: { confirmDelete: true },
    });

    expect(result).toEqual({
      code: "task-service-failed",
      deletion: { outcome: "failed", sessionId: SESSION_ID },
      retryable: true,
      status: "failed",
    });
    expect(result).not.toHaveProperty("session");
  });

  it("requires the reviewed delete capability and a user gesture before the domain", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);

    // 别的会话能力不能借来删行。
    expect(
      await write(dispatcher, {
        action: "session.deleteArchived",
        commandId: "command-delete-denied",
        grant: createGrant({ capabilities: ["session.archive"] }),
        input: { confirmDelete: true },
      }),
    ).toEqual({ code: "plugin_capability_unsupported", retryable: false, status: "rejected" });
    // 没有真实手势同样不进入领域，且拒绝本身不可重发。
    expect(
      await write(dispatcher, {
        action: "session.deleteArchived",
        commandId: "command-delete-no-gesture",
        grant: createGrant({
          capabilities: ["session.deleteArchived"],
          consumeUserGesture: () => false,
        }),
        input: { confirmDelete: true },
      }),
    ).toEqual({ code: "gesture-missing", retryable: false, status: "rejected" });
    expect(fakes.calls).toEqual({});
  });

  it("rejects a pin or archive without the reviewed capability before the domain", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);

    for (const [action, input, capabilities] of [
      ["session.pin", { pinned: true }, ["session.archive"]],
      ["session.archive", { archived: true }, ["session.pin"]],
    ] as const) {
      expect(
        await write(dispatcher, {
          action,
          commandId: `command-${action}`,
          grant: createGrant({ capabilities }),
          input,
        }),
      ).toEqual({ code: "plugin_capability_unsupported", retryable: false, status: "rejected" });
    }
    expect(fakes.calls).toEqual({});
  });

  it("consumes exactly one gesture per accepted write", async () => {
    const fakes = createFakeTasks();
    let consumed = 0;
    const result = await write(createDispatcher(fakes.port), {
      grant: createGrant({
        consumeUserGesture: () => {
          consumed += 1;
          return true;
        },
      }),
    });

    expect(result.status).toBe("ok");
    expect(consumed).toBe(1);
  });

  it("clears unread through the domain CAS result and reports a stale miss", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);
    const unreadGrant = createGrant({ capabilities: ["session.unread"] });

    const cleared = await write(dispatcher, {
      action: "session.unread",
      commandId: "command-clear",
      grant: unreadGrant,
      input: { expectedUnreadAt: 42, unread: false },
    });
    expect(fakes.calls.clearTaskUnreadIfMatches).toEqual([
      {
        expectedUnreadAt: 42,
        taskId: SESSION_ID,
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    // CAS 只有一条实现：走 cleared 的领域方法，不再对 setTaskUnread 传 expectedUnreadAt。
    expect(fakes.calls.setTaskUnread).toBeUndefined();
    expect(cleared).toMatchObject({ status: "ok" });

    // 领域 CAS 未命中且保留更新的未读时间：回执如实报 stale，不假装已读。
    fakes.handlers.clearTaskUnreadIfMatches = async () => ({
      cleared: false,
      meta: meta({ unreadAt: 99 }),
    });
    const stale = await write(dispatcher, {
      action: "session.unread",
      commandId: "command-stale",
      grant: unreadGrant,
      input: { expectedUnreadAt: 42, unread: false },
    });
    expect(stale).toEqual({
      retryable: false,
      session: {
        createdAt: 1_700_000_000_000,
        sessionId: SESSION_ID,
        title: "原标题",
        titleRevision: 4,
        unreadAt: 99,
        updatedAt: 1_700_000_100_000,
      },
      status: "stale",
    });

    // 该行已被别处清除：CAS 依然未命中（这一次没写），回执是 stale 且不带 unreadAt。
    fakes.handlers.clearTaskUnreadIfMatches = async () => ({ cleared: false, meta: meta() });
    const alreadyCleared = await write(dispatcher, {
      action: "session.unread",
      commandId: "command-already-cleared",
      grant: unreadGrant,
      input: { expectedUnreadAt: 42, unread: false },
    });
    expect(alreadyCleared).toMatchObject({ status: "stale", session: { sessionId: SESSION_ID } });
    expect((alreadyCleared as { session: { unreadAt?: number } }).session.unreadAt).toBeUndefined();
  });

  it("rejects unread CAS on marking unread before the domain is called", async () => {
    const fakes = createFakeTasks();
    const result = await write(createDispatcher(fakes.port), {
      action: "session.unread",
      grant: createGrant({ capabilities: ["session.unread"] }),
      input: { expectedUnreadAt: 42, unread: true },
    });

    expect(result).toEqual({ code: "invalid-input", retryable: false, status: "rejected" });
    expect(fakes.calls).toEqual({});
  });

  it("reuses the bounded receipt inside one binding and re-executes for a new generation", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);
    const grant = createGrant();

    const first = await write(dispatcher, { grant });
    // 同一 commandId 不重写领域，也不对外宣告重放：回执与第一次一样。
    const retried = await write(dispatcher, { grant });
    expect(first).toMatchObject({ status: "ok" });
    expect(retried).toEqual(first);
    expect(retried).not.toHaveProperty("replayed");
    expect(fakes.calls.renameTask).toHaveLength(1);

    // 换代后重新签发的绑定不复用旧回执：同一 commandId 重新执行领域写。
    const nextGeneration = await write(dispatcher, {
      grant: createGrant({ bindingId: "binding:demo:2", generation: 2 }),
    });
    expect(nextGeneration).toMatchObject({ status: "ok" });
    expect(fakes.calls.renameTask).toHaveLength(2);

    // 同一绑定 ID 换代同样不复用：记忆按绑定 + 代次键控。
    await write(dispatcher, { grant: createGrant({ generation: 2 }) });
    expect(fakes.calls.renameTask).toHaveLength(3);
  });

  it("bounds the per-binding receipt memory", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port, {
      maxBindings: 2,
      maxRememberedCommands: 4,
    });

    for (const bindingId of ["binding:1", "binding:2", "binding:3"]) {
      await write(dispatcher, { grant: createGrant({ bindingId }) });
    }
    expect(fakes.calls.renameTask).toHaveLength(3);

    // 最早的绑定已被淘汰：同一 commandId 重新执行，而不是返回旧回执。
    const evicted = await write(dispatcher, { grant: createGrant({ bindingId: "binding:1" }) });
    expect(evicted).toMatchObject({ status: "ok" });
    expect(fakes.calls.renameTask).toHaveLength(4);
  });

  it("answers a bounded unknown instead of a receipt after the binding is replaced mid-write", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);
    let current = true;
    fakes.handlers.renameTask = async (params) => {
      // 提交期间附件换代：结果不得交付给插件，但领域写已经生效。
      current = false;
      return meta({ title: params.title });
    };
    const result = await write(dispatcher, {
      grant: createGrant({
        authorize: () => {
          if (!current) throw new Error("Native plugin binding is no longer current");
        },
      }),
    });

    // 已派发、终态不明：既不当成功，也不谎称「没跑」。
    expect(result).toEqual({ retryable: false, status: "unknown" });
    expect(fakes.calls.renameTask).toHaveLength(1);
  });

  it("does not start a write when the binding is already stale", async () => {
    const fakes = createFakeTasks();
    let consumed = 0;
    const result = await write(createDispatcher(fakes.port), {
      grant: createGrant({
        authorize: () => {
          throw new Error("Native plugin binding is no longer current");
        },
        consumeUserGesture: () => {
          consumed += 1;
          return true;
        },
      }),
    });

    expect(result).toEqual({ status: "unavailable" });
    // 预复核在接纳手势之前：换代的附件不消耗用户手势。
    expect(consumed).toBe(0);
    expect(fakes.calls).toEqual({});
  });

  it("answers unavailable when the metadata owner is not assembled", async () => {
    const result = await write(createDispatcher(undefined));
    expect(result).toEqual({ status: "unavailable" });
  });

  it("keeps remote workspaces on the remote owner", async () => {
    const fakes = createFakeTasks();
    const remoteIdentity = buildRemoteWorkspaceIdentity("/work/alpha", {
      host: "build.example.com",
      kind: "ssh",
      port: 22,
      username: "dev",
    });
    for (const workspace of [
      { ...WORKSPACE, remoteSessionId: "remote-1" },
      { workspaceIdentity: remoteIdentity, workspacePath: "D:/workspace/alpha" },
    ]) {
      const result = await write(createDispatcher(fakes.port), { workspace });
      expect(result).toEqual({ status: "unavailable" });
    }
    expect(fakes.calls).toEqual({});
  });

  it("requires a command id", async () => {
    const fakes = createFakeTasks();
    const result = await write(createDispatcher(fakes.port), { commandId: "  " });

    expect(result).toEqual({ code: "invalid-input", retryable: false, status: "rejected" });
    expect(fakes.calls).toEqual({});
  });

  it("rejects an invalid title and a missing selected session before the domain is called", async () => {
    const fakes = createFakeTasks();
    const dispatcher = createDispatcher(fakes.port);

    expect(await write(dispatcher, { input: { title: "   " } })).toEqual({
      code: "invalid-input",
      retryable: false,
      status: "rejected",
    });
    expect(
      await write(dispatcher, { grant: createGrant({ sessionId: "   " }), input: { title: "新" } }),
    ).toEqual({ code: "invalid-target", retryable: false, status: "rejected" });
    expect(fakes.calls).toEqual({});
  });
});

describe("createNativePluginSessionMetadataWriteOwner", () => {
  const binding: NativePluginSessionMetadataWriteBinding = {
    bindingId: "binding:demo:1@1",
    grant: createGrant(),
    workspaceIdentity: WORKSPACE.workspaceIdentity,
    workspaceKey: "identity-alpha",
    workspacePath: WORKSPACE.workspacePath,
  };

  it("only accepts the selected session inside the bound workspace", () => {
    const owner = createNativePluginSessionMetadataWriteOwner();

    expect(() =>
      owner.authorize(binding, { kind: "workspace", workspaceKey: "identity-alpha" }),
    ).toThrow();
    expect(() =>
      owner.authorize(binding, {
        kind: "session",
        sessionId: "session-other",
        workspaceKey: "identity-alpha",
      }),
    ).toThrow();
    expect(() =>
      owner.authorize(binding, {
        kind: "session",
        sessionId: SESSION_ID,
        workspaceKey: "D:/workspace/beta",
      }),
    ).toThrow();
    expect(() =>
      owner.authorize(binding, {
        kind: "session",
        sessionId: SESSION_ID,
        workspaceKey: "identity-alpha",
      }),
    ).not.toThrow();
  });

  it("accepts workspace creation only for the exact bound workspace scope", () => {
    const owner = createNativePluginSessionMetadataWriteOwner();
    const workspaceBinding = { ...binding, grant: createGrant({ sessionId: undefined }) };
    expect(owner.authorize(workspaceBinding, { kind: "workspace", workspaceKey: "identity-alpha" })).toBe(true);
    for (const scope of [
      { kind: "workspace", workspaceKey: "identity-beta" },
      { kind: "workspace", workspaceKey: "identity-alpha", sessionId: SESSION_ID },
      { kind: "session", workspaceKey: "identity-alpha", sessionId: SESSION_ID },
    ] as const) {
      expect(() => owner.authorize(workspaceBinding, scope)).toThrow();
    }
  });

  it("re-verifies the binding around prepare and the write", async () => {
    const events: string[] = [];
    const currentBinding: NativePluginSessionMetadataWriteBinding = {
      ...binding,
      grant: createGrant({
        authorize: () => {
          events.push("authorize");
        },
      }),
    };
    const owner = createNativePluginSessionMetadataWriteOwner();

    const result = await owner.commit(currentBinding, {
      prepare: async () => {
        events.push("prepare");
        return "prepared";
      },
      scope: { kind: "session", sessionId: SESSION_ID, workspaceKey: "identity-alpha" },
      write: (prepared) => {
        events.push(`write:${String(prepared)}`);
        return 7;
      },
    });

    expect(result).toBe(7);
    expect(events).toEqual(["authorize", "prepare", "authorize", "write:prepared"]);
  });
});
