import { describe, expect, it } from "vitest";
import type { TodoItem } from "@picode/shared";
import { TodoStateError, type ITodoService } from "#src/todos/todo.js";
import {
  PLUGIN_TODO_COMPLETE_CAPABILITY,
  PLUGIN_TODO_CONTRACT_VERSION,
  PLUGIN_TODO_PROJECTION_LIMITS,
  PLUGIN_TODO_READ_CAPABILITY,
  createPluginTodoProjection,
  parsePluginTodoRequest,
  type PluginTodoProjectionPort,
  type PluginTodoProjectionResult,
} from "./nativePluginTodoProjection.js";

const WORKSPACE = "D:/work/alpha";
const OTHER_WORKSPACE = "D:/work/beta";

function attachment() {
  return {
    fileName: "shot.png",
    mime: "image/png",
    bytes: 12,
    localPath: "D:/secret/shot.png",
    dataBase64: "AAAA",
  };
}

function todo(overrides: Partial<TodoItem> = {}): TodoItem {
  const id = overrides.id ?? "todo-1";
  return {
    id,
    title: `标题 ${id}`,
    prompt: "内部说明：不要泄露",
    attachments: [attachment()],
    workspacePath: WORKSPACE,
    workspaceKey: WORKSPACE,
    baseBranch: "main",
    baseCommit: "c0ffee",
    branchName: `todo/${id}`,
    worktreePath: `${WORKSPACE}/.worktrees/todo/${id}`,
    sessionId: "sess-hidden",
    status: "needs_review",
    error: "内部错误：D:/work/alpha/x 读取失败",
    tags: ["bug"],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    ...overrides,
  };
}

interface PortCalls {
  list: Array<string | undefined>;
  complete: string[];
}

function createPort(options: {
  rows: TodoItem[];
  /** 端口返回的行是否按 key 过滤；默认不过滤，用来验证适配器自己的作用域复核。 */
  filterByKey?: boolean;
  complete?: (id: string) => Promise<TodoItem>;
}) {
  const calls: PortCalls = { list: [], complete: [] };
  const port: PluginTodoProjectionPort & { calls: PortCalls } = {
    calls,
    async list(workspaceKey) {
      calls.list.push(workspaceKey);
      if (!options.filterByKey) return options.rows.map((row) => ({ ...row }));
      return options.rows
        .filter((row) => row.workspaceKey === workspaceKey)
        .map((row) => ({ ...row }));
    },
    async complete(id) {
      calls.complete.push(id);
      if (options.complete) return options.complete(id);
      const row = options.rows.find((entry) => entry.id === id);
      if (!row) throw new TodoStateError("To-Do 不存在");
      return { ...row, status: "done", updatedAt: row.updatedAt + 1 };
    },
  };
  return port;
}

function createAuthorize(steps?: () => void) {
  const calls: number[] = [];
  return {
    calls,
    authorize() {
      calls.push(calls.length + 1);
      steps?.();
    },
  };
}

function run(
  port: PluginTodoProjectionPort,
  input: unknown,
  options: { authorize?: () => void; workspacePath?: string; workspaceIdentity?: string } = {},
): Promise<PluginTodoProjectionResult> {
  return createPluginTodoProjection(port)({
    workspacePath: options.workspacePath ?? WORKSPACE,
    workspaceIdentity: options.workspaceIdentity,
    input,
    authorize: options.authorize ?? (() => undefined),
  });
}

function expectFailure(result: PluginTodoProjectionResult, code: string) {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error(`expected failure ${code}`);
  expect(result.error.code).toBe(code);
}

function expectList(result: PluginTodoProjectionResult) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`list failed: ${result.error.code}`);
  if (result.view.kind !== "list") throw new Error("expected list view");
  return result.view;
}

function expectComplete(result: PluginTodoProjectionResult) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`complete failed: ${result.error.code}`);
  if (result.view.kind !== "complete") throw new Error("expected complete view");
  return result.view;
}

describe("plugin todo projection contract", () => {
  it("publishes workspace-scoped read and a separate completion capability", () => {
    expect(PLUGIN_TODO_READ_CAPABILITY).toBe("workspace.todos.read");
    expect(PLUGIN_TODO_COMPLETE_CAPABILITY).toBe("workspace.todos.complete");
    expect(PLUGIN_TODO_CONTRACT_VERSION).toBe(1);
    expect(PLUGIN_TODO_PROJECTION_LIMITS.maxItems).toBeGreaterThan(0);
    expect(PLUGIN_TODO_PROJECTION_LIMITS.maxTags).toBe(8);
  });

  it("accepts the existing todo service as its port", () => {
    // 宿主接线直接把现有 TodoService 传进来：端口只声明投影用到的两个方法。
    const port: PluginTodoProjectionPort = null as unknown as ITodoService;
    expect(port).toBeNull();
  });
});

describe("plugin todo request whitelist", () => {
  it("accepts the two supported views", () => {
    expect(parsePluginTodoRequest({ view: "list" })).toEqual({ view: "list", status: null });
    expect(parsePluginTodoRequest({ view: "list", status: "needs_review" })).toEqual({
      view: "list",
      status: "needs_review",
    });
    expect(parsePluginTodoRequest({ view: "complete", id: "todo-1" })).toEqual({
      view: "complete",
      id: "todo-1",
    });
  });

  it("rejects unknown views, non-objects and unknown status", () => {
    expect(parsePluginTodoRequest(null)).toBeNull();
    expect(parsePluginTodoRequest("list")).toBeNull();
    expect(parsePluginTodoRequest([])).toBeNull();
    expect(parsePluginTodoRequest({})).toBeNull();
    expect(parsePluginTodoRequest({ view: "delete", id: "todo-1" })).toBeNull();
    expect(parsePluginTodoRequest({ view: "list", status: "archived" })).toBeNull();
    expect(parsePluginTodoRequest({ view: "list", status: 3 })).toBeNull();
  });

  it("rejects workspace, prompt and execution fields", () => {
    const rejected: unknown[] = [
      { view: "list", workspacePath: OTHER_WORKSPACE },
      { view: "list", workspaceIdentity: "remote:beta" },
      { view: "list", workspaceKey: OTHER_WORKSPACE },
      { view: "list", rootPath: "D:/work" },
      { view: "complete", id: "todo-1", prompt: "改需求" },
      { view: "complete", id: "todo-1", title: "改名" },
      { view: "complete", id: "todo-1", status: "done" },
      { view: "complete", id: "todo-1", tags: ["x"] },
      { view: "complete", id: "todo-1", sessionId: "sess-2" },
      { view: "complete", id: "todo-1", worktreePath: "D:/work/alpha/.worktrees" },
      { view: "complete", id: "todo-1", commit: true },
      { view: "complete", id: "todo-1", force: true },
      { view: "complete", id: "todo-1", commitDirty: true },
    ];
    for (const input of rejected) expect(parsePluginTodoRequest(input)).toBeNull();
  });

  it("accepts domain ids and rejects path-shaped or control-character ids", () => {
    expect(parsePluginTodoRequest({ view: "complete", id: "todo-12" })).not.toBeNull();
    expect(
      parsePluginTodoRequest({ view: "complete", id: "8f14e45f-ceea-467f-a1d0-1e6b0b3a9b2c" }),
    ).not.toBeNull();
    const rejected = [
      "",
      " todo-1",
      "todo-1 ",
      "../todo-1",
      "todo/1",
      "todo\\1",
      "C:/todo-1",
      ":todo",
      "-todo-1",
      ".todo-1",
      "to\0do",
      "to\u007fdo",
      "to do",
      "todo..1",
      "x".repeat(PLUGIN_TODO_PROJECTION_LIMITS.maxIdChars + 1),
    ];
    for (const id of rejected) {
      expect(parsePluginTodoRequest({ view: "complete", id })).toBeNull();
    }
    expect(parsePluginTodoRequest({ view: "complete" })).toBeNull();
    expect(parsePluginTodoRequest({ view: "complete", id: 42 })).toBeNull();
  });
});

describe("plugin todo list projection", () => {
  it("reads with the workspace key derived from the host binding", async () => {
    const port = createPort({ rows: [todo()] });
    const result = await run(port, { view: "list" }, { workspaceIdentity: " remote:alpha " });
    expectList(result);
    expect(port.calls.list).toEqual(["remote:alpha"]);
  });

  it("drops rows outside the bound workspace even if the port returns them", async () => {
    const port = createPort({
      rows: [
        todo({ id: "todo-1" }),
        todo({ id: "todo-2", workspaceKey: OTHER_WORKSPACE, workspacePath: OTHER_WORKSPACE }),
      ],
    });
    const view = expectList(await run(port, { view: "list" }));
    expect(view.items.map((item) => item.id)).toEqual(["todo-1"]);
    expect(view.total).toBe(1);
  });

  it("filters by status and reports the complete total", async () => {
    const port = createPort({
      rows: [
        todo({ id: "todo-1", status: "needs_review" }),
        todo({ id: "todo-2", status: "running" }),
        todo({ id: "todo-3", status: "needs_review" }),
      ],
    });
    const view = expectList(await run(port, { view: "list", status: "needs_review" }));
    expect(view.items.map((item) => item.id)).toEqual(["todo-1", "todo-3"]);
    expect(view.total).toBe(2);
    expect(view.truncated).toBe(false);
  });

  it("truncates past maxItems while keeping the full total", async () => {
    const rows = Array.from({ length: PLUGIN_TODO_PROJECTION_LIMITS.maxItems + 5 }, (_, index) =>
      todo({ id: `todo-${index + 1}` }),
    );
    const view = expectList(await run(createPort({ rows }), { view: "list" }));
    expect(view.items).toHaveLength(PLUGIN_TODO_PROJECTION_LIMITS.maxItems);
    expect(view.total).toBe(rows.length);
    expect(view.truncated).toBe(true);
  });

  it("bounds title and tags", async () => {
    const rows = [
      todo({
        title: "长".repeat(PLUGIN_TODO_PROJECTION_LIMITS.maxTitleChars + 20),
        tags: Array.from({ length: PLUGIN_TODO_PROJECTION_LIMITS.maxTags + 3 }, (_, index) =>
          `${index}`.padEnd(PLUGIN_TODO_PROJECTION_LIMITS.maxTagChars + 5, "t"),
        ),
      }),
    ];
    const view = expectList(await run(createPort({ rows }), { view: "list" }));
    const item = view.items[0]!;
    expect(item.title).toHaveLength(PLUGIN_TODO_PROJECTION_LIMITS.maxTitleChars);
    expect(item.tags).toHaveLength(PLUGIN_TODO_PROJECTION_LIMITS.maxTags);
    expect(item.tags.every((tag) => tag.length <= PLUGIN_TODO_PROJECTION_LIMITS.maxTagChars)).toBe(
      true,
    );
  });

  it("delivers no prompt, path, identity, error or session reference", async () => {
    const view = expectList(await run(createPort({ rows: [todo()] }), { view: "list" }));
    const item = view.items[0]!;
    expect(Object.keys(item).sort()).toEqual([
      "attachmentCount",
      "createdAt",
      "id",
      "status",
      "tags",
      "title",
      "updatedAt",
    ]);
    const serialized = JSON.stringify(view);
    for (const secret of [
      "内部说明",
      "D:/work",
      "D:/secret",
      ".worktrees",
      "sess-hidden",
      "内部错误",
      "c0ffee",
      "dataBase64",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(item.attachmentCount).toBe(1);
  });

  it("rejects a row whose status is not a domain value", async () => {
    const rows = [todo({ status: "archived" as TodoItem["status"] })];
    expectFailure(await run(createPort({ rows }), { view: "list" }), "unavailable");
  });
});

describe("plugin todo completion", () => {
  it("authorizes before reading and again before the write", async () => {
    const port = createPort({ rows: [todo()] });
    const auth = createAuthorize();
    const view = expectComplete(
      await run(port, { view: "complete", id: "todo-1" }, { authorize: auth.authorize }),
    );
    expect(auth.calls).toEqual([1, 2]);
    expect(port.calls.complete).toEqual(["todo-1"]);
    expect(view.todo.id).toBe("todo-1");
    expect(view.todo.status).toBe("done");
  });

  it("does not write when the second authorization fails", async () => {
    const port = createPort({ rows: [todo()] });
    let count = 0;
    const authorize = () => {
      count += 1;
      if (count === 2) throw new Error("revoked");
    };
    await expect(run(port, { view: "complete", id: "todo-1" }, { authorize })).rejects.toThrowError(
      "revoked",
    );
    expect(port.calls.complete).toEqual([]);
  });

  it("rejects an id outside the workspace scope without writing", async () => {
    const port = createPort({
      rows: [todo({ id: "todo-9", workspaceKey: OTHER_WORKSPACE, workspacePath: OTHER_WORKSPACE })],
    });
    expectFailure(await run(port, { view: "complete", id: "todo-9" }), "out_of_scope");
    expect(port.calls.complete).toEqual([]);
  });

  it("rejects an unknown id without writing", async () => {
    const port = createPort({ rows: [todo()] });
    expectFailure(await run(port, { view: "complete", id: "todo-404" }), "out_of_scope");
    expect(port.calls.complete).toEqual([]);
  });

  it("folds a domain state refusal into state_conflict without a second write", async () => {
    const port = createPort({
      rows: [todo({ id: "todo-2", status: "running" })],
      complete: async () => {
        throw new TodoStateError("只有待审可以完成");
      },
    });
    expectFailure(await run(port, { view: "complete", id: "todo-2" }), "state_conflict");
    expect(port.calls.complete).toEqual(["todo-2"]);
  });

  it("does not deliver a completed row from another workspace", async () => {
    const port = createPort({
      rows: [todo()],
      complete: async () =>
        todo({
          id: "todo-1",
          workspacePath: OTHER_WORKSPACE,
          workspaceKey: OTHER_WORKSPACE,
        }),
    });
    expectFailure(await run(port, { view: "complete", id: "todo-1" }), "unavailable");
    expect(port.calls.complete).toEqual(["todo-1"]);
  });

  it("does not forward raw port failures", async () => {
    const port = createPort({
      rows: [todo()],
      complete: async () => {
        throw new Error("SQLITE_CORRUPT: D:/work/alpha/tasks-index.sqlite");
      },
    });
    const result = await run(port, { view: "complete", id: "todo-1" });
    expectFailure(result, "unavailable");
    if (result.ok) return;
    expect(result.error.message).not.toContain("D:/work");
  });

  it("does not write before the request is validated", async () => {
    const port = createPort({ rows: [todo()] });
    expectFailure(await run(port, { view: "complete", id: "../todo-1" }), "invalid_request");
    expect(port.calls).toEqual({ list: [], complete: [] });
  });
});
