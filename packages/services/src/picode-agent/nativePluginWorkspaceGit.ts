import {
  boundPluginGitDiffSummary,
  boundPluginGitStatusSummary,
  type PluginGitDiffSummary,
  type PluginGitStatusSummary,
} from "@picode/plugin-sdk";
import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginWorkspaceGitParamsSchema,
  zcodeNativePluginWorkspaceGitResultSchema,
  type ZCodeNativePluginWorkspaceGitProjection,
  type ZCodeNativePluginWorkspaceGitResult,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/readWorkspaceGit` 的 Host 侧应答（OpenSpec 4.3 的 Git 只读投影）。
 *
 * 窗口 Host 是唯一能回答的一方：只有本窗口托管的**主** stdio 客户端、非远端工作区、且帧里的
 * identity/path 与 Host 已连接的工作区完全一致时才读取。读取目标始终取 Host 侧的托管工作区，
 * 插件的选择器里没有可以覆盖它的字段。
 *
 * 交付前用作者 SDK 的有界投影复核（列表与补丁按上限截断并标记，标量越界按错误拒绝），再用共享
 * 帧契约复验一次；任何一步失败、读取抛错、绑定在读取中被撤权，都只回答同一种「不可用」。
 * 该帧不注册为 RPC，渲染器拿不到这个入口。
 */

/** Host 侧托管工作区：用于与帧比对，并作为这次读取的唯一目标。 */
export interface NativePluginWorkspaceGitWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远程运行时身份：remote/SSH Agent 不是窗口 Host 的 Git 读方。 */
  remoteSessionId?: string;
}

export type NativePluginWorkspaceGitProjection = ZCodeNativePluginWorkspaceGitProjection;

/**
 * Git 只读端口。`workspacePath` 由 Host 从已连接客户端的工作区推导；`authorize` 在读取前后
 * 复核同一绑定，撤权、断开或换代后抛出即表示这次结果不得交付。
 */
export type NativePluginWorkspaceGitReader = (call: {
  workspacePath: string;
  input: unknown;
  authorize(): void;
}) => Promise<NativePluginWorkspaceGitProjection | undefined>;

export type NativePluginWorkspaceGitFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "workspace-mismatch"
  | "invalid-projection"
  | "read-failed"
  | "respond-failed";

export interface NativePluginWorkspaceGitFailure {
  readonly reason: NativePluginWorkspaceGitFailureReason;
  readonly error?: unknown;
}

const UNAVAILABLE_RESULT: ZCodeNativePluginWorkspaceGitResult = { status: "unavailable" };

function isLocalWorkspace(workspace: NativePluginWorkspaceGitWorkspace): boolean {
  // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的读方。
  return !workspace.remoteSessionId && !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "");
}

/** identity（按 `workspaceIdentity?.trim() || workspacePath` 的键口径）与路径都必须精确一致。 */
function isSameWorkspace(
  a: NativePluginWorkspaceGitWorkspace,
  b: NativePluginWorkspaceGitWorkspace,
): boolean {
  return (
    a.workspacePath === b.workspacePath &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

/** 有界投影：宿主交付的是截断后的权威形状，不是读取端给什么就发什么。 */
function boundProjection(
  projection: NativePluginWorkspaceGitProjection,
): NativePluginWorkspaceGitProjection | undefined {
  switch (projection.view) {
    case "head": return projection; // 严格的组合与完整 OID 由共享帧在交付前验证。
    case "status": {
      const { summary } = boundPluginGitStatusSummary(projection.summary);
      return summary ? { view: "status", summary: summary as PluginGitStatusSummary } : undefined;
    }
    case "diff": {
      const { diff } = boundPluginGitDiffSummary(projection.diff);
      return diff ? { view: "diff", diff: diff as PluginGitDiffSummary } : undefined;
    }
    default:
      return undefined;
  }
}

export async function respondToNativePluginWorkspaceGitRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginWorkspaceGitWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginWorkspaceGitWorkspace | undefined;
  /** 缺省即本 Host 不持有工作区仓库事实，一律不可用。 */
  read?: NativePluginWorkspaceGitReader;
  onFailure?(failure: NativePluginWorkspaceGitFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (result: ZCodeNativePluginWorkspaceGitResult): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：形状不对就不读仓库，也不回显是哪个字段不合法。
  const params = zcodeNativePluginWorkspaceGitParamsSchema.safeParse(input.params);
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

  let result = UNAVAILABLE_RESULT;
  try {
    const projection = await input.read({
      // 目标只取 Host 侧的托管工作区；帧里的路径只用于比对，不参与寻址。
      workspacePath: managed.workspacePath,
      input: params.data.input,
      authorize() {
        const current = input.resolveManagedWorkspace?.();
        if (!current || !isLocalWorkspace(current) || !isSameWorkspace(current, managed)) {
          throw new Error("Native plugin workspace git binding is no longer current");
        }
      },
    });
    if (projection !== undefined) {
      const bounded = boundProjection(projection);
      const parsed = bounded
        ? zcodeNativePluginWorkspaceGitResultSchema.safeParse({ result: bounded, status: "available" })
        : undefined;
      if (parsed?.success) {
        result = parsed.data;
      } else {
        onFailure?.({ reason: "invalid-projection" });
      }
    }
  } catch (error) {
    onFailure?.({ error, reason: "read-failed" });
  }
  await respond(result);
}