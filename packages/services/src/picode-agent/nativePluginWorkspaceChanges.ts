import {
  isRemoteWorkspaceIdentity,
  NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS,
  ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT,
  ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGES_UNAVAILABLE,
  zcodeNativePluginWorkspaceChangesParamsSchema,
  zcodeNativePluginWorkspaceChangesResultSchema,
  type ZCodeNativePluginWorkspaceChangeEvent,
  type ZCodeNativePluginWorkspaceChangesParams,
  type ZCodeNativePluginWorkspaceChangesResult,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import type {
  WorkspaceChangeObservation,
  WorkspaceChangeSubscription,
} from "../fileWatcher/workspaceChangeObservation.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";

/**
 * 私有 stdio `nativePlugin/workspaceChanges` 的 Host 侧应答（OpenSpec 4.3 的有界变更监听）。
 *
 * 窗口 Host 是唯一能回答的一方：只有本窗口托管的**主** stdio 客户端、非远端工作区、且帧里的
 * identity/path 与 Host 已连接的工作区完全一致时才订阅或接收。监听目标始终取 Host 侧的托管工作区，
 * 插件载荷里没有可以覆盖它的字段（帧是 strictObject）。
 *
 * 交付物是**合并后的失效**：一次 `changed` 只带该订阅的序号，没有路径、文件名、内容或工作区 key。
 * 换工作区、撤权、断开或换代后，停等中的接收不交付失效；释放、断开与宿主退出都会关闭 watcher，
 * 另一个客户端永远拿不到这份订阅的事件。该帧不注册为 RPC，渲染器拿不到这个入口。
 */

/** Host 侧托管工作区：用于与帧比对，并作为这次订阅的唯一目标。 */
export interface NativePluginWorkspaceChangesWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远程运行时身份：remote/SSH Agent 不是窗口 Host 的变化观察方。 */
  remoteSessionId?: string;
}

/**
 * 变更监听端口。`workspace` 由 Host 从已连接客户端推导；`instance` 是这次授权的实例（受信 client
 * 附件），宿主用它决定复用哪一份订阅，因此编号不会跨附件延续；`authorize` 在交付前复核同一绑定，
 * 撤权、断开或换代后抛出即表示这次失效不得交付。
 */
export interface NativePluginWorkspaceChangesPort {
  handle(call: {
    workspace: NativePluginWorkspaceChangesWorkspace;
    instance: object;
    params: ZCodeNativePluginWorkspaceChangesParams;
    authorize(): void;
  }): Promise<ZCodeNativePluginWorkspaceChangesResult | undefined>;
  /** 单帧故障只释放对应事件，client 关闭或换代释放全部订阅。 */
  release(instance: object, event?: ZCodeNativePluginWorkspaceChangeEvent): void;
}

export type NativePluginWorkspaceChangesFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "workspace-mismatch"
  | "invalid-result"
  | "listen-failed"
  | "respond-failed";

export interface NativePluginWorkspaceChangesFailure {
  readonly reason: NativePluginWorkspaceChangesFailureReason;
  readonly error?: unknown;
}

const UNAVAILABLE_RESULT = ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGES_UNAVAILABLE;

function workspaceKeyOf(workspace: { workspacePath: string; workspaceIdentity?: string }): string {
  return workspace.workspaceIdentity?.trim() || workspace.workspacePath;
}

function isLocalWorkspace(workspace: NativePluginWorkspaceChangesWorkspace): boolean {
  // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的观察方。
  return (
    !workspace.remoteSessionId && !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
  );
}

/** identity（按 `workspaceIdentity?.trim() || workspacePath` 的键口径）与路径都必须精确一致。 */
function isSameWorkspace(
  a: NativePluginWorkspaceChangesWorkspace,
  b: NativePluginWorkspaceChangesWorkspace,
): boolean {
  return (
    a.workspacePath === b.workspacePath &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

/**
 * 生产端口：帧 → 投影。`subscribe` 幂等（同一实例、同一事件一份订阅），`next` 只认本实例当前的编号，
 * `release` 幂等。等待窗口取共享帧的 `holdMs`，因此私有请求不会被无限期挂住。
 *
 * 帧里的 `event` 只选择观察哪一份领域失效（缺省 `workspace.changed`）；该事件没有已注册的提交源时
 * 一律回答 `unavailable`，不降级成轮询，也不伪造空订阅。
 */
export function createPluginWorkspaceChangesPort(
  observation: WorkspaceChangeObservation,
  options?: { holdMs?: number },
): NativePluginWorkspaceChangesPort {
  const holdMs = options?.holdMs ?? NATIVE_PLUGIN_WORKSPACE_CHANGES_LIMITS.holdMs;

  return {
    async handle(call) {
      const { params, workspace, instance } = call;
      const event: ZCodeNativePluginWorkspaceChangeEvent =
        params.event ?? ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT;
      // 事件没有提交源（例如自动化运行台账不经领域服务写入）：整帧不可用，不建立空订阅。
      if (!observation.supports(event)) return undefined;
      if (params.step === "subscribe") {
        const subscription = await observation.subscribe({
          workspacePath: workspace.workspacePath,
          ...(workspace.workspaceIdentity
            ? { workspaceIdentity: workspace.workspaceIdentity }
            : {}),
          instance,
          event,
        });
        if (!subscription) return undefined;
        // 帧比对与订阅必须落到同一份工作区：并发换工作区时不能把旧订阅当成新工作区的订阅。
        if (subscription.workspaceKey !== workspaceKeyOf(workspace)) return undefined;
        call.authorize();
        return { status: "subscribed", subscriptionId: subscription.subscriptionId };
      }

      const subscription: WorkspaceChangeSubscription | undefined = observation.current(
        instance,
        event,
      );
      // 编号不属于本实例当前的订阅：不重建、不报错，按已释放结算。
      if (!subscription || subscription.subscriptionId !== params.subscriptionId) {
        return { status: "released" };
      }
      if (params.step === "release") {
        observation.release(instance, event);
        return { status: "released" };
      }

      const received = await subscription.receive(holdMs);
      // 停等可能跨过一次换代：交付失效前再复核一次绑定，失败即抛出、这次失效作废。
      call.authorize();
      switch (received.kind) {
        case "changed":
          return { status: "changed", revision: received.revision };
        case "idle":
          return { status: "idle" };
        case "released":
          return { status: "released" };
        // 同一订阅已有一次接收在等待：不排队、不改动在途的那一次，按不可用回答。
        case "busy":
          return UNAVAILABLE_RESULT;
      }
    },
    release(instance: object, event?: ZCodeNativePluginWorkspaceChangeEvent): void {
      observation.release(instance, event);
    },
  };
}

export async function respondToNativePluginWorkspaceChangesRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginWorkspaceChangesWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginWorkspaceChangesWorkspace | undefined;
  /** 缺省即本 Host 不持有变更监听端口，一律不可用。 */
  port?: NativePluginWorkspaceChangesPort;
  onFailure?(failure: NativePluginWorkspaceChangesFailure): void;
}): Promise<void> {
  const { client, onFailure, port, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (result: ZCodeNativePluginWorkspaceChangesResult): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：形状不对就不开 watcher，也不回显是哪个字段不合法。
  const params = zcodeNativePluginWorkspaceChangesParamsSchema.safeParse(input.params);
  if (!params.success) {
    onFailure?.({ reason: "invalid-params" });
    await respond(UNAVAILABLE_RESULT);
    return;
  }

  const managed = input.resolveManagedWorkspace?.();
  if (
    client.transportKind !== "stdio" ||
    !port ||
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
      throw new Error("Native plugin workspace changes binding is no longer current");
    }
  };

  let answered: ZCodeNativePluginWorkspaceChangesResult | undefined;
  try {
    answered = await port.handle({
      // 目标只取 Host 侧的托管工作区；帧里的路径只用于比对，不参与寻址。
      workspace: managed,
      instance: client,
      params: params.data,
      authorize,
    });
    // 交付前复核附件/代次：停等期间撤权、断开或换代，这次失效不得交给插件。
    authorize();
  } catch (error) {
    // 复核失败或端口抛错只结束该事件的订阅，避免故障扩散到同一连接的其他事件。
    onFailure?.({ error, reason: "listen-failed" });
    port.release(client, params.data.event ?? ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT);
    await respond(UNAVAILABLE_RESULT);
    return;
  }

  if (answered === undefined) {
    // 订阅没有建立（工作区不是目录、监听失败或帧与订阅指向不同工作区）：不保留旧订阅。
    port.release(client, params.data.event ?? ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT);
    await respond(UNAVAILABLE_RESULT);
    return;
  }

  const delivery = zcodeNativePluginWorkspaceChangesResultSchema.safeParse(answered);
  if (!delivery.success) {
    onFailure?.({ reason: "invalid-result" });
    await respond(UNAVAILABLE_RESULT);
    return;
  }
  await respond(delivery.data);
}
