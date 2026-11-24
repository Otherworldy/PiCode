import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NATIVE_PLUGIN_WORKSPACE_FILES_ERROR_CODES,
  NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS,
  zcodeNativePluginWorkspaceFilesResultSchema,
} from "@picode/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_FILES_READ_LIMITS,
  type PluginWorkspaceFilesReadErrorCode,
  type PluginWorkspaceFilesReadPage,
  type PluginWorkspaceFilesReadResult,
} from "../file/nativePluginWorkspaceFilesRead.js";
import {
  createPluginWorkspaceFilesReader,
  respondToNativePluginWorkspaceFilesReadRequest,
  type NativePluginWorkspaceFilesFailureReason,
  type NativePluginWorkspaceFilesReader,
  type NativePluginWorkspaceFilesWorkspace,
} from "./nativePluginWorkspaceFiles.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readWorkspaceFiles` 的 Host 侧验收（OpenSpec 4.3 的有界文件读取接线）。
 *
 * 覆盖应答边界：严格帧、受信主 stdio 客户端、工作区 identity/path 精确匹配、读取前后复核、
 * 「读到就交付有界视图 / 其余一律不可用且只回答一次」，以及游标归授权实例所有。
 */

const managed: NativePluginWorkspaceFilesWorkspace = {
  workspacePath: "/workspace/project",
  workspaceIdentity: "local:project",
};

const pageView: PluginWorkspaceFilesReadPage = {
  kind: "list",
  path: "",
  query: null,
  entries: [{ path: "a.ts", name: "a.ts", type: "file", sizeBytes: 3 }],
  scanned: 1,
  truncated: false,
  nextCursor: null,
};

const readResult: PluginWorkspaceFilesReadResult = { ok: true, view: pageView };

function frame(overrides?: {
  workspace?: Partial<NativePluginWorkspaceFilesWorkspace>;
  input?: unknown;
}): unknown {
  return {
    workspace: { ...managed, ...overrides?.workspace },
    input: "input" in (overrides ?? {}) ? overrides?.input : { view: "list" },
  };
}

interface HarnessOptions {
  params?: unknown;
  withRead?: boolean;
  /** 读取结果；`throws` 表示读取失败，`undefined` 表示这次读取不可交付。 */
  result?: PluginWorkspaceFilesReadResult | "throws" | undefined;
  reader?: NativePluginWorkspaceFilesReader;
  transportKind?: "stdio" | "websocket" | "memory";
  workspace?: NativePluginWorkspaceFilesWorkspace;
  /** `null` 表示该 client 不是本工作区的 Host 托管主客户端。 */
  managedWorkspace?: NativePluginWorkspaceFilesWorkspace | null;
  withResolver?: boolean;
  respondThrows?: Error;
  /** 关闭后读取端口不调用 `authorize`，便于只观察应答方自己的复核。 */
  readerAuthorizes?: boolean;
  /** 第 N 次调用起托管入口消失，用来模拟读取期间换代。 */
  revokeAfter?: number;
}

type Captured = {
  workspace: NativePluginWorkspaceFilesWorkspace;
  instance: object;
  input: unknown;
};

async function run(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginWorkspaceFilesFailureReason[] = [];
  const reads: Captured[] = [];
  let authorizeCalls = 0;
  const read = vi.fn(async (call: Captured & { authorize(): void }) => {
    reads.push({ input: call.input, instance: call.instance, workspace: call.workspace });
    if (overrides.readerAuthorizes !== false) {
      authorizeCalls += 1;
      call.authorize();
    }
    const result = "result" in overrides ? overrides.result : readResult;
    if (result === "throws") throw new Error(`file read failed in ${call.workspace.workspacePath}`);
    return result;
  });
  const client = {
    transportKind: overrides.transportKind ?? "stdio",
    async respond(_id: unknown, result: unknown) {
      if (overrides.respondThrows) throw overrides.respondThrows;
      responses.push(result);
    },
  } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;

  let resolveCalls = 0;
  await expect(
    respondToNativePluginWorkspaceFilesReadRequest({
      client,
      requestId: 61,
      params: "params" in overrides ? overrides.params : frame(),
      workspace: overrides.workspace ?? managed,
      ...(overrides.withResolver === false
        ? {}
        : {
            resolveManagedWorkspace: () => {
              resolveCalls += 1;
              if (overrides.revokeAfter !== undefined && resolveCalls >= overrides.revokeAfter) {
                return undefined;
              }
              return overrides.managedWorkspace === null
                ? undefined
                : (overrides.managedWorkspace ?? managed);
            },
          }),
      ...(overrides.withRead === false ? {} : { read: overrides.reader ?? read }),
      onFailure: (failure) => failures.push(failure.reason),
    }),
  ).resolves.toBeUndefined();

  return { authorizeCalls, client, failures, read, reads, responses, resolveCalls };
}

describe("nativePlugin/readWorkspaceFiles", () => {
  it("delivers the bounded view of the wired workspace over the trusted stdio client", async () => {
    const { authorizeCalls, client, failures, reads, responses } = await run();
    // 读取目标是 Host 侧托管工作区，载荷原样透传，游标实例是这次授权的 client 附件。
    expect(reads).toEqual([{ input: { view: "list" }, instance: client, workspace: managed }]);
    expect(authorizeCalls).toBe(1);
    expect(failures).toEqual([]);
    expect(responses).toHaveLength(1);
    expect(zcodeNativePluginWorkspaceFilesResultSchema.parse(responses[0])).toEqual({
      status: "available",
      view: pageView,
    });
  });

  it("derives an unavailable answer from an undeliverable read without a failure reason", async () => {
    const { failures, responses } = await run({ result: undefined });
    expect(failures).toEqual([]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("delivers only the stable code of an authorized read failure", async () => {
    const { responses } = await run({
      result: {
        ok: false,
        error: { code: "unreadable", message: "workspace read failed at /workspace/project" },
      },
    });
    expect(responses).toEqual([{ status: "failed", code: "unreadable" }]);
    expect(JSON.stringify(responses)).not.toContain("/workspace/project");
    expect(JSON.stringify(responses)).not.toContain("workspace read failed");
  });

  it("never reads files for malformed frames and answers unavailable once", async () => {
    for (const params of [
      undefined,
      null,
      [],
      {},
      { workspace: managed },
      { input: { view: "list" } },
      { workspace: { workspacePath: "/workspace/project" }, extra: true, input: { view: "list" } },
      { workspace: { ...managed, workspaceKey: "local:project" }, input: { view: "list" } },
      { workspace: { workspacePath: " " }, input: { view: "list" } },
    ]) {
      const { failures, read, responses } = await run({ params });
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["invalid-params"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("fails closed without a window-Host file reader and for non-stdio transports", async () => {
    const scopes: HarnessOptions[] = [
      { withRead: false },
      { transportKind: "websocket" },
      { transportKind: "memory" },
    ];
    for (const scope of scopes) {
      const { failures, read, responses } = await run(scope);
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
    expect(responses).toEqual([{ status: "available", view: pageView }]);
  });

  it("rejects frames whose workspace identity or path drifted from the wired entry", async () => {
    const drifted: unknown[] = [
      // 同路径不同身份
      frame({ workspace: { workspaceIdentity: "local:other" } }),
      // 同身份不同路径
      frame({ workspace: { workspacePath: "/workspace/other" } }),
    ];
    for (const params of drifted) {
      const { failures, read, responses } = await run({ params });
      expect(read).not.toHaveBeenCalled();
      expect(failures).toEqual(["workspace-mismatch"]);
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
    // 帧多给一个身份而托管工作区没有：同样不匹配，且不能按路径放行。
    const { failures, read, responses } = await run({
      managedWorkspace: { workspacePath: managed.workspacePath },
      params: {
        workspace: { workspaceIdentity: "local:project", workspacePath: managed.workspacePath },
        input: { view: "list" },
      },
      workspace: { workspacePath: managed.workspacePath },
    });
    expect(read).not.toHaveBeenCalled();
    expect(failures).toEqual(["workspace-mismatch"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("answers unavailable when the read fails or the binding is revoked mid-read", async () => {
    const failed = await run({ result: "throws" });
    expect(failed.failures).toEqual(["read-failed"]);
    expect(failed.responses).toEqual([{ status: "unavailable" }]);
    expect(JSON.stringify(failed.responses)).not.toContain("/workspace/project");
    expect(JSON.stringify(failed.responses)).not.toContain("file read failed");

    // 撤权：读取过程中复核失败必须抛出，且这次结果不得交付。
    const revoked = vi.fn(async () => {
      throw new Error("binding revoked");
    });
    const { failures, responses } = await run({ reader: revoked });
    expect(failures).toEqual(["read-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("rechecks the attachment and workspace before delivering a finished read", async () => {
    // 预检查通过（第 1 次），交付前复核时入口已经换代（第 2 次）。
    const { authorizeCalls, failures, responses, resolveCalls } = await run({
      readerAuthorizes: false,
      revokeAfter: 2,
    });
    expect(authorizeCalls).toBe(0);
    expect(resolveCalls).toBe(2);
    expect(failures).toEqual(["read-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("re-validates the delivered view and drops over-bound host output", async () => {
    // 搜索页的条目上限小于列举页：101 条搜索结果是越界的宿主输出。
    const overLimitEntries = Array.from(
      { length: NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxSearchResults + 1 },
      (_unused, index) => ({
        path: `f${index}.ts`,
        name: `f${index}.ts`,
        type: "file",
        sizeBytes: 1,
      }),
    );
    const invalidResults: unknown[] = [
      {
        ok: true,
        view: {
          kind: "search",
          path: null,
          query: "f",
          entries: overLimitEntries,
          scanned: overLimitEntries.length,
          truncated: false,
          nextCursor: null,
        },
      },
      { ok: true, view: { ...pageView, path: "src" } },
      { ok: true, view: { ...pageView, entries: [{ ...pageView.entries[0], path: "/a.ts" }] } },
      { ok: true, view: { ...pageView, nextCursor: "c".repeat(1_000) } },
      {
        ok: true,
        view: {
          kind: "range",
          path: "a.ts",
          offset: 0,
          text: "abc",
          bytes: 2,
          totalBytes: 3,
          truncated: false,
          nextOffset: null,
          binary: false,
        },
      },
      { ok: true, view: { ...pageView, absolutePath: "/workspace/project/a.ts" } },
      { ok: false, error: { code: "exploded", message: "nope" } },
    ];
    for (const result of invalidResults) {
      const { failures, responses } = await run({
        reader: async () => result as PluginWorkspaceFilesReadResult,
      });
      expect(failures).toEqual(["invalid-result"]);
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

  it("keeps the wire bounds and error codes aligned with the adapter", () => {
    expect(NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS).toEqual(PLUGIN_WORKSPACE_FILES_READ_LIMITS);
    // Record 覆盖适配器错误码全集：少一个或多个都会在类型检查里失败。
    const adapterCodes: Record<PluginWorkspaceFilesReadErrorCode, true> = {
      invalid_request: true,
      invalid_path: true,
      cursor_invalid: true,
      not_found: true,
      not_directory: true,
      symlink: true,
      not_regular_file: true,
      path_changed: true,
      outside_workspace: true,
      unreadable: true,
    };
    expect(new Set(Object.keys(adapterCodes))).toEqual(
      new Set(NATIVE_PLUGIN_WORKSPACE_FILES_ERROR_CODES),
    );
  });
});

describe("createPluginWorkspaceFilesReader", () => {
  const workspaces: string[] = [];
  afterEach(async () => {
    await Promise.all(
      workspaces.splice(0).map((workspace) => rm(workspace, { force: true, recursive: true })),
    );
  });

  async function makeWorkspace(prefix = "plugin-workspace-files-"): Promise<string> {
    const workspace = await mkdtemp(join(tmpdir(), prefix));
    workspaces.push(workspace);
    return workspace;
  }

  async function readWith(
    reader: NativePluginWorkspaceFilesReader,
    instance: object,
    workspacePath: string,
    input: unknown,
  ): Promise<PluginWorkspaceFilesReadResult> {
    const result = await reader({
      workspace: { workspacePath },
      instance,
      input,
      authorize: () => undefined,
    });
    expect(result).toBeDefined();
    return result as PluginWorkspaceFilesReadResult;
  }

  it("owns cursors per authorized instance and re-anchors the workspace", async () => {
    const workspacePath = await makeWorkspace();
    await Promise.all(
      ["a.ts", "b.ts", "c.ts"].map((name) => writeFile(join(workspacePath, name), name)),
    );
    const reader = createPluginWorkspaceFilesReader();
    const attached = {};
    const first = await readWith(reader, attached, workspacePath, { view: "list", limit: 1 });
    expect(first.ok).toBe(true);
    if (!first.ok || first.view.kind === "range") throw new Error("expected a list page");
    const cursor = first.view.nextCursor;
    expect(cursor).not.toBeNull();
    expect(first.view.truncated).toBe(true);

    // 同一实例继续翻页：游标由这一份适配器签发。
    const next = await readWith(reader, attached, workspacePath, { view: "page", cursor });
    expect(next.ok).toBe(true);
    if (!next.ok || next.view.kind === "range") throw new Error("expected a list page");
    expect(next.view.entries).toHaveLength(1);
    expect(first.view.entries.map((entry) => entry.name)).not.toContain(next.view.entries[0]?.name);

    // 换代（新附件实例）拿旧游标：不能续页，也不能当成路径通道。
    const other = await readWith(reader, {}, workspacePath, { view: "page", cursor });
    expect(other.ok).toBe(false);
    if (other.ok) throw new Error("cursor must not cross attachments");
    expect(other.error.code).toBe("cursor_invalid");

    // 同一实例绑到另一个工作区：重新锚定根，旧游标随之作废。
    const otherWorkspace = await makeWorkspace();
    await writeFile(join(otherWorkspace, "z.ts"), "z");
    const moved = await readWith(reader, attached, otherWorkspace, { view: "list" });
    expect(moved.ok).toBe(true);
    if (!moved.ok || moved.view.kind === "range") throw new Error("expected a list page");
    expect(moved.view.entries.map((entry) => entry.name)).toEqual(["z.ts"]);
    const staleCursor = await readWith(reader, attached, otherWorkspace, { view: "page", cursor });
    expect(staleCursor.ok).toBe(false);
    if (staleCursor.ok) throw new Error("cursor must not survive a workspace change");
    expect(staleCursor.error.code).toBe("cursor_invalid");
  });

  it("retries adapter creation for the same instance after a failure", async () => {
    const base = await makeWorkspace();
    const late = join(base, "created-later");
    const reader = createPluginWorkspaceFilesReader();
    const attached = {};

    await expect(
      reader({
        workspace: { workspacePath: late },
        instance: attached,
        input: { view: "list" },
        authorize: () => undefined,
      }),
    ).rejects.toThrow();

    // 创建失败不固定在实例上：目录出现后同一实例重新创建适配器即可读取。
    await mkdir(late);
    await writeFile(join(late, "a.ts"), "a");
    const result = await readWith(reader, attached, late, { view: "list" });
    expect(result.ok).toBe(true);
    if (!result.ok || result.view.kind === "range") throw new Error("expected a list page");
    expect(result.view.entries.map((entry) => entry.name)).toEqual(["a.ts"]);
  });
});
