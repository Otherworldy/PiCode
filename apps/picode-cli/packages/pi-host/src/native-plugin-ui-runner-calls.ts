import { PLUGIN_UI_RUNNER_LIMITS, type PluginUiRunnerHostFrame } from "@picode/contracts";
import { resolveTimeout } from "./native-plugin-ui-runner-policy.js";
import {
  createNativePluginUiRunnerDeferred,
  pluginRunnerError,
  type NativePluginUiRunnerDeferred,
} from "./native-plugin-ui-runner-types.js";

/**
 * 在途动作调用登记表：限额、单次预算、abort、取消帧与迟到结果都在这里收口。
 *
 * 只登记宿主已经通过声明/能力/授权校验的调用；`open()` 之后调用方仍需等 ready
 * 才写帧，因此「启动期间被取消」不会留下一个没人应答的调用。
 */

export interface NativePluginUiRunnerCallsInput {
  sessionContext?: { sessionId: string; workspaceDir: string };
  callTimeoutMs: number;
  maxPendingCalls: number;
  /** 调用表可能变空时通知调用方做空闲回收。 */
  onIdle(): void;
  /** 只有 ready 之后才写帧；未就绪返回 false。 */
  write(frame: PluginUiRunnerHostFrame): boolean;
}

export interface NativePluginUiRunnerCallRequest {
  actionId: string;
  capabilities: readonly string[];
  selectedSession?:()=>string|undefined;
  hasInput: boolean;
  hostRead: boolean;
  hostWrite: boolean;
  input?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface PendingCall {
  selectedSession?:()=>string|undefined;
  id: string;
  actionId: string;
  capabilities: readonly string[];
  deferred: NativePluginUiRunnerDeferred<unknown>;
  sent: boolean;
  hostReadSequence: number;
  hostReadCount: number;
  hostReadEnabled: boolean;
  hostReadAbort?: AbortController;
  hostWriteSequence: number;
  hostWriteCount: number;
  hostWriteEnabled: boolean;
  hostWriteAbort?: AbortController;
  onAbort?: () => void;
  signal?: AbortSignal;
  timer?: NodeJS.Timeout;
}

export interface NativePluginUiRunnerOpenCall {
  id: string;
  promise: Promise<unknown>;
  /** 启动期间被取消或超时：不再发帧。 */
  pending(): boolean;
  /** 宿主生成的 `call` 帧；可选会话上下文来自已绑定的 runner。 */
  send(): boolean;
}

export class NativePluginUiRunnerCalls {
  private readonly calls = new Map<string, PendingCall>();
  private sequence = 0;

  constructor(private readonly input: NativePluginUiRunnerCallsInput) {}

  get size(): number {
    return this.calls.size;
  }

  /** 登记一个调用；限额、预算与已中止的信号在这里直接拒绝。 */
  open(request: NativePluginUiRunnerCallRequest): NativePluginUiRunnerOpenCall {
    if (request.signal?.aborted) {
      throw pluginRunnerError("plugin_runner_aborted", "Native plugin UI invocation was aborted");
    }
    if (this.calls.size >= this.input.maxPendingCalls) {
      throw pluginRunnerError(
        "plugin_runner_queue_full",
        `Native plugin UI runner already has ${this.input.maxPendingCalls} calls in flight`,
      );
    }
    const timeout = resolveTimeout(request.timeoutMs, this.input.callTimeoutMs);
    if (!timeout.ok) throw timeout.error;
    this.sequence += 1;
    const call: PendingCall = {
      actionId: request.actionId,
      selectedSession:request.selectedSession,
      capabilities: request.capabilities,
      deferred: createNativePluginUiRunnerDeferred<unknown>(),
      hostReadCount: 0,
      hostReadEnabled: request.hostRead,
      hostReadSequence: 0,
      hostWriteCount: 0,
      hostWriteEnabled: request.hostWrite,
      hostWriteSequence: 0,
      id: `call:${this.sequence}`,
      sent: false,
      signal: request.signal,
    };
    this.calls.set(call.id, call);
    call.timer = setTimeout(() => {
      this.abandon(
        call,
        pluginRunnerError(
          "plugin_runner_timeout",
          `Native plugin UI action exceeded ${timeout.timeoutMs}ms`,
        ),
      );
    }, timeout.timeoutMs);
    call.timer.unref?.();
    if (request.signal) {
      const signal = request.signal;
      call.onAbort = () =>
        this.abandon(
          call,
          Object.assign(
            pluginRunnerError("plugin_runner_aborted", "Native plugin UI invocation was aborted"),
            { cause: signal.reason },
          ),
        );
      signal.addEventListener("abort", call.onAbort, { once: true });
    }
    return {
      send: () => (call.sent = this.input.write({
        action: request.actionId,
        ...(request.hostRead ? { hostRead: true } : {}),
        ...(request.hostWrite ? { hostWrite: true } : {}),
        id: call.id,
        ...(request.hasInput ? { input: request.input } : {}),
        ...this.input.sessionContext,
        type: "call",
        version: 1,
      })),
      id: call.id,
      pending: () => this.calls.get(call.id) === call,
      promise: call.deferred.promise,
    };
  }

  /** 结算前查询该调用声明所需的能力；未知 id 返回 undefined（迟到帧）。 */
  capabilitiesOf(id: string): readonly string[] | undefined {
    const call = this.calls.get(id);
    return call?.sent ? call.capabilities : undefined;
  }

  acceptHostRead(id: string, sequence: number) {
    const call = this.calls.get(id);
    if (!call?.sent || sequence <= call.hostReadSequence) return undefined;
    call.hostReadSequence = sequence;
    call.hostReadCount += 1;
    return {
      capabilities: call.capabilities,
      enabled: call.hostReadEnabled,
      limitExceeded: call.hostReadCount > PLUGIN_UI_RUNNER_LIMITS.maxHostReadsPerCall,
      signal: (call.hostReadAbort ??= new AbortController()).signal,
    };
  }

  /**
   * 接受一次写在途帧：序号必须严格递增，重复或更小按迟到帧丢弃。
   * 额度与读分开计，写额度更小（同一 runner 同时只允许一个在途写）。
   */
  acceptHostWrite(id: string, sequence: number) {
    const call = this.calls.get(id);
    if (!call?.sent || sequence <= call.hostWriteSequence) return undefined;
    call.hostWriteSequence = sequence;
    call.hostWriteCount += 1;
    return {
      capabilities: call.capabilities,
      enabled: call.hostWriteEnabled,
      selectedSession:call.selectedSession,
      limitExceeded: call.hostWriteCount > PLUGIN_UI_RUNNER_LIMITS.maxHostWritesPerCall,
      signal: (call.hostWriteAbort ??= new AbortController()).signal,
    };
  }

  cancel(id: string, error: unknown): void {
    const call = this.calls.get(id);
    if (!call) return;
    if (call.sent) this.input.write({ id, type: "cancel", version: 1 });
    this.reject(id, error);
  }

  /** 结算一个在途调用；未知或已结算的 id 返回 false（迟到帧）。 */
  resolve(id: string, output: unknown): boolean {
    const call = this.calls.get(id);
    if (!call || !this.finish(call)) return false;
    call.deferred.resolve(output);
    return true;
  }

  reject(id: string, error: unknown): boolean {
    const call = this.calls.get(id);
    if (!call || !this.finish(call)) return false;
    call.deferred.reject(error);
    return true;
  }

  rejectAll(error: unknown): void {
    for (const call of Array.from(this.calls.values())) this.reject(call.id, error);
  }

  private abandon(call: PendingCall, error: Error): void {
    if (this.calls.get(call.id) !== call) return;
    // 先写取消帧再结算：结算会触发空闲回收，子进程可能立刻停止，取消帧不能丢。
    // 之后补来的 result 按迟到帧丢弃。
    this.cancel(call.id, error);
  }

  private finish(call: PendingCall): boolean {
    if (this.calls.get(call.id) !== call) return false;
    this.calls.delete(call.id);
    call.hostReadAbort?.abort();
    call.hostWriteAbort?.abort();
    if (call.timer) {
      clearTimeout(call.timer);
      call.timer = undefined;
    }
    if (call.signal && call.onAbort) call.signal.removeEventListener("abort", call.onAbort);
    this.input.onIdle();
    return true;
  }
}
