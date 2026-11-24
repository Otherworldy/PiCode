import type {
  ZCodeProtocolError,
  ZCodeProtocolMessage,
  ZCodeProtocolNotification,
  ZCodeProtocolRequest,
  ZCodeProtocolRequestId,
  ZCodeProtocolResponse,
} from "@picode/shared";
import { zcodeProtocolMessageSchema, zcodeProtocolMethods } from "@picode/shared";
import { StringDecoder } from "node:string_decoder";
import type { Logger } from "@picode/contracts";

type ZCodeProtocolOutgoingMessage =
  | ZCodeProtocolError
  | ZCodeProtocolNotification
  | ZCodeProtocolRequest
  | ZCodeProtocolResponse;

type ZCodeProtocolMessageHandler = (
  message: ZCodeProtocolMessage,
) => Promise<ZCodeProtocolOutgoingMessage | undefined>;

const PROTOCOL_EOF_DRAIN_MS = 100;
const MAX_CONCURRENT_PI_SUBAGENT_DIRECTORY_READS = 4;

interface DirectoryReadDiagnostic {
  requestId: ZCodeProtocolRequestId;
  receivedAt: number;
}

/**
 * 从一条已经 JSON.parse 成功、但 schema 校验失败的载荷里尽力取出请求 id。
 *
 * host 侧的 pending 表按 id 索引：回包 id 对不上就只能等超时，用户看到的是「无响应」而不是
 * 「协议消息非法」。这里只接受字符串/数字，其它一律当作取不到。
 */
function extractRequestId(decoded: unknown): string | null {
  if (typeof decoded !== "object" || decoded === null || !("id" in decoded)) {
    return null;
  }
  const id = (decoded as { id?: unknown }).id;
  if (typeof id === "string" && id.length > 0) {
    return id;
  }
  if (typeof id === "number" && Number.isFinite(id)) {
    return String(id);
  }
  return null;
}
// MCP App 的请求由实例凭证和 callId 隔离；若与普通命令一起等待完成，
// uiCallTool 会挡住自己的 cancel/close，真实 stdio 链路将死锁。
const MCP_APP_CONCURRENT_METHODS = new Set<string>([
  zcodeProtocolMethods.mcpReadResource,
  zcodeProtocolMethods.mcpUiOpenInstance,
  zcodeProtocolMethods.mcpUiCloseInstance,
  zcodeProtocolMethods.mcpUiValidateInstance,
  zcodeProtocolMethods.mcpUiCallTool,
  zcodeProtocolMethods.mcpUiSampling,
  zcodeProtocolMethods.mcpUiCancelSampling,
  zcodeProtocolMethods.mcpUiCancelCall,
  zcodeProtocolMethods.mcpUiReadResource,
  zcodeProtocolMethods.mcpUiListResources,
  zcodeProtocolMethods.mcpUiListResourceTemplates,
  zcodeProtocolMethods.mcpUiSubscribeResource,
  zcodeProtocolMethods.mcpUiUnsubscribeResource,
  zcodeProtocolMethods.mcpUiRegisterAppTools,
  zcodeProtocolMethods.mcpUiUnregisterAppTools,
  zcodeProtocolMethods.mcpUiClaimAppToolCall,
  zcodeProtocolMethods.mcpUiResolveAppToolCall,
]);

function readAction(message: ZCodeProtocolMessage): string | undefined {
  if (!("params" in message)) return undefined;
  const params = message.params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return undefined;
  const action = (params as { action?: unknown }).action;
  return typeof action === "string" ? action : undefined;
}

/** 设置页只读。改目录、查更新、装插件仍走串行队列。 */
function isSettingsCatalogRead(message: ZCodeProtocolMessage): boolean {
  if (!("method" in message)) return false;
  const action = readAction(message);
  return (
    (message.method === zcodeProtocolMethods.piModelsMutate && action === "get") ||
    (message.method === zcodeProtocolMethods.piPlugins &&
      (action === "list" || action === "search" || action === "prerequisites"))
  );
}

/**
 * 面板动作调用是长活 runner 调用：让它进串行队列就会把同一连接上的 detach 与面板 close 挡在
 * 后面，用户关掉面板也停不下子进程。只旁路 `invoke`；list/open/close 仍走原有 FIFO，
 * 其它方法（含附件帧）语义不变。
 *
 * 这里只读未校验载荷里的 `operation.kind` 作分派提示，真正的形状校验仍由 server 侧 schema 完成。
 */
function isRunnerPanelInvoke(message: ZCodeProtocolMessage): boolean {
  if (!("method" in message)) return false;
  if (message.method !== zcodeProtocolMethods.nativePluginPanel) return false;
  const params = (message as { params?: unknown }).params;
  if (typeof params !== "object" || params === null) return false;
  const operation = (params as { operation?: unknown }).operation;
  if (typeof operation !== "object" || operation === null) return false;
  return (operation as { kind?: unknown }).kind === "invoke";
}

/**
 * 页面设置帧由 CLI 侧的实例注册表独占排序：如果等串行队列，模型回合会把 ACK 挡在后面，
 * 一帧在途槽位就再也放不出来。注册表的四个动作都是同步完成的，旁路不会改变到达顺序；
 * 其它方法的 FIFO 语义不变。
 */
function isNativePluginPageSettings(message: ZCodeProtocolMessage): boolean {
  return (
    "id" in message &&
    "method" in message &&
    message.method === zcodeProtocolMethods.nativePluginPageSettings
  );
}

/**
 * 面板快照的失效观察（`observe` / `await`）是停等请求：`await` 会在有界窗口内挂起。
 * 让它进串行队列就会把自己的 detach、会话 close 与面板 close 一并挡在后面，所以与 runner
 * `invoke` 一样旁路；挂起本身由 CLI 侧的观察注册表限为一个窗口并受 `holdMs` 约束。
 * 这里只读未校验载荷里的 `operation.kind` 作分派提示，形状校验仍在 server 侧 schema。
 */
function isNativePluginPanelObservation(message: ZCodeProtocolMessage): boolean {
  if (!("method" in message)) return false;
  if (message.method !== zcodeProtocolMethods.nativePluginPanel) return false;
  const params = (message as { params?: unknown }).params;
  if (typeof params !== "object" || params === null) return false;
  const operation = (params as { operation?: unknown }).operation;
  if (typeof operation !== "object" || operation === null) return false;
  const kind = (operation as { kind?: unknown }).kind;
  return kind === "observe" || kind === "await";
}

interface ZCodeProtocolNdjsonConnectionOptions {
  signal?: AbortSignal;
  clearPostResponseMessages?: () => void;
  handleMessage: ZCodeProtocolMessageHandler;
  input: NodeJS.ReadableStream;
  /** 仅 Pi 接线；未提供时保留旧 runtime 的普通 FIFO。 */
  isPiSubagentDirectoryReady?: () => boolean;
  logger?: Logger;
  onTransportClosed?: (error: Error) => void;
  output: NodeJS.WritableStream;
  takePostResponseMessages?: (
    requestId: ZCodeProtocolRequestId,
  ) => readonly ZCodeProtocolOutgoingMessage[];
  takePostResponseBatch?: (requestId: ZCodeProtocolRequestId) => {
    readonly messages: readonly ZCodeProtocolOutgoingMessage[];
    commit(): boolean;
  } | null;
}

export class ZCodeProtocolNdjsonConnection {
  private buffer = "";
  /** 跨 chunk 保留多字节字符；toString("utf8") 会把边界上的字符切成 U+FFFD。 */
  private readonly stdinDecoder = new StringDecoder("utf8");
  private processing: Promise<void> = Promise.resolve();
  private lastQueuedMessageStarted: Promise<void> = Promise.resolve();
  private readonly subagentDirectoryReads = new Set<Promise<void>>();
  private readonly closedPromise: Promise<void>;
  private resolveClosed!: () => void;
  private rejectClosed!: (error: Error) => void;
  private terminal = false;
  private transportCloseNotified = false;
  private draining = false;
  private drainTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: ZCodeProtocolNdjsonConnectionOptions) {
    this.closedPromise = new Promise((resolve, reject) => {
      this.resolveClosed = resolve;
      this.rejectClosed = reject;
    });
  }

  start(): void {
    this.options.input.on("data", this.onData);
    this.options.input.once("end", this.onClose);
    this.options.input.once("close", this.onClose);
    this.options.input.on("error", this.onError);
    this.options.output.on("error", this.onError);
    this.options.signal?.addEventListener("abort", this.onAbort, { once: true });
    if (this.options.signal?.aborted) this.onAbort();
  }

  waitForClose(): Promise<void> {
    return this.closedPromise;
  }

  send(message: ZCodeProtocolOutgoingMessage): void {
    this.writeMessage(message);
  }

  private writeMessage(
    message: ZCodeProtocolOutgoingMessage,
    diagnostic?: DirectoryReadDiagnostic,
  ): void {
    if (this.terminal) return;
    const writeStartedAt = performance.now();
    try {
      const line = `${JSON.stringify(message)}\n`;
      if (diagnostic) {
        this.logDirectoryStage(diagnostic, "write_started", writeStartedAt);
        this.options.output.write(line, (error?: Error | null) => {
          this.logDirectoryStage(diagnostic, error ? "write_failed" : "written", writeStartedAt);
        });
      } else {
        this.options.output.write(line);
      }
    } catch (error) {
      if (diagnostic) this.logDirectoryStage(diagnostic, "write_failed", writeStartedAt);
      this.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private readonly onData = (chunk: Buffer | string): void => {
    if (this.terminal || this.draining) return;
    // 必须是 StringDecoder：toString("utf8") 会把落在 chunk 边界上的多字节字符切成 U+FFFD。
    // stdin 默认没有 setEncoding，所以中文 prompt、中文路径、emoji 都会踩到这条。
    this.buffer +=
      typeof chunk === "string"
        ? this.stdinDecoder.write(Buffer.from(chunk, "utf8"))
        : this.stdinDecoder.write(chunk);
    // 快路径：没有完整行就不切分。原实现每解析一行都从 buffer 头 indexOf，
    // 单个大帧按 64KB 分片到达时会退化成 O(n²) 扫描。
    if (!this.buffer.includes("\n")) {
      return;
    }
    const segments = this.buffer.split("\n");
    // 最后一段是不完整行，留到下次。
    this.buffer = segments.pop() ?? "";
    for (const line of segments) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        this.dispatchLine(trimmed);
      }
    }
  };

  private readonly onClose = (): void => {
    if (this.terminal || this.draining) return;
    // 冲刷解码器尾部：最后一块可能停在一个多字节字符中途。
    this.buffer += this.stdinDecoder.end();
    const trailing = this.buffer.trim();
    if (trailing.length > 0) {
      this.dispatchLine(trailing);
      this.buffer = "";
    }
    this.draining = true;
    this.notifyTransportClosed(new Error("PiCode Protocol client connection closed"));
    // EOF 保留短请求半关闭响应，但挂起 handler 不能让进程永久保活。
    this.drainTimer = setTimeout(() => this.finish(), PROTOCOL_EOF_DRAIN_MS);
    void Promise.all([this.processing, ...this.subagentDirectoryReads]).then(
      () => this.finish(),
      (error: Error) => this.fail(error),
    );
  };

  private readonly onAbort = (): void => {
    this.notifyTransportClosed(new Error("PiCode Protocol runtime stopping"));
    this.finish();
  };

  private readonly onError = (error: Error): void => {
    this.notifyTransportClosed(error);
    this.fail(error);
  };

  private notifyTransportClosed(error: Error): void {
    if (this.transportCloseNotified) return;
    this.transportCloseNotified = true;
    this.options.onTransportClosed?.(error);
  }

  private finish(): void {
    if (this.terminal) return;
    this.terminal = true;
    this.detachInput();
    this.options.clearPostResponseMessages?.();
    this.resolveClosed();
  }

  private fail(error: Error): void {
    if (this.terminal) return;
    this.terminal = true;
    this.notifyTransportClosed(error);
    this.detachInput();
    this.options.clearPostResponseMessages?.();
    this.rejectClosed(error);
  }

  private detachInput(): void {
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.options.input.off("data", this.onData);
    this.options.input.off("end", this.onClose);
    this.options.input.off("close", this.onClose);
    this.options.signal?.removeEventListener("abort", this.onAbort);
    // 错误 listener 保留到流本身结束，吸收已经排入事件循环的迟到 stream error。
  }

  private dispatchLine(line: string): void {
    if (this.terminal) return;
    const message = this.decodeLine(line);
    if (!message) {
      return;
    }
    if ("id" in message && ("result" in message || "error" in message)) {
      // Agent 发出反向 request 前已同步登记 pending response。
      // 若 response 等待“最后一个排队请求开始”，后续普通请求会把等待点推到当前长请求之后，
      // 形成「当前请求等 response、response 等后续请求」的死锁。
      void this.handleMessage(message).catch((error: unknown) => {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      });
      return;
    }
    // 授权操作由独立的 workspace owner 管理，取消不能等待会话队列。
    if ("id" in message && "method" in message && message.method === zcodeProtocolMethods.piProviderAuth) {
      void this.handleMessage(message).catch(() => this.fail(new Error("Pi provider auth transport failed")));
      return;
    }
    const directoryRead =
      "id" in message &&
      "method" in message &&
      message.method === zcodeProtocolMethods.sessionSubagents
        ? { requestId: message.id, receivedAt: performance.now() }
        : undefined;
    if (directoryRead) {
      this.logDirectoryStage(directoryRead, "received");
      if (this.options.isPiSubagentDirectoryReady) {
        this.dispatchPiSubagentDirectoryRead(message, directoryRead);
        return;
      }
      this.logDirectoryStage(directoryRead, "queued_fifo");
    }
    if (this.shouldBypassProcessingQueue(message)) {
      // 停止/取消控制必须等它前面的普通请求真正进入 handler、建立 abort
      // controller，再越过该请求的异步执行；只延后一轮微任务会让控制请求提前成为空操作。
      void this.lastQueuedMessageStarted
        .then(() => this.handleMessage(message))
        .catch((error: unknown) => {
          this.fail(error instanceof Error ? error : new Error(String(error)));
        });
      return;
    }
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    this.lastQueuedMessageStarted = started;
    this.processing = this.processing
      .then(async () => {
        const handling = this.handleMessage(message, directoryRead);
        markStarted();
        await handling;
      })
      .catch((error: unknown) => {
        markStarted();
        this.fail(error instanceof Error ? error : new Error(String(error)));
      });
  }

  private dispatchPiSubagentDirectoryRead(
    message: ZCodeProtocolMessage,
    diagnostic: DirectoryReadDiagnostic,
  ): void {
    const ready = this.options.isPiSubagentDirectoryReady?.();
    if (!ready || this.subagentDirectoryReads.size >= MAX_CONCURRENT_PI_SUBAGENT_DIRECTORY_READS) {
      this.logDirectoryStage(diagnostic, ready ? "at_capacity" : "not_ready");
      this.writeMessage(
        {
          id: diagnostic.requestId,
          error: {
            code: -32000,
            message: ready ? "Subagent directory is busy" : "Subagent directory is not ready",
          },
        },
        diagnostic,
      );
      return;
    }
    // 目录只读已提交视图，不需要等待前序命令建立状态；限流时也不把查询塞回普通 FIFO。
    this.logDirectoryStage(diagnostic, "queued_read_only");
    const handling = Promise.resolve()
      .then(() => this.handleMessage(message, diagnostic))
      .catch((error: unknown) => {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      })
      .finally(() => this.subagentDirectoryReads.delete(handling));
    this.subagentDirectoryReads.add(handling);
  }

  private logDirectoryStage(
    diagnostic: DirectoryReadDiagnostic,
    stage: string,
    startedAt = diagnostic.receivedAt,
  ): void {
    this.options.logger?.info("PiCode Protocol subagent directory transport", {
      event: "zcode_protocol.subagent_directory.transport",
      requestId: diagnostic.requestId,
      stage,
      durationMs: Math.round(performance.now() - startedAt),
    });
  }

  private decodeLine(line: string): ZCodeProtocolMessage | null {
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch {
      this.options.logger?.warn("PiCode Protocol JSON parse failed", {
        event: "zcode_protocol.parse.failed",
        module: "bootstrap.zcode_protocol",
        status: "failed",
      });
      this.sendError("parse-error", -32700, "Parse error");
      return null;
    }

    const parsed = zcodeProtocolMessageSchema.safeParse(decoded);
    if (!parsed.success) {
      // 尽量带上真实请求 id：host 侧 pending 按 id 索引，用固定字符串回包会让那条请求
      // 一直等到超时（3 分钟），错误现场反而看不到。
      this.sendError(
        extractRequestId(decoded) ?? "invalid-message",
        -32600,
        "Invalid PiCode Protocol message",
        { issues: parsed.error.issues },
      );
      return null;
    }

    return parsed.data;
  }

  private shouldBypassProcessingQueue(message: ZCodeProtocolMessage): boolean {
    // 模型任务占住串行队列时，停止/取消请求必须仍能进入 server，
    // 才能把底层 AbortSignal 传给真实模型请求。控制面只旁路当前执行，普通请求仍保持串行。
    // 设置页的模型目录、插件列表和市场搜索是只读。跟会话命令排队会让首次打开一直停在「正在读取」。
    return (
      "id" in message &&
      "method" in message &&
      (message.method === zcodeProtocolMethods.sessionStop ||
        message.method === zcodeProtocolMethods.workspaceCancelGenerateText ||
        MCP_APP_CONCURRENT_METHODS.has(message.method) ||
        isRunnerPanelInvoke(message) ||
        // 页面资源、区块动作和等待安装锁的宿主保存不能挡住 close/detach。
        (message.method === zcodeProtocolMethods.nativePluginPage &&
          typeof message.params === "object" &&
          message.params !== null &&
          ["read", "invokeSection", "configureSettingsPage"].includes(String((message.params as { kind?: unknown }).kind))) ||
        message.method === zcodeProtocolMethods.nativePluginSessionMenu ||
        isNativePluginPageSettings(message) ||
        isNativePluginPanelObservation(message) ||
        isSettingsCatalogRead(message))
    );
  }

  private async handleMessage(
    message: ZCodeProtocolMessage,
    diagnostic?: DirectoryReadDiagnostic,
  ): Promise<void> {
    if (this.terminal) return;
    const handlerStartedAt = performance.now();
    if (diagnostic) this.logDirectoryStage(diagnostic, "handler_started");
    let response;
    try {
      response = await this.options.handleMessage(message);
    } finally {
      if (diagnostic) this.logDirectoryStage(diagnostic, "handler_finished", handlerStartedAt);
    }
    if (response) {
      // 确定性时序：先一次性 take 当前 request 的 outbox，再连续写 response
      // 与 notification。禁止 queueMicrotask/setTimeout 或依赖底层分包先后。
      const postResponseBatch =
        "id" in response && ("result" in response || "error" in response)
          ? (this.options.takePostResponseBatch?.(response.id) ?? {
              messages: this.options.takePostResponseMessages?.(response.id) ?? [],
              commit: () => true,
            })
          : { messages: [], commit: () => true };
      // output EPIPE 可能发生在 subscribe handler 在途期间。fail() 已清过
      // 当时的 outbox，但迟到 handler 仍可能新建 request entry；这里先 take 精确释放，
      // terminal 时不再写 response/initial，避免 close 后引用泄漏或继续写坏流。
      if (this.terminal) return;
      this.writeMessage(response, diagnostic);
      for (const postResponseMessage of postResponseBatch.messages) {
        this.send(postResponseMessage);
      }
      // 旧 outbox 在生成 logical frame 时已推进 publisher 水位。这里以
      // Writable.write() 未同步抛错作为“进入本 connection-owned queue”的 admission；
      // 后续异步 EPIPE 会终结整个 connection epoch，旧 subscription 不会在新管道复用。
      if (!this.terminal) postResponseBatch.commit();
    }
  }

  private sendError(id: string, code: number, message: string, data?: unknown): void {
    this.send({
      error: {
        code,
        data,
        message,
      },
      id,
    });
  }
}
