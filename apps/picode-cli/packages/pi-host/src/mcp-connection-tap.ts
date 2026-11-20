import type { JsonRpcMessage, JsonRpcRequest, McpTransport } from "@earendil-works/pi-mcp";

/**
 * 会话级 MCP 连接复用（单连接）。
 *
 * Pi 自己持有 `McpClient`，我们不另起服务和连接：在同一个 transport 上用一个独立字符串
 * id 空间（`picode:<n>`）发送宿主请求、答复服务器反向请求、接收通知。
 * 宿主的应答在交给 Pi 客户端前被消费，Pi 不会看到“unknown response id”。
 * 非 `picode/*` 消息原样透传，Pi 的工具调用与资源读取行为不变。
 */

const TAP_ID_PREFIX = "picode:";
const DEFAULT_TIMEOUT_MS = 30_000;
const NAMESPACE = "picode/";

export interface McpConnectionTapRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

type PendingEntry = {
  reject: (error: Error) => void;
  resolve: (result: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type McpConnectionTapRequestHandler = (
  params: unknown,
  context: { signal: AbortSignal },
) => unknown | Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tapError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function isPicodeTapMethod(method: unknown): boolean {
  return typeof method === "string" && method.startsWith(NAMESPACE);
}

export class McpConnectionTap {
  private sendRaw: ((message: JsonRpcMessage) => Promise<void>) | undefined;
  private nextId = 1;
  private closed = false;
  private ready = false;
  private readonly lifetime = new AbortController();
  private revokedOwner: string | undefined;
  private readonly pending = new Map<string, PendingEntry>();
  private readonly requestHandlers = new Map<string, McpConnectionTapRequestHandler>();
  private readonly notificationHandlers = new Map<
    string,
    Set<(params: unknown) => void>
  >();
  private readonly closeListeners = new Set<() => void>();

  constructor(
    readonly serverName: string,
    /** 连接归属的 `pluginId`（由 registry 在登记时固定）。用户自己的 server 没有。 */
    readonly owner?: string,
    private readonly onReady?: (tap: McpConnectionTap) => void,
  ) {}

  get signal(): AbortSignal {
    return this.lifetime.signal;
  }

  get isReady(): boolean {
    return this.ready && !this.closed;
  }

  markReady(): void {
    if (this.ready || this.closed) return;
    this.ready = true;
    this.onReady?.(this);
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  /** 宿主撤销后的连接：没有处理器时也要回答 `plugin_capability_revoked`，不说「没这个方法」。 */
  get revokedBy(): string | undefined {
    return this.revokedOwner;
  }

  markRevoked(pluginId: string | undefined): void {
    this.revokedOwner = pluginId;
  }

  /** 由 transport 包装器在建立时注入；同一连接上复用 Pi 的发送路径。 */
  bind(send: (message: JsonRpcMessage) => Promise<void>): void {
    this.sendRaw = send;
  }

  async request(
    method: string,
    params?: Record<string, unknown>,
    options?: McpConnectionTapRequestOptions,
  ): Promise<unknown> {
    const sendRaw = this.sendRaw;
    if (this.closed || !sendRaw) {
      throw tapError("plugin_capability_detached", `MCP connection "${this.serverName}" is closed`);
    }
    const signal = options?.signal;
    if (signal?.aborted) {
      throw tapError("plugin_capability_aborted", `MCP request aborted: ${method}`);
    }
    const id = `${TAP_ID_PREFIX}${this.nextId++}`;
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const promise = new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(tapError("plugin_capability_timeout", `MCP request timed out: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { reject: rejectPromise, resolve: resolvePromise, timer });
    });
    const onAbort = (): void => {
      const entry = this.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(tapError("plugin_capability_aborted", `MCP request aborted: ${method}`));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      // 换代可能发生在写入完成前，发送和应答必须同时等待，避免关闭变成未处理的拒绝。
      const sending = async () =>
        sendRaw({
          id,
          jsonrpc: "2.0",
          method,
          ...(params ? { params } : {}),
        } as JsonRpcMessage);
      const [result] = await Promise.all([promise, sending()]);
      return result;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      const entry = this.pending.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        this.pending.delete(id);
      }
    }
  }

  async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    if (this.closed || !this.sendRaw) return;
    await this.sendRaw({
      jsonrpc: "2.0",
      method,
      ...(params ? { params } : {}),
    } as JsonRpcMessage);
  }

  onNotification(method: string, listener: (params: unknown) => void): () => void {
    const set = this.notificationHandlers.get(method) ?? new Set();
    set.add(listener);
    this.notificationHandlers.set(method, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.notificationHandlers.delete(method);
    };
  }

  /** 连接关闭（会话结束、服务退出）。MCP Apps 实例据此关页面，不等下一次调用。 */
  onClose(listener: () => void): () => void {
    if (this.closed) {
      listener();
      return () => undefined;
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  onRequest(method: string, handler: McpConnectionTapRequestHandler): () => void {
    this.requestHandlers.set(method, handler);
    return () => {
      if (this.requestHandlers.get(method) === handler) this.requestHandlers.delete(method);
    };
  }

  /**
   * 宿主消费一条入站消息时返回 true，transport 不再交给 Pi。
   * 只接管 `picode/*` 方法与 `picode:` 响应；其余消息完全不变。
   */
  consumeInbound(message: JsonRpcMessage): boolean {
    if ("id" in message && !("method" in message)) {
      const id = message.id;
      if (typeof id !== "string" || !id.startsWith(TAP_ID_PREFIX)) return false;
      const entry = this.pending.get(id);
      if (!entry) return true;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if ("error" in message && message.error) {
        entry.reject(tapError("plugin_capability_error", message.error.message));
      } else {
        entry.resolve("result" in message ? message.result : undefined);
      }
      return true;
    }
    if ("method" in message) {
      const isPicode = isPicodeTapMethod(message.method);
      if (isPicode && "id" in message) {
        void this.answerInbound(message as JsonRpcRequest);
        return true;
      }
      if (!("id" in message)) {
        // 标准 MCP 通知（resources/updated 等）宿主也要看：分发后照旧交给 Pi。
        this.dispatchNotification(message.method as string, message.params);
      }
      return isPicode;
    }
    return false;
  }

  close(reason = "connection closed"): void {
    if (this.closed) return;
    this.closed = true;
    this.lifetime.abort();
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(tapError("plugin_capability_detached", `${reason}: ${this.serverName}`));
    }
    this.requestHandlers.clear();
    this.notificationHandlers.clear();
    const listeners = [...this.closeListeners];
    this.closeListeners.clear();
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // 监听器异常不能影响会话关闭。
      }
    }
  }

  private dispatchNotification(method: string, params: unknown): void {
    const set = this.notificationHandlers.get(method);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(params);
      } catch {
        // 监听器异常不能影响 Pi 的连接。
      }
    }
  }

  private async answerInbound(message: JsonRpcRequest): Promise<void> {
    const handler = this.requestHandlers.get(message.method);
    const controller = new AbortController();
    if (!handler || this.revokedOwner) {
      await this.reply({
        error: this.revokedOwner
          ? {
              code: -32000,
              message: `Capability channel of ${this.revokedOwner} was revoked`,
              data: { code: "plugin_capability_revoked" },
            }
          : { code: -32601, message: `Method not found: ${message.method}` },
        id: message.id,
      });
      return;
    }
    try {
      const result = await handler(message.params, { signal: controller.signal });
      await this.reply({ id: message.id, result: result ?? {} });
    } catch (error) {
      // 失败码必须随错误一起下发：只给文案的话插件无法按 `plugin_capability_*` 分支。
      const code = (error as { code?: unknown } | null)?.code;
      await this.reply({
        error: {
          code: -32000,
          message: error instanceof Error ? error.message : String(error),
          ...(typeof code === "string" ? { data: { code } } : {}),
        },
        id: message.id,
      });
    }
  }

  private async reply(payload: { id: unknown; result?: unknown; error?: unknown }): Promise<void> {
    if (!this.sendRaw || this.closed) return;
    await this.sendRaw({
      jsonrpc: "2.0",
      ...(payload.error ? { error: payload.error } : { result: payload.result ?? {} }),
      id: payload.id,
    } as JsonRpcMessage).catch(() => undefined);
  }
}

/**
 * 把 tap 挂到 Pi 自己的 transport 上。tap 的入站监听先于 Pi 客户端注册，
 * 因此 `picode:` 响应不会漏到 Pi 客户端。
 */
export function createTappedTransport(input: {
  inner: McpTransport;
  tap: McpConnectionTap;
  stamp: (message: JsonRpcMessage) => JsonRpcMessage | Promise<JsonRpcMessage>;
}): McpTransport {
  const { inner, tap, stamp } = input;
  const listeners = new Set<(message: JsonRpcMessage) => void>();
  let started = false;
  const send = async (message: JsonRpcMessage): Promise<void> => {
    await inner.send(await stamp(message));
    // Pi 初始化成功才会发送此通知，提前握手会撞上还未启动的 transport。
    if ("method" in message && message.method === "notifications/initialized") tap.markReady();
  };
  const detachInbound = inner.onMessage((message) => {
    if (tap.consumeInbound(message)) return;
    for (const listener of [...listeners]) listener(message);
  });
  inner.onClose(() => {
    tap.close();
    detachInbound();
  });
  tap.bind(send);
  return {
    start: async () => {
      if (started) return;
      started = true;
      await inner.start();
    },
    close: async () => {
      tap.close();
      await inner.close();
    },
    send,
    onMessage: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onError: (listener) => inner.onError(listener),
    onClose: (listener) => inner.onClose(listener),
    setProtocolVersion: inner.setProtocolVersion?.bind(inner),
  };
}
/**
 * 每个会话一份：按 namespaced server 名登记 tap，供宿主侧（能力宿主、MCP Apps bridge）
 * 复用 Pi 已经建立的连接。会话关闭时统一断开。
 */
export class McpTapRegistry {
  private readonly taps = new Map<string, McpConnectionTap>();
  private readonly generations = new Map<string, number>();
  private readonly readyListeners = new Set<(tap: McpConnectionTap) => void>();
  /** 已撤销的 `pluginId`：重连后的新连接也要继续回答 revoked，不能退成「没这个方法」。 */
  private readonly revoked = new Set<string>();

  get(serverName: string): McpConnectionTap | undefined {
    return this.taps.get(serverName);
  }

  /** 当前连接代次：重连后 +1，页面实例据此失效。 */
  generation(serverName: string): number {
    return this.generations.get(serverName) ?? 0;
  }

  ensure(serverName: string, owner?: string): McpConnectionTap {
    const existing = this.taps.get(serverName);
    // 已关闭的 tap 不能复用：重连必须换新实例，否则宿主通道永久 detached。
    if (existing?.isOpen && existing.owner === owner) return existing;
    return this.connect(serverName, owner);
  }

  connect(serverName: string, owner?: string): McpConnectionTap {
    this.taps.get(serverName)?.close("connection replaced");
    const created = new McpConnectionTap(serverName, owner, (tap) => {
      for (const listener of this.readyListeners) listener(tap);
    });
    if (owner && this.revoked.has(owner)) created.markRevoked(owner);
    this.taps.set(serverName, created);
    this.generations.set(serverName, (this.generations.get(serverName) ?? 0) + 1);
    return created;
  }

  /** 撤销一个插件的动态能力：当前 tap 与后续重建的 tap 都记住该归属已撤销。 */
  revoke(pluginId: string): void {
    this.revoked.add(pluginId);
    for (const tap of this.taps.values()) {
      if (tap.owner === pluginId) tap.markRevoked(pluginId);
    }
  }

  allow(pluginId: string): void {
    if (!this.revoked.delete(pluginId)) return;
    for (const tap of this.taps.values()) {
      if (tap.owner === pluginId) tap.markRevoked(undefined);
    }
  }

  onReady(listener: (tap: McpConnectionTap) => void): () => void {
    this.readyListeners.add(listener);
    return () => this.readyListeners.delete(listener);
  }

  names(): string[] {
    return [...this.taps.keys()];
  }

  closeAll(reason = "session closed"): void {
    for (const tap of this.taps.values()) tap.close(reason);
    this.taps.clear();
  }
}
