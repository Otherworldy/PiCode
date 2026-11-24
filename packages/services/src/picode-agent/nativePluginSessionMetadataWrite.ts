import {
  isRemoteWorkspaceIdentity,
  resolveWorkspaceKey,
  zcodeNativePluginSessionMetadataWriteFrameResultSchema,
  zcodeNativePluginSessionMetadataWriteParamsSchema,
  type ZCodeNativePluginSessionMetadataWriteFrameResult,
  type ZCodeProtocolRequestId,
} from "@picode/shared";
import {
  createPluginSessionMetadataBridge,
  type PluginTaskMetadataBridge,
  type PluginTaskMetadataErrorCode,
  type PluginTaskMetadataOwnerPort,
  type PluginTaskMetadataResult,
  type PluginTaskMetadataScope,
  type PluginTaskMetadataSession,
  type PluginTaskMetadataTaskPort,
} from "#src/plugin-session-metadata/index.js";
import type { ZCodeProtocolClient } from "./picodeProtocolClient.js";
import {
  toNativePluginSessionDeletionOutcome,
  type NativePluginSessionDeletionOutcome,
} from "./nativePluginSessionDeletionOutcome.js";

/**
 * 选中会话元数据写入的 Host 侧私有派发（OpenSpec 3.2 的单会话写切片）。
 *
 * ```text
 * Host 已复核的写请求（托管工作区 + 绑定 + 选中会话 + 一次性手势）
 *   → 动作/能力复核（只放行本切片接入的四个单会话写动作）
 *   → 绑定预复核（换代的附件不消耗手势，也不进入领域写）
 *   → plugin-session-metadata 适配器 commit：领域单写入口
 *   → 交付前再复核绑定 → 有界回执（不带路径，也不带列表/删除字段）
 * ```
 *
 * 边界：
 * - 目标只由 Host 决定：工作区取自本窗口托管的那一份，会话取自绑定作用域的选中会话。
 *   插件载荷里的会话 ID、工作区或标题以外的字段都改不了目标，也扩不了作用域。
 * - 授权状态不在这里：能力集合、绑定代次、手势接纳都由调用方提供，本模块只按逐字段比较复核。
 *   帧里没有能力集合、附件或插件自报的授权；一条写帧只兑换一次领域单写。
 * - 回执记忆只活在**同一绑定代次**里：换代、重新签发或 Host 重启后同一 `commandId`
 *   会重新执行领域写。这些写没有持久幂等表，`retryable` 保持 false。面向调用方的去重由 CLI 在区块
 *   实例上按 `commandId` 保存有界终态完成，帧上不宣告重放。
 * - 撤权、断开、换代与领域失败分开：**写前**复核失败按不可用结束（未进入领域），**写后**才失效、
 *   回执越界或交付前复核失败按 `unknown` 结束（已派发、终态不明）；都不交付会话数据。
 *   领域失败回稳定码，不回放领域文案。
 *
 * 文件后半是这条帧的 Host 侧应答：托管复核与列表读帧同一套（私有 stdio 主客户端 + 本地工作区）。
 * 目标会话由 CLI 在打开区块实例时冻结后随帧给出（Host 不按渲染器或宿主的「当前选中行」重新解析），
 * 能力只按动作派生，一次请求只派发一次写，写前写后各复核一次。
 */

/**
 * 本切片接入的单会话写动作。其余单会话写（`session.create` 工作区作用域、`session.group` 全局组顺序）
 * 在各自验收前不放行：能力目录里它们仍是 `supported: false`，这里也不接受调用。
 *
 * `session.deleteArchived` 是本切片里唯一返回**删除结果**的动作：适配器的批量归档删除把「已恢复」
 * 记进 `skippedTaskIds` 并回 `conflict`，这是受归档 guard 保护的空操作，也是唯一 `retryable: true`
 * 的写动作；因此它的回执走独立严格形状（`deleted`/`conflict`/`failed` + `deletion`）。
 */
export const NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS = [
  "session.rename",
  "session.unread",
  "session.pin",
  "session.archive",
  "session.deleteArchived",
] as const;

type NativePluginSessionMetadataWriteAction =
  (typeof NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS)[number];

/**
 * 动作 → 授权 ID。能力目录里两者同名，映射仍显式写出：动作 ID 面向产品语义，
 * 授权 ID 属于能力目录，接线时由绑定声明的那一项复核。
 */
const NATIVE_PLUGIN_SESSION_METADATA_WRITE_CAPABILITIES: Record<
  NativePluginSessionMetadataWriteAction,
  string
> = {
  "session.archive": "session.archive",
  "session.deleteArchived": "session.deleteArchived",
  "session.pin": "session.pin",
  "session.rename": "session.rename",
  "session.unread": "session.unread",
};

/** 同时保留的绑定回执记忆条数：只影响重发去重，淘汰后重新执行领域写。 */
const NATIVE_PLUGIN_SESSION_METADATA_WRITE_MAX_BINDINGS = 8;

/** Host 托管工作区：远程/SSH 工作区由远端 owner 服务，不是本窗口 Host 的写方。 */
export interface NativePluginSessionMetadataWriteWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

/**
 * Host 已复核的写授权。字段全部由 Host 从绑定、授权与用户手势推导，插件载荷里没有这些字段：
 * - `bindingId` / `generation`：回执记忆的键；换代后不再复用旧回执。
 * - `capabilities`：该绑定实际获得的会话写能力 ID，不是插件自报的列表。
 * - `sessionId`：用户当前操作的那一行，来自绑定作用域。
 * - `authorize`：复核绑定仍当前（安装/授权代次、附件、租约）；失败即抛出。
 * - `consumeUserGesture`：Host 接纳的一次性手势；缺失、抛错或非 true 都按没有手势处理。
 */
export interface NativePluginSessionMetadataWriteGrant {
  bindingId: string;
  generation: number;
  capabilities: readonly string[];
  sessionId: string;
  authorize(): void;
  consumeUserGesture(): boolean | Promise<boolean>;
}

/** 一次写入的绑定：`bindingId` 是适配器的回执记忆键，`workspaceKey` 是作用域的唯一口径。 */
export interface NativePluginSessionMetadataWriteBinding {
  bindingId: string;
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  grant: NativePluginSessionMetadataWriteGrant;
}

/**
 * 写回执里的会话投影：与列表帧的单条元数据同形（`zcodeNativePluginSessionSummarySchema`），
 * 因此不含工作区路径、身份键、正文，也不含只在列表成员关系里出现的置顶/归档标记。
 */
export interface NativePluginSessionMetadataWriteSession {
  sessionId: string;
  title: string;
  titleRevision?: number;
  unreadAt?: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * 一次写入的结果。`unavailable` 表示这次请求不可交付（未装配、远端、写前撤权或换代，**未进入领域**）；
 * `unknown` 表示已经派发、但这一次无法确认终态（写后失效、回执越界或重放交付失败），两种情况都不能
 * 当成提交成功或失败。`deleted`/`conflict`/`failed` 只由 `session.deleteArchived` 产生，携带**删除
 * 投影**而不是会话元数据（见 `nativePluginSessionDeletionOutcome.ts`）。
 */
export type NativePluginSessionMetadataWriteOutcome =
  | { status: "unavailable" }
  | {
      status: "ok" | "stale";
      retryable: boolean;
      session: NativePluginSessionMetadataWriteSession;
    }
  | { status: "rejected" | "failed"; retryable: boolean; code: PluginTaskMetadataErrorCode }
  | { status: "unknown"; retryable: boolean }
  | NativePluginSessionDeletionOutcome;

/** 私有写派发端口：`workspace`/`grant` 由 Host 解析，`input` 是原样的插件载荷。 */
export type NativePluginSessionMetadataWriteReader = (call: {
  workspace: NativePluginSessionMetadataWriteWorkspace;
  action: string;
  input: unknown;
  commandId: string;
  grant: NativePluginSessionMetadataWriteGrant;
}) => Promise<NativePluginSessionMetadataWriteOutcome>;

function isLocalWorkspace(workspace: NativePluginSessionMetadataWriteWorkspace): boolean {
  // 空串按无远端会话处理，与其它远端判定一致；非空就是不属本窗口 Host 的写方。
  return (
    !workspace.remoteSessionId && !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
  );
}

function isSessionMetadataWriteAction(
  action: string,
): action is NativePluginSessionMetadataWriteAction {
  return (NATIVE_PLUGIN_SESSION_METADATA_WRITE_ACTIONS as readonly string[]).includes(action);
}

function toWriteSession(
  session: PluginTaskMetadataSession,
): NativePluginSessionMetadataWriteSession {
  return {
    createdAt: session.createdAt,
    sessionId: session.sessionId,
    title: session.title,
    ...(session.titleRevision === undefined ? {} : { titleRevision: session.titleRevision }),
    updatedAt: session.updatedAt,
    ...(session.unreadAt === undefined ? {} : { unreadAt: session.unreadAt }),
  };
}

/** 载荷/目标校验失败只发生在领域调用之前：回执如实报 rejected，不诱导调用方重试。 */
const REJECTED_BEFORE_DOMAIN: ReadonlySet<PluginTaskMetadataErrorCode> = new Set([
  "invalid-input",
  "invalid-target",
]);

/**
 * 适配器回执 → 有界写回执：只取领域确认后的会话元数据，其余按领域失败回答。
 * 置顶/归档的 `pinned`/`archived` 是列表成员关系，不进回执（列表刷新由领域事件驱动）。
 */
function toOutcome(
  result: PluginTaskMetadataResult,
  action: NativePluginSessionMetadataWriteAction,
  sessionId: string,
): NativePluginSessionMetadataWriteOutcome {
  if (action === "session.deleteArchived") {
    // 未进入领域就没有可重发的删除：帧口径固定 `retryable: false`。
    if (result.status === "rejected") {
      return { code: result.code ?? "task-service-failed", retryable: false, status: "rejected" };
    }
    return toNativePluginSessionDeletionOutcome(result, sessionId);
  }
  const retryable = result.retryable;
  if (result.status === "ok" || result.status === "stale") {
    // 领域没给确认后的 meta 就不算提交成功：不伪造本地乐观值。
    if (!result.session) return { code: "task-service-failed", retryable, status: "failed" };
    return {
      retryable,
      session: toWriteSession(result.session),
      status: result.status,
    };
  }
  const code = result.code ?? "task-service-failed";
  // 适配器把写前载荷校验报成 failed。帧返回 rejected，避免误导调用方重试。
  const rejected =
    result.status === "rejected" || (result.status === "failed" && REJECTED_BEFORE_DOMAIN.has(code));
  return { code, retryable, status: rejected ? "rejected" : "failed" };
}

/**
 * 写路径的 owner 端口：把「绑定仍当前 + 作用域恰是选中会话」接到适配器的复核点上。
 *
 * 与只读帧的 owner 不同，这里 `commit` 是合法的；作用域必须逐字段等于绑定的工作区与会话，
 * 因此即便调用方给出别的目标也写不到别的会话或工作区。
 *
 * `onDispatch` 在「领域写即将开始」时回调（`write` 之前与重放交付之前）：调用方用它把写前失败
 * 与写后失败分开，不把一个已经派发过的请求当成「没跑」。
 */
export function createNativePluginSessionMetadataWriteOwner(
  onDispatch?: (binding: NativePluginSessionMetadataWriteBinding) => void,
): PluginTaskMetadataOwnerPort<NativePluginSessionMetadataWriteBinding> {
  const assertScope = (
    binding: NativePluginSessionMetadataWriteBinding,
    scope?: PluginTaskMetadataScope,
  ): void => {
    // 先复核附件/工作区绑定：换代的附件既不写也不交付，顺序与其它私有帧一致。
    binding.grant.authorize();
    if (!scope) return;
    if (
      scope.kind !== "session" ||
      scope.sessionId !== binding.grant.sessionId ||
      scope.workspaceKey !== binding.workspaceKey
    ) {
      throw new Error("Selected-session metadata write scope is outside the bound session");
    }
  };

  return {
    authorize(binding, scope) {
      assertScope(binding, scope);
      return true;
    },
    async commit(binding, input) {
      assertScope(binding, input.scope);
      const prepared = await input.prepare();
      // 预处理期间可能换权或换代：写之前再复核一次，不让迟到结果落进领域。
      assertScope(binding, input.scope);
      // 从这行开始算已派发：之后即使回调抛错，也不能对外宣布「没跑」。
      onDispatch?.(binding);
      return input.write(prepared);
    },
    async deliver(binding, input) {
      // 重放回执也要走同一套复核：撤权后不得用记忆里的旧回执回答。
      assertScope(binding, input.scope);
      // 能走到重放就说明领域写已经发生过，交付失败同样不是「没跑」。
      onDispatch?.(binding);
      const produced = await input.produce();
      assertScope(binding, input.scope);
      return produced;
    },
  };
}

interface CachedWriteBridge {
  tasks: PluginTaskMetadataTaskPort;
  bridge: PluginTaskMetadataBridge<NativePluginSessionMetadataWriteBinding>;
}

/**
 * 私有写派发：`resolveTasks` 取会话元数据的唯一所有者（服务集合里的 `IZCodeTaskService`）。
 * 装配完成前回答不可用，不伪造成功。回执记忆按绑定 + 代次分开保存，超出上限按最早淘汰。
 */
export function createNativePluginSessionMetadataWriteDispatcher(input: {
  resolveTasks(): PluginTaskMetadataTaskPort | undefined;
  maxRememberedCommands?: number;
  maxBindings?: number;
}): NativePluginSessionMetadataWriteReader {
  const maxBindings = input.maxBindings ?? NATIVE_PLUGIN_SESSION_METADATA_WRITE_MAX_BINDINGS;
  // 每条请求的绑定对象只活一次：把「已派发」记在它身上，不引入共享可变状态。
  const dispatched = new WeakSet<NativePluginSessionMetadataWriteBinding>();
  const owner = createNativePluginSessionMetadataWriteOwner((binding) => {
    dispatched.add(binding);
  });
  const bridges = new Map<string, CachedWriteBridge>();

  function bridgeFor(
    tasks: PluginTaskMetadataTaskPort,
    binding: NativePluginSessionMetadataWriteBinding,
  ): PluginTaskMetadataBridge<NativePluginSessionMetadataWriteBinding> {
    const key = `${binding.grant.bindingId}@${binding.grant.generation}`;
    const cached = bridges.get(key);
    // 领域所有者换实例时不复用旧适配器：宁可重新执行，也不拿旧端口回答。
    if (cached && cached.tasks === tasks) return cached.bridge;
    if (cached) bridges.delete(key);
    if (bridges.size >= maxBindings) {
      const oldest = bridges.keys().next();
      if (!oldest.done) bridges.delete(oldest.value);
    }
    const bridge = createPluginSessionMetadataBridge<NativePluginSessionMetadataWriteBinding>({
      owner,
      tasks,
      ...(input.maxRememberedCommands === undefined
        ? {}
        : { maxRememberedCommands: input.maxRememberedCommands }),
    });
    bridges.set(key, { bridge, tasks });
    return bridge;
  }

  return async (call) => {
    const tasks = input.resolveTasks();
    if (!tasks || !isLocalWorkspace(call.workspace)) return { status: "unavailable" };
    const action = call.action;
    if (!isSessionMetadataWriteAction(action)) {
      return { code: "plugin_capability_unsupported", retryable: false, status: "rejected" };
    }
    if (!call.commandId?.trim()) {
      return { code: "invalid-input", retryable: false, status: "rejected" };
    }
    const capability = NATIVE_PLUGIN_SESSION_METADATA_WRITE_CAPABILITIES[action];
    if (!call.grant.capabilities.includes(capability)) {
      return { code: "plugin_capability_unsupported", retryable: false, status: "rejected" };
    }

    const workspaceIdentity = call.workspace.workspaceIdentity?.trim();
    const binding: NativePluginSessionMetadataWriteBinding = {
      bindingId: `${call.grant.bindingId}@${call.grant.generation}`,
      grant: call.grant,
      workspaceKey: resolveWorkspaceKey(call.workspace),
      workspacePath: call.workspace.workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    };

    // 预复核在接纳手势之前：换代的附件不消耗用户手势，也不进入领域写。
    try {
      call.grant.authorize();
    } catch {
      return { status: "unavailable" };
    }

    let result: PluginTaskMetadataResult;
    try {
      result = await bridgeFor(tasks, binding).run(binding, {
        action,
        commandId: call.commandId,
        consumeUserGesture: () => call.grant.consumeUserGesture(),
        input: call.input,
        // 目标只取绑定：插件载荷里的会话/工作区字段不参与寻址。
        target: {
          sessionId: call.grant.sessionId,
          workspacePath: binding.workspacePath,
          ...(binding.workspaceIdentity ? { workspaceIdentity: binding.workspaceIdentity } : {}),
        },
      });
    } catch {
      // owner 端口抛错：写前复核失败（撤权、租约丢失、附件换代）未进入领域，按不可用结束；
      // 已派发之后才失败就不能再声称「没跑」，交付有界 unknown。
      return dispatched.has(binding)
        ? { retryable: false, status: "unknown" }
        : { status: "unavailable" };
    }

    // 交付前复核：写完之后撤权/换代，这次结果不得交给插件。
    try {
      call.grant.authorize();
    } catch {
      return dispatched.has(binding)
        ? { retryable: false, status: "unknown" }
        : { status: "unavailable" };
    }
    return toOutcome(result, action, call.grant.sessionId);
  };
}

/**
 * 这条帧的 Host 侧端口：只有领域单写派发（`createNativePluginSessionMetadataWriteDispatcher`）。
 *
 * 授权状态不在这里：能力由动作派生，目标由 CLI 冻结后随帧给出，Host 只复核托管客户端、工作区与
 * 领域自身的会话归属。没有环境授权来源——不按「当前选中行」推断目标，也不把 CLI 自报的绑定当授权。
 */
export interface NativePluginSessionMetadataWritePort {
  write: NativePluginSessionMetadataWriteReader;
}

export type NativePluginSessionMetadataWriteFailureReason =
  | "invalid-params"
  | "untrusted-client"
  | "workspace-mismatch"
  | "invalid-view"
  | "write-failed"
  | "respond-failed";

export interface NativePluginSessionMetadataWriteFailure {
  readonly reason: NativePluginSessionMetadataWriteFailureReason;
  readonly error?: unknown;
}

const UNAVAILABLE_WRITE_RESULT: ZCodeNativePluginSessionMetadataWriteFrameResult = {
  status: "unavailable",
};

/** 已派发、但这一次拿不到终态：不交付会话数据，也不谎称「没跑」。 */
const UNKNOWN_WRITE_RESULT: ZCodeNativePluginSessionMetadataWriteFrameResult = {
  retryable: false,
  status: "unknown",
};

/** 领域确有过一次派发、并带回执的终态：交付前都要再复核一次托管绑定。 */
const RECEIPT_STATUSES: ReadonlySet<string> = new Set(["ok", "stale", "deleted", "conflict"]);

/** identity（按 `workspaceIdentity?.trim() || workspacePath` 的键口径）与路径都必须精确一致。 */
function isSameWorkspace(
  a: NativePluginSessionMetadataWriteWorkspace,
  b: NativePluginSessionMetadataWriteWorkspace,
): boolean {
  return (
    a.workspacePath === b.workspacePath &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

/**
 * 私有 stdio `nativePlugin/writeSessionMetadata` 的 Host 侧应答（OpenSpec 3.2 的单会话写帧）。
 *
 * 窗口 Host 是唯一能写的一方：只有本窗口托管的**主** stdio 客户端、非远端工作区、且帧里的
 * identity/path 与 Host 已连接的工作区完全一致时才写入。写入目标始终取 Host 侧托管工作区与 Host 侧
 * 由 CLI 冻结的会话，帧里的路径只用于比对，插件不能用载荷把写入扩到别的会话或工作区。
 *
 * 一次请求只派发一次：`commandId` 原样透传给适配器的回执记忆（同一 `commandId` 不重写领域），
 * 不重试、不补发第二帧。互斥的结束方式：`unavailable`（未派发、不可交付）、`rejected`（写前
 * 拒绝）、`failed`（领域失败）、`ok`/`stale`（有界回执）、`deleted`/`conflict`（删除已归档的
 * 严格删除结果，带 `deletion` 而不带会话元数据）与 `unknown`（已派发、终态不明）；写后失效
 * 不回执会话数据，只回有界 `unknown`。交付前用共享帧契约（两支的严格并集）复验一次，越界回执或
 * 发送失败都只结束这一次请求。
 */
export async function respondToNativePluginSessionMetadataWriteRequest(input: {
  client: Pick<ZCodeProtocolClient, "respond" | "transportKind">;
  requestId: ZCodeProtocolRequestId;
  params: unknown;
  /** Host 装配时绑定的工作区（`wireClient` 的那一份）。 */
  workspace: NativePluginSessionMetadataWriteWorkspace;
  /**
   * 调用时复核：该 client 仍是本工作区的 Host 托管主客户端且未释放，
   * 返回该入口当前的有效工作区。缺省即不信任。
   */
  resolveManagedWorkspace?(): NativePluginSessionMetadataWriteWorkspace | undefined;
  /** 缺省即本 Host 不接这条写帧（独立 CLI、standalone server、远端/SSH），一律不可用。 */
  write?: NativePluginSessionMetadataWritePort;
  onFailure?(failure: NativePluginSessionMetadataWriteFailure): void;
}): Promise<void> {
  const { client, onFailure, requestId } = input;

  // 响应不可追回：发送失败只记原因，绝不再补第二个响应（也不会升级成 error response）。
  const respond = async (
    result: ZCodeNativePluginSessionMetadataWriteFrameResult,
  ): Promise<void> => {
    try {
      await client.respond(requestId, result);
    } catch (error) {
      onFailure?.({ error, reason: "respond-failed" });
    }
  };

  // 严格帧：形状不对就不写，也不回显是哪个字段不合法。
  const params = zcodeNativePluginSessionMetadataWriteParamsSchema.safeParse(input.params);
  if (!params.success) {
    onFailure?.({ reason: "invalid-params" });
    await respond(UNAVAILABLE_WRITE_RESULT);
    return;
  }

  const port = input.write;
  const managed = input.resolveManagedWorkspace?.();
  if (
    client.transportKind !== "stdio" ||
    !port ||
    !managed ||
    !isLocalWorkspace(input.workspace) ||
    !isSameWorkspace(managed, input.workspace)
  ) {
    onFailure?.({ reason: "untrusted-client" });
    await respond(UNAVAILABLE_WRITE_RESULT);
    return;
  }

  if (!isSameWorkspace(managed, params.data.workspace)) {
    onFailure?.({ reason: "workspace-mismatch" });
    await respond(UNAVAILABLE_WRITE_RESULT);
    return;
  }

  const authorize = (): void => {
    const current = input.resolveManagedWorkspace?.();
    if (!current || !isLocalWorkspace(current) || !isSameWorkspace(current, managed)) {
      throw new Error("Native plugin session metadata write binding is no longer current");
    }
  };

  // 预复核在接纳手势之前：换代的附件不消耗用户手势，也不进入领域写。
  try {
    authorize();
  } catch (error) {
    onFailure?.({ error, reason: "write-failed" });
    await respond(UNAVAILABLE_WRITE_RESULT);
    return;
  }

  // 授权只由 Host 派生：能力取动作→授权 ID 的常量映射，目标取 CLI 冻结的会话。
  let gestureAccepted = false;
  const grant: NativePluginSessionMetadataWriteGrant = {
    authorize,
    bindingId: params.data.binding.bindingId,
    capabilities: [NATIVE_PLUGIN_SESSION_METADATA_WRITE_CAPABILITIES[params.data.action]],
    // 一次请求只接纳一次手势闩：CLI 已在副作用之前消费 commandId，Host 不重复推断用户是否点过，
    // 也不把这条闩当成验证过的真实点击（渲染器接纳点仍未接入，见切面文档）。
    consumeUserGesture: () => {
      if (gestureAccepted) return false;
      gestureAccepted = true;
      return true;
    },
    generation: params.data.binding.generation,
    sessionId: params.data.sessionId,
  };

  let written: unknown;
  try {
    written = await port.write({
      workspace: managed,
      action: params.data.action,
      input: params.data.input,
      // 同一手势的重发沿用同一 commandId：这里不派生第二种 ID，否则适配器无法识别重放。
      commandId: params.data.commandId,
      grant,
    });
  } catch (error) {
    // 端口抛出：这里无法证明领域没跑（写帧本身不承诺未派发），只能回有界 unknown。
    onFailure?.({ error, reason: "write-failed" });
    await respond(UNKNOWN_WRITE_RESULT);
    return;
  }

  // 帧契约是最后一道边界：越界回执不把内部形状透给插件；这时写已经派发过，只能回 unknown。
  const parsed = zcodeNativePluginSessionMetadataWriteFrameResultSchema.safeParse(written);
  if (!parsed.success) {
    onFailure?.({ reason: "invalid-view" });
    await respond(UNKNOWN_WRITE_RESULT);
    return;
  }
  // 带回执（元数据或删除投影）的结果要在交付前再复核一次托管绑定：写完之后撤权、断开或换代就不交付数据。
  if (RECEIPT_STATUSES.has(parsed.data.status)) {
    try {
      authorize();
    } catch (error) {
      onFailure?.({ error, reason: "write-failed" });
      await respond(UNKNOWN_WRITE_RESULT);
      return;
    }
  }
  await respond(parsed.data);
}
