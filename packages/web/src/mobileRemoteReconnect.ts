/**
 * 配对手机 `/mobile` 的有界重连控制器。
 *
 * 语义边界（对应 docs/specs/host-shared-preferences.md「配对手机传输重连」）：
 * - 传输断开后只重建到**同一窗口 Host** 的 `/ws`，复用既有配对凭据（HttpOnly cookie）
 *   与服务端的 `web-remote-replayable` 客户端模式；Host 侧状态由既有端口重新读取。
 * - 控制器没有任何 send/write 入口，因此不存在重连后重放 RPC 或用户写操作。
 * - 每次连接尝试持有独立 generation：旧连接的 close、迟到的 connect 结果都被丢弃，
 *   既不会触发多余重试，也不会覆盖或释放当前附件。
 * - 重试有界（MOBILE_REMOTE_RETRY_DELAYS_MS）；明确的鉴权/配对终结直接进入终态，
 *   被新连接接管（`MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE`）也进终态，不再重连。
 */

import { MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE } from "@picode/shared";

export type MobileRemoteCloseEvent = {
  code: number;
  reason: string;
  wasClean: boolean;
};

/** 断开后判定终态的原因；文案留给 UI 决定，控制器只给语义。 */
export type MobileRemoteTerminalReason = "pairing-ended" | "superseded" | "retry-exhausted";

export interface MobileRemoteConnection<TServiceAccessor> {
  services: TServiceAccessor;
  /** 关闭底层传输并让挂起 RPC fail-closed。 */
  dispose(reason?: Error): void;
}

export interface MobileRemoteReconnectorOptions<TServiceAccessor> {
  /**
   * 建立一次到配对宿主 `/ws` 的连接。`onClose` 必须与这条连接绑定：
   * 控制器用它区分「当前附件断开」与「旧 socket 迟到的事件」。
   */
  connect(handlers: {
    onClose(event: MobileRemoteCloseEvent): void;
  }): Promise<MobileRemoteConnection<TServiceAccessor>>;
  /** 断开后确认配对是否仍然有效；返回 false 表示重试没有意义。 */
  isPairingAlive(): Promise<boolean>;
  /** 只给测试注入更短的重试计划；生产走默认值。 */
  retryDelaysMs?: readonly number[];
}

export interface MobileRemoteReconnector<TServiceAccessor> {
  /** 首次连接；失败直接抛错（由调用方呈现启动失败页与「重试」入口）。 */
  start(): Promise<TServiceAccessor>;
  /** 订阅挂载/重新挂载后的新附件（包含首次连接）。 */
  onAttach(listener: (services: TServiceAccessor) => void): () => void;
  onTerminal(listener: (reason: MobileRemoteTerminalReason) => void): () => void;
  /** 当前附件；用于「首次连接返回后、组件挂载前」已经换代的竞态。 */
  getCurrent(): TServiceAccessor | null;
  /** 已进入终态的原因；同样用于订阅前已判定的竞态。 */
  getTerminal(): MobileRemoteTerminalReason | null;
  /** 页面卸载或组件销毁：取消重试、释放当前附件，且不再上报。 */
  dispose(): void;
}

/** 重试计划：有界、递增，总量远小于「用户回到桌面重新扫码」的等待耐心。 */
export const MOBILE_REMOTE_RETRY_DELAYS_MS: readonly number[] = [500, 1_000, 2_000, 4_000, 8_000];

/**
 * 明确表示鉴权/配对已终结的 WebSocket 关闭码。
 * 桌面配对端在口令失效时是 upgrade 前 `socket.destroy()`（浏览器只能看到 1006），
 * 因此这类情况靠 `isPairingAlive()` 探测兜底，不能只依赖关闭码。
 */
export const MOBILE_REMOTE_TERMINAL_CLOSE_CODES: ReadonlySet<number> = new Set([
  1008, // policy violation
  4401, // unauthorized
  4403, // forbidden
  4404, // workspace/attachment 不存在
  MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE, // 已被同一配对里更新的连接接管
]);

export function createMobileRemoteReconnector<TServiceAccessor>(
  options: MobileRemoteReconnectorOptions<TServiceAccessor>,
): MobileRemoteReconnector<TServiceAccessor> {
  const retryDelays = options.retryDelaysMs ?? MOBILE_REMOTE_RETRY_DELAYS_MS;
  const attachListeners = new Set<(services: TServiceAccessor) => void>();
  const terminalListeners = new Set<(reason: MobileRemoteTerminalReason) => void>();

  let generation = 0;
  let current: { generation: number; connection: MobileRemoteConnection<TServiceAccessor> } | null =
    null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryCount = 0;
  let terminalReason: MobileRemoteTerminalReason | null = null;
  let stopped = false;
  let disposed = false;

  function clearRetryTimer(): void {
    if (retryTimer === null) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  function notifyAttach(connection: MobileRemoteConnection<TServiceAccessor>): void {
    for (const listener of Array.from(attachListeners)) {
      listener(connection.services);
    }
  }

  function stop(reason: MobileRemoteTerminalReason): void {
    if (stopped) return;
    stopped = true;
    terminalReason = reason;
    clearRetryTimer();
    current = null;
    for (const listener of Array.from(terminalListeners)) {
      listener(reason);
    }
  }

  function handleClose(attemptGeneration: number, event: MobileRemoteCloseEvent): void {
    if (stopped) return;
    // generation 守卫：只有当前附件自己的 close 才有资格触发换代。
    if (!current || current.generation !== attemptGeneration) return;
    current = null;
    // 接管要先于普通终结码判定：同样是终态，但文案与含义不同。
    if (event.code === MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE) {
      stop("superseded");
      return;
    }
    if (MOBILE_REMOTE_TERMINAL_CLOSE_CODES.has(event.code)) {
      stop("pairing-ended");
      return;
    }
    void scheduleRetry();
  }

  async function connectOnce(): Promise<TServiceAccessor> {
    const attemptGeneration = generation + 1;
    generation = attemptGeneration;
    const connection = await options.connect({
      onClose: (event) => handleClose(attemptGeneration, event),
    });
    if (disposed || generation !== attemptGeneration) {
      // 迟到结果：已被换代或销毁。交还这条连接，避免它占着 Host 附件。
      connection.dispose(new Error("mobile-remote attachment superseded"));
      throw new Error("mobile-remote attachment superseded");
    }
    current = { generation: attemptGeneration, connection };
    retryCount = 0;
    notifyAttach(connection);
    return connection.services;
  }

  async function scheduleRetry(): Promise<void> {
    if (stopped) return;
    // 先确认配对还在：口令已失效时继续重试只会让手机停在假死状态。
    // 探测本身失败（网络抖动）按可重试处理，不拿它当作终态依据。
    let alive = true;
    try {
      alive = await options.isPairingAlive();
    } catch {
      alive = true;
    }
    if (stopped) return;
    if (!alive) {
      stop("pairing-ended");
      return;
    }
    if (retryCount >= retryDelays.length) {
      stop("retry-exhausted");
      return;
    }
    const delayMs = retryDelays[retryCount];
    retryCount += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void retry();
    }, delayMs);
  }

  async function retry(): Promise<void> {
    if (stopped) return;
    try {
      await connectOnce();
    } catch {
      if (stopped) return;
      await scheduleRetry();
    }
  }

  return {
    start: connectOnce,
    onAttach(listener) {
      attachListeners.add(listener);
      return () => {
        attachListeners.delete(listener);
      };
    },
    onTerminal(listener) {
      terminalListeners.add(listener);
      return () => {
        terminalListeners.delete(listener);
      };
    },
    getCurrent() {
      return current?.connection.services ?? null;
    },
    getTerminal() {
      return terminalReason;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopped = true;
      clearRetryTimer();
      // 让在途 connect 的结果作废，不能在销毁后替换附件。
      generation += 1;
      const active = current;
      current = null;
      attachListeners.clear();
      terminalListeners.clear();
      active?.connection.dispose(new Error("mobile-remote reconnector disposed"));
    },
  };
}
