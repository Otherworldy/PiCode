import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PLUGIN_GIT_READ_CAPABILITY,
  PLUGIN_GIT_READ_CAPABILITY_DESCRIPTOR,
  PLUGIN_GIT_READ_CONTRACT_VERSION,
  PLUGIN_GIT_READ_LIMITS,
  boundPluginGitDiffSummary,
  boundPluginGitStatusSummary,
  isPluginGitReadSelectorPath,
  isPluginGitWorkspaceRelativePath,
  parsePluginGitReadRequest,
  type PluginGitStatusSummary,
} from "./git-read.js";

/**
 * 原生插件 Git 只读切面（task 4.3 的 DTO/SDK 契约基础）。
 *
 * 这里只验证契约：能力 ID、选择器白名单、包含性规则、上限与截断、幂等。
 * 真实仓库读取与 `hostRead` 接线属于同一任务的后续切面，不在本文件覆盖。
 */

const encoder = new TextEncoder();

function problemOf(result: { problem?: string }): string {
  assert.ok(result.problem, "expected a contract problem");
  return result.problem;
}

function statusSummary(overrides: Partial<PluginGitStatusSummary> = {}): PluginGitStatusSummary {
  return {
    ahead: 1,
    behind: 0,
    branchName: "main",
    changes: [
      { added: 3, kind: "modified", path: "src/a.ts", removed: 1, section: "unstaged" },
      { added: 0, kind: "added", path: "docs/new.md", removed: 0, section: "staged" },
    ],
    dirty: true,
    headRefType: "branch",
    repository: "available",
    totals: { changed: 2, conflicted: 0, staged: 1, unstaged: 1, untracked: 0 },
    trackingBranchName: "origin/main",
    truncated: false,
    ...overrides,
  };
}

describe("git read capability", () => {
  it("publishes one workspace-scoped read capability", () => {
    assert.equal(PLUGIN_GIT_READ_CAPABILITY, "workspace.git.read");
    assert.equal(PLUGIN_GIT_READ_CONTRACT_VERSION, 1);
    assert.deepEqual(PLUGIN_GIT_READ_CAPABILITY_DESCRIPTOR, {
      access: "read",
      contractVersion: 1,
      id: "workspace.git.read",
      scope: "workspace",
    });
  });

  it("bounds both delivered payloads and list sizes", () => {
    assert.equal(PLUGIN_GIT_READ_LIMITS.maxStatusChanges, 200);
    assert.equal(PLUGIN_GIT_READ_LIMITS.maxPatchBytes, 65_536);
    assert.ok(PLUGIN_GIT_READ_LIMITS.maxPathChars <= 512);
  });
});

describe("git read request selector", () => {
  it("accepts the two bounded views and nothing else", () => {
    assert.deepEqual(parsePluginGitReadRequest({ view: "status" }), { request: { view: "status" } });
    assert.deepEqual(parsePluginGitReadRequest({ path: "src/a.ts", view: "diff" }), {
      request: { path: "src/a.ts", staged: false, view: "diff" },
    });
    assert.deepEqual(parsePluginGitReadRequest({ path: "src/a.ts", staged: true, view: "diff" }), {
      request: { path: "src/a.ts", staged: true, view: "diff" },
    });
    assert.match(
      problemOf(parsePluginGitReadRequest({ view: "log" })),
      /unsupported git read view "log"/,
    );
    assert.match(problemOf(parsePluginGitReadRequest("status")), /JSON object/);
    assert.match(problemOf(parsePluginGitReadRequest({})), /unsupported git read view/);
  });

  it("rejects workspace, command, ref and option fields", () => {
    const rejected: Record<string, unknown>[] = [
      { view: "status", workspacePath: "D:/other" },
      { workspaceIdentity: "ws-2", view: "status" },
      { view: "diff", path: "src/a.ts", command: "git log" },
      { args: ["--all"], view: "diff", path: "src/a.ts" },
      { path: "main", ref: "main", view: "diff" },
      { path: "src/a.ts", rev: "HEAD~3", view: "diff" },
      { branch: "dev", view: "status" },
      { commit: "abc123", view: "status" },
      { range: "a..b", view: "diff", path: "src/a.ts" },
      { pathspec: ":(top)src", view: "diff", path: "src/a.ts" },
      { staged: true, view: "status" },
    ];
    for (const raw of rejected) {
      assert.match(problemOf(parsePluginGitReadRequest(raw)), /unknown field/, JSON.stringify(raw));
    }
  });

  it("rejects ref, range and escaping selectors with one rule", () => {
    const rejected = [
      "",
      " ",
      " src/a.ts",
      "src/a.ts ",
      "/etc/passwd",
      "C:/repo/src/a.ts",
      "C:\\repo\\src\\a.ts",
      "src\\a.ts",
      "../outside.ts",
      "src/../outside.ts",
      "./src/a.ts",
      "src//a.ts",
      "src/a.ts/",
      "src/\u0000a.ts",
      "src/\u001ba.ts",
      "-p",
      ":src",
      "~head",
      "a..b",
      "HEAD^",
      "HEAD~1",
      "main@{yesterday}",
      `${"a/".repeat(PLUGIN_GIT_READ_LIMITS.maxPathChars)}a.ts`,
    ];
    for (const path of rejected) {
      assert.equal(isPluginGitReadSelectorPath(path), false, path);
      assert.match(
        problemOf(parsePluginGitReadRequest({ path, view: "diff" })),
        /workspace-relative path selector/,
        path,
      );
    }
    assert.equal(isPluginGitReadSelectorPath("src/features/a.ts"), true);
    assert.equal(isPluginGitReadSelectorPath("docs/1.0 notes.md"), true);
  });

  it("keeps containment checks separate from the selector rule", () => {
    // 合法文件名可以带选择器会拒绝的字符，状态摘要与选择器的口径不能混成一套。
    assert.equal(isPluginGitWorkspaceRelativePath("docs/a..b.md"), true);
    assert.equal(isPluginGitReadSelectorPath("docs/a..b.md"), false);
    assert.equal(isPluginGitWorkspaceRelativePath("src/a.ts"), true);
    assert.equal(isPluginGitWorkspaceRelativePath("/etc/passwd"), false);
    assert.equal(isPluginGitWorkspaceRelativePath(42), false);
  });

  it("rejects a non-boolean staged selector", () => {
    assert.match(
      problemOf(parsePluginGitReadRequest({ path: "src/a.ts", staged: "yes", view: "diff" })),
      /staged must be a boolean/,
    );
  });
});

describe("bounded git status summary", () => {
  it("accepts a consistent bounded summary unchanged", () => {
    const result = boundPluginGitStatusSummary(statusSummary());
    assert.deepEqual(result.summary, statusSummary());
  });

  it("truncates the change list but keeps complete totals", () => {
    const changes = Array.from({ length: PLUGIN_GIT_READ_LIMITS.maxStatusChanges + 25 }, (_, index) => ({
      added: index,
      kind: "modified" as const,
      path: `src/file-${index}.ts`,
      removed: 0,
      section: "unstaged" as const,
    }));
    const result = boundPluginGitStatusSummary(
      statusSummary({
        changes,
        totals: { changed: changes.length, conflicted: 0, staged: 0, unstaged: changes.length, untracked: 0 },
      }),
    );
    assert.equal(result.summary?.changes.length, PLUGIN_GIT_READ_LIMITS.maxStatusChanges);
    assert.equal(result.summary?.truncated, true);
    assert.equal(result.summary?.totals.changed, changes.length);
  });

  it("rejects entries that escape the workspace", () => {
    for (const path of ["/etc/passwd", "../outside.ts", "src/../../outside.ts", "C:/repo/a.ts"]) {
      const result = boundPluginGitStatusSummary(
        statusSummary({ changes: [{ added: 0, kind: "modified", path, removed: 0, section: "unstaged" }], totals: { changed: 1, conflicted: 0, staged: 0, unstaged: 1, untracked: 0 } }),
      );
      assert.match(problemOf(result), /workspace-relative path/, path);
    }
  });

  it("rejects inconsistent, out-of-range and unknown fields", () => {
    assert.match(
      problemOf(
        boundPluginGitStatusSummary(
          statusSummary({ totals: { changed: 9, conflicted: 0, staged: 0, unstaged: 9, untracked: 0 } }),
        ),
      ),
      /totals.changed/,
    );
    assert.match(
      problemOf(boundPluginGitStatusSummary(statusSummary({ ahead: -1 }))),
      /ahead/,
    );
    assert.match(
      problemOf(
        boundPluginGitStatusSummary(statusSummary({ behind: PLUGIN_GIT_READ_LIMITS.maxCommitDistance + 1 })),
      ),
      /behind/,
    );
    assert.match(
      problemOf(boundPluginGitStatusSummary(statusSummary({ branchName: 7 as unknown as string }))),
      /branchName/,
    );
    assert.match(
      problemOf(boundPluginGitStatusSummary({ ...statusSummary(), repoRoot: "/repo" })),
      /unknown field/,
    );
    assert.match(
      problemOf(
        boundPluginGitStatusSummary(
          statusSummary({ changes: [{ added: 0, kind: "copied" as never, path: "a.ts", removed: 0, section: "staged" }] as never, totals: { changed: 1, conflicted: 0, staged: 1, unstaged: 0, untracked: 0 } }),
        ),
      ),
      /kind/,
    );
  });

  it("is idempotent for already bounded input", () => {
    const first = boundPluginGitStatusSummary(
      statusSummary({
        changes: Array.from({ length: PLUGIN_GIT_READ_LIMITS.maxStatusChanges + 5 }, (_, index) => ({
          added: 0,
          kind: "modified" as const,
          path: `src/f-${index}.ts`,
          removed: 0,
          section: "unstaged" as const,
        })),
        totals: { changed: PLUGIN_GIT_READ_LIMITS.maxStatusChanges + 5, conflicted: 0, staged: 0, unstaged: PLUGIN_GIT_READ_LIMITS.maxStatusChanges + 5, untracked: 0 },
      }),
    );
    assert.ok(first.summary);
    assert.deepEqual(boundPluginGitStatusSummary(first.summary).summary, first.summary);
  });
});

describe("bounded git diff summary", () => {
  function diffSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      added: 2,
      availability: "patch",
      patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more\n",
      patchBytes: encoder.encode("--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more\n").length,
      path: "src/a.ts",
      removed: 1,
      staged: false,
      summary: "1 file changed",
      ...overrides,
    };
  }

  it("accepts a bounded patch unchanged", () => {
    const diff = boundPluginGitDiffSummary(diffSummary()).diff;
    assert.equal(diff?.availability, "patch");
    assert.equal(diff?.patchBytes, encoder.encode(String(diff?.patch)).length);
  });

  it("truncates oversize patches on a line boundary", () => {
    const lines = Array.from({ length: 10_000 }, (_, index) => `+line ${index}`);
    const patch = lines.join("\n");
    const result = boundPluginGitDiffSummary(diffSummary({ patch, patchBytes: encoder.encode(patch).length }));
    const bounded = result.diff;
    assert.ok(bounded);
    assert.equal(bounded.availability, "truncated");
    assert.equal(bounded.patchBytes, encoder.encode(String(bounded.patch)).length);
    assert.ok(bounded.patchBytes <= PLUGIN_GIT_READ_LIMITS.maxPatchBytes);
    assert.ok(String(bounded.patch).endsWith("\n"));
    assert.ok(patch.startsWith(String(bounded.patch)));
  });

  it("honours the cap when a single line has no line break", () => {
    const patch = `+${"x".repeat(PLUGIN_GIT_READ_LIMITS.maxPatchBytes + 10)}`;
    const bounded = boundPluginGitDiffSummary(diffSummary({ patch, patchBytes: encoder.encode(patch).length })).diff;
    assert.ok(bounded);
    assert.equal(bounded.availability, "truncated");
    assert.equal(bounded.patchBytes, PLUGIN_GIT_READ_LIMITS.maxPatchBytes);
    assert.equal(bounded.patch, patch.slice(0, PLUGIN_GIT_READ_LIMITS.maxPatchBytes));
  });

  it("rejects patches that disagree with availability or byte count", () => {
    assert.match(problemOf(boundPluginGitDiffSummary(diffSummary({ availability: "binary" }))), /patch/);
    assert.match(
      problemOf(boundPluginGitDiffSummary(diffSummary({ patchBytes: 1 }))),
      /patchBytes/,
    );
    assert.match(
      problemOf(boundPluginGitDiffSummary(diffSummary({ patch: null, patchBytes: 0 }))),
      /patch/,
    );
    assert.match(
      problemOf(boundPluginGitDiffSummary(diffSummary({ summary: "x".repeat(PLUGIN_GIT_READ_LIMITS.maxDiffSummaryChars + 1) }))),
      /summary/,
    );
  });

  it("rejects selectors that escape or look like refs", () => {
    for (const path of ["/etc/passwd", "../outside.ts", "a..b", "HEAD^", "C:\\repo\\a.ts"]) {
      assert.match(problemOf(boundPluginGitDiffSummary(diffSummary({ path }))), /workspace-relative path/, path);
    }
    assert.match(
      problemOf(boundPluginGitDiffSummary(diffSummary({ extra: true }))),
      /unknown field/,
    );
  });

  it("is idempotent for already truncated patches", () => {
    const patch = Array.from({ length: 10_000 }, (_, index) => `+line ${index}`).join("\n");
    const first = boundPluginGitDiffSummary(
      diffSummary({ patch, patchBytes: encoder.encode(patch).length }),
    );
    assert.ok(first.diff);
    assert.deepEqual(boundPluginGitDiffSummary(first.diff).diff, first.diff);
  });
});