import {
  PLUGIN_GIT_READ_LIMITS,
  boundPluginGitDiffSummary,
  boundPluginGitStatusSummary,
  isPluginGitWorkspaceRelativePath,
  parsePluginGitReadRequest,
  type PluginGitChangeSummary,
  type PluginGitDiffSummary,
  type PluginGitStatusSummary,
} from "@picode/plugin-sdk";
import { isPathInWorkspaceScope } from "./config.js";
import { getChangesForSource } from "./gitService.js";
import type { GitCliRepo, GitStatusSnapshot } from "./repo/gitCliTypes.js";

export type PluginGitReadResult =
  | import("@picode/shared").PluginGitHead
  | { view: "status"; summary: PluginGitStatusSummary }
  | { view: "diff"; diff: PluginGitDiffSummary };

function scopedChanges(snapshot: GitStatusSnapshot, staged: boolean): PluginGitChangeSummary[] {
  return getChangesForSource(snapshot, staged ? "staged" : "unstaged").flatMap((change) => {
    const { workspaceRelativePath: path, repoRelativePath, section, kind, added, removed } = change;
    // 原 UI 的重命名条目保留源路径命中的情况。插件只见目标仍在该工作区的条目。
    if (!isPathInWorkspaceScope(repoRelativePath, snapshot.resolution.workspaceInRepoPath) ||
        !isPluginGitWorkspaceRelativePath(path) || section === "branch" || section === "last-turn") return [];
    return [{ path, section, kind, added, removed }];
  });
}

/** 目标与授权复核均来自调用方持有的工作区绑定。 */
export function createPluginGitReader(repo: Pick<GitCliRepo, "getStatus" | "readPluginPatch" | "readPluginHead">) {
  return async (call: {
    workspacePath: string;
    input: unknown;
    authorize(): void;
  }): Promise<PluginGitReadResult | undefined> => {
    const { request } = parsePluginGitReadRequest(call.input);
    if (!request) return undefined;
    call.authorize();
    if(request.view==="head"){const head=await repo.readPluginHead(call.workspacePath);call.authorize();return head;}
    const snapshot = await repo.getStatus(call.workspacePath);
    call.authorize();
    if (request.view === "diff") {
      const selected = scopedChanges(snapshot, request.staged).find(({ path }) => path === request.path);
      if (!selected) return undefined;
      const result = await repo.readPluginPatch({
        workspacePath: call.workspacePath,
        path: request.path,
        staged: request.staged,
        maxBytes: PLUGIN_GIT_READ_LIMITS.maxPatchBytes,
      });
      call.authorize();
      const { diff } = boundPluginGitDiffSummary({
        path: request.path,
        staged: request.staged,
        availability: result.availability,
        patch: result.patch,
        patchBytes: result.patch ? Buffer.byteLength(result.patch) : 0,
        added: selected.added,
        removed: selected.removed,
        summary: null,
      });
      return diff ? { view: "diff", diff } : undefined;
    }
    const changes = [...scopedChanges(snapshot, true), ...scopedChanges(snapshot, false)];
    const totals = { changed: changes.length, staged: 0, unstaged: 0, untracked: 0, conflicted: 0 };
    for (const { section } of changes) totals[section] += 1;
    const { ahead, behind, branchName, trackingBranchName, headRefType, isRepository, isGitAvailable } = snapshot.summary;
    const { summary } = boundPluginGitStatusSummary({
      repository: isGitAvailable && isRepository ? "available" : "unavailable",
      ahead, behind, branchName, trackingBranchName, headRefType,
      dirty: changes.length > 0,
      totals,
      changes: changes.slice(0, PLUGIN_GIT_READ_LIMITS.maxStatusChanges),
      truncated: changes.length > PLUGIN_GIT_READ_LIMITS.maxStatusChanges,
    });
    return summary ? { view: "status", summary } : undefined;
  };
}
