import { describe, expect, it } from "vitest";
import { ProjectCatalogError, type ProjectCatalogMember } from "../contract.js";
import {
  applyCatalogAlias,
  createCatalogMember,
  insertCatalogMember,
  moveCatalogMember,
  normalizeCatalogAlias,
  removeCatalogMember,
  resolveCatalogMember,
} from "./catalog.js";

let nextId = 0;
const createId = () => `member-${++nextId}`;

describe("项目目录成员身份", () => {
  it("同路径不同身份是两条成员，重复登记只按身份键去重", () => {
    const local = insertCatalogMember([], { kind: "local", workspacePath: "/w/demo" }, createId);
    const remote = insertCatalogMember(
      local.members,
      { kind: "remote", workspacePath: "/w/demo", workspaceIdentity: "ssh://demo:/w/demo" },
      createId,
    );

    expect(local.members).toHaveLength(1);
    expect(remote.created).toBe(true);
    expect(remote.members).toHaveLength(2);
    expect(remote.members[0]?.workspaceKey).toBe("/w/demo");
    expect(remote.members[1]?.workspaceKey).toBe("ssh://demo:/w/demo");

    const repeated = insertCatalogMember(
      remote.members,
      { kind: "local", workspacePath: "/w/demo" },
      createId,
    );
    expect(repeated.created).toBe(false);
    expect(repeated.member.id).toBe(local.member.id);
    expect(repeated.members).toBe(remote.members);
  });

  it("身份键按 workspaceIdentity?.trim() || workspacePath 计算", () => {
    expect(
      createCatalogMember(
        { kind: "remote", workspacePath: "/srv/app", workspaceIdentity: "  ssh://host:/srv/app  " },
        createId,
      ).workspaceKey,
    ).toBe("ssh://host:/srv/app");
    // 只有空白的 identity 不构成身份，落回路径。
    expect(
      createCatalogMember(
        { kind: "remote", workspacePath: "/srv/app", workspaceIdentity: "   " },
        createId,
      ).workspaceIdentity,
    ).toBeUndefined();
  });

  it("拒绝空路径", () => {
    expect(() => createCatalogMember({ kind: "local", workspacePath: "  " }, createId)).toThrow(
      ProjectCatalogError,
    );
  });
});

describe("别名", () => {
  const members: readonly ProjectCatalogMember[] = [
    createCatalogMember({ kind: "local", workspacePath: "/w/demo" }, createId),
  ];

  it("别名去掉首尾空白，空串等于清除", () => {
    expect(normalizeCatalogAlias("  设计稿  ")).toBe("设计稿");
    expect(normalizeCatalogAlias("   ")).toBeUndefined();
  });

  it("别名不改变路径或身份，同值不产生变更", () => {
    const renamed = applyCatalogAlias(members, members[0]!.id, " 演示项目 ");
    expect(renamed.changed).toBe(true);
    expect(renamed.member.alias).toBe("演示项目");
    expect(renamed.member.workspacePath).toBe("/w/demo");
    expect(renamed.member.workspaceKey).toBe("/w/demo");

    const again = applyCatalogAlias(renamed.members, members[0]!.id, "演示项目");
    expect(again.changed).toBe(false);
    expect(again.members).toBe(renamed.members);

    const cleared = applyCatalogAlias(renamed.members, members[0]!.id, undefined);
    expect(cleared.member.alias).toBeUndefined();
    expect("alias" in cleared.member).toBe(false);
  });

  it("未知成员返回 member-not-found", () => {
    expect(() => applyCatalogAlias(members, "missing", "x")).toThrow(ProjectCatalogError);
    try {
      applyCatalogAlias(members, "missing", "x");
    } catch (error) {
      expect((error as ProjectCatalogError).code).toBe("member-not-found");
    }
  });
});

describe("目录顺序与移除", () => {
  const build = () =>
    ["a", "b", "c"].reduce<readonly ProjectCatalogMember[]>(
      (list, name) =>
        insertCatalogMember(list, { kind: "local", workspacePath: `/w/${name}` }, createId).members,
      [],
    );

  it("按目标索引移动成员", () => {
    const members = build();
    const moved = moveCatalogMember(members, members[2]!.id, 0);
    expect(moved.changed).toBe(true);
    expect(moved.fromIndex).toBe(2);
    expect(moved.toIndex).toBe(0);
    expect(moved.members.map((member) => member.workspacePath)).toEqual(["/w/c", "/w/a", "/w/b"]);
  });

  it("同位置排序不产生变更，越界索引被拒绝", () => {
    const members = build();
    expect(moveCatalogMember(members, members[1]!.id, 1).changed).toBe(false);
    expect(() => moveCatalogMember(members, members[1]!.id, 3)).toThrow(ProjectCatalogError);
    expect(() => moveCatalogMember(members, members[1]!.id, -1)).toThrow(ProjectCatalogError);
    expect(() => moveCatalogMember(members, members[1]!.id, 1.5)).toThrow(ProjectCatalogError);
  });

  it("移除只删除目录里的那一条成员", () => {
    const members = build();
    const removed = removeCatalogMember(members, members[1]!.id);
    expect(removed.index).toBe(1);
    expect(removed.member.workspacePath).toBe("/w/b");
    expect(removed.members.map((member) => member.workspacePath)).toEqual(["/w/a", "/w/c"]);
    expect(members).toHaveLength(3);
  });

  it("解析成员按 id 命中，未知 id 返回 member-not-found", () => {
    const members = build();
    expect(resolveCatalogMember(members, members[0]!.id).workspacePath).toBe("/w/a");
    expect(() => resolveCatalogMember(members, "missing")).toThrow(ProjectCatalogError);
  });
});
