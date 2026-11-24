import {
  isRemoteWorkspaceIdentity,
  resolveWorkspaceKey,
  zcodeNativePluginSessionListParamsSchema,
  zcodeNativePluginSessionListResultSchema,
  type ZCodeNativePluginSessionListPage,
  type ZCodeNativePluginSessionListResult,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import {
  createPluginSessionMetadataBridge,
  type PluginTaskMetadataOwnerPort,
  type PluginTaskMetadataPage,
  type PluginTaskMetadataScope,
  type PluginTaskMetadataTaskPort,
} from "#src/plugin-session-metadata/index.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readSessionList` 的 Host 侧应答（OpenSpec 3.2 的会话列表读面）。
 *
 * 窗口 Host 是唯一能回答的一方：只有本窗口托管的**主** stdio 客户端、非远端工作区、且帧里的
 * identity/path 与 Host 已连接的工作区完全一致时才读取。读取目标与作用域始终取 Host 侧托管工作区，
 * 帧里的路径只用于比对，插件不能用载荷把读取扩到别的工作区。
 *
 * 读取链路是本模块 → `plugin-session-metadata` 适配器 → `listTaskList`：不新建第二份列表状态、
 * 不启动 Agent 或插件进程，分页仍由适配器按 `offset + limit` 有限扫描后切片。作用域复核接在
 * owner 端口上（与宿主授权同形的 authorize/deliver），`commit` 明确拒绝——这条帧没有写动作。
 * 交付前用共享帧契约复验一次，任何一步失败、读取抛错或附件在读取期间换代都只回答「不可用」。
 * 该帧不注册为 RPC，渲染器拿不到这个入口。
 */

/** Host 侧托管工作区：用于与帧比对，并作为这次读取的唯一目标。 */
export interface NativePluginSessionListWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远程运行时身份：remote/SSH Agent 不是窗口 Host 的会话列表读方。 */
  remoteSessionId?: string;
}

/**
 * 一次读取的绑定。`bindingId` 只用于适配器的回执去重键，读路径不记忆也不重放；
 * `workspaceKey` 是作用域复核的唯一口径；`authorize` 复核当前附件仍属同一工作区。
 */
export interface NativePluginSessionListBinding {
  bindingId: string;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  authorize(): void;
}

/**
 * 会话列表只读端口。`workspace` 由 Host 从已连接客户端推导；`authorize` 在读取前后复核同一绑定，
 * 撤权、断开或换代后抛出即表示这次结果不得交付。`undefined` 表示这次读取不可交付。
 */
export type NativePluginSessionListReader = (call: {
  workspace: NativePluginSessionListWorkspace;
  input: unknown;
  /** 本次请求号派生的回执口径；读动作不记忆、不重放。 */
  commandId: string;
  authorize(): void;
}) => Promise<ZCodeNativePluginSessionListResult | undefined>;

export type NativePluginSessionListFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "workspace-mismatch"
  | "invalid-view"
  | "read-failed"
  | "respond-failed";

export interface NativePluginSessionListFailure {
  readonly reason: NativePluginSessionListFailureReason;
  readonly error?: unknown;
}

const UNAVAILABLE_RESULT: ZCodeNativePluginSessionListResult = { status: "unavailable" };

/**
 * owner 端口：把「绑定还当前 + 作用域不越界」接到适配器的复核点上。
 *
 * 作用域必须是绑定工作区的 workspace 级作用域：跨工作区、单会话作用域与缺失的工作区键都拒绝，
 * 因此即使调用方给出别的目标也读不到别的工作区。这条帧只读，`commit` 直接抛错。
 */
export function createNativePluginSessionListOwner(
  binding: NativePluginSessionListBinding,
): PluginTaskMetadataOwnerPort<NativePluginSessionListBinding> {
  const assertScope = (scope?: PluginTaskMetadataScope): void => {
    // 先复核附件/工作区绑定：与其它私有读帧同一顺序，换代后不再读也不交付。
    binding.authorize();
    if (!scope) return;
    if (
      scope.kind !== "workspace" ||
      scope.sessionId ||
      scope.workspaceKey !== binding.workspaceKey
    ) {
      throw new Error("Native plugin session list scope is outside the bound workspace");
    }
  };

  return {
    authorize(_binding, scope) {
      assertScope(scope);
      return true;
    },
    async commit() {
      throw new Error("Native plugin session list frame cannot write task metadata");
    },
    async deliver(_binding, input) {
      assertScope(input.scope);
      const produced = await input.produce();
      assertScope(input.scope);
      return produced;
    },
  };
}

/** 适配器的有界页 → 帧投影：去掉写回执才有的成员字段，其它字段原样保留。 */
function toSessionListPage(page: PluginTaskMetadataPage): ZCodeNativePluginSessionListPage {
  return {
    hasMore: page.hasMore,
    items: page.items.map((item) => ({
      createdAt: item.createdAt,
      sessionId: item.sessionId,
      title: item.title,
      updatedAt: item.updatedAt,
      ...(item.titleRevision === undefined ? {} : { titleRevision: item.titleRevision }),
      ...(item.unreadAt === undefined ? {} : { unreadAt: item.unreadAt }),
    })),
    kind: page.kind,
    offset: page.offset,
    total: page.total,
    ...(page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset }),
  };
}

/**
 * 生产读方：会话元数据的唯一所有者是服务集合里的 `IZCodeTaskService`（同一适配器也服务
 * desktop 列表），因此这里取一个惰性端口——装配完成前的请求回答「不可用」，不伪造空列表。
 */
export function createPluginSessionListReadReader(
  resolveTasks: () => PluginTaskMetadataTaskPort | undefined,
): NativePluginSessionListReader {
  return async (call) => {
    const tasks = resolveTasks();
    if (!tasks) return undefined;
    const binding: NativePluginSessionListBinding = {
      authorize: call.authorize,
      bindingId: `nativePlugin/readSessionList#${resolveWorkspaceKey(call.workspace)}`,
      workspaceKey: resolveWorkspaceKey(call.workspace),
      workspacePath: call.workspace.workspacePath,
      ...(call.workspace.workspaceIdentity
        ? { workspaceIdentity: call.workspace.workspaceIdentity }
        : {}),
    };
    const bridge = createPluginSessionMetadataBridge({
      owner: createNativePluginSessionListOwner(binding),
      tasks,
    });
    const result = await bridge.run(binding, {
      action: "session.list",
      commandId: call.commandId,
      input: call.input,
      target: {
        workspacePath: binding.workspacePath,
        ...(binding.workspaceIdentity ? { workspaceIdentity: binding.workspaceIdentity } : {}),
      },
    });
    // 读取期间可能换代：交付前复核一次，失败即抛出、结果作废。
    call.authorize();
    // 回执状态映射到帧：读路径没有 conflict/stale，遇到就按不可用处理，不假装成功。
    if (result.status === "ok" && result.page) {
      return { status: "available", view: toSessionListPage(result.page) };
    }
    if (result.status === "rejected") return { status: "failed", code: "invalid_request" };
    if (result.status === "failed") return { status: "failed", code: "list_failed" };
    return undefined;
  };
}

function isLocalWorkspace(workspace: NativePluginSessionListWorkspace): boolean {
  // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的读方。
  return (
    !workspace.remoteSessionId && !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
  );
}

/** identity（按 `workspaceIdentity?.trim() || workspacePath` 的键口径）与路径都必须精确一致。 */
function isSameWorkspace(
  a: NativePluginSessionListWorkspace,
  b: NativePluginSessionListWorkspace,
): boolean {
  return (
    a.workspacePath === b.workspacePath &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

export async function respondToNativePluginSessionListRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginSessionListWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginSessionListWorkspace | undefined;
  /** 缺省即本 Host 不持有会话元数据读取端口，一律不可用。 */
  read?: NativePluginSessionListReader;
  onFailure?(failure: NativePluginSessionListFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (result: ZCodeNativePluginSessionListResult): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：形状不对就不读列表，也不回显是哪个字段不合法。
  const params = zcodeNativePluginSessionListParamsSchema.safeParse(input.params);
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
      throw new Error("Native plugin session list binding is no longer current");
    }
  };

  let result = UNAVAILABLE_RESULT;
  try {
    const read = await input.read({
      // 目标只取 Host 侧的托管工作区；帧里的路径只用于比对，不参与寻址。
      workspace: managed,
      input: params.data.input,
      // 读动作不记忆回执：commandId 只让适配器的校验与日志有稳定口径。
      commandId: `session.list:${String(requestId)}`,
      authorize,
    });
    // 交付前复核附件/代次：读取期间撤权、断开或换代，这次结果不得交给插件。
    authorize();
    if (read !== undefined) {
      // 帧契约是最后一道边界：越界投影或未知码折叠成不可用，不把内部形状透给插件。
      const parsed = zcodeNativePluginSessionListResultSchema.safeParse(read);
      if (parsed.success) {
        result = parsed.data;
      } else {
        onFailure?.({ reason: "invalid-view" });
      }
    }
  } catch (error) {
    onFailure?.({ error, reason: "read-failed" });
  }
  await respond(result);
}
