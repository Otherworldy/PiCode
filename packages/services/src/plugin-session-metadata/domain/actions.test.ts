import { describe, expect, it } from "vitest";
import type { ZCodeTaskMeta } from "@picode/shared";
import { PluginTaskMetadataError } from "../contract.js";
import {
  getPluginTaskMetadataAction,
  isPluginTaskMetadataAction,
  listPluginTaskMetadataActions,
  pluginTaskMetadataWorkspaceKey,
  resolvePluginTaskMetadataScope,
  toPluginTaskMetadataSession,
} from "./actions.js";

const TARGET = { workspacePath: "/work/project", workspaceIdentity: "remote::/work/project" };

function meta(overrides: Partial<ZCodeTaskMeta> = {}): ZCodeTaskMeta {
  return {
    createdAt: 1,
    mode: "build",
    taskId: "task-1",
    title: "标题",
    titleRevision: 3,
    traceId: "trace-1",
    updatedAt: 2,
    workspacePath: "/work/project",
    ...overrides,
  } as ZCodeTaskMeta;
}

describe("动作目录", () => {
  it("每个动作只有一份描述符，手势要求等于写动作", () => {
    const actions = listPluginTaskMetadataActions();
    expect(actions.map((entry) => entry.action)).toEqual([
      "session.list",
      "session.create",
      "session.rename",
      "session.pin",
      "session.unread",
      "session.group",
      "session.archive",
      "session.deleteArchived",
    ]);
    for (const entry of actions) {
      expect(entry.gesture).toBe(entry.access === "write");
    }
  });

  it("只有列表是无会话、无手势的读动作", () => {
    expect(getPluginTaskMetadataAction("session.list")).toMatchObject({
      access: "read",
      gesture: false,
      retryable: true,
      scope: "workspace",
    });
    // 归档删除重发安全（归档 guard）；其余写动作没有持久幂等表，不标可重试。
    expect(getPluginTaskMetadataAction("session.deleteArchived")?.retryable).toBe(true);
    for (const action of [
      "session.create",
      "session.rename",
      "session.pin",
      "session.unread",
      "session.group",
      "session.archive",
    ]) {
      expect(getPluginTaskMetadataAction(action)?.retryable).toBe(false);
    }
  });

  it("未知动作不落进任何领域语义", () => {
    expect(getPluginTaskMetadataAction("session.deleteForever")).toBeUndefined();
    expect(getPluginTaskMetadataAction("")).toBeUndefined();
    expect(isPluginTaskMetadataAction("session.pin")).toBe(true);
    expect(isPluginTaskMetadataAction("session.pinn")).toBe(false);
  });
});

describe("作用域", () => {
  it("workspaceKey 按 identity?.trim() || path 计算", () => {
    expect(pluginTaskMetadataWorkspaceKey(TARGET)).toBe("remote::/work/project");
    expect(
      pluginTaskMetadataWorkspaceKey({
        workspacePath: "/work/project",
        workspaceIdentity: " remote::/work/project ",
      }),
    ).toBe("remote::/work/project");
    expect(pluginTaskMetadataWorkspaceKey({ workspacePath: "/work/project" })).toBe(
      "/work/project",
    );
    expect(
      pluginTaskMetadataWorkspaceKey({ workspacePath: "/work/project", workspaceIdentity: "   " }),
    ).toBe("/work/project");
  });

  it("列表是 workspace 作用域，带会话即拒绝", () => {
    const descriptor = getPluginTaskMetadataAction("session.list")!;
    expect(resolvePluginTaskMetadataScope(TARGET, descriptor)).toEqual({
      kind: "workspace",
      workspaceKey: "remote::/work/project",
    });
    expect(() =>
      resolvePluginTaskMetadataScope({ ...TARGET, sessionId: "task-1" }, descriptor),
    ).toThrow(PluginTaskMetadataError);
  });

  it("单会话动作必须有用户当时点击的会话", () => {
    const descriptor = getPluginTaskMetadataAction("session.rename")!;
    expect(
      resolvePluginTaskMetadataScope({ ...TARGET, sessionId: " task-1 " }, descriptor),
    ).toEqual({
      kind: "session",
      sessionId: "task-1",
      workspaceKey: "remote::/work/project",
    });
    expect(() => resolvePluginTaskMetadataScope(TARGET, descriptor)).toThrow(/needs the session/u);
  });

  it("没有工作区的目标不产生作用域", () => {
    const descriptor = getPluginTaskMetadataAction("session.list")!;
    expect(() => resolvePluginTaskMetadataScope({ workspacePath: "  " }, descriptor)).toThrow(
      /needs a workspace/u,
    );
  });
});

describe("有界投影", () => {
  it("只输出公开字段，不携带本地路径", () => {
    const projected = toPluginTaskMetadataSession(meta({ unreadAt: 7 }));
    expect(projected).toEqual({
      createdAt: 1,
      sessionId: "task-1",
      title: "标题",
      titleRevision: 3,
      unreadAt: 7,
      updatedAt: 2,
    });
    expect(JSON.stringify(projected)).not.toContain("/work/project");
  });
});
