// OpenSpec `add-native-plugin-platform` 3.3「Session history and search」增量切面的生产接线。
//
// 只做一件事：把 owner 侧的 `NativePluginHistoryUpdatePublisher` 接到一个**已签名会话作用域
// runner** 的历史失效租约上。
// - owner 仍只有一份：序号空间、授权订阅租约与背压都在 publisher 里，这里不建第二个发布者，
//   也不自己生成序号。runner 租约转交的 `sequence` 就是 publisher 的订阅帧号。
// - 身份只来自 `NativePluginBinding`：冷会话、未授予 `session.read`、目录未宣告事件可用时都
//   不建立订阅（返回 `undefined`），不读历史、不启动 Agent。
// - 断档只有一种回答：`requery`。它由 publisher 按 `observedRevision` 算出，插件据此决定
//   先用既有 `session.read` 重新查询；owner 没有重放缓冲，也不会补发错过的格。
// - 交付链路的两端都只认数字：`{ sequence, revision }` 从 publisher 到 runner 帧，回执原路返回。
import {
  getPluginUiEvent,
  PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT,
} from "@picode/contracts";
import type { NativePluginBinding } from "@picode/pi-host";
import {
  NativePluginHistoryUpdatePublisher,
  type NativePluginHistoryUpdateAuthority,
} from "../picode-protocol-v4/native-plugin-history-update-publisher.js";

/**
 * 会话作用域 runner 上最小可用的租约口（`NativePluginUiRunner` 的结构已满足它）。
 * 只暴露「打开/转交一格」两件事，装配方不需要拿到 runner 的其它能力。
 */
export interface NativePluginHistoryUpdateRunner {
  watchHostSessionHistory(options?: {
    onAck?(sequence: number): void;
    onClose?(): void;
  }): Promise<NativePluginHistoryUpdateRunnerLease | undefined>;
}

export interface NativePluginHistoryUpdateRunnerLease {
  readonly closed: boolean;
  offer(delivery: { sequence: number; revision: number }): boolean;
  release(): void;
}

/** 一次已接入的历史更新订阅：`requery` 回答「要不要先重新查询」。 */
export interface NativePluginHistoryUpdateLease {
  readonly closed: boolean;
  /** 需要先重新查询：重连序号不连续，或活会话已经换代。 */
  readonly requery: boolean;
  /** 订阅时该会话的失效序号。 */
  readonly revision: number;
  release(): void;
}

/** 该会话此刻是否是本 Host 的活会话；缺席即冷会话。 */
export interface NativePluginHistoryUpdateActiveSession {
  readonly workspaceKey: string;
}

export interface NativePluginHistoryUpdates {
  /** 已提交的历史变化：只有活会话前进一格并交付。 */
  publish(sessionId: string): boolean;
  /** 会话结束/变冷：丢弃序号并关闭该会话全部订阅。 */
  close(sessionId: string): void;
  /** 装配换代/宿主退出：关闭全部订阅。 */
  dispose(): void;
  /**
   * 为一个已签名的会话作用域 runner 打开更新订阅。
   *
   * 冷会话、事件未宣告可用、绑定不是当前 `session.read` 或授权已撤时返回 `undefined`；
   * 返回的租约只暴露 `requery`/`revision`/`release()`，没有会话、绑定或工作区字段。
   */
  retain(input: {
    binding: NativePluginBinding;
    runner: NativePluginHistoryUpdateRunner;
    /** 该客户端上次看到的序号（重连回填）；缺席表示新订阅。 */
    observedRevision?: number;
    isCurrent?(): boolean;
  }): Promise<NativePluginHistoryUpdateLease | undefined>;
}

export interface NativePluginHistoryUpdatesOptions {
  /** 宿主授权端口：`NativePluginAuthority` 已满足（订阅时与每次交付前各复核一次）。 */
  authority: NativePluginHistoryUpdateAuthority;
  /** 活会话查询：只回工作区 key，不读存储、不启动运行时。 */
  activeSession(sessionId: string): NativePluginHistoryUpdateActiveSession | undefined;
  /** 公开目录是否宣告该事件可用；缺省读目录（未验收前为 `false`，链路不接）。 */
  eventSupported?(eventId: string): boolean;
}

export function createNativePluginHistoryUpdates(
  options: NativePluginHistoryUpdatesOptions,
): NativePluginHistoryUpdates {
  const eventSupported =
    options.eventSupported ?? ((eventId: string) => getPluginUiEvent(eventId)?.supported === true);
  const publisher = new NativePluginHistoryUpdatePublisher({
    authority: options.authority,
    activeSession: options.activeSession,
  });

  return {
    close: (sessionId) => publisher.close(sessionId),
    dispose: () => publisher.dispose(),
    publish: (sessionId) => publisher.publish(sessionId),
    async retain({ binding, runner, observedRevision, isCurrent = () => true }) {
      if (!isCurrent()) return undefined;
      // 目录没宣告可用时，已声明的订阅与已批准的授权都不足以打开这条通道。
      if (!eventSupported(PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT)) return undefined;
      // 先判定要不要有订阅：冷会话在这里结束，**不启动 runner**，也不读任何数据。
      let lease: NativePluginHistoryUpdateRunnerLease | undefined;
      const held: { pending?: { sequence: number; revision: number } } = {};
      const opened = publisher.subscribe({
        binding,
        // 租约在 `await` 之后才拿到：期间到达的一格先留在同一格上，租约就绪后原样转交。
        deliver: (delivery) => {
          if (!isCurrent()) return false;
          if (!lease) {
            held.pending = delivery;
            return;
          }
          return lease.offer(delivery);
        },
        onClose: () => {
          held.pending = undefined;
          if (lease && !lease.closed) lease.release();
        },
        ...(observedRevision === undefined ? {} : { observedRevision }),
      });
      // 冷会话：没有序号空间，因此没有租约，也不启动任何运行时。
      if (!opened) return undefined;
      const release = () => {
        if (!opened.closed) opened.release();
      };
      lease = await runner
        .watchHostSessionHistory({
          // 回执只释放 publisher 的在途槽位：这里不再自己排队，也不重发。
          onAck: (sequence) => {
            opened.ack(sequence);
          },
          onClose: release,
        })
        .catch(() => undefined);
      if (!lease) {
        release();
        return undefined;
      }
      if (opened.closed || !isCurrent()) {
        release();
        // owner 可能在 runner 就绪之前关闭，此时才拿到需要归还的 runner 租约。
        if (!lease.closed) lease.release();
        return undefined;
      }
      const pending = held.pending;
      held.pending = undefined;
      try {
        // runner 启动经历异步边界；旧帧只能在会话仍活跃且绑定仍有效时转交。
        const { kind, sessionId, workspaceKey } = binding.scope;
        const active = kind === "session" && sessionId ? options.activeSession(sessionId) : undefined;
        if (lease.closed || !active || active.workspaceKey !== workspaceKey) {
          release();
          return undefined;
        }
        options.authority.verifyBinding(binding);
        if (pending && !lease.offer(pending)) {
          release();
          return undefined;
        }
      } catch {
        release();
        return undefined;
      }
      return {
        get closed() { return opened.closed; },
        get requery() {
          return opened.requery;
        },
        get revision() {
          return opened.revision;
        },
        release,
      };
    },
  };
}
