import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginAutomationReadResultSchema,
  zcodeNativePluginWorkspaceTaskReadParamsSchema,
  type ZCodeNativePluginAutomationReadResult,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import {
  createPluginAutomationProjection,
  type PluginAutomationProjectionPort,
  type PluginAutomationProjectionResult,
} from "../session/nativePluginAutomationProjection.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readWorkspaceAutomations` 的 Host 侧应答（OpenSpec 4.4 的自动化只读接线）。
 *
 * 与待办同一套托管复核：只有本窗口托管的**主** stdio 客户端、非远端工作区、且帧里的 identity/path
 * 与 Host 已连接的工作区完全一致时才读取。读取目标是 Host 侧托管工作区，帧里的路径只用于比对。
 *
 * 链路是本模块 -> 自动化投影 -> `AutomationService.list` / `listRuns`：只有两个只读视图，端口类型
 * 里没有 create/update/setEnabled/runNow/restart/delete。交付前用共享帧契约复验一次，任何一步失败、
 * 读取抛错、绑定在读取中被撤权，都只回答同一种「不可用」。该帧不注册为 RPC。
 */

/** Host 侧托管工作区：用于与帧比对，并作为这次读取的唯一目标。 */
export interface NativePluginWorkspaceAutomationsWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远程运行时身份：remote/SSH Agent 不是窗口 Host 的自动化读方。 */
  remoteSessionId?: string;
}

/**
 * 自动化只读端口。`workspace` 由 Host 从已连接客户端推导；`authorize` 在读取前后复核同一绑定，
 * 撤权、断开或换代后抛出即表示这次结果不得交付。`undefined` 表示这次读取不可交付。
 */
export type NativePluginWorkspaceAutomationsReader = (call: {
  workspace: NativePluginWorkspaceAutomationsWorkspace;
  input: unknown;
  authorize(): void;
}) => Promise<PluginAutomationProjectionResult | undefined>;

export type NativePluginWorkspaceAutomationsFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "workspace-mismatch"
  | "invalid-view"
  | "read-failed"
  | "respond-failed";

export interface NativePluginWorkspaceAutomationsFailure {
  readonly reason: NativePluginWorkspaceAutomationsFailureReason;
  readonly error?: unknown;
}

const UNAVAILABLE_RESULT: ZCodeNativePluginAutomationReadResult = { status: "unavailable" };

function isLocalWorkspace(workspace: NativePluginWorkspaceAutomationsWorkspace): boolean {
  // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的读方。
  return !workspace.remoteSessionId && !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "");
}

/** identity（按 `workspaceIdentity?.trim() || workspacePath` 的键口径）与路径都必须精确一致。 */
function isSameWorkspace(
  a: NativePluginWorkspaceAutomationsWorkspace,
  b: NativePluginWorkspaceAutomationsWorkspace,
): boolean {
  return (
    a.workspacePath === b.workspacePath &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

/** 投影结果换成帧形状，再由共享契约复验一次：越界或未知码不给插件，也不放宽上限。 */
function toWireResult(
  result: PluginAutomationProjectionResult,
): ZCodeNativePluginAutomationReadResult | undefined {
  const candidate = result.ok
    ? { status: "available" as const, view: result.view }
    : { status: "failed" as const, code: result.error.code };
  const parsed = zcodeNativePluginAutomationReadResultSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/**
 * 生产读方：自动化定义与运行台账的唯一所有者是 `AutomationService`，因此端口由装配方传入，
 * 这里只把它接到投影上；端口缺失时回答「不可用」，不伪造空列表。
 */
export function createPluginAutomationReadReader(
  resolvePort: () => PluginAutomationProjectionPort | undefined,
): NativePluginWorkspaceAutomationsReader {
  return async (call) => {
    const port = resolvePort();
    if (!port) return undefined;
    const projection = createPluginAutomationProjection(port);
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

export async function respondToNativePluginWorkspaceAutomationsRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginWorkspaceAutomationsWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginWorkspaceAutomationsWorkspace | undefined;
  /** 缺省即本 Host 不持有自动化读取端口，一律不可用。 */
  read?: NativePluginWorkspaceAutomationsReader;
  onFailure?(failure: NativePluginWorkspaceAutomationsFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (result: ZCodeNativePluginAutomationReadResult): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：形状不对就不读自动化，也不回显是哪个字段不合法。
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
      throw new Error("Native plugin workspace automations binding is no longer current");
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