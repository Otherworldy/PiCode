import { describe, expect, it } from "vitest";
import type { GitRepositorySummary } from "@picode/shared";
import { buildConversationStatusPanelModel } from "./conversationStatusPanelModel.js";

function repository(branchName: string): GitRepositorySummary {
  return {
    workspacePath: `D:/repo/.worktrees/${branchName}`,
    repoRoot: `D:/repo/.worktrees/${branchName}`,
    workspaceInRepoPath: ".",
    autoRefreshWatchPaths: [],
    branchName,
    trackingBranchName: null,
    headRefType: "branch",
    ahead: 1,
    behind: 0,
    isDirty: false,
    isGitAvailable: true,
    isRepository: true,
  };
}

describe("buildConversationStatusPanelModel", () => {
  it("ignores legacy extension widgets and only builds todo plan from explicit plan state", () => {
    const widgets = [
      {
        key: "plannotator-progress",
        lines: ["☑ 画背景", "☐ 画自行车", "☐ 画鹈鹕"],
      },
    ];
    const fromWidgetsOnly = buildConversationStatusPanelModel({ extensionWidgets: widgets });
    expect(fromWidgetsOnly.plan).toBeNull();
    expect(fromWidgetsOnly.sessionPlans).toBeNull();
    expect(fromWidgetsOnly.hasContent).toBe(false);

    const explicitPlan = buildConversationStatusPanelModel({
      extensionWidgets: widgets,
      plan: {
        updatedAt: 1,
        items: [
          { id: "todo-1", content: "已完成步骤", status: "completed" },
          { id: "todo-2", content: "待办步骤", status: "pending" },
        ],
      },
    });
    expect(explicitPlan.plan?.completedCount).toBe(1);
    expect(explicitPlan.plan?.totalCount).toBe(2);
    expect(explicitPlan.plan?.items[0]?.content).toBe("已完成步骤");
    expect(explicitPlan.hasContent).toBe(true);
  });

  it("git repositories keep the git tool even when the worktree is clean", () => {
    const gitSummary = repository("todo-1");
    const shown = buildConversationStatusPanelModel({
      gitSummary,
      gitWorktreeChangeSummary: { added: 0, removed: 0 },
    });
    expect(shown.git?.branchName).toBe("todo-1");
    expect(shown.git?.added).toBe(0);
    expect(shown.hasContent).toBe(true);
  });

  it("dirty files with no line stats still show the git tool", () => {
    const gitSummary = {
      ...repository("main"),
      workspacePath: "D:/repo",
      repoRoot: "D:/repo",
      isDirty: true,
    };
    const shown = buildConversationStatusPanelModel({
      gitSummary,
      gitDirtyFileCount: 2,
      gitWorktreeChangeSummary: { added: 0, removed: 0 },
    });
    expect(shown.git?.dirtyFileCount).toBe(2);
    expect(shown.git?.added).toBe(0);
    expect(shown.git?.isClean).toBe(false);
    expect(shown.hasContent).toBe(true);
  });
});
