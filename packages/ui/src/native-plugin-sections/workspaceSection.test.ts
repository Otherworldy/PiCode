import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceSectionTarget } from "./workspaceSection.js";

/**
 * 待办与自动化表面和 Git、文件树共用同一个挂载范围：只有本窗口的本地、非临时工作区
 * 才能打开工作区区块。远程工作区（远端附件）与临时外部目录必须拿到 null，
 * 否则界面会在没有本地宿主投影时发出列表请求。
 */
const remoteIdentity = buildRemoteWorkspaceIdentity("/home/user/project", {
  kind: "docker",
  container: "workspace",
});

describe("workspace native plugin section target", () => {
  it("mounts for a local workspace and keeps the identity for isolation", () => {
    expect(
      resolveWorkspaceSectionTarget({ workspacePath: "D:/work/a", workspaceIdentity: "local-key" }),
    ).toEqual({ workspacePath: "D:/work/a", workspaceIdentity: "local-key" });
  });

  it("omits an absent identity so the host falls back to the path", () => {
    expect(
      resolveWorkspaceSectionTarget({ workspacePath: "D:/work/a", workspaceIdentity: "  " }),
    ).toEqual({ workspacePath: "D:/work/a" });
  });

  it("does not mount for a remote workspace attachment", () => {
    expect(
      resolveWorkspaceSectionTarget({
        workspacePath: "/home/user/project",
        workspaceRemoteSessionId: "remote-session-1",
      }),
    ).toBeNull();
  });

  it("does not mount for a remote workspace identity", () => {
    expect(
      resolveWorkspaceSectionTarget({
        workspacePath: "/home/user/project",
        workspaceIdentity: remoteIdentity,
      }),
    ).toBeNull();
  });

  it("does not mount without a workspace path", () => {
    expect(resolveWorkspaceSectionTarget({ workspacePath: "   " })).toBeNull();
  });
});