// OpenSpec `add-native-plugin-platform` 3.3「Session history and search」的有界历史更新通知（owner 侧）。
//
// 只做一件事：CLI Host 在一个**活会话**的历史已提交变化时，把一格只有序号的有界失效交给
// 「同一附件、同一当前会话、同一装配」上的已授权订阅。
// - 通知里只有 `{ sequence, revision }`：没有会话、条目、正文、游标、分支或路径；插件收到后
//   自行用既有 `session.read` 重新查询，可见性与游标语义仍归 `plugin-session-history.ts`。
// - 只有活会话有序号空间：`activeSession` 缺席即冷会话——不建订阅、不碰授权端口、不读存储、
//   不启动 Agent，也不退化去轮询会话表。
// - 身份只来自 `NativePluginBinding`：目标是当前契约的 `session.read`，作用域是带会话与工作区的
//   `session`；订阅时与每次交付前各复核一次（附件代次、owner 租约、安装代次、装配与撤权）。
// - 背压沿用既有事件租约口径：一格在途 + 一格最新待发，显式 ACK 才发下一格。
// - 断档只有一种恢复方式：重新查询。这里没有重放缓冲，也不补发错过的格。
import { getPluginUiCapability, type SessionId } from "@picode/contracts";
import type { NativePluginBinding } from "@picode/pi-host";
import {
  NATIVE_PLUGIN_HISTORY_CAPABILITY_ID,
  NativePluginHistoryDispatchError,
} from "./native-plugin-history-dispatch.js";

/** 宿主的授权端口：`NativePluginAuthority` 的结构已直接满足它。 */
export interface NativePluginHistoryUpdateAuthority {
  /** 既有 `NativePluginAuthority.verifyBinding`：签发、安装代次、附件、租约与撤权。 */
  verifyBinding(binding: NativePluginBinding): unknown;
}

/** 活会话的当前事实：只有工作区 key，没有正文。 */
export interface NativePluginHistoryUpdateActiveSession {
  /** `workspaceIdentity?.trim() || workspacePath`：由装配方按唯一表达式给出。 */
  readonly workspaceKey: string;
}

/** 一格失效：只有订阅内帧号与会话历史序号。 */
export interface NativePluginHistoryUpdateDelivery {
  /** 本订阅内的连续帧号（从 1 起），只用于 ACK 配对。 */
  readonly sequence: number;
  /** 该会话已提交历史的失效序号（单调前进，跳号表示中间已合并）。 */
  readonly revision: number;
}

/** 一次已授权的订阅租约。 */
export interface NativePluginHistoryUpdateSubscription {
  /** 本订阅已看到的最新序号：创建时等于当时序号，每次交付推进。 */
  readonly revision: number;
  readonly closed: boolean;
  /** 需要先重新查询：重连序号不连续，或活会话已经换代。 */
  readonly requery: boolean;
  /** 确认在途帧；只有当前在途序号有效，其余不释放槽位。 */
  ack(sequence: number): boolean;
  /** 幂等释放；之后不再交付。 */
  release(): void;
}

export interface NativePluginHistoryUpdateSubscribeInput {
  /** Host 装配阶段签发的绑定：本订阅唯一接受的身份来源。 */
  readonly binding: NativePluginBinding;
  /** 交付一格失效。返回 `false` 或抛错表示接收端已不可用。 */
  readonly deliver: (delivery: NativePluginHistoryUpdateDelivery) => boolean | void;
  /** 订阅结束时归还接收端租约。 */
  readonly onClose?: () => void;
  /**
   * 该客户端上次看到的序号（重连时回填）。缺席表示新订阅，不判定断档；
   * 与当前序号不相等（含不可信取值）按断档处理，只要求重新查询。
   */
  readonly observedRevision?: number;
}

export interface NativePluginHistoryUpdatePublisherOptions {
  readonly authority: NativePluginHistoryUpdateAuthority;
  /**
   * 该会话此刻是否是本 Host 的活会话；缺席即冷会话。
   * 装配方只回活动记录，不在这里读存储，也不启动 Agent。
   */
  readonly activeSession: (sessionId: string) => NativePluginHistoryUpdateActiveSession | undefined;
}

interface SubscriptionState {
  readonly binding: NativePluginBinding;
  readonly deliver: NativePluginHistoryUpdateSubscribeInput["deliver"];
  readonly onClose: NativePluginHistoryUpdateSubscribeInput["onClose"];
  readonly sessionId: string;
  readonly requery: boolean;
  /** 已看到的最新序号。 */
  revision: number;
  /** 已交付的帧数。 */
  sequence: number;
  inFlight: number | undefined;
  pending: number | undefined;
  closed: boolean;
}

const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER;

/**
 * 有界历史更新通知的 owner。序号空间、订阅租约与背压都只在这里，不复制到桌面 Main、
 * 渲染器或插件进程；宿主退出或装配换代时由 `dispose()` 一起结束。
 */
export class NativePluginHistoryUpdatePublisher {
  private readonly authority: NativePluginHistoryUpdateAuthority;
  private readonly activeSession: (
    sessionId: string,
  ) => NativePluginHistoryUpdateActiveSession | undefined;
  /** 每个活会话已提交失效的序号；会话结束即丢弃（下次变活是新的序号空间）。 */
  private readonly revisions = new Map<string, number>();
  private readonly subscriptions = new Map<string, Set<SubscriptionState>>();
  private disposed = false;

  constructor(options: NativePluginHistoryUpdatePublisherOptions) {
    this.authority = options.authority;
    this.activeSession = options.activeSession;
  }

  /**
   * 已提交的历史变化：只有活会话前进一格。
   * 冷会话顺手结束该会话的序号空间与订阅——不读历史、不建立状态、不交付。
   */
  publish(sessionId: string): boolean {
    if (this.disposed) return false;
    if (!this.activeSession(sessionId)) {
      this.close(sessionId);
      return false;
    }
    const revision = this.revision(sessionId) + 1;
    this.revisions.set(sessionId, revision);
    const keyed = this.subscriptions.get(sessionId);
    if (!keyed) return true;
    // 交付可能结束当前这一格（撤权、接收端已不可用）；Set 迭代中删除当前元素是安全的。
    for (const state of keyed) this.flush(state, revision);
    return true;
  }

  /** 该会话当前的失效序号；没有序号空间（冷会话或已结束）时为 `0`。 */
  revision(sessionId: string): number {
    return this.revisions.get(sessionId) ?? 0;
  }

  /**
   * 为一个已签发的绑定建立订阅。
   *
   * 顺序：目标/作用域 → 活会话 → 工作区核对 → 订阅时复核 → 租约。冷会话返回 `undefined`
   * （没有租约，也不调用授权端口）；其余门禁失败按读适配器的错误结束。
   */
  subscribe(
    input: NativePluginHistoryUpdateSubscribeInput,
  ): NativePluginHistoryUpdateSubscription | undefined {
    if (this.disposed) return undefined;
    const scope = boundHistoryScope(input.binding);
    const sessionId = scope.sessionId;
    const session = this.activeSession(sessionId);
    // 冷会话：没有 owner 租约与投影行，因此没有序号空间，也不启动任何运行时。
    if (!session) return undefined;
    if (session.workspaceKey.trim() !== scope.workspaceKey) {
      throw new NativePluginHistoryDispatchError(
        "history_workspace_mismatch",
        `Active session is outside the bound workspace: ${sessionId}`,
      );
    }
    // 订阅时复核：撤权、重装、附件换代或装配换代都不建立租约。
    this.authority.verifyBinding(input.binding);
    const revision = this.revision(sessionId);
    const state: SubscriptionState = {
      binding: input.binding,
      closed: false,
      deliver: input.deliver,
      onClose: input.onClose,
      inFlight: undefined,
      pending: undefined,
      requery: requiresRequery(input.observedRevision, revision),
      revision,
      sequence: 0,
      sessionId,
    };
    let keyed = this.subscriptions.get(sessionId);
    if (!keyed) {
      keyed = new Set();
      this.subscriptions.set(sessionId, keyed);
    }
    keyed.add(state);
    return {
      ack: (sequence) => this.ack(state, sequence),
      get closed() {
        return state.closed;
      },
      get requery() {
        return state.requery;
      },
      get revision() {
        return state.revision;
      },
      release: () => this.closeState(state),
    };
  }

  /** 会话结束/变冷：丢弃序号并关闭该会话全部订阅。幂等。 */
  close(sessionId: string): void {
    this.revisions.delete(sessionId);
    const keyed = this.subscriptions.get(sessionId);
    if (!keyed) return;
    // 先摘掉整份集合再逐个结束：closeState 只标记自己那一格，迭代期间没有其它写入。
    this.subscriptions.delete(sessionId);
    for (const state of keyed) this.closeState(state);
  }

  /** 装配换代/宿主退出：关闭全部订阅，之后不再签发租约。 */
  dispose(): void {
    this.disposed = true;
    for (const sessionId of Array.from(this.subscriptions.keys())) this.close(sessionId);
    this.revisions.clear();
  }

  private ack(state: SubscriptionState, sequence: number): boolean {
    if (state.closed || state.inFlight === undefined || state.inFlight !== sequence) return false;
    state.inFlight = undefined;
    const pending = state.pending;
    state.pending = undefined;
    if (pending !== undefined) this.flush(state, pending);
    return true;
  }

  /**
   * 一格在途 + 一格待发：在途未 ACK 时新的失效只覆盖待发那一格（合并），不排队、不重发。
   * 交付前复核同一条绑定，失败即关闭订阅且不交付这一格。
   */
  private flush(state: SubscriptionState, revision: number): void {
    if (state.closed) return;
    if (state.inFlight !== undefined) {
      state.pending = revision;
      return;
    }
    try {
      this.authority.verifyBinding(state.binding);
    } catch {
      // 撤权/换代：不交付，也不把授权异常文本回传给插件。
      this.closeState(state);
      return;
    }
    if (state.sequence >= MAX_SEQUENCE) {
      this.closeState(state);
      return;
    }
    state.sequence += 1;
    state.inFlight = state.sequence;
    state.revision = revision;
    try {
      if (state.deliver({ revision, sequence: state.sequence }) === false) this.closeState(state);
    } catch {
      // 接收端抛错只结束自己的订阅；其它订阅继续交付。
      this.closeState(state);
    }
  }

  private closeState(state: SubscriptionState): void {
    if (state.closed) return;
    state.closed = true;
    state.inFlight = undefined;
    state.pending = undefined;
    const keyed = this.subscriptions.get(state.sessionId);
    keyed?.delete(state);
    if (keyed?.size === 0) this.subscriptions.delete(state.sessionId);
    // 先摘除 owner 状态，再释放 runner；runner 的关闭回调可能同步归还这一份订阅。
    state.onClose?.();
  }
}

/**
 * 绑定的目标会话与工作区。只接受当前契约的 `session.read` 与带会话/工作区的 `session`
 * 作用域：`session.read` 之外的绑定、legacy kind、工作区级或资源级作用域都不建立订阅。
 * 门禁与读适配器共用同一组错误（`NativePluginHistoryDispatchError`），不新增第二套 code。
 */
function boundHistoryScope(binding: NativePluginBinding): {
  sessionId: SessionId;
  workspaceKey: string;
} {
  const capability = getPluginUiCapability(NATIVE_PLUGIN_HISTORY_CAPABILITY_ID);
  if (!capability) {
    throw new NativePluginHistoryDispatchError(
      "history_capability_invalid",
      `Published plugin capability is unavailable: ${NATIVE_PLUGIN_HISTORY_CAPABILITY_ID}`,
    );
  }
  if (
    binding.target.family !== "capability" ||
    binding.target.id !== capability.id ||
    binding.target.version !== capability.contractVersion
  ) {
    throw new NativePluginHistoryDispatchError(
      "history_capability_invalid",
      `Plugin binding does not target the published ${capability.id} contract: ${binding.pluginId}`,
    );
  }
  const scope = binding.scope;
  const sessionId = scope.sessionId?.trim();
  const workspaceKey = scope.workspaceKey?.trim();
  if (scope.kind !== "session" || !sessionId || !workspaceKey) {
    throw new NativePluginHistoryDispatchError(
      "history_scope_invalid",
      `Plugin history subscription is not a session scope with a workspace: ${binding.pluginId}`,
    );
  }
  return { sessionId: sessionId as SessionId, workspaceKey };
}

/**
 * 断档判定：只有「与当前序号相等」才表示没错过什么。
 * 其余（更小、更大、负数、小数、超安全整数）一律要求重新查询——owner 没有重放缓冲，
 * 也不把来自不同活会话代次的序号当成同一条链。
 */
function requiresRequery(observedRevision: number | undefined, current: number): boolean {
  if (observedRevision === undefined) return false;
  if (!Number.isSafeInteger(observedRevision) || observedRevision < 0) return true;
  return observedRevision !== current;
}
