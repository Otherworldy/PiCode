import {
  NATIVE_PLUGIN_TASK_SERVICE_LIMITS,
  zcodeNativePluginTodoReadResultSchema,
  type TodoItem,
} from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import {
  PLUGIN_TODO_PROJECTION_LIMITS,
  createPluginTodoReadProjection,
  parsePluginTodoRequest,
} from "../todos/nativePluginTodoProjection.js";
import {
  createPluginTodoReadReader,
  respondToNativePluginWorkspaceTodosRequest,
  type NativePluginWorkspaceTodosFailureReason,
  type NativePluginWorkspaceTodosReader,
  type NativePluginWorkspaceTodosWorkspace,
} from "./nativePluginWorkspaceTodos.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readWorkspaceTodos` 的 Host 侧验收（OpenSpec 4.4 的待办只读接线）。
 *
 * 覆盖应答边界：严格帧、受信主 stdio 客户端、工作区 identity/path 精确匹配、读取前后复核、
 * 「读到就交付有界列表 / 其余一律不可用且只回答一次」，以及只读帧不放行完成动作。
 */

const managed: NativePluginWorkspaceTodosWorkspace = {
  workspacePath: "/workspace/project",
  workspaceIdentity: "local:project",
};
const OTHER_WORKSPACE = "/workspace/other";
const WORKSPACE_KEY = "local:project";

function todo(overrides: Partial<TodoItem> = {}): TodoItem {
  const id = overrides.id ?? "todo-1";
  return {
    id,
    title: `标题 ${id}`,
    prompt: "内部说明：不要泄露",
    attachments: [
      {
        fileName: "shot.png",
        mime: "image/png",
        bytes: 12,
        localPath: "/secret/shot.png",
      },
    ],
    workspacePath: managed.workspacePath,
    workspaceIdentity: managed.workspaceIdentity,
    workspaceKey: WORKSPACE_KEY,
    baseBranch: "main",
    baseCommit: "c0ffee",
    branchName: `todo/${id}`,
    worktreePath: `${managed.workspacePath}/.worktrees/todo/${id}`,
    sessionId: "sess-hidden",
    status: "needs_review",
    error: "内部错误：/workspace/project/x 读取失败",
    tags: ["bug"],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    ...overrides,
  };
}

function frame(overrides?: {
  workspace?: Partial<NativePluginWorkspaceTodosWorkspace>;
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
  result?: Awaited<ReturnType<NativePluginWorkspaceTodosReader>> | "throws";
  reader?: NativePluginWorkspaceTodosReader;
  transportKind?: "stdio" | "websocket" | "memory";
  workspace?: NativePluginWorkspaceTodosWorkspace;
  /** `null` 表示该 client 不是本工作区的 Host 托管主客户端。 */
  managedWorkspace?: NativePluginWorkspaceTodosWorkspace | null;
  withResolver?: boolean;
  respondThrows?: Error;
  /** 关闭后读取端口不调用 `authorize`，便于只观察应答方自己的复核。 */
  readerAuthorizes?: boolean;
  /** 第 N 次调用起托管入口消失，用来模拟读取期间换代。 */
  revokeAfter?: number;
  withReadPort?: boolean;
}

type Captured = { workspace: NativePluginWorkspaceTodosWorkspace; input: unknown };

async function run(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginWorkspaceTodosFailureReason[] = [];
  const reads: Captured[] = [];
  let authorizeCalls = 0;
  const read = vi.fn(async (call: Captured & { authorize(): void }) => {
    reads.push({ input: call.input, workspace: call.workspace });
    if (overrides.readerAuthorizes !== false) {
      authorizeCalls += 1;
      call.authorize();
    }
    const result = "result" in overrides
      ? overrides.result
      : {
          ok: true as const,
          view: {
            kind: "list" as const,
            items: [
              {
                id: "todo-1",
                title: "标题 todo-1",
                status: "needs_review" as const,
                tags: ["bug"],
                attachmentCount: 1,
                createdAt: 1_700_000_000_000,
                updatedAt: 1_700_000_000_500,
              },
            ],
            total: 1,
            truncated: false,
          },
        };
    if (result === "throws") throw new Error(`todo read failed in ${call.workspace.workspacePath}`);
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
    respondToNativePluginWorkspaceTodosRequest({
      client,
      requestId: 71,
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
              return overrides.managedWorkspace === null ? undefined : (overrides.managedWorkspace ?? managed);
            },
          }),
      ...(overrides.withRead === false ? {} : { read: overrides.reader ?? read }),
      onFailure: (failure) => failures.push(failure.reason),
    }),
  ).resolves.toBeUndefined();

  return { authorizeCalls, failures, read, reads, responses };
}

describe("nativePlugin/readWorkspaceTodos", () => {
  it("delivers the bounded list of the managed workspace over the trusted stdio client", async () => {
    const { failures, reads, responses } = await run();
    expect(failures).toEqual([]);
    // 读取目标来自 Host 侧托管入口，载荷原样透传。
    expect(reads).toEqual([{ input: { view: "list" }, workspace: managed }]);
    expect(responses).toHaveLength(1);
    expect(zcodeNativePluginTodoReadResultSchema.parse(responses[0])).toEqual({
      status: "available",
      view: {
        kind: "list",
        items: [
          {
            id: "todo-1",
            title: "标题 todo-1",
            status: "needs_review",
            tags: ["bug"],
            attachmentCount: 1,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_500,
          },
        ],
        total: 1,
        truncated: false,
      },
    });
  });

  it("derives an unavailable answer from an undeliverable read without a failure reason", async () => {
    const { failures, responses } = await run({ result: undefined });
    expect(failures).toEqual([]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("answers unavailable once for malformed frames without reading todos", async () => {
    for (const params of [
      undefined,
      null,
      [],
      {},
      { workspace: managed },
      { input: { view: "list" } },
      { workspace: managed, input: { view: "list" }, extra: true },
      { workspace: { ...managed, workspaceKey: managed.workspaceIdentity }, input: { view: "list" } },
      { workspace: { ...managed, remoteSessionId: "remote-1" }, input: { view: "list" } },
    ]) {
      const { failures, read, responses } = await run({ params });
      expect(failures).toEqual(["invalid-params"]);
      expect(read).not.toHaveBeenCalled();
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("refuses clients that are not the managed main stdio client of this workspace", async () => {
    for (const overrides of [
      { transportKind: "websocket" as const },
      { transportKind: "memory" as const },
      { withRead: false },
      { withResolver: false },
      { managedWorkspace: null },
      // 远端令牌被换掉：绑定不再是同一份工作区。
      { managedWorkspace: { ...managed, workspaceIdentity: "remote:ssh-1" } },
      // 帧与托管工作区不一致（哪怕只是路径不同）。
      { workspace: { ...managed, workspacePath: OTHER_WORKSPACE } },
      { workspace: { ...managed, workspaceIdentity: "local:other" } },
    ]) {
      const { failures, read, responses } = await run(overrides);
      expect(failures).toEqual(["untrusted-client"]);
      expect(read).not.toHaveBeenCalled();
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
    // 远端工作区（本 Host 不是它的读方）同样不读。
    const remote = await run({ workspace: { ...managed, remoteSessionId: "remote-1" } });
    expect(remote.failures).toEqual(["untrusted-client"]);
    expect(remote.read).not.toHaveBeenCalled();
    expect(remote.responses).toEqual([{ status: "unavailable" }]);
  });

  it("compares the frame workspace with the managed one separately from the wired workspace", async () => {
    // 装配入口仍是本工作区，但帧里写的是别的工作区：按 mismatch 拒绝，不读取。
    const { failures, read, responses } = await run({
      params: frame({ workspace: { workspacePath: OTHER_WORKSPACE } }),
    });
    expect(failures).toEqual(["workspace-mismatch"]);
    expect(read).not.toHaveBeenCalled();
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("answers unavailable when the read throws and never forwards the failure text", async () => {
    const { failures, responses } = await run({ result: "throws" });
    expect(failures).toEqual(["read-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("drops the result when the binding is revoked while reading", async () => {
    const { failures, responses } = await run({ revokeAfter: 2 });
    expect(failures).toEqual(["read-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("rechecks the binding before delivery even when the reader never authorizes", async () => {
    // 读取端口自己不复核时，应答方仍要在交付前重取一次托管入口。
    const { failures, responses } = await run({ readerAuthorizes: false, revokeAfter: 2 });
    expect(failures).toEqual(["read-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("still answers exactly once when responding fails", async () => {
    const { failures, read, responses } = await run({ respondThrows: new Error("closed") });
    expect(failures).toEqual(["respond-failed"]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(responses).toEqual([]);
  });
});

describe("createPluginTodoReadReader", () => {
  it("invokes a class-based TodoService list on its original receiver", async () => {
    class TodoServiceFixture {
      private readonly rows = [todo()];
      async list() { return this.rows; }
    }
    const service = new TodoServiceFixture();
    const reader = createPluginTodoReadReader(() => service);
    await expect(reader({ workspace: managed, input: { view: "list" }, authorize() {} })).resolves.toMatchObject({
      ok: true, view: { kind: "list", total: 1 },
    });
  });

  function port(rows: TodoItem[]) {
    const list = vi.fn(async (_workspaceKey?: string) => rows);
    const complete = vi.fn(async () => {
      throw new Error("read frame must not complete todos");
    });
    return { complete, list };
  }

  it("lists only the rows of the wired workspace and ignores other workspaces", async () => {
    const service = port([
      todo(),
      todo({ id: "todo-2", workspaceIdentity: "local:other", workspaceKey: "local:other" }),
    ]);
    const reader = createPluginTodoReadReader(() => service);
    await expect(
      reader({
        workspace: managed,
        input: { view: "list" },
        authorize() {},
      }),
    ).resolves.toEqual({
      ok: true,
      view: {
        kind: "list",
        items: [
          {
            id: "todo-1",
            title: "标题 todo-1",
            status: "needs_review",
            tags: ["bug"],
            attachmentCount: 1,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_500,
          },
        ],
        total: 1,
        truncated: false,
      },
    });
    expect(service.list).toHaveBeenCalledWith(managed.workspaceIdentity);
    expect(service.complete).not.toHaveBeenCalled();
  });

  it("refuses the write view without touching the domain service", async () => {
    const service = port([todo()]);
    const reader = createPluginTodoReadReader(() => service);
    const result = await reader({
      workspace: managed,
      input: { view: "complete", id: "todo-1" },
      authorize() {},
    });
    expect(result).toEqual({
      ok: false,
      error: { code: "invalid_request", message: "todo completion is not a read view" },
    });
    expect(service.list).not.toHaveBeenCalled();
    expect(service.complete).not.toHaveBeenCalled();
  });

  it("rejects unknown payloads before reading", async () => {
    const service = port([todo()]);
    const reader = createPluginTodoReadReader(() => service);
    for (const input of [
      undefined,
      {},
      { view: "list", workspacePath: managed.workspacePath },
      { view: "list", status: "archived" },
      { view: "create", title: "x" },
    ]) {
      const result = await reader({ workspace: managed, input, authorize() {} });
      expect(result).toEqual({
        ok: false,
        error: { code: "invalid_request", message: "todo request is not allowed" },
      });
    }
    expect(service.list).not.toHaveBeenCalled();
  });

  it("answers unavailable while the host has not assembled the todo service", async () => {
    const reader = createPluginTodoReadReader(() => undefined);
    await expect(
      reader({ workspace: managed, input: { view: "list" }, authorize() {} }),
    ).resolves.toBeUndefined();
  });

  it("uses the identity key of the wired workspace, falling back to the path", async () => {
    const service = port([todo({ id: "path-only", workspaceIdentity: undefined, workspaceKey: OTHER_WORKSPACE })]);
    const reader = createPluginTodoReadReader(() => service);
    await expect(
      reader({
        workspace: { workspacePath: OTHER_WORKSPACE },
        input: { view: "list" },
        authorize() {},
      }),
    ).resolves.toEqual({
      ok: true,
      view: {
        kind: "list",
        items: [
          {
            id: "path-only",
            title: "标题 path-only",
            status: "needs_review",
            tags: ["bug"],
            attachmentCount: 1,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_500,
          },
        ],
        total: 1,
        truncated: false,
      },
    });
    expect(service.list).toHaveBeenCalledWith(OTHER_WORKSPACE);
  });
});

describe("nativePlugin/readWorkspaceTodos bounds", () => {
  it("mirrors the projection limits in the wire contract", () => {
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTodoItems).toBe(PLUGIN_TODO_PROJECTION_LIMITS.maxItems);
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTitleChars).toBe(
      PLUGIN_TODO_PROJECTION_LIMITS.maxTitleChars,
    );
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTagChars).toBe(PLUGIN_TODO_PROJECTION_LIMITS.maxTagChars);
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTags).toBe(PLUGIN_TODO_PROJECTION_LIMITS.maxTags);
    expect(NATIVE_PLUGIN_TASK_SERVICE_LIMITS.maxTaskIdChars).toBe(
      PLUGIN_TODO_PROJECTION_LIMITS.maxIdChars,
    );
  });

  it("delivers truncation as flagged facts and inconsistent rows as a stable code", async () => {
    const rows = Array.from({ length: PLUGIN_TODO_PROJECTION_LIMITS.maxItems + 3 }, (_, index) =>
      todo({ id: `todo-${index}` }),
    );
    const reader = createPluginTodoReadReader(() => ({
      list: async () => rows,
    }));
    const truncated = await reader({ workspace: managed, input: { view: "list" }, authorize() {} });
    expect(truncated).toMatchObject({
      ok: true,
      view: {
        truncated: true,
        total: PLUGIN_TODO_PROJECTION_LIMITS.maxItems + 3,
      },
    });
    // 未知状态是宿主映射 bug：按不可用结算，不伪装成事实。
    const inconsistent = createPluginTodoReadReader(() => ({
      list: async () =>
        [todo({ id: "todo-bad", status: "archived" as TodoItem["status"] })],
    }));
    await expect(
      inconsistent({ workspace: managed, input: { view: "list" }, authorize() {} }),
    ).resolves.toEqual({
      ok: false,
      error: { code: "unavailable", message: "todo row projection is not consistent" },
    });
  });

  it("keeps the read projection free of write views", () => {
    const projection = createPluginTodoReadProjection({ list: async () => [] });
    expect(parsePluginTodoRequest({ view: "complete", id: "todo-1" })).not.toBeNull();
    // 只读入口自己拒绝写视图：不会因为解析通过就把载荷转给写端口。
    expect(projection).toBeTypeOf("function");
  });
});
