import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { describe, expect, it } from "vitest";
import type { NativePluginPanelRef } from "../contract.js";
import {
  buildNativePluginSessionPanelKey,
  buildNativePluginSessionPanelTarget,
  resolveNativePluginSessionPanelRef,
} from "./sessionPanelEntry.js";

const task = { taskId: "task-1", title: "Nightly build", workspacePath: "D:/work/a" };

describe("任务行会话插件面板目标", () => {
  it("把手势时的显式会话与工作区冻结成目标", () => {
    expect(buildNativePluginSessionPanelTarget(task)).toEqual({
      sessionId: "task-1",
      title: "Nightly build",
      workspacePath: "D:/work/a",
    });
    expect(
      buildNativePluginSessionPanelTarget({ ...task, workspaceIdentity: "local-key" }, "remote-1"),
    ).toEqual({
      remoteSessionId: "remote-1",
      sessionId: "task-1",
      title: "Nightly build",
      workspaceIdentity: "local-key",
      workspacePath: "D:/work/a",
    });
  });

  it("空白身份、空白远端连接与空白标题不写进目标", () => {
    const target = buildNativePluginSessionPanelTarget(
      { ...task, workspaceIdentity: "  ", title: "  " },
      "  ",
    );
    expect(target).toEqual({ sessionId: "task-1", workspacePath: "D:/work/a" });
    expect("workspaceIdentity" in target).toBe(false);
    expect("remoteSessionId" in target).toBe(false);
    expect("title" in target).toBe(false);
  });

  it("远端身份原样保留，可用性交给共用判定", () => {
    const identity = buildRemoteWorkspaceIdentity("/home/user/project", {
      container: "workspace",
      kind: "docker",
    });
    expect(
      buildNativePluginSessionPanelTarget({ ...task, workspaceIdentity: identity }).workspaceIdentity,
    ).toBe(identity);
  });
});

describe("选择要打开的会话面板", () => {
  const panels: NativePluginPanelRef[] = [
    { contributionId: "overview", pluginId: "sample", title: "Overview" },
    { contributionId: "overview", pluginId: "other", title: "Other overview" },
  ];

  it("同一贡献 ID 出现在不同插件时按插件/贡献键区分", () => {
    expect(
      resolveNativePluginSessionPanelRef(panels, buildNativePluginSessionPanelKey(panels[1]!)),
    ).toBe(panels[1]);
    expect(
      resolveNativePluginSessionPanelRef(panels, buildNativePluginSessionPanelKey(panels[0]!)),
    ).toBe(panels[0]);
  });

  it("没有选中或选中项已消失时等待手势", () => {
    expect(resolveNativePluginSessionPanelRef(panels, null)).toBeNull();
    expect(resolveNativePluginSessionPanelRef(panels, "missing")).toBeNull();
    expect(resolveNativePluginSessionPanelRef([], null)).toBeNull();
  });
});
