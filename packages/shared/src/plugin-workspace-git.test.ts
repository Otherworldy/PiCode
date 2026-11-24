import { describe, expect, it } from "vitest";
import {
  NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS,
  zcodeNativePluginWorkspaceGitParamsSchema,
  zcodeNativePluginWorkspaceGitResultSchema,
  type ZCodeNativePluginWorkspaceGitDiffSummary,
  type ZCodeNativePluginWorkspaceGitStatusSummary,
} from "./plugin-workspace-git.js";

/**
 * 私有 stdio 帧 `nativePlugin/readWorkspaceGit` 的 wire 契约。
 *
 * 帧只有两件事：CLI 绑定当前工作区的 identity/path，以及原样的 Git 选择器。结果要么是「不可用」，
 * 要么是**有界**投影：多一个字段、越界的标量、自相矛盾的计数都按协议错误拒绝，不能伪装成事实。
 */

const workspace = { workspacePath: "/workspace/project" };

const statusSummary: ZCodeNativePluginWorkspaceGitStatusSummary = {
  repository: "available",
  headRefType: "branch",
  branchName: "main",
  trackingBranchName: "origin/main",
  ahead: 1,
  behind: 2,
  dirty: true,
  totals: { changed: 1, staged: 0, unstaged: 1, untracked: 0, conflicted: 0 },
  changes: [
    { path: "src/index.ts", kind: "modified", section: "unstaged", added: 3, removed: 1 },
  ],
  truncated: false,
};

const diffPatch = "@@ -1 +1 @@\n-before\n+after\n";

const diffSummary: ZCodeNativePluginWorkspaceGitDiffSummary = {
  path: "src/index.ts",
  staged: false,
  availability: "patch",
  patch: diffPatch,
  patchBytes: new TextEncoder().encode(diffPatch).length,
  added: 1,
  removed: 1,
  summary: null,
};

describe("nativePlugin/readWorkspaceGit frame", () => {
  it("carries the CLI workspace binding and the opaque git selector only", () => {
    expect(
      zcodeNativePluginWorkspaceGitParamsSchema.parse({
        workspace: { ...workspace, workspaceIdentity: " local:project " },
        input: { view: "status" },
      }),
    ).toEqual({
      workspace: { workspacePath: "/workspace/project", workspaceIdentity: "local:project" },
      input: { view: "status" },
    });
    expect(
      zcodeNativePluginWorkspaceGitParamsSchema.parse({ workspace, input: { view: "diff", path: "a.ts" } }),
    ).toEqual({ workspace, input: { view: "diff", path: "a.ts" } });
  });

  it("rejects frames that try to address another workspace or drop the selector", () => {
    const invalid: unknown[] = [
      undefined,
      null,
      workspace,
      { workspace },
      { input: { view: "status" } },
      { workspace, input: { view: "status" }, extra: true },
      { workspace: { ...workspace, workspaceKey: "k" }, input: { view: "status" } },
      { workspace: { ...workspace, remoteSessionId: "remote-1" }, input: { view: "status" } },
      { workspace: { workspacePath: "" }, input: { view: "status" } },
      { workspace: { workspacePath: "   " }, input: { view: "status" } },
      { workspace: { workspacePath: 1 }, input: { view: "status" } },
      { workspace: { workspacePath: "/w", workspaceIdentity: "" }, input: { view: "status" } },
      { workspace: { workspacePath: "/w", workspaceIdentity: null }, input: { view: "status" } },
    ];
    for (const frame of invalid) {
      expect(zcodeNativePluginWorkspaceGitParamsSchema.safeParse(frame).success).toBe(false);
    }
  });
});

describe("nativePlugin/readWorkspaceGit response", () => {
  it("answers either an unavailable status or one bounded projection", () => {
    expect(zcodeNativePluginWorkspaceGitResultSchema.parse({ status: "unavailable" })).toEqual({
      status: "unavailable",
    });
    expect(
      zcodeNativePluginWorkspaceGitResultSchema.parse({
        status: "available",
        result: { view: "status", summary: statusSummary },
      }),
    ).toEqual({ status: "available", result: { view: "status", summary: statusSummary } });
    expect(
      zcodeNativePluginWorkspaceGitResultSchema.parse({
        status: "available",
        result: { view: "diff", diff: diffSummary },
      }),
    ).toEqual({ status: "available", result: { view: "diff", diff: diffSummary } });
  });

  it("rejects response envelopes outside the two published shapes", () => {
    const invalid: unknown[] = [
      undefined,
      {},
      { status: "ok" },
      { status: "available" },
      { status: "available", snapshot: statusSummary },
      { status: "unavailable", result: null },
      { status: "available", result: { view: "status", summary: statusSummary }, extra: 1 },
      { status: "available", result: { view: "diff", summary: statusSummary } },
      { status: "available", result: { view: "status" } },
      { status: "available", result: { view: "history", summary: statusSummary } },
    ];
    for (const response of invalid) {
      expect(zcodeNativePluginWorkspaceGitResultSchema.safeParse(response).success).toBe(false);
    }
  });

  it("keeps the status projection bounded and self-consistent", () => {
    const change = { path: "a.ts", kind: "modified", section: "unstaged", added: 1, removed: 0 };
    const overLimit = Array.from(
      { length: NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxStatusChanges + 1 },
      (_unused, index) => ({ ...change, path: `a${index}.ts` }),
    );
    const invalid: unknown[] = [
      { ...statusSummary, changes: overLimit, totals: { ...statusSummary.totals, changed: overLimit.length } },
      { ...statusSummary, totals: { ...statusSummary.totals, changed: 2 } },
      { ...statusSummary, ahead: -1 },
      { ...statusSummary, behind: 1.5 },
      { ...statusSummary, ahead: NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxCommitDistance + 1 },
      { ...statusSummary, branchName: "x".repeat(NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxLabelChars + 1) },
      { ...statusSummary, branchName: "" },
      { ...statusSummary, repository: "maybe" },
      { ...statusSummary, headRefType: "tag" },
      { ...statusSummary, repoRoot: "/workspace/project" },
      { ...statusSummary, changes: [{ ...change, path: "../outside.ts" }] },
      { ...statusSummary, changes: [{ ...change, path: "/absolute.ts" }] },
      { ...statusSummary, changes: [{ ...change, kind: "copied" }] },
      { ...statusSummary, changes: [{ ...change, section: "branch" }] },
      { ...statusSummary, changes: [{ ...change, added: -1 }] },
      { ...statusSummary, changes: [{ ...change, extra: true }] },
      { ...statusSummary, totals: { ...statusSummary.totals, branch: 1 } },
    ];
    for (const summary of invalid) {
      expect(zcodeNativePluginWorkspaceGitResultSchema.safeParse({ status: "available", result: { view: "status", summary } }).success).toBe(false);
    }
    // 截断只作用于 changes：totals 仍是完整计数，交付的条目数不超过上限。
    expect(
      zcodeNativePluginWorkspaceGitResultSchema.safeParse({
        status: "available",
        result: {
          view: "status",
          summary: {
            ...statusSummary,
            changes: overLimit.slice(0, NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxStatusChanges),
            totals: { ...statusSummary.totals, changed: overLimit.length },
            truncated: true,
          },
        },
      }).success,
    ).toBe(true);
  });

  it("keeps the diff projection on one bounded patch of one file", () => {
    const oversized = "x".repeat(NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxPatchBytes + 1);
    const invalid: unknown[] = [
      { ...diffSummary, path: "../outside.ts" },
      { ...diffSummary, path: "src/../outside.ts" },
      { ...diffSummary, path: "src/a^b.ts" },
      { ...diffSummary, path: "" },
      { ...diffSummary, patchBytes: diffSummary.patchBytes - 1 },
      { ...diffSummary, patch: null },
      { ...diffSummary, patch: null, patchBytes: 0 },
      { ...diffSummary, patch: oversized, patchBytes: oversized.length },
      { ...diffSummary, availability: "binary" },
      { ...diffSummary, availability: "unavailable" },
      { ...diffSummary, availability: "committed" },
      { ...diffSummary, availability: "truncated", patch: "@@ -1 +1 @@\n", patchBytes: 11 },
      { ...diffSummary, summary: "x".repeat(NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxDiffSummaryChars + 1) },
      { ...diffSummary, staged: "false" },
      { ...diffSummary, beforeContent: "secret" },
    ];
    for (const diff of invalid) {
      expect(zcodeNativePluginWorkspaceGitResultSchema.safeParse({ status: "available", result: { view: "diff", diff } }).success).toBe(false);
    }
    expect(
      zcodeNativePluginWorkspaceGitResultSchema.safeParse({
        status: "available",
        result: { view: "diff", diff: { ...diffSummary, availability: "truncated", summary: "1 file changed" } },
      }).success,
    ).toBe(true);
    expect(
      zcodeNativePluginWorkspaceGitResultSchema.safeParse({
        status: "available",
        result: { view: "diff", diff: { ...diffSummary, availability: "binary", patch: null, patchBytes: 0 } },
      }).success,
    ).toBe(true);
  });
});