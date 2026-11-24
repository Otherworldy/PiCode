import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginTodoCompleteResultSchema,
  zcodeNativePluginTodoReadResultSchema,
  zcodeNativePluginWorkspaceTaskReadParamsSchema,
  zcodeNativePluginWorkspaceTodoCompleteParamsSchema,
  type ZCodeNativePluginTodoCompleteResult,
  type ZCodeNativePluginTodoReadResult,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import {
  createPluginTodoProjection,
  createPluginTodoReadProjection,
  type PluginTodoProjectionPort,
  type PluginTodoProjectionResult,
} from "../todos/nativePluginTodoProjection.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readWorkspaceTodos` / `nativePlugin/completeWorkspaceTodo` 的 Host 侧应答
 * （OpenSpec 4.4 的待办读写接线）。
 *
 * 窗口 Host 是唯一能回答的一方：只有本窗口托管的**主** stdio 客户端、非远端工作区、且帧里的
 * identity/path 与 Host 已连接的工作区完全一致时才读取或提交。目标始终取 Host 侧托管工作区，
 * 帧里的路径只用于比对。
 *
 * 读取链路是本模块 -> 待办投影 -> `ITodoService.list`：只读帧只交付 `view: "list"`，完成动作走
 * 独立的写帧与投影 `view: "complete"`。交付前用共享帧契约复验一次，任何一步失败、读取/写入抛错、
 * 绑定被撤权，都只回答同一种「不可用」。这些帧不注册为 RPC，渲染器拿不到入口。
 */

/** Host 侧托管工作区：用于与帧比对，并作为这次读取/写入的唯一目标。 */
export interface NativePluginWorkspaceTodosWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远程运行时身份：remote/SSH Agent 不是窗口 Host 的待办读/写方。 */
  remoteSessionId?: string;
}

/**
 * 待办只读端口。`workspace` 由 Host 从已连接客户端推导；`authorize` 在读取前后复核同一绑定，
 * 撤权、断开或换代后抛出即表示这次结果不得交付。`undefined` 表示这次读取不可交付。
 */
export type NativePluginWorkspaceTodosReader = (call: {
  workspace: NativePluginWorkspaceTodosWorkspace;
  input: unknown;
  authorize(): void;
}) => Promise<PluginTodoProjectionResult | undefined>;

export type NativePluginWorkspaceTodosFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "workspace-mismatch"
  | "invalid-view"
  | "read-failed"
  | "respond-failed";

export interface NativePluginWorkspaceTodosFailure {
  readonly reason: NativePluginWorkspaceTodosFailureReason;
  readonly error?: unknown;
}

/** 完成写端口：输入只有 Host 托管工作区、唯一 id 与写入前后的绑定复核。 */
export type NativePluginWorkspaceTodoCompleteWriter = (call: {
  workspace: NativePluginWorkspaceTodosWorkspace;
  todoId: string;
  authorize(): void;
}) => Promise<PluginTodoProjectionResult | undefined>;

export type NativePluginWorkspaceTodoCompleteFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "workspace-mismatch"
  | "invalid-view"
  | "write-failed"
  | "respond-failed";

export interface NativePluginWorkspaceTodoCompleteFailure {
  readonly reason: NativePluginWorkspaceTodoCompleteFailureReason;
  readonly error?: unknown;
}

const UNAVAILABLE_RESULT: ZCodeNativePluginTodoReadResult = { status: "unavailable" };
const UNAVAILABLE_COMPLETE_RESULT: ZCodeNativePluginTodoCompleteResult = { status: "unavailable" };

function isLocalWorkspace(workspace: NativePluginWorkspaceTodosWorkspace): boolean {
  // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的读/写方。
  return (
    !workspace.remoteSessionId && !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
  );
}

/** identity（按 `workspaceIdentity?.trim() || workspacePath` 的键口径）与路径都必须精确一致。 */
function isSameWorkspace(
  a: NativePluginWorkspaceTodosWorkspace,
  b: NativePluginWorkspaceTodosWorkspace,
): boolean {
  return (
    a.workspacePath === b.workspacePath &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

/** 投影结果换成帧形状，再由共享契约复验一次：越界或未知码不给插件，也不放宽上限。 */
function toWireResult(
  result: PluginTodoProjectionResult,
): ZCodeNativePluginTodoReadResult | undefined {
  const candidate = result.ok
    ? { status: "available" as const, view: result.view }
    : { status: "failed" as const, code: result.error.code };
  const parsed = zcodeNativePluginTodoReadResultSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/**
 * 生产读方：待办服务由服务集合装配（`ITodoService` 的唯一所有者），因此这里取一个惰性端口——
 * 装配完成前的请求回答「不可用」，不伪造空列表。
 */
export function createPluginTodoReadReader(
  resolvePort: () => Pick<PluginTodoProjectionPort, "list"> | undefined,
): NativePluginWorkspaceTodosReader {
  return async (call) => {
    const port = resolvePort();
    if (!port) return undefined;
    const projection = createPluginTodoReadProjection(port);
    const result = await projection({
      workspacePath: call.workspace.workspacePath,
      ...(call.workspace.workspaceIdentity
        ? { workspaceIdentity: call.workspace.workspaceIdentity }
        : {}),
      input: call.input,
      authorize: call.authorize,
    });
    // 读取期间可能换代：交付前复核一次，失败即抛出、结果作废。
    call.authorize();
    return result;
  };
}

/**
 * 生产写方：完成的唯一写入口仍是服务集合里的 `ITodoService.complete`。包装后在领域服务实例上
 * 调用 `list` / `complete`，保留方法接收者与已装配的仓库；输入由帧的窄 id 固定成
 * `{ view: "complete", id }`，调用方注入不了额外字段。
 */
export function createPluginTodoCompleteWriter(
  resolvePort: () => Pick<PluginTodoProjectionPort, "list" | "complete"> | undefined,
): NativePluginWorkspaceTodoCompleteWriter {
  return async (call) => {
    const port = resolvePort();
    if (!port) return undefined;
    const projection = createPluginTodoProjection({
      // TodoService 的方法通过 this 访问 repo，适配时必须保留原来的方法接收者。
      list: (workspaceKey) => port.list(workspaceKey),
      complete: (id) => port.complete(id),
    });
    return projection({
      workspacePath: call.workspace.workspacePath,
      ...(call.workspace.workspaceIdentity
        ? { workspaceIdentity: call.workspace.workspaceIdentity }
        : {}),
      input: { view: "complete", id: call.todoId },
      authorize: call.authorize,
    });
  };
}

export async function respondToNativePluginWorkspaceTodosRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginWorkspaceTodosWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginWorkspaceTodosWorkspace | undefined;
  /** 缺省即本 Host 不持有待办读取端口，一律不可用。 */
  read?: NativePluginWorkspaceTodosReader;
  onFailure?(failure: NativePluginWorkspaceTodosFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (result: ZCodeNativePluginTodoReadResult): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：形状不对就不读待办，也不回显是哪个字段不合法。
  const params = zcodeNativePluginWorkspaceTaskReadParamsSchema.safeParse(input.params);
  if (!params.success) {
    onFailure?.({ reason: "invalid-params" });
    await respond(UNAVAILABLE_RESULT);
    return;
  }

  const managed = input.resolveManagedWorkspace?.();
  if (
    client.transportKind !== "stdio" ||
    !input.read ||
    !managed ||
    !isLocalWorkspace(input.workspace) ||
    !isSameWorkspace(managed, input.workspace)
  ) {
    onFailure?.({ reason: "untrusted-client" });
    await respond(UNAVAILABLE_RESULT);
    return;
  }

  if (!isSameWorkspace(managed, params.data.workspace)) {
    onFailure?.({ reason: "workspace-mismatch" });
    await respond(UNAVAILABLE_RESULT);
    return;
  }

  const authorize = (): void => {
    const current = input.resolveManagedWorkspace?.();
    if (!current || !isLocalWorkspace(current) || !isSameWorkspace(current, managed)) {
      throw new Error("Native plugin workspace todos binding is no longer current");
    }
  };

  let result = UNAVAILABLE_RESULT;
  try {
    const read = await input.read({
      // 目标只取 Host 侧的托管工作区；帧里的路径只用于比对，不参与寻址。
      workspace: managed,
      input: params.data.input,
      authorize,
    });
    // 交付前复核附件/代次：读取期间撒权、断开或换代，这次结果不得交给插件。
    authorize();
    if (read !== undefined) {
      const bounded = toWireResult(read);
      if (bounded) {
        result = bounded;
      } else {
        onFailure?.({ reason: "invalid-view" });
      }
    }
  } catch (error) {
    onFailure?.({ error, reason: "read-failed" });
  }
  await respond(result);
}

/** 投影结果换成写帧形状，再由共享契约复验一次：越界、list 视图或未知码都不交付。 */
function toCompleteWireResult(
  result: PluginTodoProjectionResult,
): ZCodeNativePluginTodoCompleteResult | undefined {
  const candidate = result.ok
    ? { status: "completed" as const, view: result.view }
    : { status: "failed" as const, code: result.error.code };
  const parsed = zcodeNativePluginTodoCompleteResultSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/**
 * 私有 stdio `nativePlugin/completeWorkspaceTodo` 的 Host 侧应答（OpenSpec 4.4 的待办完成写帧）。
 *
 * 完成动作是独立 write 授权：只有本窗口托管的**主** stdio 客户端、非远端工作区，且帧里的
 * identity/path 与 Host 已连接工作区完全一致时才提交。目标工作区只取 Host 侧托管入口，帧里的
 * 路径只用于比对；写入口仍是同一个 `ITodoService.complete`，经包装保留方法接收者。
 *
 * 一次请求只调用一次写端口、只回一帧：`completed`、投影稳定码或 `unavailable`；不重试、不补发，
 * 回执发送失败只记诊断原因。
 */
export async function respondToNativePluginWorkspaceTodoCompleteRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginWorkspaceTodosWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginWorkspaceTodosWorkspace | undefined;
  /** 缺省即本 Host 不持有待办写端口，一律不可用。 */
  write?: NativePluginWorkspaceTodoCompleteWriter;
  onFailure?(failure: NativePluginWorkspaceTodoCompleteFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (result: ZCodeNativePluginTodoCompleteResult): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：形状不对就不提交，也不回显是哪个字段不合法。
  const params = zcodeNativePluginWorkspaceTodoCompleteParamsSchema.safeParse(input.params);
  if (!params.success) {
    onFailure?.({ reason: "invalid-params" });
    await respond(UNAVAILABLE_COMPLETE_RESULT);
    return;
  }

  const managed = input.resolveManagedWorkspace?.();
  if (
    client.transportKind !== "stdio" ||
    !input.write ||
    !managed ||
    !isLocalWorkspace(input.workspace) ||
    !isLocalWorkspace(managed) ||
    !isSameWorkspace(managed, input.workspace)
  ) {
    onFailure?.({ reason: "untrusted-client" });
    await respond(UNAVAILABLE_COMPLETE_RESULT);
    return;
  }

  if (!isSameWorkspace(managed, params.data.workspace)) {
    onFailure?.({ reason: "workspace-mismatch" });
    await respond(UNAVAILABLE_COMPLETE_RESULT);
    return;
  }

  // 投影在读取前与提交前各复核一次；这里不再添加第三次授权，也不在写后补发结果。
  const authorize = (): void => {
    const current = input.resolveManagedWorkspace?.();
    if (!current || !isLocalWorkspace(current) || !isSameWorkspace(current, managed)) {
      throw new Error("Native plugin workspace todos binding is no longer current");
    }
  };

  let result = UNAVAILABLE_COMPLETE_RESULT;
  try {
    const written = await input.write({
      // 目标只取 Host 侧的托管工作区；帧里的路径只用于比对，不参与寻址。
      workspace: managed,
      todoId: params.data.todoId,
      authorize,
    });
    if (written !== undefined) {
      const bounded = toCompleteWireResult(written);
      if (bounded) {
        result = bounded;
      } else {
        onFailure?.({ reason: "invalid-view" });
      }
    }
  } catch (error) {
    onFailure?.({ error, reason: "write-failed" });
  }
  await respond(result);
}
