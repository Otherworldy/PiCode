import { describe, expect, it } from "vitest";
import type { AppSettings } from "@picode/shared";
import { createRestoredWorkspaceBootstrapSource } from "./restoredWorkspaceBootstrapSource.js";

const settingsWith = (
  lastWorkspaceSession: AppSettings["lastWorkspaceSession"],
  recentProjects: string[] = [],
) => ({
  async get() {
    return { lastWorkspaceSession, recentProjects };
  },
});

describe("恢复记录作为首次初始化来源", () => {
  it("只读 lastWorkspaceSession，不读 MRU 的 recentProjects", async () => {
    const source = createRestoredWorkspaceBootstrapSource(
      settingsWith(
        [
          {
            kind: "local",
            workspacePath: "/w/demo",
            workspacePurpose: "project",
            displayName: "演示",
          },
          {
            kind: "remote",
            workspacePath: "/srv/app",
            workspaceIdentity: "ssh://host:/srv/app",
            target: { kind: "ssh", host: "host", port: 22, username: "dev" },
            lastOpenedAt: 1,
            lastConnectionStatus: "connected",
          },
        ],
        ["/w/only-in-mru"],
      ),
    );

    const entries = await source.readRestoredWorkspaces();

    expect(entries).toEqual([
      {
        kind: "local",
        workspacePath: "/w/demo",
        workspacePurpose: "project",
        displayName: "演示",
      },
      {
        kind: "remote",
        workspacePath: "/srv/app",
        workspaceIdentity: "ssh://host:/srv/app",
        displayName: undefined,
      },
    ]);
  });

  it("缺省记录得到空来源", async () => {
    const source = createRestoredWorkspaceBootstrapSource(settingsWith([]));
    expect(await source.readRestoredWorkspaces()).toEqual([]);
  });
});
