import { describe, expect, it } from "vitest";
import { createPluginSessionMetadataBridge } from "./pluginSessionMetadataBridge.js";
import type { PluginTaskMetadataCall } from "../contract.js";
import {
  FIXTURE_WORKSPACE,
  createFakeOwner,
  createPluginTaskMetadataFakes,
  fixtureMeta,
} from "./fixture.js";

const BINDING = { bindingId: "binding-1" };
const WORKSPACE_TARGET = { ...FIXTURE_WORKSPACE };
const TARGET = { ...FIXTURE_WORKSPACE, sessionId: "task-1" };
const GESTURE = () => true;

function setup() {
  const fakes = createPluginTaskMetadataFakes();
  const owner = createFakeOwner();
  const bridge = createPluginSessionMetadataBridge({ owner: owner.owner, tasks: fakes.port });
  return { bridge, fakes, owner };
}

function call(overrides: Partial<PluginTaskMetadataCall>): PluginTaskMetadataCall {
  return { action: "session.list", commandId: "cmd-1", target: TARGET, ...overrides };
}

describe("会话列表读取", () => {
  it("只用绑定工作区，并返回有界投影", async () => {
    const { bridge, fakes, owner } = setup();
    const result = await bridge.run(
      BINDING,
      call({ commandId: "cmd-list", target: WORKSPACE_TARGET }),
    );

    expect(result).toMatchObject({
      action: "session.list",
      commandId: "cmd-list",
      retryable: true,
      status: "ok",
    });
    expect(result.page?.items[0]).not.toHaveProperty("workspacePath");
    expect(fakes.calls.listTaskList).toEqual([
      {
        kind: "timeline",
        limit: 50,
        sortBy: "updated",
        workspaceScopes: [FIXTURE_WORKSPACE],
      },
    ]);
    // 读路径走 owner 的 deliver：读取前与交付前各复核一次。
    expect(owner.calls.deliver).toBe(1);
    expect(owner.calls.reverified).toBe(1);
    expect(owner.calls.authorize[0]).toEqual({
      kind: "workspace",
      workspaceKey: FIXTURE_WORKSPACE.workspaceIdentity,
    });
  });

  it("列表不需要用户手势", async () => {
    const { bridge, fakes } = setup();
    await bridge.run(BINDING, call({ consumeUserGesture: () => false, target: WORKSPACE_TARGET }));
    expect(fakes.calls.listTaskList).toHaveLength(1);
  });

  it("领域读取失败时只回结构化失败码，不回放领域文案", async () => {
    const { bridge, fakes } = setup();
    fakes.handlers.listTaskList = async () => {
      throw new Error("task index 中不存在 task: task-1");
    };
    const result = await bridge.run(
      BINDING,
      call({ action: "session.list", commandId: "cmd-err", target: WORKSPACE_TARGET }),
    );
    expect(result).toMatchObject({
      code: "task-service-failed",
      retryable: true,
      status: "failed",
    });
    expect(JSON.stringify(result)).not.toContain("task index");
  });
});

describe("元数据写动作", () => {
  it("没有真实用户手势时不进入领域服务", async () => {
    for (const action of [
      "session.create",
      "session.rename",
      "session.pin",
      "session.unread",
      "session.archive",
      "session.deleteArchived",
    ]) {
      const { bridge, fakes } = setup();
      const result = await bridge.run(
        BINDING,
        call({
          action,
          commandId: `cmd-${action}`,
          input: { title: "x" },
          // 建会话是工作区动作，其余动作指向用户点击的会话。
          target: action === "session.create" ? WORKSPACE_TARGET : TARGET,
        }),
      );
      expect(result).toMatchObject({ code: "gesture-missing", status: "rejected" });
      expect(Object.keys(fakes.calls)).toHaveLength(0);
    }
  });

  it("改名为单一所有者提交，并回执领域确认的标题版本", async () => {
    const { bridge, fakes } = setup();
    const result = await bridge.run(
      BINDING,
      call({
        action: "session.rename",
        commandId: "cmd-rename",
        consumeUserGesture: GESTURE,
        input: { title: "  新标题  " },
      }),
    );

    expect(fakes.calls.renameTask).toEqual([
      { taskId: "task-1", title: "新标题", ...FIXTURE_WORKSPACE },
    ]);
    expect(result).toMatchObject({
      retryable: false,
      session: { sessionId: "task-1", title: "新标题", titleRevision: 3 },
      status: "ok",
    });
  });

  it("置顶回执带并发改名后的最新标题", async () => {
    const { bridge, fakes } = setup();
    // 另一客户端在插件置顶前刚改名：领域在同一写事务里读到的是最新 meta。
    fakes.handlers.setTaskPinned = async () =>
      fixtureMeta({ title: "别的端标题", titleRevision: 9 });
    const result = await bridge.run(
      BINDING,
      call({
        action: "session.pin",
        commandId: "cmd-pin",
        consumeUserGesture: GESTURE,
        input: { pinned: true },
      }),
    );

    expect(fakes.calls.setTaskPinned).toEqual([
      { pinned: true, taskId: "task-1", ...FIXTURE_WORKSPACE },
    ]);
    expect(result.session).toMatchObject({ pinned: true, title: "别的端标题", titleRevision: 9 });
  });

  it("已读按 CAS 版本提交，未命中报 stale", async () => {
    const { bridge, fakes } = setup();
    // 领域 CAS 未命中：回执带 stale 与领域当前的未读时间。
    fakes.handlers.clearTaskUnreadIfMatches = async () => ({
      cleared: false,
      meta: fixtureMeta({ unreadAt: 11 }),
    });
    const stale = await bridge.run(
      BINDING,
      call({
        action: "session.unread",
        commandId: "cmd-read-stale",
        consumeUserGesture: GESTURE,
        input: { expectedUnreadAt: 7, unread: false },
      }),
    );

    expect(fakes.calls.clearTaskUnreadIfMatches).toEqual([
      { expectedUnreadAt: 7, taskId: "task-1", ...FIXTURE_WORKSPACE },
    ]);
    expect(fakes.calls.setTaskUnread).toBeUndefined();
    expect(stale).toMatchObject({ session: { unreadAt: 11 }, status: "stale" });

    fakes.handlers.clearTaskUnreadIfMatches = async () => ({
      cleared: true,
      meta: fixtureMeta(),
    });
    const cleared = await bridge.run(
      BINDING,
      call({
        action: "session.unread",
        commandId: "cmd-read-clear",
        consumeUserGesture: GESTURE,
        input: { expectedUnreadAt: 11, unread: false },
      }),
    );
    expect(cleared.status).toBe("ok");
    expect(cleared.session?.unreadAt).toBeUndefined();
  });

  it("已被别处清除时 CAS 未命中照样报 stale，不靠 unreadAt 反推", async () => {
    const { bridge, fakes } = setup();
    // 该行已经是已读：CAS 依然未命中（这一次没写），所以是 stale，且没有当前未读时间可带。
    fakes.handlers.clearTaskUnreadIfMatches = async () => ({ cleared: false, meta: fixtureMeta() });
    const result = await bridge.run(
      BINDING,
      call({
        action: "session.unread",
        commandId: "cmd-read-already-cleared",
        consumeUserGesture: GESTURE,
        input: { expectedUnreadAt: 5, unread: false },
      }),
    );

    expect(result.status).toBe("stale");
    expect(result.session?.unreadAt).toBeUndefined();
  });

  it("标记未读沿用无条件写入语义", async () => {
    const { bridge, fakes } = setup();
    const result = await bridge.run(
      BINDING,
      call({
        action: "session.unread",
        commandId: "cmd-unread",
        consumeUserGesture: GESTURE,
        input: { unread: true },
      }),
    );
    expect(fakes.calls.setTaskUnread).toEqual([
      { taskId: "task-1", unread: true, ...FIXTURE_WORKSPACE },
    ]);
    expect(result).toMatchObject({ session: { unreadAt: 9 }, status: "ok" });
  });

  it("归档与恢复分别走各自的单写入口", async () => {
    const archive = await setup().bridge.run(
      BINDING,
      call({
        action: "session.archive",
        commandId: "cmd-archive",
        consumeUserGesture: GESTURE,
        input: { archived: true },
      }),
    );
    expect(archive).toMatchObject({ session: { archived: true }, status: "ok" });

    const restoreSetup = setup();
    const restore = await restoreSetup.bridge.run(
      BINDING,
      call({
        action: "session.archive",
        commandId: "cmd-restore",
        consumeUserGesture: GESTURE,
        input: { archived: false },
      }),
    );
    expect(restoreSetup.fakes.calls.archiveTask).toBeUndefined();
    expect(restoreSetup.fakes.calls.unarchiveTask).toHaveLength(1);
    expect(restore).toMatchObject({ session: { archived: false }, status: "ok" });
  });

  it("建会话只带工作区与模式，标题不从元数据旁路写入", async () => {
    const { bridge, fakes } = setup();
    const result = await bridge.run(
      BINDING,
      call({
        action: "session.create",
        commandId: "cmd-create",
        consumeUserGesture: GESTURE,
        input: { mode: "plan", title: "忽略我" },
        target: WORKSPACE_TARGET,
      }),
    );
    expect(fakes.calls.createTask).toEqual([{ mode: "plan", ...FIXTURE_WORKSPACE }]);
    expect(result).toMatchObject({ session: { sessionId: "task-new" }, status: "ok" });
  });
});

describe("删除已归档会话", () => {
  it("只调批量归档删除，不碰会先删历史的单条接口", async () => {
    const { bridge, fakes } = setup();
    const result = await bridge.run(
      BINDING,
      call({ action: "session.deleteArchived", commandId: "cmd-del", consumeUserGesture: GESTURE }),
    );

    expect(fakes.calls.deleteArchivedTasks).toEqual([
      { taskIds: ["task-1"], ...FIXTURE_WORKSPACE },
    ]);
    // 单条 deleteArchivedTask 先删 Pi 会话文件再检查归档状态；deleteTask 直接删历史。
    expect(fakes.calls.deleteArchivedTask).toBeUndefined();
    expect(fakes.calls.deleteTask).toBeUndefined();
    expect(result).toMatchObject({
      deletion: { outcome: "deleted", sessionId: "task-1" },
      retryable: true,
      status: "ok",
    });
  });

  it("目标已退出归档时报状态冲突并保留会话", async () => {
    const { bridge, fakes } = setup();
    fakes.handlers.deleteArchivedTasks = async (params) => ({
      deletedTaskIds: [],
      failedTaskIds: [],
      skippedTaskIds: params.taskIds,
    });
    const result = await bridge.run(
      BINDING,
      call({
        action: "session.deleteArchived",
        commandId: "cmd-del-race",
        consumeUserGesture: GESTURE,
      }),
    );

    expect(result).toMatchObject({
      code: "task-state-conflict",
      deletion: { outcome: "conflict", sessionId: "task-1" },
      status: "conflict",
    });
    expect(fakes.calls.deleteArchivedTask).toBeUndefined();
    expect(fakes.calls.deleteTask).toBeUndefined();
  });

  it("批次失败项如实报失败，不假装删除成功", async () => {
    const { bridge, fakes } = setup();
    fakes.handlers.deleteArchivedTasks = async (params) => ({
      deletedTaskIds: [],
      failedTaskIds: params.taskIds,
      skippedTaskIds: [],
    });
    const result = await bridge.run(
      BINDING,
      call({
        action: "session.deleteArchived",
        commandId: "cmd-del-fail",
        consumeUserGesture: GESTURE,
      }),
    );
    expect(result).toMatchObject({ code: "task-service-failed", status: "failed" });
  });
});
