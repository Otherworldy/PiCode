import {
  ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT,
  type ZCodeNativePluginWorkspaceChangeEvent,
} from "@picode/shared";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IFileWatcherService } from "./fileWatcher.js";

/**
 * 原生插件工作区变更监听的有界投影（OpenSpec 4.3 的「监听」切面）。
 *
 * 复用既有 `IFileWatcherService`：每个授权实例一份递归工作区 watcher，把它的工作区级事件折成一个
 * **单槽闩锁**——不看 `changedPath`、不留队列、不留历史，所以一次交付不带任何路径或文件内容，
 * 连续改动也只留一格。交付的形状是「变过」，插件据此自行重读有界视图。
 *
 * 语义边界：
 * - 一个实例一份订阅：重复订阅幂等（并发订阅也只会打开一个 watcher），换工作区才换订阅；
 * - 停等接收一次一份：同一订阅同时只允许一次 `receive`，第二次按 busy 拒绝而不排队；
 * - 释放先于交付：`release`、实例换工作区或宿主释放都关闭 watcher 并结束在途接收，之后不再有任何
 *   交付；另一个实例永远拿不到这份订阅的事件（订阅表按实例持有，没有按路径共享）。
 *
 * 投影不持有协议类型：`receive` 只说「有失效 / 没有 / 已结束」，帧状态由调用方映射。
 */

/** 递归监听工作区时跳过的目录：与工作区级 Git 自动刷新（`useGitAutoRefresh`）同一口径。 */
const IGNORED_DIRECTORY_NAMES = ["node_modules"] as const;

/** 一次停等接收的结局。 */
export type WorkspaceChangeReceive =
  /** 合并后的一次失效：只给该订阅的序号，没有路径、文件名或内容。 */
  | { readonly kind: "changed"; readonly revision: number }
  /** 停等窗口内没有变化；订阅仍然有效。 */
  | { readonly kind: "idle" }
  /** 该订阅已经结束（已释放、已换工作区或宿主释放）。 */
  | { readonly kind: "released" }
  /** 同一订阅已经有一次接收在等待：不排队、不改动在途的那一次。 */
  | { readonly kind: "busy" };

export interface WorkspaceChangeSubscription {
  /** Host 签发的订阅编号：本 Host 内递增，不含路径或工作区信息。 */
  readonly subscriptionId: string;
  /** 该订阅观察的事件（`workspace.changed` 或某一个领域变更事件）。 */
  readonly event: ZCodeNativePluginWorkspaceChangeEvent;
  /** 该订阅绑定的工作区 key（`workspaceIdentity?.trim() || workspacePath`）。 */
  readonly workspaceKey: string;
  /**
   * 停等接收：有闩锁的失效立刻返回，否则最多等 `holdMs` 毫秒。
   * 释放会立即结束等待（返回 `released`），不会让调用方等到窗口到期。
   */
  receive(holdMs: number): Promise<WorkspaceChangeReceive>;
  /** 结束订阅：关闭 watcher、清空闩锁、结束在途接收。幂等。 */
  release(): void;
}

/**
 * 领域提交源：待办与自动化的窄提交信号（`packages/services/src/workspaceTaskChange.ts`）就是
 * 这个形状。只按工作区键投递一次提交，不交付行内容，也不保存状态。
 */
export interface WorkspaceChangeFeed {
  onDidChange(workspaceKey: string, listener: (change: { revision: number }) => void): () => void;
}

export interface WorkspaceChangeObservation {
  /**
   * 为授权实例开一份订阅（幂等）。同一实例、同一事件换工作区时先释放旧订阅。
   * `workspacePath` 必须是 Host 侧的托管路径；watcher 打开失败，或该事件没有已注册的提交源时
   * 返回 `undefined`（不建立订阅，也不伪造空订阅）。
   */
  subscribe(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    instance: object;
    event?: ZCodeNativePluginWorkspaceChangeEvent;
  }): Promise<WorkspaceChangeSubscription | undefined>;
  /** 按实例释放（stdio client 关闭、端口收起）。`event` 缺省即释放该实例的全部事件。 */
  release(instance: object, event?: ZCodeNativePluginWorkspaceChangeEvent): void;
  /** 按实例取当前订阅（没有则为 `undefined`）：用于复核帧里的订阅编号。 */
  current(
    instance: object,
    event?: ZCodeNativePluginWorkspaceChangeEvent,
  ): WorkspaceChangeSubscription | undefined;
  /** 该事件当前是否有提交源。缺省即不可用：调用方应答 `unavailable`，不建立订阅。 */
  supports(event: ZCodeNativePluginWorkspaceChangeEvent): boolean;
  /** 释放全部订阅（宿主退出）。 */
  dispose(): void;
}

/** 停等槽：只保存一次接收的结算函数，没有队列。 */
interface Waiter {
  settle(result: WorkspaceChangeReceive): void;
}

interface SubscriptionState extends WorkspaceChangeSubscription {
  readonly instance: object;
  readonly workspacePath: string;
  /** 结束这一份订阅的来源：watcher 解绑或领域提交源退订；两者都不留定时器。 */
  detach(): void;
  /** 该订阅已观察到的失效总数：每次来源通知前进一格。 */
  revision: number;
  /** 单槽闩锁：没有停等接收时只留最新一格，新的失效直接覆盖它（即合并）。 */
  latched: number | undefined;
  waiter: Waiter | undefined;
  released: boolean;
}

function workspaceKeyOf(workspacePath: string, workspaceIdentity?: string): string {
  return workspaceIdentity?.trim() || workspacePath;
}

/** 每个实例、每个事件各一份订阅：文件失效不会冒充领域提交，反之亦然。 */
type InstanceSubscriptions = Map<string, SubscriptionState>;

export function createWorkspaceChangeObservation(options: {
  watcher: Pick<IFileWatcherService, "watch" | "unwatch" | "onDynamicChange">;
  /**
   * 领域提交源（OpenSpec 4.4）。装配点只在**真实所有者**存在时返回对应事件；缺席即该事件不可用，
   * 观察层不会退化去轮询领域表，也不建立第二份快照。
   */
  feeds?: () =>
    | Partial<Record<ZCodeNativePluginWorkspaceChangeEvent, WorkspaceChangeFeed>>
    | undefined;
  logger?: ServiceLogger;
}): WorkspaceChangeObservation {
  const { watcher } = options;
  const log = options.logger ?? createServiceLogger("plugin-workspace-changes");
  const subscriptions = new Map<object, InstanceSubscriptions>();
  /** 在途订阅：同一实例同一事件并发订阅只打开一个来源，后来的调用拿同一份结果。 */
  const opening = new Map<object, Map<string, Promise<WorkspaceChangeSubscription | undefined>>>();
  /** 订阅编号只在本 Host 内递增：编号里不放工作区、路径或客户端信息。 */
  let nextSubscriptionId = 1;
  let disposed = false;

  function feedFor(event: ZCodeNativePluginWorkspaceChangeEvent): WorkspaceChangeFeed | undefined {
    if (event === ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT) return undefined;
    try {
      return options.feeds?.()?.[event];
    } catch (error) {
      // 装配点取源失败按不可用处理：不建立订阅，也不回退成轮询。
      log.debug(undefined, "原生插件领域变更源不可用", {
        event,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return undefined;
    }
  }

  function supports(event: ZCodeNativePluginWorkspaceChangeEvent): boolean {
    if (event === ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT) return true;
    return feedFor(event) !== undefined;
  }

  function stateOf(
    instance: object,
    event: ZCodeNativePluginWorkspaceChangeEvent,
  ): SubscriptionState | undefined {
    const keyed = subscriptions.get(instance);
    if (!keyed) return undefined;
    const state = keyed.get(event);
    return state && !state.released ? state : undefined;
  }

  function remember(state: SubscriptionState): void {
    let keyed = subscriptions.get(state.instance);
    if (!keyed) {
      keyed = new Map();
      subscriptions.set(state.instance, keyed);
    }
    // 同一实例、同一事件换工作区：旧订阅先结束，不能留下第二份来源。
    const previous = keyed.get(state.event);
    keyed.set(state.event, state);
    if (previous && previous !== state) releaseState(previous);
  }

  function forget(state: SubscriptionState): void {
    const keyed = subscriptions.get(state.instance);
    if (keyed?.get(state.event) !== state) return;
    keyed.delete(state.event);
    if (keyed.size === 0) subscriptions.delete(state.instance);
  }

  function settleWaiter(state: SubscriptionState, result: WorkspaceChangeReceive): void {
    const waiter = state.waiter;
    if (!waiter) return;
    waiter.settle(result);
  }

  function releaseState(state: SubscriptionState): void {
    if (state.released) return;
    state.released = true;
    state.latched = undefined;
    state.detach();
    settleWaiter(state, { kind: "released" });
    forget(state);
  }

  function noteChange(state: SubscriptionState): void {
    if (state.released) return;
    state.revision += 1;
    const waiter = state.waiter;
    if (waiter) {
      // 停等中的接收立刻交付这一次失效；期间到达的后续改动合并进闩锁。
      waiter.settle({ kind: "changed", revision: state.revision });
      return;
    }
    // 单槽闩锁：没有接收方时只留最新一格，一批改动不会放大成多次交付。
    state.latched = state.revision;
  }

function parkWaiter(state: SubscriptionState, holdMs: number): Promise<WorkspaceChangeReceive> {
    const boundedHoldMs = Number.isFinite(holdMs) ? Math.max(1, Math.floor(holdMs)) : 1;
    return new Promise<WorkspaceChangeReceive>((resolve) => {
      let settled = false;
      const settle = (result: WorkspaceChangeReceive): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (state.waiter === waiter) state.waiter = undefined;
        resolve(result);
      };
      const timer = setTimeout(() => settle({ kind: "idle" }), boundedHoldMs);
      const waiter: Waiter = { settle };
      state.waiter = waiter;
    });
  }

  function receive(state: SubscriptionState, holdMs: number): Promise<WorkspaceChangeReceive> {
    if (state.released) return Promise.resolve({ kind: "released" });
    // 同一订阅同时只允许一次接收：重复接收不改动在途那一次，也不排队。
    if (state.waiter) return Promise.resolve({ kind: "busy" });
    const latched = state.latched;
    if (latched !== undefined) {
      state.latched = undefined;
      return Promise.resolve({ kind: "changed", revision: latched });
    }
    return parkWaiter(state, holdMs);
  }

  async function open(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    instance: object;
    event: ZCodeNativePluginWorkspaceChangeEvent;
  }): Promise<WorkspaceChangeSubscription | undefined> {
    const workspaceKey = workspaceKeyOf(params.workspacePath, params.workspaceIdentity);
    const isFiles = params.event === ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT;
    const feed = isFiles ? undefined : feedFor(params.event);
    // 没有提交源的事件一律不可用：不降级成轮询，也不建立空订阅。
    if (!isFiles && !feed) return undefined;

    let watcherId: string | undefined;
    if (isFiles) {
      try {
        // 工作区级信号：递归监听，只看「变过」，因此不携带、也不使用具体路径。
        ({ id: watcherId } = await watcher.watch({
          path: params.workspacePath,
          recursive: true,
          ignoreDirectoryNames: [...IGNORED_DIRECTORY_NAMES],
        }));
      } catch (error) {
        log.debug(undefined, "原生插件工作区变更监听无法建立", {
          errorName: error instanceof Error ? error.name : typeof error,
        });
        return undefined;
      }
    }

    // await 期间宿主可能已经释放，或同一实例换了工作区：新来源不能变成第二份订阅。
    if (disposed) {
      if (watcherId !== undefined) {
        void watcher.unwatch({ id: watcherId }).catch(() => undefined);
      }
      return undefined;
    }

    const subscriptionId = `wc-${nextSubscriptionId++}`;
    const state: SubscriptionState = {
      instance: params.instance,
      subscriptionId,
      workspaceKey,
      workspacePath: params.workspacePath,
      event: params.event,
      // 来源在 state 建好之后再挂上：watcher 与提交源都要拿到同一份 state。
      detach: () => undefined,
      revision: 0,
      latched: undefined,
      waiter: undefined,
      released: false,
      receive: (holdMs: number) => receive(state, holdMs),
      release: () => releaseState(state),
    };
    if (watcherId !== undefined) {
      const id = watcherId;
      // 事件内容不参与判定：路径、文件名与变更类型都在这里被丢弃。
      const events = watcher.onDynamicChange(id)(() => noteChange(state));
      state.detach = () => {
        events.dispose();
        void watcher.unwatch({ id }).catch((error: unknown) => {
          // 底层可能已经自行清理过（目录被删除/重命名）；释放失败只记诊断，不影响订阅结束。
          log.debug(undefined, "释放原生插件工作区变更监听失败", {
            subscriptionId,
            errorName: error instanceof Error ? error.name : typeof error,
          });
        });
      };
    } else {
      // 领域提交源按工作区键订阅：别的键的提交不会投递给这份订阅。
      const unsubscribe = feed!.onDidChange(workspaceKey, () => noteChange(state));
      state.detach = () => unsubscribe();
    }

    remember(state);
    return state;
  }

  function subscribe(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    instance: object;
    event?: ZCodeNativePluginWorkspaceChangeEvent;
  }): Promise<WorkspaceChangeSubscription | undefined> {
    if (disposed) return Promise.resolve(undefined);
    const event = params.event ?? ZCODE_NATIVE_PLUGIN_WORKSPACE_CHANGE_DEFAULT_EVENT;
    const workspaceKey = workspaceKeyOf(params.workspacePath, params.workspaceIdentity);
    const existing = stateOf(params.instance, event);
    if (existing && existing.workspaceKey === workspaceKey) return Promise.resolve(existing);
    let keyed = opening.get(params.instance);
    if (!keyed) {
      keyed = new Map();
      opening.set(params.instance, keyed);
    }
    const inflight = keyed.get(event);
    if (inflight) return inflight;
    const creation = open({ ...params, event }).finally(() => {
      if (keyed.get(event) === creation) keyed.delete(event);
      if (keyed.size === 0 && opening.get(params.instance) === keyed) {
        opening.delete(params.instance);
      }
    });
    keyed.set(event, creation);
    return creation;
  }

  return {
    subscribe,
    supports,
    release(instance: object, event?: ZCodeNativePluginWorkspaceChangeEvent): void {
      const keyed = subscriptions.get(instance);
      if (!keyed) return;
      if (event === undefined) {
        for (const state of [...keyed.values()]) releaseState(state);
        return;
      }
      const state = keyed.get(event);
      if (state) releaseState(state);
    },
    current(
      instance: object,
      event?: ZCodeNativePluginWorkspaceChangeEvent,
    ): WorkspaceChangeSubscription | undefined {
      return event === undefined
        ? (subscriptions.get(instance)?.values().next().value ?? undefined)
        : stateOf(instance, event);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const keyed of subscriptions.values()) {
        for (const state of [...keyed.values()]) releaseState(state);
      }
      subscriptions.clear();
      opening.clear();
    },
  };
}
