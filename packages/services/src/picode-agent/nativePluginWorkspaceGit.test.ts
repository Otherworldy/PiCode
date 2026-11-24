import {
  NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS,
  zcodeNativePluginWorkspaceGitResultSchema,
} from "@picode/shared";
import { PLUGIN_GIT_READ_LIMITS, type PluginGitStatusSummary } from "@picode/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  respondToNativePluginWorkspaceGitRequest,
  type NativePluginWorkspaceGitFailureReason,
  type NativePluginWorkspaceGitProjection,
  type NativePluginWorkspaceGitReader,
  type NativePluginWorkspaceGitWorkspace,
} from "./nativePluginWorkspaceGit.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readWorkspaceGit` 的 Host 侧验收（OpenSpec 4.3 的 Git 投影接线）。
 *
 * 只覆盖应答边界：严格帧、受信主 stdio 客户端、工作区 identity/path 精确匹配、撤权与释放、
 * 「读到就交付有界投影 / 其余一律不可用且只回答一次」。仓库读取与补丁范围由
 * `packages/services/test/gitPluginPatch.test.ts` 覆盖。
 */

const managed: NativePluginWorkspaceGitWorkspace = {
  workspacePath: "/workspace/project",
  workspaceIdentity: "local:project",
};

const statusSummary: PluginGitStatusSummary = {
  repository: "available",
  headRefType: "branch",
  branchName: "main",
  trackingBranchName: "origin/main",
  ahead: 0,
  behind: 0,
  dirty: true,
  totals: { changed: 1, staged: 0, unstaged: 1, untracked: 0, conflicted: 0 },
  changes: [{ path: "src/index.ts", kind: "modified", section: "unstaged", added: 1, removed: 0 }],
  truncated: false,
};

const projection: NativePluginWorkspaceGitProjection = { view: "status", summary: statusSummary };

function frame(overrides?: {
  workspace?: Partial<NativePluginWorkspaceGitWorkspace>;
  input?: unknown;
}): unknown {
  return {
    workspace: { ...managed, ...overrides?.workspace },
    input: "input" in (overrides ?? {}) ? overrides?.input : { view: "status" },
  };
}

interface HarnessOptions {
  params?: unknown;
  withRead?: boolean;
  /** 投影结果；`throws` 表示读取失败，`undefined` 表示这次读取不可交付。 */
  projection?: NativePluginWorkspaceGitProjection | "throws" | undefined;
  reader?: NativePluginWorkspaceGitReader;
  transportKind?: "stdio" | "websocket" | "memory";
  workspace?: NativePluginWorkspaceGitWorkspace;
  /** `null` 表示该 client 不是本工作区的 Host 托管主客户端。 */
  managedWorkspace?: NativePluginWorkspaceGitWorkspace | null;
  withResolver?: boolean;
  respondThrows?: Error;
}

async function run(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginWorkspaceGitFailureReason[] = [];
  const reads: { workspacePath: string; input: unknown }[] = [];
  let authorizeCalls = 0;
  const read = vi.fn(async (call: {
    workspacePath: string;
    input: unknown;
    authorize(): void;
  }): Promise<NativePluginWorkspaceGitProjection | undefined> => {
    reads.push({ input: call.input, workspacePath: call.workspacePath });
    authorizeCalls += 1;
    call.authorize();
    const result = "projection" in overrides ? overrides.projection : projection;
    if (result === "throws") throw new Error(`git read failed in ${call.workspacePath}`);
    return result;
  });
  const client = {
    transportKind: overrides.transportKind ?? "stdio",
    async respond(_id: unknown, result: unknown) {
      if (overrides.respondThrows) throw overrides.respondThrows;
      responses.push(result);
    },
  } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;

  await expect(
    respondToNativePluginWorkspaceGitRequest({
      client,
      requestId: 51,
      params: "params" in overrides ? overrides.params : frame(),
      workspace: overrides.workspace ?? managed,
      ...(overrides.withResolver === false
        ? {}
        : {
            resolveManagedWorkspace: () =>
              overrides.managedWorkspace === null
                ? undefined
                : (overrides.managedWorkspace ?? managed),
          }),
      ...(overrides.withRead === false ? {} : { read: overrides.reader ?? read }),
      onFailure: (failure) => failures.push(failure.reason),
    }),
  ).resolves.toBeUndefined();

  return { authorizeCalls, failures, read, reads, responses };
}

describe("nativePlugin/readWorkspaceGit", () => {
  it("delivers the bounded projection of the wired workspace over the trusted stdio client", async () => {
    const { authorizeCalls, failures, reads, responses } = await run();
    expect(failures).toEqual([]);
    // 读取目标来自 Host 侧托管入口，选择器原样透传。
    expect(reads).toEqual([{ input: { view: "status" }, workspacePath: managed.workspacePath }]);
    expect(authorizeCalls).toBe(1);
    expect(responses).toHaveLength(1);
    expect(zcodeNativePluginWorkspaceGitResultSchema.parse(responses[0])).toEqual({
      result: projection,
      status: "available",
    });
  });

  it("derives an unavailable answer from an undeliverable read without a failure reason", async () => {
    const { failures, responses } = await run({ projection: undefined });
    expect(failures).toEqual([]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("never reads git for malformed frames and answers unavailable once", async () => {
    for (const params of [
      undefined,
      null,
      [],
      {},
      { workspace: managed },
      { input: { view: "status" } },
      { workspace: { workspacePath: "/workspace/project" }, extra: true, input: { view: "status" } },
      { workspace: { ...managed, workspaceKey: "local:project" }, input: { view: "status" } },
      { workspace: { workspacePath: " " }, input: { view: "status" } },
    ]) {
      const { failures, read, responses } = await run({ params });
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["invalid-params"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("fails closed without a window-Host git provider", async () => {
    const { failures, responses } = await run({ withRead: false });
    expect(failures).toEqual(["untrusted-client"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("fails closed for non-stdio transports", async () => {
    for (const transportKind of ["websocket", "memory"] as const) {
      const { failures, read, responses } = await run({ transportKind });
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["untrusted-client"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("fails closed for remote workspaces and for clients outside the managed entry", async () => {
    const scopes: HarnessOptions[] = [
      { workspace: { ...managed, remoteSessionId: "remote-session-1" } },
      {
        workspace: {
          workspaceIdentity: "remote:ssh:example-host:22:dev:/srv/workspace",
          workspacePath: managed.workspacePath,
        },
        managedWorkspace: {
          workspaceIdentity: "remote:ssh:example-host:22:dev:/srv/workspace",
          workspacePath: managed.workspacePath,
        },
        params: frame({
          workspace: { workspaceIdentity: "remote:ssh:example-host:22:dev:/srv/workspace" },
        }),
      },
      { withResolver: false },
      { managedWorkspace: null },
      // 该 client 不是主客户端：托管入口里是另一个工作区的实例。
      { managedWorkspace: { workspacePath: "/workspace/other", workspaceIdentity: "local:other" } },
    ];
    for (const scope of scopes) {
      const { failures, read, responses } = await run(scope);
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["untrusted-client"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("treats an empty remote session id as the local window Host", async () => {
    const { responses } = await run({ workspace: { ...managed, remoteSessionId: "" } });
    expect(responses).toEqual([{ result: projection, status: "available" }]);
  });

  it("rejects frames whose workspace identity or path drifted from the wired entry", async () => {
    const drifted: unknown[] = [
      // 同路径不同身份
      frame({ workspace: { workspaceIdentity: "local:other" } }),
      // 同身份不同路径
      frame({ workspace: { workspacePath: "/workspace/other" } }),
      // 多给一个身份，而 Host 侧没有
      {
        workspace: { workspaceIdentity: "local:project", workspacePath: managed.workspacePath },
        input: { view: "status" },
      },
    ];
    for (const params of drifted.slice(0, 2)) {
      const { failures, read, responses } = await run({ params });
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["workspace-mismatch"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
    const { failures, read, responses } = await run({
      managedWorkspace: { workspacePath: managed.workspacePath },
      params: drifted[2],
      workspace: { workspacePath: managed.workspacePath },
    });
    expect(read).not.toHaveBeenCalled();
    expect(failures).toEqual(["workspace-mismatch"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("answers unavailable when the read fails or the binding is revoked", async () => {
    const failed = await run({ projection: "throws" });
    expect(failed.failures).toEqual(["read-failed"]);
    expect(failed.responses).toEqual([{ status: "unavailable" }]);
    expect(JSON.stringify(failed.responses)).not.toContain("/workspace/project");
    expect(JSON.stringify(failed.responses)).not.toContain("git read failed");

    // 撤权：读取过程中复核失败必须抛出，且这次结果不得交付。
    const revoked = vi.fn(async () => {
      throw new Error("binding revoked");
    });
    const { failures, responses } = await run({ reader: revoked });
    expect(failures).toEqual(["read-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("re-validates the projection and truncates the delivered lists", async () => {
    const change = statusSummary.changes[0]!;
    const overLimit = Array.from(
      { length: NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxStatusChanges + 1 },
      (_unused, index) => ({ ...change, path: `src/a${index}.ts` }),
    );
    const truncatedRun = await run({
      projection: {
        view: "status",
        summary: {
          ...statusSummary,
          changes: overLimit,
          totals: { ...statusSummary.totals, changed: overLimit.length },
        },
      },
    });
    expect(truncatedRun.failures).toEqual([]);
    expect(zcodeNativePluginWorkspaceGitResultSchema.parse(truncatedRun.responses[0])).toEqual({
      result: {
        view: "status",
        summary: {
          ...statusSummary,
          changes: overLimit.slice(0, NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS.maxStatusChanges),
          totals: { ...statusSummary.totals, changed: overLimit.length },
          truncated: true,
        },
      },
      status: "available",
    });

    const invalidProjections: unknown[] = [
      { view: "status", summary: { ...statusSummary, repoRoot: "/workspace/project" } },
      { view: "status", summary: { ...statusSummary, ahead: -1 } },
      {
        view: "status",
        summary: { ...statusSummary, totals: { ...statusSummary.totals, changed: 3 } },
      },
      { view: "diff", diff: { ...statusSummary } },
      { view: "diff", diff: { path: "../outside.ts" } },
      { view: "history" },
    ];
    for (const invalid of invalidProjections) {
      const { failures, responses } = await run({
        reader: async () => invalid as NativePluginWorkspaceGitProjection,
      });
      expect(failures).toEqual(["invalid-projection"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("sends exactly one response when the transport is already gone", async () => {
    const { failures, responses } = await run({
      respondThrows: new Error("PiCode Protocol client is disposed"),
    });
    expect(failures).toEqual(["respond-failed"]);
    expect(responses).toEqual([]);
  });

  it("keeps the wire bounds aligned with the author SDK", () => {
    expect(NATIVE_PLUGIN_WORKSPACE_GIT_LIMITS).toEqual(PLUGIN_GIT_READ_LIMITS);
  });
});