import { TODO_STATUSES, resolveWorkspaceKey } from "@picode/shared";
import type { TodoItem, TodoStatus } from "@picode/shared";
import { TodoStateError } from "#src/todos/todo.js";

/**
 * 原生插件待办领域投影（OpenSpec `add-native-plugin-platform` 4.4）。
 *
 * 两条能力：`workspace.todos.read` 读本工作区的待办列表，`workspace.todos.complete` 完成一条
 * 显式 id 的待办。读取与完成分别授权，完成不会因为持有读取而变得可用。
 *
 * - 载荷里没有工作区字段。作用域由宿主按当前附件的用户选区绑定，插件既不能指定也不能覆盖。
 * - 投影不含说明、附件路径、worktree、分支、会话引用与错误原文；DTO 只承载列表事实。
 * - 完成是唯一的写操作：提交前再一次授权并复核作用域，写入口仍是 `ITodoService.complete`。
 */

export const PLUGIN_TODO_READ_CAPABILITY = "workspace.todos.read";
export const PLUGIN_TODO_COMPLETE_CAPABILITY = "workspace.todos.complete";
export const PLUGIN_TODO_CONTRACT_VERSION = 1;

export const PLUGIN_TODO_PROJECTION_LIMITS = {
  /** 一次列表交付的条目上限。 */
  maxItems: 100,
  /** 标题字符上限，超长按上限截断。 */
  maxTitleChars: 200,
  /** 单个标签字符上限。 */
  maxTagChars: 32,
  /** 一条待办交付的标签上限，与领域层的 MAX_TODO_TAGS 一致。 */
  maxTags: 8,
  /** 待办与自动化 id 的字符上限。 */
  maxIdChars: 100,
} as const;

export interface PluginTodoSummary {
  id: string;
  title: string;
  status: TodoStatus;
  tags: string[];
  /** 附件数量；路径与正文都不下发。 */
  attachmentCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PluginTodoListView {
  kind: "list";
  items: PluginTodoSummary[];
  /** 本工作区内的完整条数，不受 maxItems 影响。 */
  total: number;
  truncated: boolean;
}

export interface PluginTodoCompleteView {
  kind: "complete";
  /** 完成后的那一行投影，与列表里的同一行一致。 */
  todo: PluginTodoSummary;
}

export type PluginTodoProjectionView = PluginTodoListView | PluginTodoCompleteView;

export type PluginTodoProjectionErrorCode =
  | "invalid_request"
  | "out_of_scope"
  | "state_conflict"
  | "unavailable";

export interface PluginTodoProjectionFailure {
  code: PluginTodoProjectionErrorCode;
  /** 稳定文案：不含路径、身份、会话引用或端口错误原文。 */
  message: string;
}

export type PluginTodoProjectionResult =
  | { ok: true; view: PluginTodoProjectionView }
  | { ok: false; error: PluginTodoProjectionFailure };

export type ParsedPluginTodoRequest =
  | { view: "list"; status: TodoStatus | null }
  | { view: "complete"; id: string };

/** 只为投影需要的两个方法；不暴露 create/update/start/merge 等写入口。 */
export interface PluginTodoProjectionPort {
  list(workspaceKey?: string): Promise<TodoItem[]>;
  complete(id: string): Promise<TodoItem>;
}

export interface PluginTodoProjectionCall {
  /** 用户选中的工作区路径，由宿主推导；不进入任何 DTO。 */
  workspacePath: string;
  workspaceIdentity?: string;
  input: unknown;
  /** 能力 + 版本 + 作用域复核；抛错即撤销，调用方按既有结算规则丢弃结果。 */
  authorize(): void;
}

export type PluginTodoProjection = (
  call: PluginTodoProjectionCall,
) => Promise<PluginTodoProjectionResult>;

/**
 * 只读入口（OpenSpec 4.4 的 Host 只读接线）：只放行 `view: "list"`。
 *
 * 完成动作是一条独立的写授权，需要自己的提交与结算路径，不经只读帧交付；因此在解析出写视图时
 * 直接按 `invalid_request` 拒绝，且不调用任何领域写方法。写端口保留为显式不可用，防止将来有人
 * 把它当成可用的写入口。
 */
export function createPluginTodoReadProjection(
  port: Pick<PluginTodoProjectionPort, "list">,
): PluginTodoProjection {
  const projection = createPluginTodoProjection({
    // TodoService.list 通过 this.repo 读取，适配时必须保留原来的方法接收者。
    list: (workspaceKey) => port.list(workspaceKey),
    complete() {
      throw new Error("todo completion is not available on the read path");
    },
  });
  return async (call) => {
    const request = parsePluginTodoRequest(call.input);
    if (!request) {
      return { ok: false, error: failure("invalid_request", "todo request is not allowed") };
    }
    if (request.view !== "list") {
      return { ok: false, error: failure("invalid_request", "todo completion is not a read view") };
    }
    return projection(call);
  };
}

const REQUEST_FIELDS: Record<ParsedPluginTodoRequest["view"], readonly string[]> = {
  list: ["view", "status"],
  complete: ["view", "id"],
};

const TODO_STATUS_SET: ReadonlySet<string> = new Set(TODO_STATUSES);

function failure(
  code: PluginTodoProjectionErrorCode,
  message: string,
): PluginTodoProjectionFailure {
  return { code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 待办与自动化共用的 id 形态校验：明确 id，不能当路径、ref 或命令用。
 * 领域 id 是 `todo-1` 或旧 uuid；两种都通过。
 */
export function parsePluginTaskId(
  value: unknown,
  maxIdChars: number = PLUGIN_TODO_PROJECTION_LIMITS.maxIdChars,
): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > maxIdChars) return null;
  if (value.trim() !== value) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value)) return null;
  // `..` 与 `-`/`.` 开头的形态已在正则里排除，这里只挡住连续点号再出现的情形。
  if (value.includes("..")) return null;
  return value;
}

/** 字段白名单 + 取值形态；工作区、提示词与执行字段因此到不了领域服务。 */
export function parsePluginTodoRequest(raw: unknown): ParsedPluginTodoRequest | null {
  if (!isRecord(raw)) return null;
  const view = raw.view;
  if (typeof view !== "string" || !Object.hasOwn(REQUEST_FIELDS, view)) return null;
  const allowed = REQUEST_FIELDS[view as ParsedPluginTodoRequest["view"]];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) return null;
  }
  if (view === "complete") {
    const id = parsePluginTaskId(raw.id);
    return id === null ? null : { view: "complete", id };
  }
  if (raw.status === undefined) return { view: "list", status: null };
  if (typeof raw.status !== "string" || !TODO_STATUS_SET.has(raw.status)) return null;
  return { view: "list", status: raw.status as TodoStatus };
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function boundText(value: unknown, maxChars: number): string | null {
  return typeof value === "string" ? value.slice(0, maxChars) : null;
}

/** 只取列表事实；返回 null 表示这一行不自洽，整次读取按不可用结算。 */
function projectTodo(item: TodoItem): PluginTodoSummary | null {
  const title = boundText(item.title, PLUGIN_TODO_PROJECTION_LIMITS.maxTitleChars);
  if (title === null || !TODO_STATUS_SET.has(item.status)) return null;
  if (!isTimestamp(item.createdAt) || !isTimestamp(item.updatedAt)) return null;
  if (!Array.isArray(item.tags) || item.tags.some((tag) => typeof tag !== "string")) return null;
  if (!Array.isArray(item.attachments)) return null;
  return {
    id: item.id,
    title,
    status: item.status,
    tags: item.tags
      .slice(0, PLUGIN_TODO_PROJECTION_LIMITS.maxTags)
      .map((tag) => tag.slice(0, PLUGIN_TODO_PROJECTION_LIMITS.maxTagChars)),
    attachmentCount: item.attachments.length,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function projectScopedTodos(items: readonly TodoItem[], workspaceKey: string): TodoItem[] {
  // 作用域复核在适配器里再做一次：端口返回的行不属于本工作区就不进入投影，也不给完成动作认。
  return items.filter((item) => item.workspaceKey === workspaceKey);
}

export function createPluginTodoProjection(port: PluginTodoProjectionPort): PluginTodoProjection {
  return async (call) => {
    const request = parsePluginTodoRequest(call.input);
    if (!request) {
      return { ok: false, error: failure("invalid_request", "todo request is not allowed") };
    }
    const workspaceKey = resolveWorkspaceKey({
      workspacePath: call.workspacePath,
      workspaceIdentity: call.workspaceIdentity,
    });
    call.authorize();
    let rows: TodoItem[];
    try {
      rows = projectScopedTodos(await port.list(workspaceKey), workspaceKey);
    } catch {
      return { ok: false, error: failure("unavailable", "todo rows are unavailable") };
    }
    if (request.view === "list") {
      const items: PluginTodoSummary[] = [];
      for (const row of rows) {
        if (request.status !== null && row.status !== request.status) continue;
        const summary = projectTodo(row);
        if (!summary) {
          return {
            ok: false,
            error: failure("unavailable", "todo row projection is not consistent"),
          };
        }
        items.push(summary);
      }
      return {
        ok: true,
        view: {
          kind: "list",
          items: items.slice(0, PLUGIN_TODO_PROJECTION_LIMITS.maxItems),
          total: items.length,
          truncated: items.length > PLUGIN_TODO_PROJECTION_LIMITS.maxItems,
        },
      };
    }
    if (!rows.some((row) => row.id === request.id)) {
      // 跨工作区 id、已删除 id 都在这里止步：不再调用领域写入口。
      return { ok: false, error: failure("out_of_scope", "todo is not in this workspace") };
    }
    // 授权读取与提交之间可能撤权、换代或切换工作区；写之前必须再复核一次。
    call.authorize();
    let completed: TodoItem;
    try {
      completed = await port.complete(request.id);
    } catch (error) {
      if (error instanceof TodoStateError) {
        return { ok: false, error: failure("state_conflict", "todo cannot be completed") };
      }
      return { ok: false, error: failure("unavailable", "todo completion is unavailable") };
    }
    // 提交后仍要确认返回行属于本次绑定的工作区：端口串行化错误不能把别的行交付给插件。
    if (completed.workspaceKey !== workspaceKey) {
      return { ok: false, error: failure("unavailable", "todo completion is out of scope") };
    }
    const summary = projectTodo(completed);
    if (!summary) {
      return { ok: false, error: failure("unavailable", "todo row projection is not consistent") };
    }
    return { ok: true, view: { kind: "complete", todo: summary } };
  };
}
