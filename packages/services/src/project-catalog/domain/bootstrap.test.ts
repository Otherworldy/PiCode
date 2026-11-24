import { describe, expect, it } from "vitest";
import {
  mapRestoredWorkspacesToMembers,
  type ProjectCatalogRestoredWorkspace,
} from "./bootstrap.js";

let nextId = 0;
const createId = () => `member-${++nextId}`;

describe("首次初始化来源", () => {
  it("按恢复记录顺序建立成员，显示名成为别名", () => {
    const restored: ProjectCatalogRestoredWorkspace[] = [
      { kind: "local", workspacePath: "/w/demo", displayName: " 演示项目 " },
      { kind: "remote", workspacePath: "/srv/app", workspaceIdentity: "ssh://host:/srv/app" },
    ];

    const members = mapRestoredWorkspacesToMembers(restored, createId);

    expect(members.map((member) => member.workspacePath)).toEqual(["/w/demo", "/srv/app"]);
    expect(members[0]?.alias).toBe("演示项目");
    expect(members[1]?.workspaceKey).toBe("ssh://host:/srv/app");
    expect(members[1]?.alias).toBeUndefined();
  });

  it("会话型工作区不进项目目录，同身份只保留第一次出现", () => {
    const restored: ProjectCatalogRestoredWorkspace[] = [
      { kind: "local", workspacePath: "/w/demo" },
      {
        kind: "local",
        workspacePath: "/w/chat",
        workspacePurpose: "conversation",
      },
      { kind: "local", workspacePath: "/w/demo", displayName: "重复项" },
      { kind: "local", workspacePath: "   " },
    ];

    const members = mapRestoredWorkspacesToMembers(restored, createId);

    expect(members).toHaveLength(1);
    expect(members[0]?.workspacePath).toBe("/w/demo");
    expect(members[0]?.alias).toBeUndefined();
  });
});
