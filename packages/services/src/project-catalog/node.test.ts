import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PersistedWorkspaceSessionEntry, WindowWorkspaceCatalogEntry } from "@picode/shared";
import { mountProjectCatalog, resolveProjectCatalogFilePath } from "./node.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function createHome() {
  const homeDir = await mkdtemp(join(tmpdir(), "project-catalog-home-"));
  cleanup.push(() => rm(homeDir, { recursive: true, force: true }));
  return homeDir;
}

function settingsReader(entries: readonly PersistedWorkspaceSessionEntry[]) {
  const reader = {
    reads: 0,
    async get() {
      reader.reads += 1;
      return { lastWorkspaceSession: entries };
    },
  };
  return reader;
}

describe("宿主挂载", () => {
  it("resolves explicit registration against the current window without importing its snapshot", async () => {
    const homeDir = await createHome();
    const path = join(homeDir, "project");
    const remotePath = "/work";
    const first = "remote:docker:first:/work";
    let opened: WindowWorkspaceCatalogEntry[] = [
      { workspacePath: path, label: "project", workspacePurpose: "project" },
      { workspacePath: join(homeDir, "task"), label: "task", workspacePurpose: "conversation" },
      {
        workspacePath: remotePath,
        workspaceIdentity: first,
        remoteSessionId: "active",
        label: "first",
        workspacePurpose: "project",
      },
    ];
    const catalog = mountProjectCatalog({
      settings: settingsReader([
        {
          kind: "local",
          workspacePath: join(homeDir, "restored-only"),
          workspacePurpose: "project",
        },
      ]),
      homeDir,
      readWindowWorkspaces: () => opened,
    });
    cleanup.push(async () => catalog.dispose());

    expect((await catalog.getSnapshot()).members.map((member) => member.workspacePath)).toEqual([
      join(homeDir, "restored-only"),
    ]);
    await expect(
      catalog.registerMember({ kind: "local", workspacePath: join(homeDir, "restored-only") }),
    ).rejects.toMatchObject({ code: "invalid-workspace" });
    await expect(
      catalog.registerMember({ kind: "local", workspacePath: path, alias: "目录别名" }),
    ).resolves.toMatchObject({ created: true, member: { alias: "目录别名", workspacePath: path } });
    await expect(
      catalog.registerMember({ kind: "local", workspacePath: path, alias: "不覆盖已有成员" }),
    ).resolves.toMatchObject({ created: false, member: { alias: "目录别名" } });
    await expect(
      catalog.registerMember({ kind: "local", workspacePath: join(homeDir, "task") }),
    ).rejects.toMatchObject({ code: "invalid-workspace" });
    await expect(
      catalog.registerMember({
        kind: "remote",
        workspacePath: remotePath,
        workspaceIdentity: "remote:docker:second:/work",
      }),
    ).rejects.toMatchObject({ code: "invalid-workspace" });
    opened = [];
    await expect(
      catalog.registerMember({
        kind: "remote",
        workspacePath: remotePath,
        workspaceIdentity: first,
      }),
    ).rejects.toMatchObject({ code: "invalid-workspace" });
  });

  it("目录记录与设置同处 v2 目录", async () => {
    const homeDir = await createHome();
    expect(resolveProjectCatalogFilePath(homeDir)).toBe(
      join(homeDir, ".PiCode", "v2", "project-catalog.json"),
    );
  });

  it("用现有远端恢复身份区分同路径的旧记录", async () => {
    const homeDir = await createHome();
    const base = {
      kind: "remote",
      workspacePath: "/work/app",
      lastConnectionStatus: "connected",
      lastOpenedAt: 1,
    } as const;
    const settings = settingsReader([
      { ...base, target: { kind: "docker", container: "first" } },
      { ...base, target: { kind: "docker", container: "second" } },
    ]);
    const catalog = mountProjectCatalog({ settings, homeDir });
    cleanup.push(async () => catalog.dispose());
    const snapshot = await catalog.getSnapshot();
    expect(snapshot.members.map((item) => item.workspaceKey)).toEqual([
      "remote:docker:first:/work/app",
      "remote:docker:second:/work/app",
    ]);
    const first = snapshot.members[0]!;
    expect(await catalog.registerMember(first)).toMatchObject({ created: false, member: first });
  });

  it("首次挂载用设置里的恢复记录初始化，重启后只读已落盘的目录", async () => {
    const homeDir = await createHome();
    const settings = settingsReader([
      { kind: "local", workspacePath: "/w/demo", workspacePurpose: "project", displayName: "演示" },
    ]);

    const catalog = mountProjectCatalog({ settings, homeDir });
    cleanup.push(async () => catalog.dispose());
    const seeded = await catalog.getSnapshot();
    expect(seeded.members.map((member) => member.alias)).toEqual(["演示"]);

    const renamed = await catalog.setMemberAlias({
      memberId: seeded.members[0]!.id,
      alias: "改名后",
    });
    expect(renamed.alias).toBe("改名后");

    const restartedSettings = settingsReader([]);
    const restarted = mountProjectCatalog({ settings: restartedSettings, homeDir });
    cleanup.push(async () => restarted.dispose());
    const restored = await restarted.getSnapshot();

    expect(restored.revision).toBe(2);
    expect(restored.members.map((member) => member.alias)).toEqual(["改名后"]);
    expect(restartedSettings.reads).toBe(0);
  });
});
