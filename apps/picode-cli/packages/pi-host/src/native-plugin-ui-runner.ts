import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import {
  PLUGIN_GIT_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY,
  PLUGIN_UI_RUNNER_LIMITS,
  PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
  PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY,
  getPluginUiCapability,
  getPluginUiEvent,
  type PluginUiActionDeclaration,
  type PluginUiRunnerErrorFrame,
  type PluginUiRunnerEventFrame,
  type PluginUiRunnerHostReadFrame,
  type PluginUiRunnerHostReadResultFrame,
  type PluginUiRunnerHostWriteFrame,
  type PluginUiRunnerHostWriteResultFrame,
  type PluginUiRunnerResultFrame,
} from "@picode/contracts";
import { createPluginHostPreferencesDelivery } from "@picode/shared";
import { STATUS_READ, STATUS_EVENT, createStatusDelivery } from "./native-plugin-status-delivery.js";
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
  type NativePluginUiRunnerHostWrite,
  type NativePluginUiRunnerIssue,
  type NativePluginUiRunnerLease,
  type NativePluginUiRunnerOptions,
  type NativePluginUiRunnerPluginSettingsChangesLease,
  type NativePluginUiRunnerResourcePort,
  type NativePluginUiRunnerSessionHistoryLease,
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

/** 帧上的序号与失效序号都只认正整数：0、负数、小数与超安全整数都按协议错误关闭租约。 */
function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

const HOST_SETTINGS_READ = "app.settings.read";
const HOST_SETTINGS_EVENT = "app.settings.changed";
const PLUGIN_SETTINGS_CHANGED_EVENT = "plugin.settings.changed";
const HOST_WORKSPACE_CHANGES_EVENT: NativePluginUiRunnerWorkspaceChangeEvent = "workspace.changed";
const SESSION_HISTORY_EVENT = "session.history.changed";
const SESSION_HISTORY_READ = "session.read";
const MAX_SESSION_HISTORY_READS = 16;
/** 宿主方向的事件不能经 runner 的 `subscribe` 产生同名自报订阅。 */
const HOST_ORIGIN_EVENTS: readonly string[] = [
  HOST_SETTINGS_EVENT,
  PLUGIN_SETTINGS_CHANGED_EVENT,
  SESSION_HISTORY_EVENT,
  "workspace.changed",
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
  private pluginSettingsChanges?: {
    id: string;
    ack(sequence: number): boolean;
    release(): void;
  };
  private sessionStatus?: ReturnType<typeof createStatusDelivery>;
  private sessionHistory?: {
    id: string;
    notificationInFlight?: number;
    acknowledgedSequence: number;
    acceptedReadSequence: number;
    readCount: number;
    readAbort?: AbortController;
    onAck?: (sequence: number) => void;
    onClose?: () => void;
    sent: number;
  };
  private readonly hostRead?: NativePluginUiRunnerHostRead;
  private readonly pendingHostReads = new Set<string>();
  private readonly hostWrite?: NativePluginUiRunnerHostWrite;
  private readonly pendingHostWrites = new Set<string>();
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
    hostWrite?: NativePluginUiRunnerHostWrite;
    options?: NativePluginUiRunnerOptions;
  }) {
    this.binding = input.binding;
    this.authority = input.authority;
    this.hostRead = input.hostRead;
    this.hostWrite = input.hostWrite;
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
        onHostWrite: (frame) => void this.handleHostWrite(frame).catch(() => this.hostWriteDeliveryFailed()),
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
        onHostPluginSettingsChangesEventAck: ({ id, sequence }) => {
          const lease = this.pluginSettingsChanges;
          if (!lease || id !== lease.id || !lease.ack(sequence)) {
            this.counters.lateFrames += 1;
          }
        },
        onHostSessionStatusEventAck: ({id,sequence}) => { if (!this.sessionStatus?.ack(id,sequence)) this.counters.lateFrames++; },
        onHostSessionHistoryEventAck: ({ id, sequence }) => {
          const lease = this.sessionHistory;
          if (!lease || id !== lease.id || lease.notificationInFlight !== sequence) {
            this.counters.lateFrames += 1;
            return;
          }
          // owner 可在回调内同步发下一格，重查资格仍属于这次已确认的通知。
          lease.acknowledgedSequence = sequence;
          lease.notificationInFlight = undefined;
          lease.onAck?.(sequence);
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
      sessionContext: options.sessionContext,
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
    options: { signal?: AbortSignal; timeoutMs?: number; selectedSession?:()=>string|undefined } = {},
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
      hostWrite: this.hostWrite !== undefined && action.requires.some((id) => getPluginUiCapability(id)?.access === "write"),
      selectedSession:options.selectedSession,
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
   * 订阅文件失效（默认 `workspace.changed`）、自动化提交或项目目录变更：一个授权 runner 最多一份租约，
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

  /**
   * Host 按已签发的 pluginId/workspaceKey 接入 owner 的实时提交信号；租约不接受其他目标。
   * detach、撤权或换代时，Host 中止 `signal`（也可直接 release），不等待后续 revision 或 ACK。
   */
  async watchHostPluginSettingsChanges(options: {
    /** 缺省读取公开目录。注入仅供 staged 验证。 */
    eventSupported?(eventId: typeof PLUGIN_SETTINGS_CHANGED_EVENT): boolean;
    signal?: AbortSignal;
    onClose?(): void;
  } = {}): Promise<NativePluginUiRunnerPluginSettingsChangesLease | undefined> {
    this.requireOpen();
    const eventId = PLUGIN_SETTINGS_CHANGED_EVENT;
    const supported = () =>
      options.eventSupported
        ? options.eventSupported(eventId) === true
        : getPluginUiEvent(eventId)?.supported === true;
    if (!supported()) return undefined;
    const subscription = checkSubscription(this.binding, eventId);
    if (!subscription.ok) this.rejectGate(subscription);
    const readCapability = PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY;
    if (
      this.binding.scope.kind !== "workspace" ||
      !this.binding.scope.workspaceKey?.trim() ||
      this.binding.contribution.scope !== "workspace" ||
      !this.binding.contribution.capabilities.includes(readCapability) ||
      !this.binding.grantedCapabilities.includes(readCapability)
    ) {
      throw pluginRunnerError(
        "plugin_runner_capability_not_granted",
        "Private settings reads are not granted",
      );
    }
    const authorize = () => {
      this.verifyAuthority([readCapability]);
      options.signal?.throwIfAborted();
    };
    authorize();
    try {
      await this.process.ensureReady(authorize);
      this.requireOpen();
      if (!supported() || !this.process.supportsHostPluginSettingsChangesEvents) return undefined;
      authorize();
      if (this.pluginSettingsChanges) {
        throw pluginRunnerError(
          "plugin_runner_limits_exceeded",
          "Private settings change lease already exists",
        );
      }
      const id = `plugin-settings-changes:${randomUUID()}`;
      const delivery = createNativePluginUiRunnerWorkspaceChangesDelivery({
        canDeliver: () => {
          authorize();
          return (
            this.pluginSettingsChanges?.id === id && this.process.supportsHostPluginSettingsChangesEvents
          );
        },
        send: (sequence, payload) =>
          this.process.write({
            id,
            payload,
            sequence,
            type: "hostPluginSettingsChangesEvent",
            version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
          }),
      });
      const release = () => {
        if (this.pluginSettingsChanges?.id !== id) return;
        this.pluginSettingsChanges = undefined;
        delivery.close();
        abortListener?.[Symbol.dispose]();
        try {
          options.onClose?.();
        } catch {
          // 装配方的清理回调不能阻断 runner 拆卸。
        }
        this.maybeIdleStop();
      };
      const abortListener = options.signal && addAbortListener(options.signal, release);
      // 即使尚无待发 revision，也要在 ACK 时复核，以免失效绑定继续占用租约。
      const withAuthority = (run: () => boolean): boolean => {
        if (delivery.closed) return false;
        try {
          authorize();
        } catch {
          release();
          return false;
        }
        const accepted = run();
        if (delivery.closed) release();
        return accepted;
      };
      this.pluginSettingsChanges = {
        id,
        ack: (sequence) => withAuthority(() => delivery.ack(sequence)),
        release,
      };
      this.clearIdleStop();
      return {
        get closed() {
          return delivery.closed;
        },
        eventId,
        offer: (change) => withAuthority(() => delivery.offer(change)),
        release,
      };
    } finally {
      this.maybeIdleStop();
    }
  }

  /**
   * 打开会话历史失效租约（`session.history.changed`）。
   *
   * 与工作区变更租约同一种生命周期，但不自己生成序号：**一格失效的 `sequence` 由 owner 的
   * 历史更新订阅给出**，这里只写帧、配对回执，不建立第二个序号空间或第二份合并队列。
   * 因此不重放、不按超时重发：owner 没收到 ACK 就不发下一格，断档由调用方重新订阅。
   *
   * 门禁：贡献声明了该事件、作用域是会话、`session.read` 已声明且已授予，并且子进程通告了
   * `sessionHistoryEvents`。任一不成立都不开租约（不写任何帧）。
   */
  async watchHostSessionHistory(options: {
    /** 子进程回执时回报：只对匹配在途序号的 ACK 调用一次。 */
    onAck?(sequence: number): void;
    /** 租约结束时通知装配方归还 publisher 订阅。 */
    onClose?(): void;
  } = {}): Promise<NativePluginUiRunnerSessionHistoryLease | undefined> {
    this.requireOpen();
    const subscription = checkSubscription(this.binding, SESSION_HISTORY_EVENT);
    if (!subscription.ok) this.rejectGate(subscription);
    if (
      this.binding.scope.kind !== "session" ||
      !this.binding.contribution.capabilities.includes(SESSION_HISTORY_READ) ||
      !this.binding.grantedCapabilities.includes(SESSION_HISTORY_READ)
    ) {
      throw pluginRunnerError(
        "plugin_runner_capability_not_granted",
        "Host session history reads are not granted",
      );
    }
    const authorize = () => this.verifyAuthority([SESSION_HISTORY_READ]);
    authorize();
    try {
      await this.process.ensureReady(authorize);
      this.requireOpen();
      authorize();
      if (!this.process.supportsSessionHistoryEvents) return undefined;
      if (this.sessionHistory) {
        throw pluginRunnerError(
          "plugin_runner_limits_exceeded",
          "Host session history lease already exists",
        );
      }
      const id = `history:${randomUUID()}`;
      const lease: NonNullable<NativePluginUiRunner["sessionHistory"]> = {
        id,
        onAck: options.onAck,
        onClose: options.onClose,
        acknowledgedSequence: 0,
        acceptedReadSequence: 0,
        readCount: 0,
        sent: 0,
      };
      this.sessionHistory = lease;
      this.clearIdleStop();
      // 箭头函数保留 runner 自身的 `this`：对象字面量里的 getter 会把它换成租约本身。
      const isClosed = () => this.sessionHistory !== lease;
      return {
        get closed() {
          return isClosed();
        },
        offer: (delivery): boolean => {
          if (this.sessionHistory !== lease) return false;
          // 交付只有两个正整数：序号与序号，没有会话、条目或正文。
          if (!isPositiveSafeInteger(delivery.sequence) || !isPositiveSafeInteger(delivery.revision)) {
            this.closeSessionHistory(lease);
            return false;
          }
          // 序号由 owner 单调推进：重复/倒退的帧计为迟到帧，已有在途帧时只丢弃这一格（不排队）。
          if (delivery.sequence <= lease.sent || lease.notificationInFlight !== undefined) {
            if (delivery.sequence <= lease.sent) this.counters.lateFrames += 1;
            return true;
          }
          try {
            authorize();
          } catch {
            this.closeSessionHistory(lease);
            return false;
          }
          lease.sent = delivery.sequence;
          lease.notificationInFlight = delivery.sequence;
          const sent = this.process.write({
            id,
            payload: { revision: delivery.revision },
            sequence: delivery.sequence,
            type: "hostSessionHistoryEvent",
            version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION,
          });
          if (!sent) this.closeSessionHistory(lease);
          return sent;
        },
        release: () => this.closeSessionHistory(lease),
      };
    } finally {
      this.maybeIdleStop();
    }
  }

  /** 只接受 Host 状态投影的变化；插件向宿主自报的同名旧事件不是状态信源。 */
  async watchHostSessionStatus(current: () => boolean, onClose: () => void) {
    this.requireOpen();
    const read = this.hostRead;
    const allow = () => {
      if (!current() || this.closed || !read || this.binding.scope.kind !== "session" ||
          !this.binding.contribution.subscriptions.includes(STATUS_EVENT) ||
          !this.binding.contribution.capabilities.includes(STATUS_READ) || !this.binding.grantedCapabilities.includes(STATUS_READ)) return false;
      try { this.verifyAuthority([STATUS_READ]); return true; } catch { return false; }
    };
    if (!allow() || !read) return;
    try {
      await this.process.ensureReady(() => { if (!allow()) throw this.closedError(); });
      if (!allow() || !this.process.supportsSessionStatusEvents || this.sessionStatus) return;
      const lease = createStatusDelivery({read, current: () => allow() && this.process.supportsSessionStatusEvents,
        post: frame => this.process.write(frame), onClose: () => {
          if (this.sessionStatus === lease) this.sessionStatus = undefined;
          try { onClose(); } finally { this.maybeIdleStop(); }
        }});
      this.sessionStatus = lease;
      this.clearIdleStop();
      return lease;
    } finally { this.maybeIdleStop(); }
  }

  /** 幂等关闭：丢掉在途序号与回调，之后的 `offer` 一律返回 false。 */
  private closeSessionHistory(lease?: NativePluginUiRunner["sessionHistory"]): void {
    if (!lease || this.sessionHistory !== lease) return;
    // 先摘除租约，防止归还对端或中止读口时重入关闭。
    this.sessionHistory = undefined;
    lease.notificationInFlight = undefined;
    lease.readAbort?.abort();
    lease.readAbort = undefined;
    lease.onClose?.();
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
    this.sessionStatus?.release();
    this.closeHostSettings();
    this.closeWorkspaceChanges();
    this.pluginSettingsChanges?.release();
    this.closeSessionHistory(this.sessionHistory);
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
    this.sessionStatus?.release();
    this.closeHostSettings();
    this.closeWorkspaceChanges();
    this.pluginSettingsChanges?.release();
    this.closeSessionHistory(this.sessionHistory);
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
    if (frame.statusLeaseId !== undefined) {
      await this.sessionStatus?.read(frame);
      return;
    }
    if (frame.historyLeaseId !== undefined) {
      await this.handleSessionHistoryRead(frame);
      return;
    }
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

  private async handleSessionHistoryRead(frame: PluginUiRunnerHostReadFrame): Promise<void> {
    const lease = this.sessionHistory;
    const { id, sequence, capability, input, historyLeaseId } = frame;
    if (
      !lease || historyLeaseId !== lease.id || id !== lease.id || lease.acknowledgedSequence === 0 ||
      !isPositiveSafeInteger(sequence) || sequence <= lease.acceptedReadSequence
    ) {
      this.counters.lateFrames += 1;
      return;
    }
    const authorize = () => {
      try {
        this.verifyAuthority([SESSION_HISTORY_READ]);
        return true;
      } catch {
        this.closeSessionHistory(lease);
        return false;
      }
    };
    if (!authorize()) return;
    const reply = (status: PluginUiRunnerHostReadResultFrame["status"], output?: unknown) =>
      this.process.write({
        type: "hostReadResult", version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION, id, sequence, status,
        ...(status === "ok" ? { output } : {}),
      });
    lease.acceptedReadSequence = sequence;
    if (capability !== SESSION_HISTORY_READ || !this.hostRead || !checkInput(input, this.maxInputBytes).ok) {
      if (!reply("denied")) this.closeSessionHistory(lease);
      return;
    }
    if (lease.readAbort) {
      if (!reply("unavailable")) this.closeSessionHistory(lease);
      return;
    }
    lease.readCount += 1;
    const abort = (lease.readAbort = new AbortController());
    let result: { output: unknown } | undefined;
    try {
      result = { output: await this.hostRead(SESSION_HISTORY_READ, input, abort.signal) };
    } catch {
      // 读口失败结算为 unavailable，撤权或关闭后的失败仍按迟到计数。
    }
    if (this.sessionHistory !== lease || abort.signal.aborted || !this.process.isReady || !authorize()) {
      this.counters.lateFrames += 1;
      return;
    }
    lease.readAbort = undefined;
    const sent = (result && reply("ok", result.output)) || reply("unavailable");
    if (!sent || lease.readCount === MAX_SESSION_HISTORY_READS) this.closeSessionHistory(lease);
  }

  /**
   * 写帧：与读帧同一套「在途 → 声明/额度 → 授权 → 端口 → 复核后才回执」顺序。
   *
   * 写没有可回滚的中间态：端口提交成功就代表已落盘，因此这里只决定「回执能不能交付」，
   * 撤销发生在提交之后不回滚那次写入（越过 owner 提交点的结果保留真实结果）。
   */
  private async handleHostWrite(frame: PluginUiRunnerHostWriteFrame): Promise<void> {
    const { id, sequence, capability, input } = frame;
    const call = this.calls.acceptHostWrite(id, sequence);
    if (!call) {
      this.counters.lateFrames += 1;
      return;
    }
    const reply = (status: PluginUiRunnerHostWriteResultFrame["status"], output?: unknown) => {
      const sent = this.process.write({
        type: "hostWriteResult", version: PLUGIN_UI_RUNNER_PROTOCOL_VERSION, id, sequence, status,
        ...(status === "ok" ? { output } : {}),
      });
      if (!sent && status !== "ok") this.hostWriteDeliveryFailed();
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
      this.calls.cancel(id, pluginRunnerError("plugin_runner_limits_exceeded", "Action exceeded the Host write quota"));
      return;
    }
    if (!call.enabled || !call.capabilities.includes(capability) || getPluginUiCapability(capability)?.access !== "write" || !this.hostWrite || !checkInput(input, this.maxInputBytes).ok) {
      reply("denied");
      return;
    }
    if (this.pendingHostWrites.size >= PLUGIN_UI_RUNNER_LIMITS.maxPendingHostWrites) {
      reply("unavailable");
      return;
    }
    this.pendingHostWrites.add(id);
    try {
      const output = await this.hostWrite(capability, input, call.signal,call.selectedSession);
      // 写入跨越异步边界；动作结束或绑定撤销后不再交付回执。
      if (revalidate() && !reply("ok", output)) this.hostWriteReceiptLost();
    } catch {
      if (revalidate()) reply("unavailable");
    } finally {
      this.pendingHostWrites.delete(id);
    }
  }

  private hostWriteDeliveryFailed(): void {
    const message = "Runner is not accepting Host write results";
    this.handleFatal(pluginRunnerError("plugin_runner_limits_exceeded", message), {
      category: "limits", code: "plugin_runner_limits_exceeded", message, retryable: true,
    });
  }

  /**
   * 端口已经提交（越过 owner 提交点）但成功回执没能入有界写缓冲。
   *
   * 这种情况下写入可能已经落盘：终止同一代子进程并结算这一代在途动作，措辞只描述
   * 「回执丢失、结果未知」，不能把它当成未持久化，也不能静默丢弃后让子进程继续跑。
   */
  private hostWriteReceiptLost(): void {
    const message =
      "Runner dropped the Host write result; the committed write may already be persisted";
    this.handleFatal(pluginRunnerError("plugin_runner_limits_exceeded", message), {
      category: "limits", code: "plugin_runner_limits_exceeded", message, retryable: true,
    });
  }

  private hostReadDeliveryFailed(): void {
    const message = "Runner is not accepting Host read results";
    this.handleFatal(pluginRunnerError("plugin_runner_limits_exceeded", message), {
      category: "limits", code: "plugin_runner_limits_exceeded", message, retryable: true,
    });
  }

  private handleFatal(error: NativePluginUiRunnerError, issue: NativePluginUiRunnerIssue): void {
    this.record(issue);
    this.sessionStatus?.release();
    this.closeHostSettings();
    this.closeWorkspaceChanges();
    this.pluginSettingsChanges?.release();
    this.closeSessionHistory(this.sessionHistory);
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
    if (
      this.calls.size > 0 ||
      this.subscriptions.size > 0 ||
      this.hostSettings ||
      this.workspaceChanges ||
      this.pluginSettingsChanges ||
      this.sessionHistory || this.sessionStatus
    ) {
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
