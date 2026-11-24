import { randomUUID } from "node:crypto";
import {
  PLUGIN_GIT_READ_CAPABILITY,
  PLUGIN_UI_RUNNER_LIMITS,
  PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
  PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY,
  getPluginUiCapability,
  type PluginUiActionDeclaration,
  type PluginUiRunnerErrorFrame,
  type PluginUiRunnerEventFrame,
  type PluginUiRunnerHostReadFrame,
  type PluginUiRunnerHostReadResultFrame,
  type PluginUiRunnerResultFrame,
} from "@picode/contracts";
import { createPluginHostPreferencesDelivery } from "@picode/shared";
import { NativePluginUiRunnerCalls } from "./native-plugin-ui-runner-calls.js";
import type { NativePluginUiRunnerChildExit } from "./native-plugin-ui-runner-child.js";
import {
  checkAction,
  checkCapabilities,
  checkInput,
  checkSubscription,
  type NativePluginUiRunnerRejection,
} from "./native-plugin-ui-runner-policy.js";
import { NativePluginUiRunnerProcess } from "./native-plugin-ui-runner-process.js";
import { NativePluginUiRunnerSubscriptions } from "./native-plugin-ui-runner-subscriptions.js";
import { createNativePluginUiRunnerWorkspaceChangesDelivery } from "./native-plugin-ui-runner-workspace-changes.js";
import {
  NATIVE_PLUGIN_UI_RUNNER_DEFAULTS,
  pluginRunnerError,
  type NativePluginUiRunnerAuthorityPort,
  type NativePluginUiRunnerBinding,
  type NativePluginUiRunnerCounters,
  type NativePluginUiRunnerDiagnostic,
  type NativePluginUiRunnerError,
  type NativePluginUiRunnerEventHandler,
  type NativePluginUiRunnerHostRead,
  type NativePluginUiRunnerIssue,
  type NativePluginUiRunnerLease,
  type NativePluginUiRunnerOptions,
  type NativePluginUiRunnerResourcePort,
  type NativePluginUiRunnerSubscribeOptions,
  type NativePluginUiRunnerWorkspaceChangeEvent,
  type NativePluginUiRunnerWorkspaceChangesLease,
  type NativePluginUiRunnerWorkspaceReadCapability,
} from "./native-plugin-ui-runner-types.js";

/**
 * 宿主托管的原生 UI 贡献 runner（task 1.4）。
 *
 * ```text
 * invoke/subscribe（只接受清单声明的动作、订阅）
 *   → 声明 → 已授予能力 → 授权端口 → 输入/队列限额            （到这里没有任何子进程 I/O）
 *   → 按需 spawn（复用原生插件启动判定与环境白名单）→ ready（有预算）
 *   → 发 call/subscribe 帧（只带宿主生成的帧 id，不带身份/作用域/能力）
 *   → result/error：交付前复核授权；event：按调用方逐帧复核后进入各自有界队列
 *   → 迟到帧（已取消、已结算、旧订阅代次）丢弃并计数
 *   → 最后一个租约释放且无在途调用：shutdown → 宽限期 → SIGKILL → 等子进程真正退出 → 释放资源租约
 *   → 状态为 `stopping` 期间不 spawn 下一代；只有子进程退出且本代租约归还后才回到 `idle`，
 *     此时到达的动作/订阅才会取得新租约并重启
 * ```
 *
 * 授权与资源是注入端口：1.3 的 `NativePluginAuthority` / 运行时 owner 负责复核绑定，
 * 私有安装视图租约由 `acquire` 异步交付。这里不保存第二份授权/安装状态，也不解包宿主错误码
 * （撤权、安装失效等错误原样上抛）。
 */

export type NativePluginUiRunnerState = "idle" | "starting" | "ready" | "stopping" | "closed";

const HOST_SETTINGS_READ = "app.settings.read";
const HOST_SETTINGS_EVENT = "app.settings.changed";
const HOST_WORKSPACE_CHANGES_EVENT: NativePluginUiRunnerWorkspaceChangeEvent = "workspace.changed";
/** 宿主方向的事件不能经 runner 的 `subscribe` 产生同名自报订阅。 */
const HOST_ORIGIN_EVENTS: readonly string[] = [
  HOST_SETTINGS_EVENT,
  "workspace.changed",
  "workspace.todos.changed",
  "workspace.automations.changed",
  "projects.changed",
];
/**
 * 事件 → 唯一接受的读取授权。每个事件只跟一个读取切面，交叉组合一律不签发租约；
 * 执行授权与写授权都不在这张表里。
 */
const WORKSPACE_CHANGES_READ_CAPABILITIES: Readonly<
  Record<NativePluginUiRunnerWorkspaceChangeEvent, readonly NativePluginUiRunnerWorkspaceReadCapability[]>
> = {
  "workspace.automations.changed": ["workspace.automations.read"],
  "workspace.changed": [PLUGIN_GIT_READ_CAPABILITY, PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY],
  "workspace.todos.changed": ["workspace.todos.read"],
  "projects.changed": ["projects.read"],
};

export class NativePluginUiRunner {
  private readonly binding: NativePluginUiRunnerBinding;
  private readonly authority: NativePluginUiRunnerAuthorityPort;
  private readonly process: NativePluginUiRunnerProcess;
  private readonly calls: NativePluginUiRunnerCalls;
  private readonly subscriptions: NativePluginUiRunnerSubscriptions;
  private hostSettings?: {
    id: string;
    delivery: ReturnType<typeof createPluginHostPreferencesDelivery>;
  };
  private workspaceChanges?: {
    id: string;
    delivery: ReturnType<typeof createNativePluginUiRunnerWorkspaceChangesDelivery>;
  };
  private readonly hostRead?: NativePluginUiRunnerHostRead;
  private readonly pendingHostReads = new Set<string>();
  private readonly idleStopMs: number;
  private readonly maxInputBytes: number;
  private readonly maxDiagnostics: number;
  private readonly onDiagnostic?: (diagnostic: NativePluginUiRunnerDiagnostic) => void;
  private readonly diagnosticLog: NativePluginUiRunnerDiagnostic[] = [];
  private readonly counters: NativePluginUiRunnerCounters = {
    children: 0,
    droppedEvents: 0,
    lateFrames: 0,
    restarts: 0,
  };
  private idleTimer?: NodeJS.Timeout;
  private closed = false;
  private disposing?: Promise<void>;

  constructor(input: {
    binding: NativePluginUiRunnerBinding;
    resources: NativePluginUiRunnerResourcePort;
    authority: NativePluginUiRunnerAuthorityPort;
    hostRead?: NativePluginUiRunnerHostRead;
    options?: NativePluginUiRunnerOptions;
  }) {
    this.binding = input.binding;
    this.authority = input.authority;
    this.hostRead = input.hostRead;
    const options = input.options ?? {};
    this.idleStopMs = options.idleStopMs ?? NATIVE_PLUGIN_UI_RUNNER_DEFAULTS.idleStopMs;
    this.maxInputBytes = options.maxInputBytes ?? PLUGIN_UI_RUNNER_LIMITS.maxInputBytes;
    this.maxDiagnostics = options.maxDiagnostics ?? NATIVE_PLUGIN_UI_RUNNER_DEFAULTS.maxDiagnostics;
    this.onDiagnostic = options.onDiagnostic;
    this.process = new NativePluginUiRunnerProcess({
      binding: input.binding,
      delegate: {
        onError: (frame) => this.handleErrorFrame(frame),
        onEvent: (frame) => this.handleEventFrame(frame),
        onHostRead: (frame) => void this.handleHostRead(frame).catch(() => this.hostReadDeliveryFailed()),
        onHostSettingsEventAck: ({ id, sequence }) => {
          const lease = this.hostSettings;
          if (!lease || id !== lease.id || !lease.delivery.ack(sequence)) {
            this.counters.lateFrames += 1;
          }
          if (lease?.delivery.closed) this.closeHostSettings();
        },
        onHostWorkspaceChangesEventAck: ({ id, sequence }) => {
          const lease = this.workspaceChanges;
          if (!lease || id !== lease.id || !lease.delivery.ack(sequence)) {
            this.counters.lateFrames += 1;
          }
          if (lease?.delivery.closed) this.closeWorkspaceChanges();
        },
        onExit: (exit, wasReady, expected) => this.handleExit(exit, wasReady, expected),
        onFatal: (error, issue) => this.handleFatal(error, issue),
        onReady: () => {
          if (!this.subscriptions.resubscribe()) {
            this.handleFatal(
              pluginRunnerError(
                "plugin_runner_protocol_error",
                "Native plugin UI runner cannot resubscribe after restart",
              ),
              {
                category: "protocol",
                code: "plugin_runner_protocol_error",
                message: "Cannot resubscribe after runner restart",
                retryable: true,
              },
            );
          }
        },
        onResult: (frame) => this.handleResultFrame(frame),
        onStarted: () => {
          this.counters.children += 1;
          if (this.counters.children > 1) this.counters.restarts += 1;
        },
      },
      maxFrameBytes: options.maxFrameBytes,
      maxFramesPerSecond: options.maxFramesPerSecond,
      resources: input.resources,
      shutdownGraceMs: options.shutdownGraceMs ?? NATIVE_PLUGIN_UI_RUNNER_DEFAULTS.shutdownGraceMs,
      startupTimeoutMs:
        options.startupTimeoutMs ?? NATIVE_PLUGIN_UI_RUNNER_DEFAULTS.startupTimeoutMs,
      verifyAuthority: () => this.verifyAuthority(),
    });
    this.calls = new NativePluginUiRunnerCalls({
      callTimeoutMs: options.callTimeoutMs ?? NATIVE_PLUGIN_UI_RUNNER_DEFAULTS.callTimeoutMs,
      maxPendingCalls: options.maxPendingCalls ?? PLUGIN_UI_RUNNER_LIMITS.maxPendingCalls,
      onIdle: () => this.maybeIdleStop(),
      write: (frame) => this.process.write(frame),
    });
    this.subscriptions = new NativePluginUiRunnerSubscriptions({
      counters: this.counters,
      maxPendingEvents: options.maxPendingEvents ?? PLUGIN_UI_RUNNER_LIMITS.maxPendingEvents,
      maxSubscriptions: options.maxSubscriptions ?? PLUGIN_UI_RUNNER_LIMITS.maxSubscriptions,
      onFatal: (error, issue) => this.handleFatal(error, issue),
      onIdle: () => this.maybeIdleStop(),
      record: (issue) => this.record(issue),
      write: (frame) => this.process.write(frame),
    });
  }

  get state(): NativePluginUiRunnerState {
    if (this.closed) return "closed";
    return this.process.state;
  }

  get pluginId(): string {
    return this.binding.pluginId;
  }

  get scopeKey(): string {
    return this.binding.scopeKey;
  }

  /** 运行期计数：迟到帧、丢弃事件、重启与启动过的子进程数。 */
  get stats(): Readonly<NativePluginUiRunnerCounters> {
    return { ...this.counters };
  }

  diagnostics(): readonly NativePluginUiRunnerDiagnostic[] {
    return [...this.diagnosticLog];
  }

  subscriptionRetainCount(eventId: string): number {
    return this.subscriptions.retainCount(eventId);
  }

  /**
   * 执行一个清单声明的动作。校验顺序是硬约束：声明 → 已授予能力 → 授权 → 输入/队列限额，
   * 之后才启动子进程。失败一律 reject 带 `code` 的 `NativePluginUiRunnerError`。
   *
   * 正在空闲回收（`stopping`）时，启动会等上一代子进程真正退出并归还它自己的租约后才继续，
   * 两代子进程不会并存。
   */
  async invoke(
    actionId: string,
    input?: unknown,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<unknown> {
    this.requireOpen();
    const actionGate = checkAction(this.binding, actionId);
    if (!actionGate.ok) this.rejectGate(actionGate);
    const action: PluginUiActionDeclaration = actionGate.action;
    const capabilityGate = checkCapabilities(this.binding, action);
    if (!capabilityGate.ok) this.rejectGate(capabilityGate);
    this.verifyAuthority(action.requires);
    const inputGate = checkInput(input, this.maxInputBytes);
    if (!inputGate.ok) this.rejectGate(inputGate);
    const call = this.calls.open({
      actionId,
      capabilities: action.requires,
      hostRead: this.hostRead !== undefined && action.requires.some((id) => getPluginUiCapability(id)?.access === "read"),
      hasInput: inputGate.present,
      input,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
    try {
      await this.process.ensureReady();
      // 启动是异步的：期间可能已经 dispose。真正发帧前再确认一次并复核当前授权。
      this.requireOpen();
      this.verifyAuthority(action.requires);
    } catch (error) {
      // 启动期间被取消/超时/关闭：调用方拿到已经结算的那个错误，不再换一个新的失败码。
      if (!call.pending()) return call.promise;
      const failure = this.closed ? this.closedError() : error;
      this.calls.reject(call.id, failure);
      throw failure;
    }
    // 启动期间被取消/超时：不再发帧，按空闲回收已经启起来的子进程。
    if (!call.pending()) {
      this.maybeIdleStop();
      return call.promise;
    }
    if (!call.send()) {
      this.calls.reject(
        call.id,
        pluginRunnerError("plugin_runner_exited", "Native plugin UI runner is not accepting input"),
      );
      return call.promise;
    }
    return call.promise;
  }

  /**
   * 订阅一个清单声明的事件。多个消费者共享同一个子进程订阅：每次 `subscribe` 增加一个租约，
   * 最后一次 `release()` 才通知子进程退订并回收空闲进程。`options.authorize` 按调用方保存，
   * 每次交付前后分别复核；缺省用 runner 绑定的授权端口。
   */
  async subscribe(
    eventId: string,
    handler: NativePluginUiRunnerEventHandler,
    options: NativePluginUiRunnerSubscribeOptions = {},
  ): Promise<NativePluginUiRunnerLease> {
    this.requireOpen();
    if (HOST_ORIGIN_EVENTS.includes(eventId)) {
      throw pluginRunnerError("plugin_runner_undeclared_subscription", "Event originates from the Host");
    }
    const subscriptionGate = checkSubscription(this.binding, eventId);
    if (!subscriptionGate.ok) this.rejectGate(subscriptionGate);
    if (typeof handler !== "function") {
      throw pluginRunnerError(
        "plugin_runner_invalid_input",
        "Subscription handler must be a function",
      );
    }
    this.verifyAuthority();
    try {
      await this.process.ensureReady();
      // 启动是异步的：期间可能已经 dispose 或撤权，保留租约前再确认一次。
      this.requireOpen();
      this.verifyAuthority();
    } catch (error) {
      this.maybeIdleStop();
      throw this.closed ? this.closedError() : error;
    }
    return this.subscriptions.retain(
      eventId,
      handler,
      options.authorize ?? (() => this.verifyAuthority()),
    );
  }

  /** Scope-bound Host producer. The owner supplies committed snapshots; no child input starts a lease. */
  async watchHostSettings() {
    this.requireOpen();
    const subscription = checkSubscription(this.binding, HOST_SETTINGS_EVENT);
    if (!subscription.ok) this.rejectGate(subscription);
    const authorize = () => this.verifyAuthority([HOST_SETTINGS_READ]);
    if (
      this.binding.scope.kind !== "app" ||
      !this.binding.contribution.capabilities.includes(HOST_SETTINGS_READ) ||
      !this.binding.grantedCapabilities.includes(HOST_SETTINGS_READ)
    ) {
      throw pluginRunnerError("plugin_runner_capability_not_granted", "Host settings read is not granted");
    }
    authorize();
    try {
      await this.process.ensureReady(authorize);
      this.requireOpen();
      authorize();
      if (!this.process.supportsHostSettingsEvents) return undefined;
      if (this.hostSettings) {
        throw pluginRunnerError("plugin_runner_limits_exceeded", "Host settings lease already exists");
      }
      const id = `settings:${randomUUID()}`;
      const delivery = createPluginHostPreferencesDelivery({
        canDeliver: () => {
          authorize();
          return this.process.supportsHostSettingsEvents;
        },
        send: (sequence, payload) => this.process.write({
          type: "hostSettingsEvent", version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION, id, sequence, payload,
        }),
      });
      this.hostSettings = { id, delivery };
      this.clearIdleStop();
      return {
        get closed() { return delivery.closed; },
        offer: (snapshot: unknown): boolean => {
          if (delivery.closed) return false;
          try {
            authorize();
          } catch {
            this.closeHostSettings();
            return false;
          }
          const offered = delivery.offer(snapshot);
          if (delivery.closed) this.closeHostSettings();
          return offered;
        },
        release: () => { if (this.hostSettings?.id === id) this.closeHostSettings(); },
      };
    } finally {
      this.maybeIdleStop();
    }
  }

  private closeHostSettings(): void {
    this.hostSettings?.delivery.close();
    this.hostSettings = undefined;
    this.maybeIdleStop();
  }

  /**
   * 订阅工作区变更（默认 `workspace.changed`，也可以是两个领域事件）：一个授权 runner 最多一份租约，
   * 一个在途帧 + 一份最新待发 revision。变化只回答「这个工作区变过」，没有路径、内容或工作区标识；
   * 插件收到后自行重读有界视图。
   *
   * 事件与读取授权必须精确配对（见 `WORKSPACE_CHANGES_READ_CAPABILITIES`），贡献还必须声明正在订阅的
   * **那一个事件**。事件未声明、事件/授权交叉、读取能力不在本 runner 已签发绑定里、作用域不是
   * workspace 或 runner 未通告新帧时不开租约（不写任何帧）。
   */
  async watchHostWorkspaceChanges(
    readCapability: NativePluginUiRunnerWorkspaceReadCapability,
    event: NativePluginUiRunnerWorkspaceChangeEvent = HOST_WORKSPACE_CHANGES_EVENT,
  ): Promise<NativePluginUiRunnerWorkspaceChangesLease | undefined> {
    this.requireOpen();
    if (!Object.hasOwn(WORKSPACE_CHANGES_READ_CAPABILITIES, event)) {
      throw pluginRunnerError(
        "plugin_runner_capability_not_granted",
        "Host workspace changes require a named workspace event",
      );
    }
    const subscription = checkSubscription(this.binding, event);
    if (!subscription.ok) this.rejectGate(subscription);
    if (!WORKSPACE_CHANGES_READ_CAPABILITIES[event].includes(readCapability)) {
      throw pluginRunnerError(
        "plugin_runner_capability_not_granted",
        "Host workspace changes require the matching workspace read",
      );
    }
    if (
      this.binding.scope.kind !== "workspace" ||
      !this.binding.contribution.capabilities.includes(readCapability) ||
      !this.binding.grantedCapabilities.includes(readCapability)
    ) {
      throw pluginRunnerError(
        "plugin_runner_capability_not_granted",
        "Host workspace change reads are not granted",
      );
    }
    const authorize = () => this.verifyAuthority([readCapability]);
    authorize();
    try {
      await this.process.ensureReady(authorize);
      this.requireOpen();
      authorize();
      if (!this.process.supportsHostWorkspaceChangesEvents) return undefined;
      if (this.workspaceChanges) {
        throw pluginRunnerError(
          "plugin_runner_limits_exceeded",
          "Host workspace changes lease already exists",
        );
      }
      const id = `changes:${randomUUID()}`;
      const delivery = createNativePluginUiRunnerWorkspaceChangesDelivery({
        canDeliver: () => {
          authorize();
          return this.process.supportsHostWorkspaceChangesEvents;
        },
        send: (sequence, change) =>
          this.process.write({
            id,
            payload: change,
            sequence,
            type: "hostWorkspaceChangesEvent",
            version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
          }),
      });
      this.workspaceChanges = { delivery, id };
      this.clearIdleStop();
      return {
        get closed() {
          return delivery.closed;
        },
        eventId: event,
        offer: (change: { revision: number }): boolean => {
          if (delivery.closed) return false;
          try {
            authorize();
          } catch {
            this.closeWorkspaceChanges();
            return false;
          }
          const offered = delivery.offer(change);
          if (delivery.closed) this.closeWorkspaceChanges();
          return offered;
        },
        release: () => {
          if (this.workspaceChanges?.id === id) this.closeWorkspaceChanges();
        },
      };
    } finally {
      this.maybeIdleStop();
    }
  }

  private closeWorkspaceChanges(): void {
    this.workspaceChanges?.delivery.close();
    this.workspaceChanges = undefined;
    this.maybeIdleStop();
  }

  /** 停止 runner：拒绝在途调用、清空订阅、回收子进程并释放资源租约。幂等。 */
  dispose(): Promise<void> {
    if (!this.disposing) {
      this.closed = true;
      this.disposing = this.disposeInternal();
    }
    return this.disposing;
  }

  private async disposeInternal(): Promise<void> {
    this.clearIdleStop();
    this.closeHostSettings();
    this.closeWorkspaceChanges();
    this.calls.rejectAll(
      pluginRunnerError("plugin_runner_closed", "Native plugin UI runner was disposed"),
    );
    this.subscriptions.close();
    await this.process.stop();
  }

  private handleExit(
    exit: NativePluginUiRunnerChildExit,
    wasReady: boolean,
    expected: boolean,
  ): void {
    // 订阅帧属于旧子进程：一律失效，重启就绪后由 onReady 重新订阅。
    this.subscriptions.reset();
    this.closeHostSettings();
    this.closeWorkspaceChanges();
    // 计划内拆卸（空闲回收、关闭、已记过的致命错误）不结算等候重启的调用：
    // 它们还没写入帧，新子进程就绪后继续执行。只有意外退出会让在途帧失去应答。
    if (expected) return;
    this.calls.rejectAll(
      pluginRunnerError(
        "plugin_runner_exited",
        `Native plugin UI runner exited (code ${String(exit.code)}, signal ${String(exit.signal)}) before returning a result`,
      ),
    );
    this.record({
      category: "lifecycle",
      code: wasReady ? "plugin_runner_exited" : "plugin_runner_start_failed",
      message: wasReady ? "Runner process exited" : "Runner process exited before becoming ready",
      retryable: true,
    });
  }

  private handleResultFrame(frame: PluginUiRunnerResultFrame): void {
    const capabilities = this.calls.capabilitiesOf(frame.id);
    if (!capabilities) {
      this.counters.lateFrames += 1;
      return;
    }
    try {
      // 异步完成后交付前复核：期间撤权、重装或换代的 result 不交付。
      this.verifyAuthority(capabilities);
    } catch (error) {
      this.calls.reject(frame.id, error);
      return;
    }
    if (!this.calls.resolve(frame.id, frame.output)) this.counters.lateFrames += 1;
  }

  private handleErrorFrame(frame: PluginUiRunnerErrorFrame): void {
    const capabilities = this.calls.capabilitiesOf(frame.id);
    if (!capabilities) {
      this.counters.lateFrames += 1;
      return;
    }
    try {
      // 错误帧同样是交付：异步执行期间撤权、重装或换代的失败结果不交给调用方。
      this.verifyAuthority(capabilities);
    } catch (error) {
      this.calls.reject(frame.id, error);
      return;
    }
    this.record({
      category: "lifecycle",
      code: "plugin_runner_failed",
      message: "Declared action reported a failure",
      retryable: frame.retryable ?? false,
    });
    this.calls.reject(
      frame.id,
      Object.assign(pluginRunnerError("plugin_runner_failed", frame.message), {
        pluginCode: frame.code,
        retryable: frame.retryable ?? false,
      }),
    );
  }

  private handleEventFrame(frame: PluginUiRunnerEventFrame): void {
    this.subscriptions.handleEvent(frame);
  }

  private async handleHostRead(frame: PluginUiRunnerHostReadFrame): Promise<void> {
    const { id, sequence, capability, input } = frame;
    const call = this.calls.acceptHostRead(id, sequence);
    if (!call) {
      this.counters.lateFrames += 1;
      return;
    }
    const reply = (status: PluginUiRunnerHostReadResultFrame["status"], output?: unknown) => {
      const sent = this.process.write({
        type: "hostReadResult", version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION, id, sequence, status,
        ...(status === "ok" ? { output } : {}),
      });
      if (!sent && status !== "ok") this.hostReadDeliveryFailed();
      return sent;
    };
    const revalidate = () => {
      if (!this.calls.capabilitiesOf(id) || !this.process.isReady) return false;
      try {
        this.verifyAuthority(call.capabilities);
        return true;
      } catch (error) {
        this.calls.cancel(id, error);
        return false;
      }
    };
    if (!revalidate()) return;
    if (call.limitExceeded) {
      this.calls.cancel(id, pluginRunnerError("plugin_runner_limits_exceeded", "Action exceeded the Host read quota"));
      return;
    }
    if (!call.enabled || !call.capabilities.includes(capability) || getPluginUiCapability(capability)?.access !== "read" || !this.hostRead || !checkInput(input, this.maxInputBytes).ok) {
      reply("denied");
      return;
    }
    if (this.pendingHostReads.has(id) || this.pendingHostReads.size >= PLUGIN_UI_RUNNER_LIMITS.maxPendingHostReads) {
      reply("unavailable");
      return;
    }
    this.pendingHostReads.add(id);
    try {
      const output = await this.hostRead(capability, input, call.signal);
      // 读取跨越异步边界；动作结束或绑定撤销后，旧数据不能写入子进程。
      if (revalidate() && !reply("ok", output)) reply("unavailable");
    } catch {
      if (revalidate()) reply("unavailable");
    } finally {
      this.pendingHostReads.delete(id);
    }
  }

  private hostReadDeliveryFailed(): void {
    const message = "Runner is not accepting Host read results";
    this.handleFatal(pluginRunnerError("plugin_runner_limits_exceeded", message), {
      category: "limits", code: "plugin_runner_limits_exceeded", message, retryable: true,
    });
  }

  private handleFatal(error: NativePluginUiRunnerError, issue: NativePluginUiRunnerIssue): void {
    this.record(issue);
    this.closeHostSettings();
    this.closeWorkspaceChanges();
    this.calls.rejectAll(error);
    void this.process.stop();
  }

  private requireOpen(): void {
    if (this.closed) throw this.closedError();
  }

  private closedError(): NativePluginUiRunnerError {
    return pluginRunnerError("plugin_runner_closed", "Native plugin UI runner is closed");
  }

  /** 记录声明/限额类诊断并抛出对应的 runner 错误。 */
  private rejectGate(gate: NativePluginUiRunnerRejection): never {
    this.record(gate.issue);
    throw gate.error;
  }

  private verifyAuthority(capabilities?: readonly string[]): void {
    try {
      this.authority.verify(this.binding, capabilities ? { capabilities } : undefined);
    } catch (error) {
      this.record({
        category: "authority",
        code: "plugin_runner_authority_rejected",
        message: "Host rejected the plugin binding",
        retryable: false,
      });
      throw error;
    }
  }

  private maybeIdleStop(): void {
    if (this.closed) return;
    if (this.calls.size > 0 || this.subscriptions.size > 0 || this.hostSettings || this.workspaceChanges) {
      this.clearIdleStop();
      return;
    }
    if (!this.process.needsStop || this.idleTimer) return;
    if (this.idleStopMs <= 0) {
      void this.process.stop();
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      // 复查：等待期间可能已经有新的调用或订阅，不能把还在用的子进程停掉。
      this.maybeIdleStop();
    }, this.idleStopMs);
    this.idleTimer.unref?.();
  }

  private clearIdleStop(): void {
    if (!this.idleTimer) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private record(input: NativePluginUiRunnerIssue): void {
    const diagnostic: NativePluginUiRunnerDiagnostic = {
      contributionId: this.binding.contribution.id,
      pluginId: this.binding.pluginId,
      ...input,
    };
    this.diagnosticLog.push(diagnostic);
    if (this.diagnosticLog.length > this.maxDiagnostics) this.diagnosticLog.shift();
    try {
      this.onDiagnostic?.(diagnostic);
    } catch {
      // 诊断回调属于宿主装配，不能反噬 runner。
    }
  }
}
