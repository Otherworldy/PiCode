import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginWorkspaceFilesParamsSchema,
  zcodeNativePluginWorkspaceFilesResultSchema,
  type ZCodeNativePluginWorkspaceFilesResult,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import {
  createWorkspaceFilesReadAdapter,
  type PluginWorkspaceFilesReadAdapter,
} from "../file/nativePluginWorkspaceFilesReadAdapter.js";
import type { PluginWorkspaceFilesReadResult } from "../file/nativePluginWorkspaceFilesRead.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readWorkspaceFiles` 的 Host 侧应答（OpenSpec 4.3 的有界文件读取）。
 *
 * 窗口 Host 是唯一能回答的一方：只有本窗口托管的**主** stdio 客户端、非远端工作区、且帧里的
 * identity/path 与 Host 已连接的工作区完全一致时才读取。读取目标始终取 Host 侧的托管工作区，
 * 插件载荷里没有可以覆盖它的字段（适配器的字段白名单会拒绝）。
 *
 * 游标归授权实例所有：适配器按授权实例（client 附件对象）持有，游标签名只在这一份实例里有效，
 * 实例消失即回收。交付前再用共享帧契约复验一次，任何一步失败、读取抛错、绑定在读取中被撤权，
 * 都只回答同一种「不可用」。该帧不注册为 RPC，渲染器拿不到这个入口。
 */

/** Host 侧托管工作区：用于与帧比对，并作为这次读取的唯一目标。 */
export interface NativePluginWorkspaceFilesWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远程运行时身份：remote/SSH Agent 不是窗口 Host 的文件读方。 */
  remoteSessionId?: string;
}

export type NativePluginWorkspaceFilesViewResult = PluginWorkspaceFilesReadResult;

/**
 * 文件读取端口。`workspace` 由 Host 从已连接客户端推导；`instance` 是这次授权的实例（受信
 * client 附件），宿主用它决定复用哪一份适配器——因此游标不会被另一个附件继续；
 * `authorize` 在读取前后复核同一绑定，撤权、断开或换代后抛出即表示这次结果不得交付。
 */
export type NativePluginWorkspaceFilesReader = (call: {
  workspace: NativePluginWorkspaceFilesWorkspace;
  instance: object;
  input: unknown;
  authorize(): void;
}) => Promise<NativePluginWorkspaceFilesViewResult | undefined>;

export type NativePluginWorkspaceFilesFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "workspace-mismatch"
  | "invalid-result"
  | "read-failed"
  | "respond-failed";

export interface NativePluginWorkspaceFilesFailure {
  readonly reason: NativePluginWorkspaceFilesFailureReason;
  readonly error?: unknown;
}

const UNAVAILABLE_RESULT: ZCodeNativePluginWorkspaceFilesResult = { status: "unavailable" };

function isLocalWorkspace(workspace: NativePluginWorkspaceFilesWorkspace): boolean {
  // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的读方。
  return (
    !workspace.remoteSessionId && !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
  );
}

/** identity（按 `workspaceIdentity?.trim() || workspacePath` 的键口径）与路径都必须精确一致。 */
function isSameWorkspace(
  a: NativePluginWorkspaceFilesWorkspace,
  b: NativePluginWorkspaceFilesWorkspace,
): boolean {
  return (
    a.workspacePath === b.workspacePath &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

/**
 * 有界交付：适配器的结果先换成帧的形状（失败只留稳定码），再由共享契约复验一次。
 * 越界的宿主输出不给插件，也不放宽上限。
 */
function toWireResult(
  result: PluginWorkspaceFilesReadResult,
): ZCodeNativePluginWorkspaceFilesResult | undefined {
  const candidate: ZCodeNativePluginWorkspaceFilesResult = result.ok
    ? { status: "available", view: result.view }
    : { status: "failed", code: result.error.code };
  const parsed = zcodeNativePluginWorkspaceFilesResultSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/** 一个授权实例持有的适配器；游标签名只在这一份里有效。 */
type InstanceAdapter = {
  workspaceKey: string;
  adapter: Promise<PluginWorkspaceFilesReadAdapter>;
};

/**
 * 生产读方：每个授权实例一份适配器（`WeakMap` 持有，实例消失即回收），没有按工作区、页面或
 * 结果缓存。适配器创建失败会从池里移除，同一实例下次请求重新创建。
 */
export function createPluginWorkspaceFilesReader(options?: {
  createAdapter?(input: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<PluginWorkspaceFilesReadAdapter>;
}): NativePluginWorkspaceFilesReader {
  const createAdapter = options?.createAdapter ?? createWorkspaceFilesReadAdapter;
  const adapters = new WeakMap<object, InstanceAdapter>();
  return async (call) => {
    call.authorize();
    const workspaceKey = call.workspace.workspaceIdentity?.trim() || call.workspace.workspacePath;
    let entry = adapters.get(call.instance);
    if (!entry || entry.workspaceKey !== workspaceKey) {
      const workspaceIdentity = call.workspace.workspaceIdentity;
      const created: InstanceAdapter = {
        workspaceKey,
        adapter: createAdapter({
          workspacePath: call.workspace.workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
        }),
      };
      adapters.set(call.instance, created);
      // 创建失败（根不存在、不是目录）不能永久固定在实例上：下次请求重新创建。
      void created.adapter.catch(() => {
        if (adapters.get(call.instance) === created) adapters.delete(call.instance);
      });
      entry = created;
    }
    const adapter = await entry.adapter;
    call.authorize();
    const result = await adapter.read(call.input);
    // 读取期间可能换代：交付前由调用方再复核一次，失败即抛出、结果作废。
    call.authorize();
    return result;
  };
}

export async function respondToNativePluginWorkspaceFilesReadRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginWorkspaceFilesWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginWorkspaceFilesWorkspace | undefined;
  /** 缺省即本 Host 不持有工作区文件读取端口，一律不可用。 */
  read?: NativePluginWorkspaceFilesReader;
  onFailure?(failure: NativePluginWorkspaceFilesFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (result: ZCodeNativePluginWorkspaceFilesResult): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：形状不对就不读文件，也不回显是哪个字段不合法。
  const params = zcodeNativePluginWorkspaceFilesParamsSchema.safeParse(input.params);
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
      throw new Error("Native plugin workspace files binding is no longer current");
    }
  };

  let result = UNAVAILABLE_RESULT;
  try {
    const read = await input.read({
      // 目标只取 Host 侧的托管工作区；帧里的路径只用于比对，不参与寻址。
      workspace: managed,
      instance: client,
      input: params.data.input,
      authorize,
    });
    // 交付前复核附件/代次：读取期间撤权、断开或换代，这次结果不得交给插件。
    authorize();
    if (read !== undefined) {
      const bounded = toWireResult(read);
      if (bounded) {
        result = bounded;
      } else {
        onFailure?.({ reason: "invalid-result" });
      }
    }
  } catch (error) {
    onFailure?.({ error, reason: "read-failed" });
  }
  await respond(result);
}
