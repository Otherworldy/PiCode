import { zcodeNativePluginTodoCompleteResultSchema, type TodoItem } from "@picode/shared";
import { describe, expect, it, vi } from "vitest";
import { TodoStateError } from "../todos/todo.js";
import {
  createPluginTodoCompleteWriter,
  createPluginTodoReadReader,
  respondToNativePluginWorkspaceTodoCompleteRequest,
  respondToNativePluginWorkspaceTodosRequest,
  type NativePluginWorkspaceTodoCompleteFailureReason,
  type NativePluginWorkspaceTodoCompleteWriter,
  type NativePluginWorkspaceTodosWorkspace,
} from "./nativePluginWorkspaceTodos.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/completeWorkspaceTodo` 的 Host 侧验收（OpenSpec 4.4 的待办完成写帧）。
 *
 * 覆盖应答边界：严格帧、受信主 stdio、工作区 identity/path 精确匹配、一次 `list` + 一次
 * `complete`、投影两次 authorize、作用域拒绝不写、领域 `TodoStateError` 折成 `state_conflict`，
 * 以及「只回一帧、不重试」和「只读帧不承载写」。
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
    attachments: [],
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
  todoId?: unknown;
}): unknown {
  return {
    workspace: { ...managed, ...overrides?.workspace },
    todoId: "todoId" in (overrides ?? {}) ? overrides?.todoId : "todo-1",
  };
}

interface HarnessOptions {
  params?: unknown;
  withWrite?: boolean;
  /** 写入结果；`throws` 表示写路径抛错，`undefined` 表示这次写入不可交付。 */
  result?: Awaited<ReturnType<NativePluginWorkspaceTodoCompleteWriter>> | "throws";
  writer?: NativePluginWorkspaceTodoCompleteWriter;
  transportKind?: "stdio" | "websocket" | "memory";
  workspace?: NativePluginWorkspaceTodosWorkspace;
  /** `null` 表示该 client 不是本工作区的 Host 托管主客户端。 */
  managedWorkspace?: NativePluginWorkspaceTodosWorkspace | null;
  withResolver?: boolean;
  respondThrows?: Error;
  /** 关闭后写端口不调用 `authorize`，用于只观察应答方的入口复核。 */
  writerAuthorizes?: boolean;
  /** 第 N 次调用起托管入口消失，用来模拟写入期间换代。 */
  revokeAfter?: number;
}

type Captured = { workspace: NativePluginWorkspaceTodosWorkspace; todoId: string };

async function run(overrides: HarnessOptions = {}) {
  const responses: unknown[] = [];
  const failures: NativePluginWorkspaceTodoCompleteFailureReason[] = [];
  const writes: Captured[] = [];
  let authorizeCalls = 0;
  const write = vi.fn(async (call: Captured & { authorize(): void }) => {
    writes.push({ todoId: call.todoId, workspace: call.workspace });
    if (overrides.writerAuthorizes !== false) {
      authorizeCalls += 1;
      call.authorize();
    }
    const result =
      "result" in overrides
        ? overrides.result
        : {
            ok: true as const,
            view: {
              kind: "complete" as const,
              todo: {
                id: "todo-1",
                title: "标题 todo-1",
                status: "done" as const,
                tags: ["bug"],
                attachmentCount: 0,
                createdAt: 1_700_000_000_000,
                updatedAt: 1_700_000_000_900,
              },
            },
          };
    if (result === "throws")
      throw new Error(`todo write failed in ${call.workspace.workspacePath}`);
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
    respondToNativePluginWorkspaceTodoCompleteRequest({
      client,
      requestId: 72,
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
      ...(overrides.withWrite === false ? {} : { write: overrides.writer ?? write }),
      onFailure: (failure) => failures.push(failure.reason),
    }),
  ).resolves.toBeUndefined();

  return { authorizeCalls, failures, responses, write, writes };
}

describe("nativePlugin/completeWorkspaceTodo", () => {
  it("completes one explicit todo of the managed workspace over the trusted stdio client", async () => {
    const { failures, responses, writes } = await run();
    expect(failures).toEqual([]);
    // 目标工作区来自 Host 侧托管入口；帧只用于比对，id 原样交给写路径。
    expect(writes).toEqual([{ todoId: "todo-1", workspace: managed }]);
    expect(responses).toHaveLength(1);
    expect(zcodeNativePluginTodoCompleteResultSchema.parse(responses[0])).toEqual({
      status: "completed",
      view: {
        kind: "complete",
        todo: {
          id: "todo-1",
          title: "标题 todo-1",
          status: "done",
          tags: ["bug"],
          attachmentCount: 0,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_900,
        },
      },
    });
  });

  it("answers unavailable once for malformed frames without writing", async () => {
    for (const params of [
      undefined,
      null,
      [],
      {},
      { workspace: managed },
      { todoId: "todo-1" },
      { workspace: managed, todoId: "todo-1", extra: true },
      { workspace: managed, todoId: "todo-1", input: { view: "complete" } },
      { workspace: { ...managed, workspaceKey: managed.workspaceIdentity }, todoId: "todo-1" },
      { workspace: { ...managed, remoteSessionId: "remote-1" }, todoId: "todo-1" },
    ]) {
      const { failures, responses, write } = await run({ params });
      expect(failures).toEqual(["invalid-params"]);
      expect(write).not.toHaveBeenCalled();
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
  });

  it("refuses clients that are not the managed main stdio client of this workspace", async () => {
    for (const overrides of [
      { transportKind: "websocket" as const },
      { transportKind: "memory" as const },
      { withWrite: false },
      { withResolver: false },
      { managedWorkspace: null },
      // 远端令牌被换掉：绑定不再是同一份工作区。
      { managedWorkspace: { ...managed, workspaceIdentity: "remote:ssh-1" } },
      // Host 侧托管入口本身是远端工作区时也不写。
      { managedWorkspace: { ...managed, remoteSessionId: "remote-1" } },
      // 帧与托管工作区不一致（哪怕只是路径不同）。
      { workspace: { ...managed, workspacePath: OTHER_WORKSPACE } },
      { workspace: { ...managed, workspaceIdentity: "local:other" } },
    ]) {
      const { failures, responses, write } = await run(overrides);
      expect(failures).toEqual(["untrusted-client"]);
      expect(write).not.toHaveBeenCalled();
      expect(responses).toEqual([{ status: "unavailable" }]);
    }
    // 远端工作区（本 Host 不是它的写方）同样不写。
    const remote = await run({ workspace: { ...managed, remoteSessionId: "remote-1" } });
    expect(remote.failures).toEqual(["untrusted-client"]);
    expect(remote.write).not.toHaveBeenCalled();
    expect(remote.responses).toEqual([{ status: "unavailable" }]);
  });

  it("compares the frame workspace with the managed one separately from the wired workspace", async () => {
    const { failures, responses, write } = await run({
      params: frame({ workspace: { workspacePath: OTHER_WORKSPACE } }),
    });
    expect(failures).toEqual(["workspace-mismatch"]);
    expect(write).not.toHaveBeenCalled();
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("delivers a projection failure as one stable failed frame", async () => {
    for (const code of [
      "invalid_request",
      "out_of_scope",
      "state_conflict",
      "unavailable",
    ] as const) {
      const { failures, responses, write } = await run({
        result: { ok: false, error: { code, message: "stable" } },
      });
      expect(failures).toEqual([]);
      expect(write).toHaveBeenCalledTimes(1);
      expect(responses).toEqual([{ status: "failed", code }]);
    }
  });

  it("passes a frame-valid but shape-invalid id to the projection", async () => {
    const list = vi.fn(async () => [todo()]);
    const complete = vi.fn(async () => todo({ status: "done" }));
    const writer = createPluginTodoCompleteWriter(() => ({ complete, list }));
    const { failures, responses } = await run({
      params: frame({ todoId: "../todo-1" }),
      writer,
    });
    expect(failures).toEqual([]);
    expect(list).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(responses).toEqual([{ status: "failed", code: "invalid_request" }]);
  });

  it("derives an unavailable answer from an undeliverable write without a failure reason", async () => {
    const { failures, responses, write } = await run({ result: undefined });
    expect(failures).toEqual([]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("answers unavailable when the write throws and never forwards the failure text", async () => {
    const { failures, responses, write } = await run({ result: "throws" });
    expect(failures).toEqual(["write-failed"]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("drops the result when the binding is revoked before the writer authorizes", async () => {
    const { failures, responses } = await run({ revokeAfter: 2 });
    expect(failures).toEqual(["write-failed"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("does not complete when the binding is revoked before the commit authorization", async () => {
    const list = vi.fn(async () => [todo()]);
    const complete = vi.fn(async () => todo({ status: "done" }));
    const writer = createPluginTodoCompleteWriter(() => ({ complete, list }));
    const { failures, responses } = await run({ revokeAfter: 3, writer });
    expect(failures).toEqual(["write-failed"]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("rejects a writer result that is not a complete view", async () => {
    const { failures, responses } = await run({
      result: { ok: true, view: { kind: "list", items: [], total: 0, truncated: false } },
    });
    expect(failures).toEqual(["invalid-view"]);
    expect(responses).toEqual([{ status: "unavailable" }]);
  });

  it("still answers exactly once when responding fails", async () => {
    const { failures, responses, write } = await run({ respondThrows: new Error("closed") });
    expect(failures).toEqual(["respond-failed"]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(responses).toEqual([]);
  });
});

describe("createPluginTodoCompleteWriter", () => {
  function service(rows: TodoItem[], complete?: (id: string) => Promise<TodoItem>) {
    const list = vi.fn(async (_workspaceKey?: string) => rows);
    const completeFn = vi.fn(
      complete ??
        (async (id: string): Promise<TodoItem> => {
          const row = rows.find((entry) => entry.id === id);
          if (!row) throw new TodoStateError("To-Do 不存在");
          return { ...row, status: "done", updatedAt: row.updatedAt + 1 };
        }),
    );
    return { complete: completeFn, list };
  }

  it("invokes class-based TodoService methods on the production receiver", async () => {
    class TodoServiceFixture {
      private readonly rows = [todo()];
      private readonly calls: string[] = [];
      async list() {
        this.calls.push("list");
        return this.rows;
      }
      async complete(id: string) {
        this.calls.push(`complete:${id}`);
        return { ...this.rows[0]!, status: "done" as const };
      }
    }
    const fixture = new TodoServiceFixture();
    const writer = createPluginTodoCompleteWriter(() => fixture);
    const authorize = vi.fn();
    const result = await writer({ workspace: managed, todoId: "todo-1", authorize });
    expect(result).toMatchObject({ ok: true, view: { kind: "complete" } });
    expect(fixture["calls"]).toEqual(["list", "complete:todo-1"]);
    // 第一次在读取前，第二次在提交前。
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it("lists with the workspace key and completes only after the scope check", async () => {
    const port = service([todo()]);
    const writer = createPluginTodoCompleteWriter(() => port);
    await expect(
      writer({ workspace: managed, todoId: "todo-1", authorize() {} }),
    ).resolves.toMatchObject({ ok: true, view: { kind: "complete", todo: { status: "done" } } });
    expect(port.list).toHaveBeenCalledWith(WORKSPACE_KEY);
    expect(port.complete).toHaveBeenCalledWith("todo-1");
    expect(port.list.mock.invocationCallOrder[0]).toBeLessThan(
      port.complete.mock.invocationCallOrder[0]!,
    );
  });

  it("rejects an id outside the bound workspace without completing it", async () => {
    const port = service([
      todo({ id: "todo-9", workspaceIdentity: "local:other", workspaceKey: "local:other" }),
    ]);
    const writer = createPluginTodoCompleteWriter(() => port);
    const result = await writer({ workspace: managed, todoId: "todo-9", authorize() {} });
    expect(result).toEqual({
      ok: false,
      error: { code: "out_of_scope", message: "todo is not in this workspace" },
    });
    expect(port.complete).not.toHaveBeenCalled();
  });

  it("does not deliver a completed row from another workspace", async () => {
    const port = service([todo()], async () =>
      todo({ id: "todo-1", workspacePath: OTHER_WORKSPACE, workspaceKey: OTHER_WORKSPACE }),
    );
    const writer = createPluginTodoCompleteWriter(() => port);
    await expect(
      writer({ workspace: managed, todoId: "todo-1", authorize() {} }),
    ).resolves.toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(port.complete).toHaveBeenCalledTimes(1);
  });

  it("folds a domain state refusal into state_conflict after exactly one complete", async () => {
    const port = service([todo()], async () => {
      throw new TodoStateError("只有待审可以完成");
    });
    const writer = createPluginTodoCompleteWriter(() => port);
    const result = await writer({ workspace: managed, todoId: "todo-1", authorize() {} });
    expect(result).toEqual({
      ok: false,
      error: { code: "state_conflict", message: "todo cannot be completed" },
    });
    expect(port.complete).toHaveBeenCalledTimes(1);
  });

  it("does not write when the second authorization fails", async () => {
    const port = service([todo()]);
    const writer = createPluginTodoCompleteWriter(() => port);
    let calls = 0;
    const authorize = () => {
      calls += 1;
      if (calls === 2) throw new Error("revoked");
    };
    await expect(writer({ workspace: managed, todoId: "todo-1", authorize })).rejects.toThrowError(
      "revoked",
    );
    expect(port.complete).not.toHaveBeenCalled();
  });

  it("rejects malformed ids before reading rows", async () => {
    const port = service([todo()]);
    const writer = createPluginTodoCompleteWriter(() => port);
    for (const todoId of ["", "../todo-1", "todo/1", "todo 1", "x".repeat(101)]) {
      await expect(writer({ workspace: managed, todoId, authorize() {} })).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid_request" },
      });
    }
    expect(port.list).not.toHaveBeenCalled();
    expect(port.complete).not.toHaveBeenCalled();
  });

  it("answers unavailable while the host has not assembled the todo service", async () => {
    const writer = createPluginTodoCompleteWriter(() => undefined);
    await expect(
      writer({ workspace: managed, todoId: "todo-1", authorize() {} }),
    ).resolves.toBeUndefined();
  });
});

describe("read frame stays read-only", () => {
  it("refuses view complete through the read responder without touching the write method", async () => {
    const responses: unknown[] = [];
    const list = vi.fn(async () => [todo()]);
    const complete = vi.fn(async () => todo({ status: "done" }));
    const client = {
      transportKind: "stdio",
      async respond(_id: unknown, result: unknown) {
        responses.push(result);
      },
    } as unknown as Pick<ZCodeProtocolClient, "respond" | "transportKind">;
    await respondToNativePluginWorkspaceTodosRequest({
      client,
      requestId: 73,
      params: { workspace: managed, input: { view: "complete", id: "todo-1" } },
      workspace: managed,
      resolveManagedWorkspace: () => managed,
      read: createPluginTodoReadReader(() => ({ list })),
    });
    expect(list).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(responses).toEqual([{ status: "failed", code: "invalid_request" }]);
  });
});
