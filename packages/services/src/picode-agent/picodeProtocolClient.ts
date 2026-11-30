import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { ZCodeStorageStartupGate } from "#src/picode-agent/picodeStorageStartupGate.js";
import { randomUUID } from "node:crypto";
import { Emitter } from "@picode/rpc";
import type { IDisposable } from "@picode/rpc";
import type {
  ZCodeProtocolMethod,
  ZCodeProtocolNotification,
  ZCodeProtocolRequest,
  ZCodeProtocolRequestId,
  ZCodeProtocolTrace,
} from "@picode/shared";
import { zcodeProtocolMethods } from "@picode/shared";
import type { V4Method } from "@picode/shared/picode-protocol-v4";
import type { z } from "zod";
import type { ZCodeProtocolTransport } from "./picodeProtocolTransport.js";

/** 客户端可发的方法名：旧 zcodeProtocolMethods + v4/*（并存，收敛为 v4）。 */
type ZCodeProtocolClientMethod = ZCodeProtocolMethod | V4Method;

interface ZCodeProtocolClientOptions {
  requireStorageStartup?: boolean;
  requestTimeoutMs?: number;
}

interface ZCodeProtocolRequestTimeoutEvent {
  method: ZCodeProtocolClientMethod;
  requestId: ZCodeProtocolRequestId;
  timeoutMs: number;
}

interface PendingRequest<T> {
  method: string;
  observation: boolean;
  timeout: ReturnType<typeof setTimeout>;
  resumeTimeout: () => void;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  resultSchema?: z.ZodType<T>;
  cleanupAbort?: () => void;
  sentAt?: number;
}

interface ZCodeProtocolClientRequestOptions {
  /** 观测不得参与 runtime 健康判定或业务空闲续期；默认保持业务请求语义。 */
  lifecycle?: "operation" | "observation";
  signal?: AbortSignal;
  trace?: ZCodeProtocolTrace;
  timeoutMs?: number;
}

const DEFAULT_ZCODE_PROTOCOL_REQUEST_TIMEOUT_MS = 3 * 60_000;
const DIRECTORY_REQUEST_ID_PREFIX = "subagent-directory-";
const logger = createServiceLogger("zcode-protocol-client");

function logDirectoryStage(requestId: string, stage: string, startedAt?: number): void {
  logger.info(undefined, "PiCode Protocol subagent directory client", {
    event: "zcode_protocol.subagent_directory.client",
    requestId,
    stage,
    ...(startedAt === undefined ? {} : { durationMs: Math.round(performance.now() - startedAt) }),
  });
}

class ZCodeProtocolClientError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "ZCodeProtocolClientError";
  }
}

export class ZCodeProtocolRequestTimeoutError extends Error {
  constructor(
    readonly method: ZCodeProtocolClientMethod,
    readonly requestId: ZCodeProtocolRequestId,
    readonly timeoutMs: number,
  ) {
    super(`PiCode Protocol request timed out: ${method}`);
    this.name = "ZCodeProtocolRequestTimeoutError";
  }
}

export class ZCodeProtocolClient implements IDisposable {
  readonly storageStartup: ZCodeStorageStartupGate;
  private readonly pending = new Map<string, PendingRequest<unknown>>();
  private readonly notificationEmitter = new Emitter<ZCodeProtocolNotification>();
  private readonly requestEmitter = new Emitter<ZCodeProtocolRequest>();
  private readonly requestTimeoutEmitter = new Emitter<ZCodeProtocolRequestTimeoutEvent>();
  // 业务请求归零时触发；观测完成不能给被观察进程续命。
  private readonly pendingDrainedEmitter = new Emitter<void>();
  private readonly closeEmitter = new Emitter<void>();
  private readonly disposables: IDisposable[] = [];
  private nextRequestId = 1;
  private disposed = false;
  private readonly requestTimeoutMs: number;

  /**
   * client 是否已 dispose（进程被回收/transport 关闭后为 true）。
   * 调用方（如 getClient 复用 active entry）必须在复用前检查此标记，
   * 避免对一个已被 processManager 回收但尚未触发 onClose 的 client 发请求，
   * 否则会立即抛 "PiCode Protocol client is disposed"。
   */
  get isDisposed(): boolean {
    return this.disposed;
  }

  readonly onNotification = this.notificationEmitter.event;
  readonly onRequest = this.requestEmitter.event;
  readonly onRequestTimeout = this.requestTimeoutEmitter.event;
  readonly onPendingRequestsDrained = this.pendingDrainedEmitter.event;
  readonly onClose = this.closeEmitter.event;

  /** 当前尚未收到响应的请求数。 */
  get pendingRequestCount(): number {
    return this.pending.size;
  }

  get pendingOperationRequestCount(): number {
    let count = 0;
    for (const pending of this.pending.values()) if (!pending.observation) count += 1;
    return count;
  }

  constructor(
    private readonly transport: ZCodeProtocolTransport,
    options?: ZCodeProtocolClientOptions,
  ) {
    this.storageStartup = new ZCodeStorageStartupGate(options?.requireStorageStartup ?? false);
    // 看门狗在**本进程**里失败 gate 时不经过 handleMessage 的 failed 分支：那批在飞请求的
    // timeout 已在首帧被清掉、且不会 resumeTimeout()。只让 wait() 抛错不够 —— 它们在
    // pending 表里永远不结算，pendingOperationRequestCount 恒 >0，idle 回收随之永久关闭。
    // requireStorageStartup=false（自定义/旧部署命令）走的就是这条路径。
    const storageFailureSubscription = this.storageStartup.onDidChange((state) => {
      if (state.phase !== "failed") return;
      this.rejectAll(new Error(`SQLite startup failed: ${state.errorCode ?? "sql_failed"}`));
    });
    this.requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_ZCODE_PROTOCOL_REQUEST_TIMEOUT_MS;
    this.disposables.push(
      storageFailureSubscription,
      transport.onMessage((message) => this.handleMessage(message)),
      transport.onClose((event) => {
        this.storageStartup.dispose();
        const suffix = event.reason ? `: ${event.reason}` : "";
        this.rejectAll(new Error(`PiCode agent transport closed${suffix}`));
        this.closeEmitter.fire();
      }),
    );
  }

  get transportKind() {
    return this.transport.kind;
  }

  async request<T = unknown>(
    method: ZCodeProtocolClientMethod,
    params?: unknown,
    resultSchema?: z.ZodType<T>,
    options?: ZCodeProtocolClientRequestOptions,
  ): Promise<T> {
    const requestTimeoutMs = options?.timeoutMs ?? this.requestTimeoutMs;
    const deadline =
      options?.lifecycle === "observation" ? performance.now() + requestTimeoutMs : undefined;
    this.assertNotDisposed();
    const directoryId =
      method === zcodeProtocolMethods.sessionSubagents
        ? `${DIRECTORY_REQUEST_ID_PREFIX}${randomUUID()}`
        : undefined;
    // 观测从进入请求起共用一个截止时间，不能等 SQLite 就绪后再给完整预算。
    const observation =
      deadline === undefined ? undefined : { deadline, id: directoryId ?? this.nextRequestId++ };
    const timeoutError = (id: ZCodeProtocolRequestId) =>
      new ZCodeProtocolRequestTimeoutError(method, id, requestTimeoutMs);
    const readinessStartedAt = directoryId ? performance.now() : undefined;
    if (directoryId) logDirectoryStage(directoryId, "waiting_for_readiness", readinessStartedAt);
    try {
      if (this.storageStartup.isWaiting) {
        await this.storageStartup.wait(
          options?.signal,
          observation && { at: observation.deadline, error: () => timeoutError(observation.id) },
        );
      }
      this.assertNotDisposed();
      options?.signal?.throwIfAborted();
      if (directoryId) logDirectoryStage(directoryId, "ready", readinessStartedAt);
    } catch (error) {
      if (directoryId) logDirectoryStage(directoryId, "not_ready", readinessStartedAt);
      throw error;
    }
    const id = observation?.id ?? directoryId ?? this.nextRequestId++;
    const requestKey = String(id);
    const sentAt = directoryId ? performance.now() : undefined;
    const timeoutMs = observation
      ? Math.ceil(observation.deadline - performance.now())
      : requestTimeoutMs;
    if (observation && timeoutMs <= 0) throw timeoutError(id);

    const resultPromise = new Promise<T>((resolve, reject) => {
      const expire = () => {
        this.takePending(requestKey);
        const error = timeoutError(id);
        if (directoryId) logDirectoryStage(directoryId, "timed_out", sentAt);
        // 子进程仍存活但协议 event loop 已无响应时，只让单次 request 超时是不够的：
        // process manager 仍复用这个 stale client，导致后续 plugins/list 等请求连续卡在超时窗口。
        // 超时事件把“连接已不可信”的事实上抛给 owner，由 owner 负责淘汰进程。
        // 资源查询的短超时只表示本轮无数据，不能被升级成整个 Agent 的故障回收。
        if (!observation) {
          this.requestTimeoutEmitter.fire({ method, requestId: id, timeoutMs: requestTimeoutMs });
        }
        reject(error);
      };
      const timeout = setTimeout(expire, timeoutMs);

      const abortHandler = () => {
        if (!this.takePending(requestKey)) return;
        const reason = options?.signal?.reason;
        reject(
          reason instanceof Error ? reason : new DOMException("Request aborted", "AbortError"),
        );
      };
      const pending: PendingRequest<T> = {
        method,
        observation: Boolean(observation),
        timeout,
        resumeTimeout: () => {
          pending.timeout = setTimeout(expire, requestTimeoutMs);
        },
        resolve: resolve as (value: unknown) => void,
        reject,
        resultSchema,
        sentAt,
        cleanupAbort: () => options?.signal?.removeEventListener("abort", abortHandler),
      };
      this.pending.set(requestKey, pending as PendingRequest<unknown>);
      if (options?.signal?.aborted) {
        abortHandler();
      } else {
        options?.signal?.addEventListener("abort", abortHandler, { once: true });
      }
    });

    // 已在发送前取消的请求不能继续写入 transport；否则服务端会执行一个客户端已经
    // 放弃、也无法接收响应的模型任务。
    if (!this.pending.has(requestKey)) {
      return resultPromise;
    }

    const sending = (async () => {
      try {
        if (directoryId) logDirectoryStage(directoryId, "sending", sentAt);
        await this.transport.send({
          id,
          method,
          params,
          ...(options?.trace ? { trace: options.trace } : {}),
        });
      } catch (error) {
        if (directoryId) logDirectoryStage(directoryId, "send_failed", sentAt);
        this.takePending(requestKey);
        throw error;
      }
    })();

    // transport 写入可能仍在等回调。观测到期后立即结束调用，迟到的写入失败也有处理器。
    if (observation) return Promise.race([resultPromise, sending.then(() => resultPromise)]);

    // 业务请求仍先等写入，但这期间超时或后端拒绝也可能先结算 resultPromise。
    void resultPromise.catch(() => undefined);
    await sending;
    return resultPromise;
  }

  async notify(method: ZCodeProtocolClientMethod, params?: unknown): Promise<void> {
    this.assertNotDisposed();
    await this.transport.send({ method, params });
  }

  async respond(id: ZCodeProtocolRequestId, result: unknown): Promise<void> {
    this.assertNotDisposed();
    await this.transport.send({ id, result });
  }

  async respondError(
    id: ZCodeProtocolRequestId,
    error: { code: number; message: string; data?: unknown },
  ): Promise<void> {
    this.assertNotDisposed();
    await this.transport.send({ id, error });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disposeLocalResources();
    this.transport.dispose();
  }

  async disposeAndWait(): Promise<void> {
    const wasDisposed = this.disposed;
    if (!wasDisposed) {
      this.disposed = true;
      this.disposeLocalResources();
    }
    if (this.transport.disposeAndWait) {
      await this.transport.disposeAndWait();
      return;
    }
    if (!wasDisposed) {
      this.transport.dispose();
    }
  }

  private handleMessage(message: unknown): void {
    if (!message || typeof message !== "object") {
      return;
    }

    if ("id" in message && ("result" in message || "error" in message)) {
      const id = message.id;
      if (typeof id === "string" && id.startsWith(DIRECTORY_REQUEST_ID_PREFIX)) {
        const pending = this.pending.get(id);
        logDirectoryStage(
          id,
          pending ? ("error" in message ? "received_error" : "received") : "received_late",
          pending?.sentAt,
        );
      }
    }

    if ("result" in message && "id" in message) {
      this.resolveResponse(
        (message as { id: ZCodeProtocolRequestId; result: unknown }).id,
        (message as { result: unknown }).result,
      );
      return;
    }

    if ("error" in message && "id" in message) {
      const errorMessage = message as {
        id: ZCodeProtocolRequestId;
        error: { code: number; message: string; data?: unknown };
      };
      this.rejectResponse(
        errorMessage.id,
        new ZCodeProtocolClientError(
          errorMessage.error.message,
          errorMessage.error.code,
          errorMessage.error.data,
        ),
      );
      return;
    }

    if ("method" in message && "id" in message) {
      this.requestEmitter.fire(message as ZCodeProtocolRequest);
      return;
    }

    if ("method" in message) {
      if (
        message.method === "startup/storageState" &&
        this.storageStartup.accept((message as ZCodeProtocolNotification).params)
      ) {
        // 自定义/旧部署命令无法事先声明能力；首个请求可能已发出。只有首次合法启动帧
        // 能暂停业务计时器，ready 后恢复；观测的绝对截止时间不受启动帧影响。
        for (const pending of this.pending.values()) {
          if (pending.observation) continue;
          clearTimeout(pending.timeout);
          if (this.storageStartup.snapshot?.phase === "ready") pending.resumeTimeout();
        }
        if (this.storageStartup.snapshot?.phase === "failed") {
          this.rejectAll(
            new Error(`SQLite startup failed: ${this.storageStartup.snapshot.errorCode}`),
          );
        }
      }
      this.notificationEmitter.fire(message as ZCodeProtocolNotification);
    }
  }

  private resolveResponse(id: ZCodeProtocolRequestId, result: unknown): void {
    const pending = this.takePending(String(id));
    if (!pending) return;

    try {
      const parsed = pending.resultSchema ? pending.resultSchema.parse(result) : result;
      pending.resolve(parsed);
    } catch (error) {
      pending.reject(
        error instanceof Error
          ? error
          : new Error(`PiCode Protocol response parse failed: ${pending.method}`),
      );
    }
  }

  private rejectResponse(id: ZCodeProtocolRequestId, error: Error): void {
    this.takePending(String(id))?.reject(error);
  }

  private takePending(requestKey: string): PendingRequest<unknown> | undefined {
    const pending = this.pending.get(requestKey);
    if (!pending) return;
    clearTimeout(pending.timeout);
    pending.cleanupAbort?.();
    this.pending.delete(requestKey);
    if (!pending.observation && this.pendingOperationRequestCount === 0 && !this.disposed) {
      this.pendingDrainedEmitter.fire();
    }
    return pending;
  }

  private rejectAll(error: Error): void {
    const hadPending = this.pendingOperationRequestCount > 0;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.cleanupAbort?.();
      pending.reject(error);
    }
    this.pending.clear();
    if (hadPending && !this.disposed) {
      this.pendingDrainedEmitter.fire();
    }
  }

  private disposeLocalResources(): void {
    this.rejectAll(new Error("PiCode Protocol client disposed"));
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    this.storageStartup.dispose();
    this.notificationEmitter.dispose();
    this.requestEmitter.dispose();
    this.requestTimeoutEmitter.dispose();
    this.pendingDrainedEmitter.dispose();
    this.closeEmitter.dispose();
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("PiCode Protocol client is disposed");
    }
  }
}
