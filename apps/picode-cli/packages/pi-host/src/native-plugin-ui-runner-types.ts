import type {
  PluginUiActionDeclaration,
  PluginUiContribution,
  PluginUiScope,
} from "@picode/contracts";

/**
 * 原生 UI 贡献 runner 的宿主端口与诊断契约（task 1.4）。
 *
 * 状态归属：runner 只持有「这次绑定下已声明动作/订阅」的运行态；插件身份、作用域、
 * 安装代次与授权集合都由 Host 在装配时签发，插件不能自报。资源与授权以注入端口接入，
 * 1.3 的 `NativePluginAuthority` 落地后由它实现，这里不复制授权状态。
 *
 * 生命周期：
 *
 * ```text
 * 绑定（Host 派生） + 已授予能力
 *   → invoke/subscribe：先查清单声明与能力 → 再复核授权 → 最后才启动子进程（I/O）
 *   → 子进程 ready → 发 call/subscribe 帧
 *   → result/error/event：复核授权后交付；过期 id、旧代次、旧附件一律丢弃
 *   → 最后一个租约释放且无在途调用 → 停止子进程并释放资源租约
 * ```
 */

export interface NativePluginUiRunnerBinding {
  pluginId: string;
  /** Host 已校验的 `kind: "ui"` 条目：动作、订阅与 `runner` 入口都只认它。 */
  contribution: PluginUiContribution;
  /** 绑定作用域（Host 派生）。请求不能靠参数扩大范围。 */
  scope: PluginUiScope;
  /** 作用域键，Host 派生并用于去重、租约与诊断；插件不能改写。 */
  scopeKey: string;
  /** 绑定代次：会话重载、附件换代或租约换代后前进，旧帧随之失效。 */
  generation: number;
  /** 不可变安装视图 identity；入口与根目录必须来自同一代次。 */
  installViewId: string;
  /** 该绑定当前已授予的能力 ID；插件不能自报，也不能在请求里追加。 */
  grantedCapabilities: readonly string[];
}

/**
 * 不可变资源租约：宿主从经摘要校验、按安装代次隔离的视图交付执行入口。
 * `release()` 幂等；runner 只在子进程真正退出后调用，最后一个消费者离开后宿主才能清理该副本。
 */
export interface NativePluginUiRunnerResourceLease {
  installViewId: string;
  /** 插件根：子进程 cwd，也是入口相对依赖的解析基准。 */
  rootPath: string;
  /** 该代次视图解析出的绝对入口路径（清单声明的是包内相对 `.mjs`）。 */
  entryPath: string;
  release(): void;
}

/**
 * 资源交付端口。视图失效时 acquire 异步 reject，不发新租约；同版本重导入期间旧入口不得指向新内容。
 * 取得期间宿主可能已经停止或关闭：runner 会立即 release 已取得的租约，不再 spawn。
 */
export interface NativePluginUiRunnerResourcePort {
  acquire(input: {
    pluginId: string;
    installViewId: string;
    /** 清单声明的包内相对入口；由宿主视图解析成绝对路径。 */
    entry: string;
  }): Promise<NativePluginUiRunnerResourceLease>;
}

/**
 * 单个调用方（页面实例、附件或连接）的授权复核：抛错即视为该调用方撤权、换代或租约失效。
 * 共享订阅按调用方分别保存，不用 runner 绑定的一次复核代替每个消费者的复核。
 */
export type NativePluginUiRunnerAuthorizer = () => void;

/**
 * 授权端口：读取前、提交前与异步交付前复核。撤权、重装、附件换代或租约换代时抛错，
 * runner 不解包该错误（宿主错误码原样上抛），只记录结构化诊断。
 */
export interface NativePluginUiRunnerAuthorityPort {
  verify(
    binding: NativePluginUiRunnerBinding,
    requirement?: { capabilities?: readonly string[] },
  ): void;
}

export type NativePluginUiRunnerErrorCode =
  | "plugin_runner_closed"
  | "plugin_runner_entry_missing"
  | "plugin_runner_undeclared_action"
  | "plugin_runner_undeclared_subscription"
  | "plugin_runner_capability_not_granted"
  | "plugin_runner_invalid_input"
  | "plugin_runner_queue_full"
  | "plugin_runner_authority_rejected"
  | "plugin_runner_spawn_failed"
  | "plugin_runner_start_failed"
  | "plugin_runner_protocol_error"
  | "plugin_runner_limits_exceeded"
  | "plugin_runner_exited"
  | "plugin_runner_failed"
  | "plugin_runner_timeout"
  | "plugin_runner_aborted"
  | "plugin_runner_handler_failed";

export interface NativePluginUiRunnerError extends Error {
  code: NativePluginUiRunnerErrorCode;
  /** 插件在 `error` 帧里自报的稳定错误码（仅 `plugin_runner_failed` 带）。 */
  pluginCode?: string;
  retryable?: boolean;
}

export function pluginRunnerError(
  code: NativePluginUiRunnerErrorCode,
  message: string,
): NativePluginUiRunnerError {
  return Object.assign(new Error(message), { code });
}

/** 结构化诊断：不含内容正文、子进程 stderr、凭据与本地私有路径。 */
export type NativePluginUiRunnerDiagnosticCategory =
  | "declaration"
  | "authority"
  | "lifecycle"
  | "limits"
  | "protocol";

/** 诊断条目去掉从绑定派生的两项：插件 ID 与贡献 ID。 */
export type NativePluginUiRunnerIssue = Omit<
  NativePluginUiRunnerDiagnostic,
  "contributionId" | "pluginId"
>;

export interface NativePluginUiRunnerDiagnostic {
  pluginId: string;
  contributionId: string;
  category: NativePluginUiRunnerDiagnosticCategory;
  code: NativePluginUiRunnerErrorCode;
  retryable: boolean;
  /** 宿主措辞：只描述失败类别，不回放插件写的内容。 */
  message: string;
  actionId?: string;
  eventId?: string;
  capabilityId?: string;
}

export interface NativePluginUiRunnerCounters {
  /** 迟到或已结算 id 的帧（取消、dispose、换代后补发）。 */
  lateFrames: number;
  /** 消费者过慢时丢弃的最旧中间态事件数。 */
  droppedEvents: number;
  /** 子进程重启次数（异常退出后按需重启）。 */
  restarts: number;
  /** 已启动的子进程数，用于验证清理。 */
  children: number;
}

export interface NativePluginUiRunnerOptions {
  sessionContext?: { sessionId: string; workspaceDir: string };
  startupTimeoutMs?: number;
  callTimeoutMs?: number;
  /** shutdown 帧之后等待退出的宽限；超时直接 SIGKILL，并等到进程真正退出再归还资源租约。 */
  shutdownGraceMs?: number;
  /** 空闲回收：0 表示最后一个租约释放后立即停止子进程。 */
  idleStopMs?: number;
  maxFrameBytes?: number;
  maxInputBytes?: number;
  maxPendingCalls?: number;
  maxSubscriptions?: number;
  maxPendingEvents?: number;
  maxFramesPerSecond?: number;
  maxDiagnostics?: number;
  onDiagnostic?: (diagnostic: NativePluginUiRunnerDiagnostic) => void;
}

/** 起停与回收的默认预算；帧与队列上限见 `PLUGIN_UI_RUNNER_LIMITS`。 */
export const NATIVE_PLUGIN_UI_RUNNER_DEFAULTS = {
  startupTimeoutMs: 15_000,
  callTimeoutMs: 30_000,
  shutdownGraceMs: 1_000,
  idleStopMs: 0,
  maxDiagnostics: 32,
} as const;

/** 单个订阅的共享租约：`release()` 幂等，最后一个租约释放时才结束关联工作。 */
export interface NativePluginUiRunnerLease {
  readonly eventId: string;
  readonly released: boolean;
  release(): void;
}

/** 订阅选项：授权按调用方分别保存，缺省用 runner 绑定复核。 */
export interface NativePluginUiRunnerSubscribeOptions {
  authorize?: NativePluginUiRunnerAuthorizer;
}

/**
 * 工作区变更通知只跟随这五种读取能力：每种事件各自一份读取授权，事件与授权必须精确配对。
 * 执行授权（如 `workspace.section.run`）在装配阶段决定 runner 是否启动，不属于这里。
 */
export type NativePluginUiRunnerWorkspaceReadCapability =
  | "workspace.git.read"
  | "workspace.files.read"
  | "workspace.todos.read"
  | "workspace.automations.read"
  | "projects.read";

/**
 * 租约创建时就固定的事件：同一租约上的每一帧都属于这一个事件。
 * `workspace.changed` 是文件失效（4.3），两个领域事件是待办/自动化的提交（4.4），
 * `projects.changed` 是窗口项目目录的提交（3.1）。
 */
export type NativePluginUiRunnerWorkspaceChangeEvent =
  | "workspace.changed"
  | "workspace.todos.changed"
  | "workspace.automations.changed"
  | "projects.changed";

/**
 * 工作区变更交付租约：一个在途帧 + 一份最新待发 revision。
 *
 * `offer` 只接受严格 `{ revision }`，且只接受比本租约已接受值更大的值；重复或迟到的旧值返回
 * `false` 且不占用槽位。`release()` 幂等，之后 `closed` 为 `true` 且不再写帧。
 */
export interface NativePluginUiRunnerWorkspaceChangesLease {
  readonly closed: boolean;
  /** 本租约固定的事件：调用方不能中途改写，也不能拿它接另一个事件的通知。 */
  readonly eventId: NativePluginUiRunnerWorkspaceChangeEvent;
  offer(change: { revision: number }): boolean;
  release(): void;
}

/** 私有存储失效租约：每代独立保留一个在途通知与最新待发 revision。 */
export interface NativePluginUiRunnerPluginSettingsChangesLease {
  readonly eventId: "plugin.settings.changed";
  readonly closed: boolean;
  offer(change: { revision: number }): boolean;
  release(): void;
}

/**
 * 会话历史失效租约（`session.history.changed`）。
 *
 * 序号空间不在 runner 里：`offer` 的 `sequence` 是 owner 历史更新订阅的帧号，`revision` 是
 * 该会话已提交历史的失效序号。租约不暴露会话、绑定或工作区，调用方只能转交这两份数字。
 * `closed` 为真后 `offer` 一律返回 `false`，不补发也不复活。
 */
export interface NativePluginUiRunnerSessionHistoryLease {
  readonly closed: boolean;
  offer(delivery: { sequence: number; revision: number }): boolean;
  release(): void;
}

export type NativePluginUiRunnerEventHandler = (payload: unknown) => void | Promise<void>;

/** Host-owned, read-only dispatch, scoped to the bindings supplied at assembly. */
export type NativePluginUiRunnerHostRead = (
  capability: string,
  input: unknown,
  signal: AbortSignal,
) => unknown;

/**
 * Host-owned write dispatch, scoped to the same bindings.
 *
 * 端口自己决定它服务哪条写能力：不在它服务范围内或输入不合法的能力一律抛错，
 * runner 把失败归一成 `denied`，不向子进程回放领域错误。
 */
export type NativePluginUiRunnerHostWrite = (
  capability: string,
  input: unknown,
  signal: AbortSignal,
) => unknown;

/** 一次性 promise 句柄：调用可能被取消、超时或随 runner 关闭而失败。 */
export interface NativePluginUiRunnerDeferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function createNativePluginUiRunnerDeferred<T>(): NativePluginUiRunnerDeferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  // 取消、超时与启动失败可能让这个 promise 无人等待：吞掉未处理拒绝。
  promise.catch(() => undefined);
  return { promise, reject, resolve };
}

/** 供调用方在发帧前判断动作是否声明过（宿主渲染器据此隐藏/禁用入口）。 */
export function findNativePluginUiAction(
  binding: NativePluginUiRunnerBinding,
  actionId: string,
): PluginUiActionDeclaration | undefined {
  return binding.contribution.actions.find((action) => action.id === actionId);
}
