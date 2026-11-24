import type {
  ZCodeNativePluginWorkspaceChangeEvent as WorkspaceChangesEvent,
  ZCodeNativePluginWorkspaceChangesParams as WorkspaceChangesRequest,
  ZCodeNativePluginWorkspaceChangesResult as WorkspaceChangesResult,
} from "@picode/shared";

export type { WorkspaceChangesRequest };
export type WorkspaceChangesPort = (
  request: WorkspaceChangesRequest,
  signal: AbortSignal,
) => Promise<WorkspaceChangesResult>;

type Workspace = WorkspaceChangesRequest["workspace"];
type Listener = (revision: number) => boolean | void;

/**
 * CLI 侧的工作区变更订阅（4.3 文件失效 + 4.4 领域提交）。
 *
 * 一个「事件 + 工作区身份键」只有一份 Host 订阅与一个在途 `next`，挂在这份观察上的每个接收端
 * 各自收交付。事件键显式且互不共享：`workspace.changed`、`workspace.todos.changed` 与
 * `workspace.automations.changed` 是彼此独立的订阅，一个事件的失效不会投递给另一个事件的接收端。
 * 这里不缓存历史、不重放已交付的序号：新接收端从下一代 revision 开始。
 */

/**
 * 一个接收端的复核与收尾钩子。观察结束不是「静默失联」：除本地释放之外的结束方式都必须让
 * 接收端拿到一次显式 `onClosed`，调用方据此关闭自己一侧的租约，并要求界面显式重开。
 */
export interface WorkspaceChangesRetainOptions {
  /** 每次 `idle`/`changed` 之后复核附件与租约；返回 `false` 表示这份接收端已经失效。 */
  isCurrent?(): boolean;
  /** 观察在没有本地释放的情况下结束时调用一次（传输失败、订阅结束、复核失效或 dispose）。 */
  onClosed?(): void;
}

interface Retained {
  closed: boolean;
  listener: Listener;
  options?: WorkspaceChangesRetainOptions;
}

interface Observation {
  /** 一旦置位，任何新的接收端都不会再挂到这份观察上。 */
  closing: boolean;
  controller: AbortController;
  done: Promise<void>;
  /** 这份观察订阅的事件：同一工作区的不同事件是彼此独立的订阅。 */
  event: WorkspaceChangesEvent;
  listeners: Set<Retained>;
  /** 保留订阅时的工作区快照：身份键相同不代表路径相同。 */
  workspace: Workspace;
}

/** 身份键统一取 `workspaceIdentity?.trim() || workspacePath`，与全仓工作区身份口径一致。 */
function workspaceKeyOf(workspace: Workspace): string {
  return workspace.workspaceIdentity?.trim() || workspace.workspacePath;
}

/** 订阅键 = 事件 + 身份键：同一工作区的三个事件各一份订阅，互不共享编号与序号。 */
function observationKeyOf(event: WorkspaceChangesEvent, workspaceKey: string): string {
  return `${event}\u0000${workspaceKey}`;
}

/** 路径与（去空白的）身份都必须精确一致；Host 侧按同一口径比对，这里不另立归一化。 */
function isSameWorkspace(a: Workspace, b: Workspace): boolean {
  return (
    a.workspacePath === b.workspacePath &&
    (a.workspaceIdentity?.trim() ?? "") === (b.workspaceIdentity?.trim() ?? "")
  );
}

/** 帧只接受两个工作区键：调用方可能带着 `remoteSessionId` 等 Host 侧字段。 */
function snapshotWorkspace(workspace: Workspace): Workspace {
  return {
    workspacePath: workspace.workspacePath,
    ...(workspace.workspaceIdentity === undefined
      ? {}
      : { workspaceIdentity: workspace.workspaceIdentity }),
  };
}

/** 每个「事件 + 工作区」只有一条停等请求，各区块独立持有接收端。 */
export function createNativePluginWorkspaceChanges(request: WorkspaceChangesPort) {
  const observations = new Map<string, Observation>();
  let disposed = false;

  function notifyClosed(retained: Retained) {
    if (retained.closed) return;
    retained.closed = true;
    try {
      retained.options?.onClosed?.();
    } catch {
      // 一个接收端的收尾失败不影响其它接收端。
    }
  }

  /**
   * 结束观察：先置位再 abort，之后的 `retain` 不会再挂到这份观察上。仍在集合里的接收端各收到
   * 一次显式 closed；本地已经释放的接收端不会被通知。
   */
  function close(observation: Observation) {
    if (observation.closing) return;
    observation.closing = true;
    observation.controller.abort();
    const closing = [...observation.listeners];
    observation.listeners.clear();
    for (const retained of closing) notifyClosed(retained);
  }

  /** 摘掉一份接收端：它不再被服务，因此必须收到显式 closed。 */
  function drop(observation: Observation, retained: Retained) {
    if (!observation.listeners.delete(retained)) return;
    notifyClosed(retained);
  }

  /** 本地释放：只摘掉自己的接收端，不算「观察结束」；最后一个离开时释放 Host 订阅。 */
  function detach(observation: Observation, retained: Retained) {
    if (!observation.listeners.delete(retained)) return;
    if (observation.listeners.size > 0) return;
    close(observation);
  }

  /**
   * 每次 `idle`/`changed` 之后复核每份接收端的附件与租约：失效的先摘掉并显式 closed，不能等到
   * 下一次交付才发现。集合空了就结束观察。
   */
  function recheck(observation: Observation): boolean {
    if (observation.closing || observation.controller.signal.aborted) return false;
    for (const retained of [...observation.listeners]) {
      if (!observation.listeners.has(retained)) continue;
      let current: boolean;
      try {
        current = retained.options?.isCurrent?.() !== false;
      } catch {
        current = false;
      }
      if (!current) drop(observation, retained);
    }
    return observation.listeners.size > 0;
  }

  async function observe(observation: Observation) {
    const { controller, event, workspace } = observation;
    let subscriptionId: string | undefined;
    try {
      // subscribe 的回执同时是释放凭证：本地已经收尾也要等它回来再释放。
      const opened = await request({ step: "subscribe", workspace, event }, controller.signal);
      if (opened.status !== "subscribed") return;
      subscriptionId = opened.subscriptionId;
      let revision = 0;
      while (!controller.signal.aborted) {
        // 同一观察只有这一个循环：一次 `next` 有回执后才发下一次，不并发、不预取。
        const result = await request(
          { step: "next", workspace, subscriptionId, event },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (!recheck(observation)) return;
        if (result.status === "idle") continue;
        // `changed` 只接受严格前进的序号；Host 结束订阅（released/unavailable）也是终态。
        if (result.status !== "changed" || result.revision <= revision) return;
        revision = result.revision;
        for (const retained of [...observation.listeners]) {
          if (!observation.listeners.has(retained)) continue;
          let keep: boolean;
          try {
            keep = retained.listener(revision) !== false;
          } catch {
            keep = false;
          }
          if (!keep) drop(observation, retained);
        }
        if (observation.listeners.size === 0) close(observation);
      }
    } finally {
      if (subscriptionId !== undefined) {
        await request(
          { step: "release", workspace, subscriptionId, event },
          new AbortController().signal,
        ).catch(() => undefined);
      }
    }
  }

  /** 传输失败按已关闭结算：不猜下一代、不自动重订阅，接收端拿到显式 closed 后自行重开。 */
  async function run(observation: Observation) {
    try {
      await observe(observation);
    } catch {
      // 失败原因不进入帧、也不回显给插件；只保证这一代按已关闭收尾。
    } finally {
      close(observation);
    }
  }

  function open(
    key: string,
    event: WorkspaceChangesEvent,
    workspace: Workspace,
    retained: Retained,
    after?: Promise<void>,
  ) {
    const controller = new AbortController();
    const observation: Observation = {
      closing: false,
      controller,
      done: Promise.resolve(),
      event,
      listeners: new Set([retained]),
      workspace: snapshotWorkspace(workspace),
    };
    // 上一代还在收尾时先等它释放完，避免两代订阅在同一工作区上重叠。
    observation.done = (after ?? Promise.resolve())
      .then(() => {
        if (controller.signal.aborted) return;
        return run(observation);
      })
      .catch(() => undefined)
      .finally(() => {
        if (observations.get(key) === observation) observations.delete(key);
      });
    observations.set(key, observation);
    return () => detach(observation, retained);
  }

  return {
    retain(
      workspace: Workspace,
      event: WorkspaceChangesEvent,
      listener: Listener,
      options?: WorkspaceChangesRetainOptions,
    ) {
      const retained: Retained = {
        closed: false,
        listener,
        ...(options === undefined ? {} : { options }),
      };
      if (disposed) {
        notifyClosed(retained);
        return () => {};
      }
      const key = observationKeyOf(event, workspaceKeyOf(workspace));
      const previous = observations.get(key);
      // 身份键相同不代表同一份工作区：漂移的路径或身份不接入别人的观察，也不偷偷另开订阅。
      if (previous && !isSameWorkspace(previous.workspace, workspace)) {
        notifyClosed(retained);
        return () => {};
      }
      if (previous && (previous.closing || previous.controller.signal.aborted)) {
        // 正在收尾的那一代不接新接收端：按显式重开建立下一代，等旧订阅释放完再订阅。
        return open(key, event, workspace, retained, previous.done);
      }
      if (previous) {
        previous.listeners.add(retained);
        return () => detach(previous, retained);
      }
      return open(key, event, workspace, retained);
    },
    async dispose() {
      disposed = true;
      const active = [...observations.values()];
      observations.clear();
      for (const observation of active) close(observation);
      await Promise.all(active.map(({ done }) => done));
    },
  };
}