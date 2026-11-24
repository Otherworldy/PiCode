import type { ProjectCatalogOpenTarget } from "@picode/services";
import { buildRemoteWorkspaceIdentity } from "@picode/shared";
import { describe, expect, it } from "vitest";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { planProjectCatalogMemberOpen } from "./projectCatalogOpen.js";

/**
 * 目录成员「打开/聚焦」的宿主动作（见 `docs/specs/project-catalog-plugin-menu.md`）：
 * 本端标签按身份键匹配，未命中时只开本地成员；同路径不同身份不误命中，远程成员不新建连接。
 */
const remoteIdentity = buildRemoteWorkspaceIdentity("/srv/app", {
  kind: "docker",
  container: "workspace",
});

function target(overrides: Partial<ProjectCatalogOpenTarget>): ProjectCatalogOpenTarget {
  return {
    memberId: "member-alpha",
    kind: "local",
    workspacePath: "D:/work/a",
    workspaceKey: "D:/work/a",
    ...overrides,
  };
}

function tab(overrides: Partial<WorkspaceTabState> & { id: string }): WorkspaceTabState {
  return {
    kind: "workspace",
    workspacePath: "D:/work/a",
    label: "a",
    ...overrides,
  };
}

describe("project catalog member open plan", () => {
  it("activates the tab with the same identity key", () => {
    expect(
      planProjectCatalogMemberOpen({
        target: target({ workspaceIdentity: "authority:local:a", workspaceKey: "authority:local:a" }),
        tabs: [
          tab({ id: "tab-other", workspacePath: "D:/work/b", workspaceIdentity: "authority:local:b" }),
          tab({ id: "tab-a", workspacePath: "D:/work/a", workspaceIdentity: "authority:local:a" }),
        ],
      }),
    ).toEqual({ kind: "activateTab", tabId: "tab-a" });
  });

  it("matches a tab keyed by path when the member has no identity", () => {
    expect(
      planProjectCatalogMemberOpen({
        target: target({}),
        tabs: [tab({ id: "tab-a", workspacePath: "D:/work/a" })],
      }),
    ).toEqual({ kind: "activateTab", tabId: "tab-a" });
  });

  it("opens only the local member when no tab matches", () => {
    expect(
      planProjectCatalogMemberOpen({
        target: target({ workspacePath: "D:/work/new", workspaceKey: "D:/work/new" }),
        tabs: [tab({ id: "tab-a" })],
      }),
    ).toEqual({ kind: "openLocal", workspacePath: "D:/work/new" });
  });

  it("does not mistake another identity of the same path for this member", () => {
    // 同路径、不同身份键：既不是同一个标签，也不会退回路径匹配。
    expect(
      planProjectCatalogMemberOpen({
        target: target({ workspaceIdentity: "authority:local:a", workspaceKey: "authority:local:a" }),
        tabs: [tab({ id: "tab-other-identity", workspaceIdentity: "authority:local:other" })],
      }),
    ).toEqual({ kind: "openLocal", workspacePath: "D:/work/a" });
  });

  it("keeps a remote member unavailable instead of opening a local workspace", () => {
    expect(
      planProjectCatalogMemberOpen({
        target: target({ kind: "remote", workspacePath: "/srv/app", workspaceIdentity: remoteIdentity, workspaceKey: remoteIdentity }),
        tabs: [],
      }),
    ).toEqual({ kind: "unavailable" });
    // 远程成员的身份键不会命中同路径的本地标签，也不会被当成「未命中的本地成员」。
    expect(
      planProjectCatalogMemberOpen({
        target: target({ kind: "remote", workspacePath: "/srv/app", workspaceIdentity: remoteIdentity, workspaceKey: remoteIdentity }),
        tabs: [tab({ id: "tab-local", workspacePath: "/srv/app" })],
      }),
    ).toEqual({ kind: "unavailable" });
  });

  it("activates the remote member's own open tab without creating anything", () => {
    expect(
      planProjectCatalogMemberOpen({
        target: target({ kind: "remote", workspacePath: "/srv/app", workspaceIdentity: remoteIdentity, workspaceKey: remoteIdentity }),
        tabs: [
          tab({
            id: "tab-remote",
            workspacePath: "/srv/app",
            workspaceIdentity: remoteIdentity,
            remoteSessionId: "remote-session-1",
          }),
        ],
      }),
    ).toEqual({ kind: "activateTab", tabId: "tab-remote" });
  });
});