import {
  PLUGIN_UI_RUNNER_LIMITS,
  parsePluginUiRunnerChildFrame,
  parsePluginUiRunnerHostPluginSettingsChangesEventAckFrame,
  parsePluginUiRunnerHostSessionHistoryEventAckFrame,
  parsePluginUiRunnerHostSettingsEventAckFrame,
  parsePluginUiRunnerHostWorkspaceChangesEventAckFrame,
  type PluginUiRunnerErrorFrame,
  type PluginUiRunnerEventFrame,
  type PluginUiRunnerHostFrame,
  type PluginUiRunnerHostReadFrame,
  type PluginUiRunnerHostWriteFrame,
  type PluginUiRunnerHostPluginSettingsChangesEventAckFrame,
  type PluginUiRunnerHostSessionHistoryEventAckFrame,
  type PluginUiRunnerReadyFrame,
  type PluginUiRunnerHostSettingsEventAckFrame,
  type PluginUiRunnerHostWorkspaceChangesEventAckFrame,
  type PluginUiRunnerResultFrame,
} from "@picode/contracts";
import {
  startNativePluginUiRunnerChild,
  type NativePluginUiRunnerChildExit,
  type NativePluginUiRunnerChildHandle,
} from "./native-plugin-ui-runner-child.js";
import {
  pluginRunnerError,
  type NativePluginUiRunnerBinding,
  type NativePluginUiRunnerError,
  type NativePluginUiRunnerIssue,
  type NativePluginUiRunnerResourceLease,
  type NativePluginUiRunnerResourcePort,
} from "./native-plugin-ui-runner-types.js";

/**
 * runner 子进程的生命周期与帧分派：按需启动、ready 预算、帧限流、停进程与资源租约回收。
 *
 * 这里只做「一个子进程」的事：不知道有哪些动作、订阅或租约。帧语义（结算调用、
 * 交付事件）由调用方的 delegate 决定，因此进程崩溃不会丢失调用方的租约计数。
 *
 * 状态与所有权是显式的：
 *
 * ```text
 * idle ──ensureReady──▶ starting ──ready 帧──▶ ready
 *   ▲                       │                     │
 *   │                       └──────── stop ───────┤
 *   └──── 本代子进程退出 + 本代租约归还 ◀── stopping
 * ```
 *
 * 每次 spawn 占用一个子进程代次和它自己的资源租约；拆卸任务捕获这两样，等子进程真正
 * 退出后只归还这一份租约。拆卸未结束前不 spawn 下一代子进程，并发 stop 共享同一个拆卸
 * 任务，因此两代子进程不会并存，旧拆卸也不会结算新代次的租约。
 */

/** 帧率配额统计窗口。 */
const FRAME_WINDOW_MS = 1_000;

/**
 * `idle`：没有子进程，也没有在途的启动或拆卸。
 * `starting`：正在取得租约或等 ready；此阶段可能已经 spawn。
 * `ready`：子进程已就绪，可以写帧。
 * `stopping`：已请求停止，子进程仍在退出或本代租约尚未归还；此时不启动新子进程。
 */
export type NativePluginUiRunnerProcessState = "idle" | "starting" | "ready" | "stopping";

export interface NativePluginUiRunnerProcessDelegate {
  /** 子进程已就绪（重启时也调用，调用方据此重新订阅）。 */
  onReady(): void;
  onStarted(): void;
  onResult(frame: PluginUiRunnerResultFrame): void;
  onError(frame: PluginUiRunnerErrorFrame): void;
  onEvent(frame: PluginUiRunnerEventFrame): void;
  onHostRead(frame: PluginUiRunnerHostReadFrame): void;
  onHostWrite(frame: PluginUiRunnerHostWriteFrame): void;
  onHostSettingsEventAck(frame: PluginUiRunnerHostSettingsEventAckFrame): void;
  onHostWorkspaceChangesEventAck(frame: PluginUiRunnerHostWorkspaceChangesEventAckFrame): void;
  onHostPluginSettingsChangesEventAck(frame: PluginUiRunnerHostPluginSettingsChangesEventAckFrame): void;
  onHostSessionStatusEventAck(frame: { id: string; sequence: number }): void;
  onHostSessionHistoryEventAck(frame: PluginUiRunnerHostSessionHistoryEventAckFrame): void;
  /** 协议错误或限额越界：调用方按致命错误结算在途调用。 */
  onFatal(error: NativePluginUiRunnerError, issue: NativePluginUiRunnerIssue): void;
  /**
   * 子进程退出。订阅租约保留，下次使用会重启并重新订阅。`expected` 为 true 表示宿主主动
   * 拆卸（空闲回收、关闭或致命错误已单独记过）：此时不结算等候重启的调用，也不记诊断。
   * 意外退出则由调用方拒绝在途调用、失效旧帧 id 并记一次生命周期诊断。
   */
  onExit(exit: NativePluginUiRunnerChildExit, wasReady: boolean, expected: boolean): void;
}

export interface NativePluginUiRunnerProcessInput {
  binding: NativePluginUiRunnerBinding;
  resources: NativePluginUiRunnerResourcePort;
  delegate: NativePluginUiRunnerProcessDelegate;
  /** 取得资源租约后、spawn 前复核当前授权；撤销或换代时不启动子进程。 */
  verifyAuthority: () => void;
  startupTimeoutMs: number;
  shutdownGraceMs: number;
  maxFrameBytes?: number;
  maxFramesPerSecond?: number;
}

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
  reject(error: unknown): void;
}

function createDeferred(): Deferred {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  // 启动失败可能无人等待（例如请求已经超时）：吞掉未处理拒绝，等待方仍收到同一个错误。
  promise.catch(() => undefined);
  return { promise, reject, resolve };
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolveDelay) => {
    const timer = setTimeout(resolveDelay, ms);
    timer.unref?.();
  });
}

export class NativePluginUiRunnerProcess {
  private readonly input: NativePluginUiRunnerProcessInput;
  private readonly maxFrameBytes: number;
  private readonly maxFramesPerSecond: number;
  private readonly frameTimes: number[] = [];
  private child?: NativePluginUiRunnerChildHandle;
  /** 当前子进程代次持有的资源租约：spawn 前登记，退出或拆卸时结算。 */
  private lease?: NativePluginUiRunnerResourceLease;
  private startDeferred?: Deferred;
  private starting?: Promise<void>;
  private startTimer?: NodeJS.Timeout;
  private ready = false;
  private hostSettingsEvents = false;
  private hostWorkspaceChangesEvents = false;
  private hostPluginSettingsChangesEvents = false;
  private sessionHistoryEvents = false;
  private sessionStatusEvents = false;
  /** 已经按致命错误收尾：同一批里剩下的帧不再分派，也不再重复记诊断。 */
  private failed = false;
  /**
   * 在途拆卸：捕获它自己那一代的子进程与资源租约。拆卸未结束前不启动新子进程，
   * 并发 stop 共享这一个任务，因此本代租约只归还一次，也不会结算下一代。
   */
  private teardown?: Promise<void>;
  /** 拆卸代次：每次 stop 前进一代，异步取得租约的 start 恢复后据此放弃 spawn。 */
  private teardownEpoch = 0;
  /** 子进程代次：旧句柄的迟到退出不能改写新子进程的状态。 */
  private childGeneration = 0;

  constructor(input: NativePluginUiRunnerProcessInput) {
    this.input = input;
    this.maxFrameBytes = input.maxFrameBytes ?? PLUGIN_UI_RUNNER_LIMITS.maxFrameBytes;
    this.maxFramesPerSecond =
      input.maxFramesPerSecond ?? PLUGIN_UI_RUNNER_LIMITS.maxFramesPerSecond;
  }

  get state(): NativePluginUiRunnerProcessState {
    if (this.teardown) return "stopping";
    if (!this.child) return "idle";
    return this.ready ? "ready" : "starting";
  }

  get isReady(): boolean {
    return this.state === "ready";
  }

  get supportsHostSettingsEvents(): boolean {
    return this.isReady && this.hostSettingsEvents;
  }

  get supportsHostWorkspaceChangesEvents(): boolean {
    return this.isReady && this.hostWorkspaceChangesEvents;
  }

  get supportsHostPluginSettingsChangesEvents(): boolean {
    return this.isReady && this.hostPluginSettingsChangesEvents;
  }

  get supportsSessionStatusEvents(): boolean { return this.isReady && this.sessionStatusEvents; }

  get supportsSessionHistoryEvents(): boolean {
    return this.isReady && this.sessionHistoryEvents;
  }

  /** 有活着的子进程且不在拆卸中：空闲回收需要停它。 */
  get needsStop(): boolean {
    return this.child !== undefined && this.teardown === undefined;
  }

  /** 等子进程就绪；必要时按需启动。启动失败原样抛出（带宿主错误码）。 */
  async ensureReady(verifyBeforeSpawn?: () => void): Promise<void> {
    if (this.isReady) return;
    if (this.starting) return this.starting;
    this.starting = this.start(verifyBeforeSpawn);
    try {
      await this.starting;
    } finally {
      this.starting = undefined;
    }
  }

  /** 只有 ready 之后的帧才写：启动前不产生任何子进程输入。 */
  write(frame: PluginUiRunnerHostFrame): boolean {
    if (!this.child || !this.ready) return false;
    if (frame.type === "hostSettingsEvent" && !this.supportsHostSettingsEvents) return false;
    if (frame.type === "hostWorkspaceChangesEvent" && !this.supportsHostWorkspaceChangesEvents) {
      return false;
    }
    if (
      frame.type === "hostPluginSettingsChangesEvent" && !this.supportsHostPluginSettingsChangesEvents
    ) {
      return false;
    }
    if (frame.type === "hostSessionStatusEvent" && !this.supportsSessionStatusEvents) return false;
    if (frame.type === "hostSessionHistoryEvent" && !this.supportsSessionHistoryEvents) {
      return false;
    }
    return this.child.write(frame);
  }

  /**
   * 停止子进程：shutdown → 宽限期 → SIGKILL，等到真正退出后才释放资源租约。幂等：
   * 拆卸进行中的重复请求返回同一个任务，不会提前归还或重复归还本代租约。
   */
  stop(): Promise<void> {
    // 每一次停止请求都前进拆卸代次：等待中的 start 恢复后不会 spawn。
    this.teardownEpoch += 1;
    const running = this.teardown;
    if (running) return running;
    this.clearStartTimer();
    const teardown = this.teardownInternal();
    this.teardown = teardown;
    const settle = (): void => {
      if (this.teardown === teardown) this.teardown = undefined;
    };
    teardown.then(settle, settle);
    return teardown;
  }

  private async teardownInternal(): Promise<void> {
    // 租约所有权在这一刻转到这次拆卸：迟到的 handleExit 不再结算它，新代次也不会复写。
    const child = this.child;
    const lease = this.lease;
    this.lease = undefined;
    this.ready = false;
    if (!child) {
      releaseQuietly(lease);
      return;
    }
    child.requestStop();
    const stopped = await Promise.race([
      child.whenExited().then(() => true),
      delay(this.input.shutdownGraceMs).then(() => false),
    ]);
    // 宽限后仍未退出：SIGKILL 后等它真的退出，再归还这一代自己的私有租约。
    // 提前归还会让重装删掉旧子进程仍在读取的副本。
    if (!stopped) {
      child.kill();
      await child.whenExited();
    }
    releaseQuietly(lease);
  }

  private async start(verifyBeforeSpawn?: () => void): Promise<void> {
    // 两代子进程不并存：上一代真正退出且它自己的租约归还后才允许 spawn。
    // 等拆卸期间到达的 stop（空闲回收、关闭、致命错误）会前进拆卸代次，恢复后放弃启动。
    const epoch = this.teardownEpoch;
    await this.teardown;
    if (epoch !== this.teardownEpoch) {
      throw pluginRunnerError(
        "plugin_runner_start_failed",
        "Native plugin UI runner was stopped before it could start",
      );
    }
    this.failed = false;
    const entry = this.input.binding.contribution.runner;
    if (!entry) {
      throw pluginRunnerError(
        "plugin_runner_entry_missing",
        "Native plugin UI contribution declares no runner entry",
      );
    }
    const ready = createDeferred();
    this.startDeferred = ready;
    // 入口只从当前安装代次的不可变视图交付：视图失效时这里 reject，不发新租约。
    let lease: NativePluginUiRunnerResourceLease;
    try {
      lease = await this.input.resources.acquire({
        entry,
        installViewId: this.input.binding.installViewId,
        pluginId: this.input.binding.pluginId,
      });
    } catch (error) {
      if (this.startDeferred === ready) this.startDeferred = undefined;
      // 取得租约期间可能已经 stop/dispose：acquire 失败不再额外记账，错误原样上抛。
      throw error;
    }
    // 取得租约是异步的：期间被停止、取消或关闭就不再 spawn，并立即归还这一份租约。
    if (epoch !== this.teardownEpoch) {
      if (this.startDeferred === ready) this.startDeferred = undefined;
      releaseQuietly(lease);
      throw pluginRunnerError(
        "plugin_runner_start_failed",
        "Native plugin UI runner was stopped while acquiring its execution resource",
      );
    }
    try {
      // 异步取得期间可能已经撤权、换代或附件失效：spawn 前必须复核一次。
      this.input.verifyAuthority();
      verifyBeforeSpawn?.();
    } catch (error) {
      if (this.startDeferred === ready) this.startDeferred = undefined;
      releaseQuietly(lease);
      throw error;
    }
    this.lease = lease;
    this.childGeneration += 1;
    const generation = this.childGeneration;
    try {
      this.child = startNativePluginUiRunnerChild({
        entryPath: lease.entryPath,
        maxFrameBytes: this.maxFrameBytes,
        onExit: (exit) => this.handleExit(generation, exit),
        onFrame: (value) => {
          if (generation === this.childGeneration) this.handleChildFrame(value);
        },
        onProblem: (problem) => this.failProtocol(problem),
        rootPath: lease.rootPath,
      });
    } catch (error) {
      if (this.startDeferred === ready) this.startDeferred = undefined;
      if (this.lease === lease) this.lease = undefined;
      releaseQuietly(lease);
      throw pluginRunnerError(
        "plugin_runner_spawn_failed",
        `Native plugin UI runner spawn failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.input.delegate.onStarted();
    this.startTimer = setTimeout(() => this.failStart(), this.input.startupTimeoutMs);
    this.startTimer.unref?.();
    try {
      await ready.promise;
    } finally {
      this.clearStartTimer();
      if (this.startDeferred === ready) this.startDeferred = undefined;
    }
  }

  private failStart(): void {
    const error = pluginRunnerError(
      "plugin_runner_start_failed",
      `Native plugin UI runner did not become ready within ${this.input.startupTimeoutMs}ms`,
    );
    this.startDeferred?.reject(error);
    this.input.delegate.onFatal(error, {
      category: "lifecycle",
      code: "plugin_runner_start_failed",
      message: "Runner did not become ready within the startup budget",
      retryable: true,
    });
    void this.stop();
  }

  private handleExit(generation: number, exit: NativePluginUiRunnerChildExit): void {
    // 旧句柄的迟到退出：新子进程已经接手，不改写当前状态。
    if (generation !== this.childGeneration) return;
    const wasReady = this.ready;
    this.ready = false;
    this.child = undefined;
    this.clearStartTimer();
    // 拆卸已经接管了这一代的租约：这里只结算没人拆卸的意外退出。
    this.releaseLease();
    this.input.delegate.onExit(exit, wasReady, this.teardown !== undefined);
    if (!wasReady) {
      const code =
        exit.code === null && exit.signal === null
          ? "plugin_runner_spawn_failed"
          : "plugin_runner_start_failed";
      this.startDeferred?.reject(
        pluginRunnerError(code, "Native plugin UI runner exited before becoming ready"),
      );
    }
  }

  private handleChildFrame(raw: unknown): void {
    if (this.failed) return;
    if (!this.countFrame()) return;
    if (raw && typeof raw === "object" && "type" in raw && raw.type === "hostSettingsEventAck") {
      if (this.teardown) return;
      const parsed = parsePluginUiRunnerHostSettingsEventAckFrame(raw);
      if (!parsed.frame || !this.supportsHostSettingsEvents) {
        this.failProtocol(parsed.problem ?? "unnegotiated Host settings event acknowledgment");
        return;
      }
      this.input.delegate.onHostSettingsEventAck(parsed.frame);
      return;
    }
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === "hostWorkspaceChangesEventAck"
    ) {
      if (this.teardown) return;
      const parsed = parsePluginUiRunnerHostWorkspaceChangesEventAckFrame(raw);
      if (!parsed.frame || !this.supportsHostWorkspaceChangesEvents) {
        this.failProtocol(parsed.problem ?? "unnegotiated Host workspace changes acknowledgment");
        return;
      }
      this.input.delegate.onHostWorkspaceChangesEventAck(parsed.frame);
      return;
    }
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === "hostPluginSettingsChangesEventAck"
    ) {
      if (this.teardown) return;
      const parsed = parsePluginUiRunnerHostPluginSettingsChangesEventAckFrame(raw);
      if (!parsed.frame || !this.supportsHostPluginSettingsChangesEvents) {
        this.failProtocol(parsed.problem ?? "unnegotiated private settings change acknowledgment");
        return;
      }
      this.input.delegate.onHostPluginSettingsChangesEventAck(parsed.frame);
      return;
    }
    if (
      raw &&
      typeof raw === "object" &&
      "type" in raw &&
      raw.type === "hostSessionHistoryEventAck"
    ) {
      if (this.teardown) return;
      const parsed = parsePluginUiRunnerHostSessionHistoryEventAckFrame(raw);
      if (!parsed.frame || !this.supportsSessionHistoryEvents) {
        this.failProtocol(parsed.problem ?? "unnegotiated Host session history acknowledgment");
        return;
      }
      this.input.delegate.onHostSessionHistoryEventAck(parsed.frame);
      return;
    }
    const parsed = parsePluginUiRunnerChildFrame(raw);
    if (parsed.frame === undefined) {
      this.failProtocol(parsed.problem ?? "invalid frame");
      return;
    }
    const frame = parsed.frame;
    switch (frame.type) {
      case "hostSessionStatusEventAck":
        if (!this.teardown) {
          if (!this.supportsSessionStatusEvents) this.failProtocol("unnegotiated session status acknowledgment");
          else this.input.delegate.onHostSessionStatusEventAck(frame);
        }
        return;
      case "ready":
        this.handleReady(frame);
        return;
      case "result":
        this.input.delegate.onResult(frame);
        return;
      case "error":
        this.input.delegate.onError(frame);
        return;
      case "hostRead":
        if (this.isReady) this.input.delegate.onHostRead(frame);
        return;
      case "hostWrite":
        if (this.isReady) this.input.delegate.onHostWrite(frame);
        return;
      default:
        this.input.delegate.onEvent(frame);
    }
  }

  private handleReady(frame: PluginUiRunnerReadyFrame): void {
    if (this.ready) {
      this.failProtocol("duplicate ready frame");
      return;
    }
    this.ready = true;
    this.hostSettingsEvents = frame.hostSettingsEvents === true;
    this.hostWorkspaceChangesEvents = frame.hostWorkspaceChangesEvents === true;
    this.hostPluginSettingsChangesEvents = frame.hostPluginSettingsChangesEvents === true;
    this.sessionHistoryEvents = frame.sessionHistoryEvents === true;
    this.sessionStatusEvents = frame.sessionStatusEvents === true;
    this.clearStartTimer();
    this.input.delegate.onReady();
    this.startDeferred?.resolve();
  }

  private countFrame(): boolean {
    const now = performance.now();
    while (this.frameTimes.length > 0 && this.frameTimes[0] <= now - FRAME_WINDOW_MS) {
      this.frameTimes.shift();
    }
    this.frameTimes.push(now);
    if (this.frameTimes.length <= this.maxFramesPerSecond) return true;
    this.failed = true;
    const issue: NativePluginUiRunnerIssue = {
      category: "limits",
      code: "plugin_runner_limits_exceeded",
      message: "Runner exceeded the frame rate quota",
      retryable: false,
    };
    this.input.delegate.onFatal(
      pluginRunnerError(
        "plugin_runner_limits_exceeded",
        "Native plugin UI runner exceeded the frame rate quota",
      ),
      issue,
    );
    void this.stop();
    return false;
  }

  private failProtocol(problem: string): void {
    this.failed = true;
    const issue: NativePluginUiRunnerIssue = {
      category: "protocol",
      code: "plugin_runner_protocol_error",
      message: `Runner frame rejected: ${problem}`,
      retryable: false,
    };
    this.startDeferred?.reject(pluginRunnerError("plugin_runner_protocol_error", issue.message));
    this.input.delegate.onFatal(
      pluginRunnerError(
        "plugin_runner_protocol_error",
        `Native plugin UI runner protocol error: ${problem}`,
      ),
      issue,
    );
    void this.stop();
  }

  private clearStartTimer(): void {
    if (!this.startTimer) return;
    clearTimeout(this.startTimer);
    this.startTimer = undefined;
  }

  /** 结算当前代次的租约；拆卸路径已经把它取走时这里是 no-op。 */
  private releaseLease(): void {
    const lease = this.lease;
    this.lease = undefined;
    releaseQuietly(lease);
  }
}

/** 宿主视图清理失败不改变「runner 已停止」这个事实。 */
function releaseQuietly(lease: NativePluginUiRunnerResourceLease | undefined): void {
  if (!lease) return;
  try {
    lease.release();
  } catch {
    // 租约实现自己的清理错误不回抛到停进程路径。
  }
}
