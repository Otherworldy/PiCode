/**
 * 待办与自动化的窄提交信号（OpenSpec 4.4 的变更订阅基础）。
 *
 * 领域所有者只在自己**提交成功后**调用 `emit`，交付形状是「这个工作区变过」：订阅按
 * `workspaceIdentity?.trim() || workspacePath` 绑定，监听器只会收到本键的单调 `revision`，
 * 没有行 id、状态、标题、路径、会话或提示词。没有队列、没有历史、没有轮询，也不保存领域状态；
 * 订阅方只能据此重读既有的有界投影。
 *
 * 信号是**实例内**的：它只覆盖本所有者实例提交的写入，不是跨进程/跨窗口的完整事件源。
 */
export interface WorkspaceTaskChange {
  /** 该所有者实例提交计数：每次提交前进一格；中间可因其它工作区提交而跳号。 */
  readonly revision: number;
}

export type WorkspaceTaskChangeListener = (change: WorkspaceTaskChange) => void;

/**
 * 所有者实例内的窄提交源：`TodoRepo` / `AutomationRepo` 各持一份。
 * 注入到仓库的共享提交总线（hub）结构兼容这个契约。
 */
export interface WorkspaceTaskChangeSource {
  /**
   * 订阅一个工作区键。返回幂等的取消函数。
   * 监听器不会收到其它键的提交，也不会在取消后继续被调用。
   */
  onDidChange(workspaceKey: string, listener: WorkspaceTaskChangeListener): () => void;
  /** 所有者提交后调用。空白键不发布，避免产生无作用域信号。 */
  emit(workspaceKey: string): void;
}

/** 停等接收的结果：只说明「变过」，不带行内容、工作区键或领域标签。 */
export type WorkspaceTaskChangeReceive =
  | { readonly kind: "changed"; readonly revision: number }
  /** 停等窗口内没有提交；订阅仍然有效。 */
  | { readonly kind: "idle" }
  /** 该工作区已经有一次接收在等待：不排队、不改动在途的那一次。 */
  | { readonly kind: "busy" }
  /** 已经释放（dispose）或键为空：这次接收不可能再有结果。 */
  | { readonly kind: "released" };

/**
 * 共享提交总线：所有者提交后 `emit`，接线方用 `onDidCommit` 连续观察或用 `receive` 停等接收。
 *
 * 无回声：同一提交只被 `receive` 消费一次（消费即清空格子，不会重放已消费的 revision），
 * `emit` 只做投递、不回写任何所有者，所有者的 `onDidChange` 仍绑自己的实例内源，因此共享同一个
 * hub 的领域之间不会互相收到对方的提交。hub 不携带领域标签：接线方按事件各建一个 hub。
 */
export interface WorkspaceTaskChangeHub extends WorkspaceTaskChangeSource {
  /** 订阅提交（边沿触发，不回放订阅前的提交）。返回幂等的取消函数。 */
  onDidCommit(workspaceKey: string, listener: WorkspaceTaskChangeListener): () => void;
  /** 与 `onDidCommit` 同一条投递；保留这个名字以兼容既有 source 契约。 */
  onDidChange(workspaceKey: string, listener: WorkspaceTaskChangeListener): () => void;
  /** 停等接收：最多等 `holdMs` 毫秒（缺省立即结算）。同一键同时只允许一次在途接收。 */
  receive(workspaceKey: string, holdMs?: number): Promise<WorkspaceTaskChangeReceive>;
  /** 结束在途接收（各自得到 `released`）并停止投递；之后 `emit` 不再产生提交。幂等。 */
  dispose(): void;
}

export function createWorkspaceTaskChangeSource(): WorkspaceTaskChangeSource {
  const listeners = new Map<string, Set<WorkspaceTaskChangeListener>>();
  let revision = 0;

  return {
    onDidChange(workspaceKey, listener) {
      const key = workspaceKey.trim();
      if (!key) return () => undefined;
      let keyed = listeners.get(key);
      if (!keyed) {
        keyed = new Set();
        listeners.set(key, keyed);
      }
      keyed.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        keyed.delete(listener);
        if (keyed.size === 0) listeners.delete(key);
      };
    },
    emit(workspaceKey) {
      const key = workspaceKey.trim();
      if (!key) return;
      revision += 1;
      const keyed = listeners.get(key);
      if (!keyed || keyed.size === 0) return;
      const change: WorkspaceTaskChange = { revision };
      // 监听器异常不能影响已经提交的写入，也不能阻断其它监听器。
      for (const listener of Array.from(keyed)) {
        // 同一次派发中已被取消的监听器不再接收这个 revision。
        if (!keyed.has(listener)) continue;
        try {
          listener(change);
        } catch {
          // 信号是 best-effort 通知；领域写入已经完成，不因订阅方失败回滚或抛错。
        }
      }
    },
  };
}

/**
 * 共享提交总线：把多个所有者实例的提交汇成一条按工作区键分发的 revision 信号。
 * 没有队列、历史、定时重试或第二份快照：只在途接收有一个单槽闩锁。
 */
export function createWorkspaceTaskChangeHub(): WorkspaceTaskChangeHub {
  const listeners = new Map<string, Set<WorkspaceTaskChangeListener>>();
  // 单槽闩锁：只保留「还欠一次 changed」的那一格；消费即清空，因此不会重放已消费的提交。
  const latched = new Map<string, number>();
  const waiters = new Map<string, (result: WorkspaceTaskChangeReceive) => void>();
  let revision = 0;
  let disposed = false;

  const subscribe = (workspaceKey: string, listener: WorkspaceTaskChangeListener): (() => void) => {
    const key = workspaceKey.trim();
    if (!key || disposed) return () => undefined;
    let keyed = listeners.get(key);
    if (!keyed) {
      keyed = new Set();
      listeners.set(key, keyed);
    }
    keyed.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      keyed.delete(listener);
      if (keyed.size === 0) listeners.delete(key);
    };
  };

  return {
    onDidCommit: subscribe,
    onDidChange: subscribe,
    emit(workspaceKey) {
      if (disposed) return;
      const key = workspaceKey.trim();
      if (!key) return;
      revision += 1;
      const waiter = waiters.get(key);
      if (waiter) {
        waiters.delete(key);
        waiter({ kind: "changed", revision });
      } else {
        // 没有在途接收时只留最新一格；这一格只交付一次。
        latched.set(key, revision);
      }
      const keyed = listeners.get(key);
      if (!keyed || keyed.size === 0) return;
      const change: WorkspaceTaskChange = { revision };
      // 监听器异常不能影响已经提交的写入，也不能阻断其它监听器。
      for (const listener of Array.from(keyed)) {
        // 同一次派发中已被取消的监听器不再接收这个 revision。
        if (!keyed.has(listener)) continue;
        try {
          listener(change);
        } catch {
          // 信号是 best-effort 通知；领域写入已经完成，不因订阅方失败回滚或抛错。
        }
      }
    },
    receive(workspaceKey, holdMs = 0) {
      const key = workspaceKey.trim();
      if (disposed || !key) return Promise.resolve({ kind: "released" } as const);
      const ready = latched.get(key);
      if (ready !== undefined) {
        latched.delete(key);
        return Promise.resolve({ kind: "changed", revision: ready } as const);
      }
      if (waiters.has(key)) return Promise.resolve({ kind: "busy" } as const);
      if (holdMs <= 0) return Promise.resolve({ kind: "idle" } as const);
      return new Promise<WorkspaceTaskChangeReceive>((resolve) => {
        let settle: ((result: WorkspaceTaskChangeReceive) => void) | undefined;
        const timer = setTimeout(() => {
          if (waiters.get(key) === settle) waiters.delete(key);
          resolve({ kind: "idle" });
        }, holdMs);
        settle = (result) => {
          clearTimeout(timer);
          resolve(result);
        };
        waiters.set(key, settle);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      latched.clear();
      listeners.clear();
      for (const settle of waiters.values()) settle({ kind: "released" });
      waiters.clear();
    },
  };
}
