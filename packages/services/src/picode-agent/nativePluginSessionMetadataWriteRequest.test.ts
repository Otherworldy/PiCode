import {
  NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS,
  NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS,
  PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES,
  buildRemoteWorkspaceIdentity,
  zcodeNativePluginSessionMetadataWriteResultSchema,
  type ZCodeTaskMeta,
} from "@picode/shared";
import { describe, expect, it } from "vitest";
import {
  getPluginTaskMetadataAction,
  type PluginTaskMetadataAction,
  type PluginTaskMetadataErrorCode,
  type PluginTaskMetadataTaskPort,
} from "#src/plugin-session-metadata/index.js";
import {
  createNativePluginSessionMetadataWriteDispatcher,
  respondToNativePluginSessionMetadataWriteRequest,
  type NativePluginSessionMetadataWriteFailureReason,
  type NativePluginSessionMetadataWritePort,
} from "./nativePluginSessionMetadataWrite.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/writeSessionMetadata` 的 Host 侧应答验收（OpenSpec 3.2 单会话写切片）。
 *
 * 覆盖四件事：只有本窗口托管工作区的主 stdio 客户端能提交、目标会话只由 CLI 冻结字段给出
 * （Host 不按环境推断选中行，载荷也改不了目标）、一次请求只派发一次写（`commandId` 原样透传给
 * 适配器的重放记忆）、以及应答边界（严格帧、有界回执、撤权后不交付、发送失败不补发第二帧）。
 */

const WORKSPACE = { workspaceIdentity: "identity-alpha", workspacePath: "D:/workspace/alpha" };
const SESSION_ID = "session-9";
const BINDING = { bindingId: "binding:write:1", generation: 1 };

type Workspace = {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
};

type Binding = { bindingId: string; generation: number };

function meta(overrides: Partial<ZCodeTaskMeta> = {}): ZCodeTaskMeta {
  return {
    createdAt: 1_700_000_000_000,
    mode: "build",
    taskId: SESSION_ID,
    title: "原标题",
    titleRevision: 4,
    traceId: "trace-9",
    updatedAt: 1_700_000_100_000,
    workspaceIdentity: WORKSPACE.workspaceIdentity,
    workspacePath: WORKSPACE.workspacePath,
    ...overrides,
  } as ZCodeTaskMeta;
}

type RenameParams = Parameters<PluginTaskMetadataTaskPort["renameTask"]>[0];
type UnreadParams = Parameters<PluginTaskMetadataTaskPort["setTaskUnread"]>[0];
type UnreadCasParams = Parameters<PluginTaskMetadataTaskPort["clearTaskUnreadIfMatches"]>[0];
type DeleteParams = Parameters<PluginTaskMetadataTaskPort["deleteArchivedTasks"]>[0];
type DeleteResult = Awaited<ReturnType<PluginTaskMetadataTaskPort["deleteArchivedTasks"]>>;

function createFakeTasks() {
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
    throw new Error(`${name} is not part of the selected-session write frame`);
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
    createTask: async (params) => {
      record("createTask", params);
      return meta({ taskId: "new-session", title: "Created", titleRevision: 1 });
    },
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

/** 端口只有领域派发：目标、能力与手势都由 Host 从帧与托管状态派生，没有环境授权来源。 */
function createPort(
  fake: ReturnType<typeof createFakeTasks>,
): NativePluginSessionMetadataWritePort {
  return {
    write: createNativePluginSessionMetadataWriteDispatcher({ resolveTasks: () => fake.port }),
  };
}

type TransportKind = "stdio" | "websocket" | "memory";

interface RunOptions {
  fake?: ReturnType<typeof createFakeTasks>;
  /** 复用同一份端口：只用于跨请求的重放用例。 */
  port?: NativePluginSessionMetadataWritePort;
  action?:
    | "session.rename"
    | "session.unread"
    | "session.pin"
    | "session.archive"
    | "session.deleteArchived";
  binding?: Binding;
  commandId?: string;
  input?: unknown;
  sessionId?: string;
  /** 原样的帧参数；给了就不再按上面几项拼。 */
  params?: unknown;
  transportKind?: TransportKind;
  workspace?: Workspace;
  /** 该 client 不是本工作区的托管主客户端（已换代或断开）。 */
  unmanaged?: boolean;
  /** 窗口 Host 实际托管的工作区与 `wireClient` 绑定的那个不一致。 */
  hostManagedWorkspace?: Workspace;
  /** 写入过程中该 client 不再是本工作区的托管主客户端。 */
  detachDuringWrite?: boolean;
  /** 该 Host 没有接入写帧（端口缺省）。 */
  withoutPort?: boolean;
  respondThrows?: Error;
}

const managedWorkspace: Workspace = { ...WORKSPACE };

/** 帧里只有 identity/path；`remoteSessionId` 是 Host 侧连接事实，不进载荷。 */
function wireWorkspace(workspace: Workspace) {
  return {
    workspacePath: workspace.workspacePath,
    ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
  };
}

function frame(overrides: RunOptions, workspace: Workspace) {
  if ("params" in overrides) return overrides.params;
  const action = overrides.action ?? "session.rename";
  return {
    action,
    binding: overrides.binding ?? BINDING,
    commandId: overrides.commandId ?? "command-1",
    input:
      "input" in overrides
        ? overrides.input
        : action === "session.unread"
          ? { expectedUnreadAt: 42, unread: false }
          : action === "session.pin"
            ? { pinned: true }
            : action === "session.archive"
              ? { archived: true }
              : action === "session.deleteArchived"
                ? { confirmDelete: true }
                : { title: "新标题" },
    sessionId: overrides.sessionId ?? SESSION_ID,
    workspace: wireWorkspace(workspace),
  };
}

async function run(overrides: RunOptions = {}) {
  const fake = overrides.fake ?? createFakeTasks();
  const workspace = overrides.workspace ?? managedWorkspace;
  const responses: unknown[] = [];
  const failures: NativePluginSessionMetadataWriteFailureReason[] = [];
  let managed: Workspace | undefined = overrides.unmanaged
    ? undefined
    : (overrides.hostManagedWorkspace ?? workspace);
  if (overrides.detachDuringWrite) {
    // 领域写在换代之后才落定：结果不得交付给插件。
    fake.handlers.renameTask = async (params) => {
      managed = undefined;
      return meta({ title: params.title });
    };
  }
  const port = overrides.port ?? createPort(fake);
  const client = {
    async respond(_id: unknown, result: unknown) {
      if (overrides.respondThrows) throw overrides.respondThrows;
      responses.push(result);
    },
    transportKind: overrides.transportKind ?? "stdio",
  } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;

  await expect(
    respondToNativePluginSessionMetadataWriteRequest({
      client,
      onFailure: (failure) => failures.push(failure.reason),
      params: frame(overrides, workspace),
      requestId: 51,
      resolveManagedWorkspace: () => managed,
      ...(overrides.withoutPort ? {} : { write: port }),
      workspace,
    }),
  ).resolves.toBeUndefined();

  return { failures, fake, responses };
}

describe("writeSessionMetadata wire mirrors the adapter authority", () => {
  it("keeps the frame actions, codes and retryability equal to the adapter's", () => {
    // 动作白名单：帧只放行适配器里这四个单会话写动作，派发端用同一份列表。
    const actions: Record<PluginTaskMetadataAction, true> = {
      "session.archive": true,
      "session.create": true,
      "session.deleteArchived": true,
      "session.group": true,
      "session.list": true,
      "session.pin": true,
      "session.rename": true,
      "session.unread": true,
    };
    expect([...NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS]).toEqual([
      "session.create",
      "session.rename",
      "session.unread",
      "session.pin",
      "session.archive",
      "session.deleteArchived",
    ]);
    for (const action of NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS) {
      expect(actions[action]).toBe(true);
      // 只有删除已归档可重发（归档 guard + tombstone）；其余写动作没有持久幂等表。
      expect(getPluginTaskMetadataAction(action)?.retryable).toBe(
        action === "session.deleteArchived",
      );
    }
    // 错误码是穷举镜像：适配器增删码时这里编译或断言失败，帧不会漏发或多收一个值。
    const codes: Record<PluginTaskMetadataErrorCode, true> = {
      "gesture-missing": true,
      "invalid-input": true,
      "invalid-target": true,
      plugin_capability_unsupported: true,
      "task-service-failed": true,
      "task-state-conflict": true,
      "unknown-action": true,
    };
    expect([...PLUGIN_SESSION_METADATA_WRITE_ERROR_CODES].sort()).toEqual(
      Object.keys(codes).sort(),
    );
  });
});

describe("nativePlugin/writeSessionMetadata", () => {
  it("creates once in the managed workspace and replays the new session metadata", async () => {
    const fake = createFakeTasks();
    const port = createPort(fake);
    const params = {
      action: "session.create",
      binding: BINDING,
      commandId: "create-1",
      input: { mode: "plan" },
      workspace: WORKSPACE,
    };
    const [first, concurrent] = await Promise.all([
      run({ fake, port, params, workspace: WORKSPACE }),
      run({ fake, port, params, workspace: WORKSPACE }),
    ]);
    const replay = await run({ fake, port, params, workspace: WORKSPACE });
    const receipt = {
      retryable: false,
      session: {
        createdAt: 1_700_000_000_000,
        sessionId: "new-session",
        title: "Created",
        titleRevision: 1,
        updatedAt: 1_700_000_100_000,
      },
      status: "ok",
    };
    for (const result of [first, concurrent, replay]) {
      expect(result.failures).toEqual([]);
      expect(result.responses).toEqual([receipt]);
    }
    const defaultMode = await run({
      fake, port, params: { ...params, commandId: "create-2", input: {} }, workspace: WORKSPACE,
    });
    expect(defaultMode.responses).toEqual([receipt]);
    expect(fake.calls).toEqual({ createTask: [{ ...WORKSPACE, mode: "plan" }, WORKSPACE] });
  });

  it("fences creation to the managed local workspace before dispatch", async () => {
    const params = {
      action: "session.create",
      binding: BINDING,
      commandId: "create-1",
      input: {},
      workspace: WORKSPACE,
    };
    for (const overrides of [
      { params: { ...params, sessionId: SESSION_ID } },
      { params: { ...params, input: { workspacePath: "/other" } } },
      { params: { ...params, input: { mode: "bogus" } } },
      { params: { ...params, workspace: { ...WORKSPACE, workspaceIdentity: "other" } } },
      { params, unmanaged: true },
      { params, workspace: { ...WORKSPACE, remoteSessionId: "remote" } },
    ]) {
      const result = await run({ workspace: WORKSPACE, ...overrides });
      expect(result.responses).toEqual([{ status: "unavailable" }]);
      expect(result.fake.calls).toEqual({});
    }
  });

  it("withholds new session metadata when the workspace detaches during creation", async () => {
    const fake = createFakeTasks();
    const write = createPort(fake).write;
    let attached = true;
    const responses: unknown[] = [];
    await respondToNativePluginSessionMetadataWriteRequest({
      client: { transportKind: "stdio", async respond(_id, result) { responses.push(result); } },
      requestId: 1,
      params: { action: "session.create", binding: BINDING, commandId: "create-1", input: {}, workspace: WORKSPACE },
      workspace: WORKSPACE,
      resolveManagedWorkspace: () => attached ? WORKSPACE : undefined,
      write: { async write(call) {
        const outcome = await write(call);
        attached = false;
        return outcome;
      } },
    });
    expect(fake.calls).toEqual({ createTask: [WORKSPACE] });
    expect(responses).toEqual([{ retryable: false, status: "unknown" }]);
  });

  it("renames the frozen session once and answers with the confirmed metadata", async () => {
    const { failures, fake, responses } = await run({ sessionId: "session-frozen" });

    expect(failures).toEqual([]);
    expect(responses).toHaveLength(1);
    expect(zcodeNativePluginSessionMetadataWriteResultSchema.safeParse(responses[0]).success).toBe(
      true,
    );
    expect(responses[0]).toEqual({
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
    // 目标只取 CLI 冻结的那一行：Host 不按环境重新解析「当前选中行」。
    expect(fake.calls.renameTask).toEqual([
      {
        taskId: "session-frozen",
        title: "新标题",
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
  });

  it("does not let the payload redirect the session or the workspace", async () => {
    const { fake, responses } = await run({
      input: {
        sessionId: "session-other",
        title: "新标题",
        workspacePath: "D:/workspace/beta",
      },
    });

    expect(responses[0]).toMatchObject({ status: "ok" });
    // 目标只取帧里的冻结目标与托管工作区：载荷里的会话/工作区字段不参与寻址。
    expect(fake.calls.renameTask).toEqual([
      {
        taskId: SESSION_ID,
        title: "新标题",
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
  });

  it("does not rewrite the domain for a resent command id and keeps the receipt shape stable", async () => {
    const fake = createFakeTasks();
    const port = createPort(fake);

    const first = await run({ fake, port });
    const resent = await run({ fake, port });
    expect(first.responses[0]).toMatchObject({ status: "ok" });
    // 同一 commandId 不重写领域，也不对外宣告重放：回执与第一次一样。
    expect(resent.responses[0]).toEqual(first.responses[0]);
    expect(resent.responses[0]).not.toHaveProperty("replayed");
    expect(fake.calls.renameTask).toHaveLength(1);

    // 换代后重新签发的绑定身份重发同一 commandId：重新执行领域写，不复用旧回执。
    const rotated = await run({ binding: { ...BINDING, generation: 2 }, fake, port });
    expect(rotated.responses[0]).toMatchObject({ status: "ok" });
    expect(fake.calls.renameTask).toHaveLength(2);

    // 换一条冻结目标也不是重放：回执记忆键包含目标。
    const other = await run({ fake, port, sessionId: "session-other" });
    expect(other.responses[0]).toMatchObject({ status: "ok" });
    expect(fake.calls.renameTask).toHaveLength(3);
  });

  it("maps the unread CAS to the domain and delivers the domain's cleared verdict", async () => {
    const fake = createFakeTasks();
    fake.handlers.clearTaskUnreadIfMatches = async () => ({
      cleared: false,
      meta: meta({ unreadAt: 99 }),
    });
    const { responses } = await run({ action: "session.unread", fake });

    expect(fake.calls.clearTaskUnreadIfMatches).toEqual([
      {
        expectedUnreadAt: 42,
        taskId: SESSION_ID,
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    // CAS 未命中：回执是 stale 并带领域当前的未读时间，不假装已读。
    expect(responses[0]).toEqual({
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

    // 该行已被别处清除：CAS 未命中依然是 stale，且没有当前 unreadAt 可带。
    fake.handlers.clearTaskUnreadIfMatches = async () => ({ cleared: false, meta: meta() });
    const alreadyCleared = await run({
      action: "session.unread",
      commandId: "command-already-cleared",
      fake,
    });
    expect(alreadyCleared.responses[0]).toMatchObject({ status: "stale" });
    expect(
      (alreadyCleared.responses[0] as { session: { unreadAt?: number } }).session.unreadAt,
    ).toBeUndefined();
  });

  it("pins and archives the frozen session through the same bounded receipt", async () => {
    const pinned = await run({ action: "session.pin" });
    expect(pinned.failures).toEqual([]);
    expect(pinned.fake.calls.setTaskPinned).toEqual([
      {
        pinned: true,
        taskId: SESSION_ID,
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    // 回执与列表帧的单条投影同形：`pinned` 是列表成员关系，不在回执里。
    expect(pinned.responses[0]).toEqual({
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

    const restored = await run({
      action: "session.archive",
      input: { archived: false },
    });
    expect(restored.failures).toEqual([]);
    expect(restored.fake.calls.archiveTask).toBeUndefined();
    expect(restored.fake.calls.unarchiveTask).toEqual([
      {
        taskId: SESSION_ID,
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    expect(restored.responses[0]).toMatchObject({ status: "ok" });
  });

  it("answers a deletion projection without session metadata for the frozen row", async () => {
    const { failures, fake, responses } = await run({
      action: "session.deleteArchived",
      commandId: "command-delete-archived",
    });

    expect(failures).toEqual([]);
    // 只走批量归档删除：单条 `deleteArchivedTask` 会先删 Pi 会话文件再检查归档状态。
    expect(fake.calls.deleteArchivedTasks).toEqual([
      {
        taskIds: [SESSION_ID],
        workspaceIdentity: WORKSPACE.workspaceIdentity,
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);
    expect(responses).toEqual([
      {
        deletion: { outcome: "deleted", sessionId: SESSION_ID },
        retryable: true,
        status: "deleted",
      },
    ]);
  });

  it("delivers a guarded no-op conflict instead of a failure or a second success", async () => {
    const fake = createFakeTasks();
    fake.handlers.deleteArchivedTasks = async (params) => ({
      deletedTaskIds: [],
      failedTaskIds: [],
      skippedTaskIds: params.taskIds,
    });

    const { failures, responses } = await run({
      action: "session.deleteArchived",
      commandId: "command-delete-conflict",
      fake,
    });

    expect(failures).toEqual([]);
    expect(responses).toEqual([
      {
        code: "task-state-conflict",
        deletion: { outcome: "conflict", sessionId: SESSION_ID },
        retryable: true,
        status: "conflict",
      },
    ]);
    expect(fake.calls.deleteArchivedTasks).toHaveLength(1);
  });

  it("delivers a bounded unknown when the attachment is replaced during a deletion", async () => {
    const fake = createFakeTasks();
    fake.handlers.deleteArchivedTasks = async (params) => ({
      deletedTaskIds: params.taskIds,
      failedTaskIds: [],
      skippedTaskIds: [],
    });
    // 删除在换代之后才落定：结果不得交付给插件，也不自动重发。
    let managed: Workspace | undefined = managedWorkspace;
    const responses: unknown[] = [];
    const client = {
      async respond(_id: unknown, result: unknown) {
        responses.push(result);
      },
      transportKind: "stdio",
    } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;
    fake.handlers.deleteArchivedTasks = async (params) => {
      managed = undefined;
      return { deletedTaskIds: params.taskIds, failedTaskIds: [], skippedTaskIds: [] };
    };

    await respondToNativePluginSessionMetadataWriteRequest({
      client,
      params: frame(
        { action: "session.deleteArchived", commandId: "command-delete-detached", fake },
        managedWorkspace,
      ),
      requestId: 52,
      resolveManagedWorkspace: () => managed,
      write: createPort(fake),
      workspace: managedWorkspace,
    });

    expect(responses).toEqual([{ retryable: false, status: "unknown" }]);
    expect(fake.calls.deleteArchivedTasks).toHaveLength(1);
  });

  it("requires the CLI to freeze the target instead of inferring it", async () => {
    for (const params of [
      // 没有目标会话：Host 不按环境推断用户点了哪一行。
      {
        action: "session.rename",
        binding: BINDING,
        commandId: "command-1",
        input: { title: "新标题" },
        workspace: wireWorkspace(managedWorkspace),
      },
      // 没有绑定身份：回执记忆就没有键，不能把它当成可去重的帧。
      {
        action: "session.rename",
        commandId: "command-1",
        input: { title: "新标题" },
        sessionId: SESSION_ID,
        workspace: wireWorkspace(managedWorkspace),
      },
      {
        action: "session.rename",
        binding: { bindingId: "binding:write:1" },
        commandId: "command-1",
        input: { title: "新标题" },
        sessionId: SESSION_ID,
        workspace: wireWorkspace(managedWorkspace),
      },
      // 能力集合与附件不是这条帧的入参。
      {
        action: "session.rename",
        binding: BINDING,
        capabilities: ["session.rename"],
        commandId: "command-1",
        input: { title: "新标题" },
        sessionId: SESSION_ID,
        workspace: wireWorkspace(managedWorkspace),
      },
    ]) {
      const { failures, fake, responses } = await run({ params });
      expect(failures).toEqual(["invalid-params"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
      expect(fake.calls).toEqual({});
    }
  });

  it("refuses actions outside this slice before the domain", async () => {
    // 创建带会话目标与未接入的分组动作都在私有帧边界拒绝。
    for (const action of ["session.create", "session.group"]) {
      const refused = await run({
        params: {
          action,
          binding: BINDING,
          commandId: "command-1",
          input: {},
          sessionId: SESSION_ID,
          workspace: wireWorkspace(managedWorkspace),
        },
      });
      expect(refused.failures).toEqual(["invalid-params"]);
      expect(refused.responses).toEqual([{ status: "unavailable" }]);
      expect(refused.fake.calls).toEqual({});
    }

    // 目标形态仍由帧上限裁决：超长会话 ID 在领域之前整帧拒绝。
    const oversized = await run({
      sessionId: "s".repeat(NATIVE_PLUGIN_SESSION_METADATA_WRITE_LIMITS.maxSessionIdChars + 1),
    });
    expect(oversized.failures).toEqual(["invalid-params"]);
    expect(oversized.fake.calls).toEqual({});
  });

  it("fails closed without a wired port or a trusted attachment", async () => {
    const cases: RunOptions[] = [
      // 没有写端口的 Host（独立 CLI、standalone Web、远端）注入不了这条帧。
      { withoutPort: true },
      { transportKind: "websocket" },
      { transportKind: "memory" },
      { workspace: { remoteSessionId: "fixture", workspacePath: WORKSPACE.workspacePath } },
      {
        workspace: {
          workspaceIdentity: buildRemoteWorkspaceIdentity("/work/alpha", {
            host: "build.example.com",
            kind: "ssh",
            port: 22,
            username: "dev",
          }),
          workspacePath: WORKSPACE.workspacePath,
        },
      },
      // 该 client 不是本工作区的托管主客户端（已换代或断开）。
      { unmanaged: true },
      // wireClient 绑定的工作区与 Host 托管的工作区不是同一个。
      { hostManagedWorkspace: WORKSPACE, workspace: { workspacePath: "D:/workspace/other" } },
    ];
    for (const overrides of cases) {
      const { failures, fake, responses } = await run(overrides);
      expect(failures).toEqual(["untrusted-client"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
      expect(fake.calls).toEqual({});
    }
  });

  it("refuses a frame that names another workspace than the managed one", async () => {
    const { failures, fake, responses } = await run({
      params: {
        action: "session.rename",
        binding: BINDING,
        commandId: "command-1",
        input: { title: "新标题" },
        sessionId: SESSION_ID,
        workspace: { workspacePath: "D:/workspace/other" },
      },
    });

    expect(failures).toEqual(["workspace-mismatch"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
    expect(fake.calls).toEqual({});
  });

  it("delivers a bounded unknown when the attachment is replaced while the write is applied", async () => {
    const { failures, fake, responses } = await run({ detachDuringWrite: true });

    // 领域写已经生效，但换代之后不得交付回执：只能说明已派发、终态不明，也不补发第二次请求。
    expect(responses).toEqual([{ retryable: false, status: "unknown" }]);
    expect(failures).toEqual([]);
    expect(fake.calls.renameTask).toHaveLength(1);
  });

  it("collapses a receipt that breaks the wire contract into one bounded unknown", async () => {
    const fake = createFakeTasks();
    fake.handlers.renameTask = async () => meta({ title: "x".repeat(201) });
    const { failures, responses } = await run({ fake });

    // 回执越界：写已经派发过，不能谎称不可用（没跑）。
    expect(failures).toEqual(["invalid-view"]);
    expect(responses).toEqual([{ retryable: false, status: "unknown" }]);
  });

  it("records a respond failure and never sends a second response", async () => {
    const { failures, fake, responses } = await run({
      respondThrows: new Error("transport closed"),
    });

    expect(responses).toEqual([]);
    expect(failures).toEqual(["respond-failed"]);
    // 没有重试：领域只写一次，不因发送失败补发请求或第二帧。
    expect(fake.calls.renameTask).toHaveLength(1);
  });
});

describe("selected-session write authority comes from the CLI-frozen frame", () => {
  it("writes the frame's session inside the managed workspace", async () => {
    const { fake, responses } = await run({
      sessionId: "session-granted",
      workspace: { workspaceIdentity: "identity-alpha", workspacePath: WORKSPACE.workspacePath },
    });

    expect(responses[0]).toMatchObject({ status: "ok" });
    expect(fake.calls.renameTask).toEqual([
      {
        taskId: "session-granted",
        title: "新标题",
        workspaceIdentity: "identity-alpha",
        workspacePath: WORKSPACE.workspacePath,
      },
    ]);

    // 远程身份的工作区由远端 owner 服务：本窗口 Host 不写。
    const remoteRun = await run({
      workspace: {
        workspaceIdentity: buildRemoteWorkspaceIdentity("/work/alpha", {
          host: "build.example.com",
          kind: "ssh",
          port: 22,
          username: "dev",
        }),
        workspacePath: WORKSPACE.workspacePath,
      },
    });
    expect(remoteRun.responses).toEqual([{ status: "unavailable" }]);
    expect(remoteRun.fake.calls).toEqual({});
  });
});
