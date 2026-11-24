import {
  Emitter,
  VSBuffer,
  SocketProtocol,
  ChannelClient,
  type IMessagePassingProtocol,
  type ISocket,
} from "@picode/rpc";
import type { IServiceAccessor } from "@picode/services";
import { RemoteServiceAccess, type RemoteServiceAccessOptions } from "./remoteServiceAccess.js";

/** drain 的低水位：低于它就认为写队列已经排空。 */
const WS_DRAIN_THRESHOLD_BYTES = 65536;
const WS_DRAIN_MAX_WAIT_MS = 1_000;
const WS_DRAIN_POLL_INTERVAL_MS = 16;

export interface WebSocketConnectionCloseEvent {
  code: number;
  reason: string;
  wasClean: boolean;
}

interface WebSocketConnectionOptions extends RemoteServiceAccessOptions {
  onClose?: (event: WebSocketConnectionCloseEvent) => void;
  onOpenSocket?: (socket: WebSocket) => void;
}

/**
 * 一条带明确生命周期的 WebSocket service 连接。
 *
 * 换代（例如配对手机重连）时必须显式 dispose：否则旧 ChannelClient 上的挂起 RPC
 * 永远不会 settle，上层去重状态和 loading 会被一条已经断掉的连接一直占住。
 */
export interface WebSocketServiceConnection {
  services: IServiceAccessor;
  dispose(reason?: Error): void;
}

function wrapBrowserWebSocket(ws: WebSocket): ISocket {
  const onData = new Emitter<VSBuffer>();
  const onClose = new Emitter<void>();
  const onEnd = new Emitter<void>();

  ws.binaryType = "arraybuffer";
  ws.addEventListener("message", (e) => {
    onData.fire(VSBuffer.wrap(new Uint8Array(e.data as ArrayBuffer)));
  });
  ws.addEventListener("close", () => {
    onClose.fire();
    onEnd.fire();
  });
  ws.addEventListener("error", () => {
    onClose.fire();
    onEnd.fire();
  });

  return {
    onData: onData.event,
    onClose: onClose.event,
    onEnd: onEnd.event,
    write(buffer: VSBuffer) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(buffer.buffer as Uint8Array<ArrayBuffer>);
      }
    },
    end() {
      ws.close();
    },
    drain() {
      // 浏览器 WebSocket 没有 bufferedamountlow 事件，只能轮询 bufferedAmount。
      // 连接已关、队列已排空、或等待超过上限时立刻 resolve——流控不能把发送方卡死。
      if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount <= WS_DRAIN_THRESHOLD_BYTES) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const startedAt = Date.now();
        const tick = () => {
          if (
            ws.readyState !== WebSocket.OPEN ||
            ws.bufferedAmount <= WS_DRAIN_THRESHOLD_BYTES ||
            Date.now() - startedAt >= WS_DRAIN_MAX_WAIT_MS
          ) {
            resolve();
            return;
          }
          setTimeout(tick, WS_DRAIN_POLL_INTERVAL_MS);
        };
        setTimeout(tick, WS_DRAIN_POLL_INTERVAL_MS);
      });
    },
    dispose() {
      ws.close();
    },
  };
}

export function connectViaWebSocket(
  wsUrl: string,
  options?: WebSocketConnectionOptions,
): Promise<IServiceAccessor> {
  return connectViaWebSocketConnection(wsUrl, options).then((connection) => connection.services);
}

/**
 * 与 connectViaWebSocket 相同，但返回可释放的连接句柄。
 *
 * 断开或 dispose 之后所有挂起 RPC 立刻 fail-closed，重复 dispose 是 no-op。
 */
export function connectViaWebSocketConnection(
  wsUrl: string,
  options?: WebSocketConnectionOptions,
): Promise<WebSocketServiceConnection> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    let disposed = false;
    let client: ChannelClient | null = null;
    let protocol: SocketProtocol | null = null;

    const dispose = (reason?: Error) => {
      if (disposed) return;
      disposed = true;
      client?.dispose(reason);
      client = null;
      protocol?.dispose();
      protocol = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    };

    ws.addEventListener("error", () => {
      if (!settled) {
        reject(new Error(`WebSocket connection failed: ${wsUrl}`));
      }
    });
    ws.addEventListener("close", (event) => {
      options?.onClose?.({
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
      });

      if (!settled) {
        reject(
          new Error(
            event.reason
              ? `WebSocket closed before ready: ${event.reason}`
              : `WebSocket closed before ready (${event.code})`,
          ),
        );
        return;
      }
      // 传输已终结：让挂起 RPC 失败，而不是等一个永远不会完成的响应。
      dispose(new Error("WebSocket connection closed"));
    });

    ws.addEventListener("open", () => {
      // 建立阶段（open 回调里的接管钩子、协议与客户端构造）失败时必须收回资源并
      // reject：否则 settled 已经为 true，promise 永远不会 settle，调用方会一直等。
      try {
        options?.onOpenSocket?.(ws);
        const socket = wrapBrowserWebSocket(ws);
        protocol = new SocketProtocol(socket);
        client = new ChannelClient(protocol);
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        settled = true;
        dispose(failure);
        reject(failure);
        return;
      }
      settled = true;
      resolve({ services: new RemoteServiceAccess(client, options), dispose });
    });
  });
}

export function connectViaProtocol(protocol: IMessagePassingProtocol): IServiceAccessor {
  const client = new ChannelClient(protocol);
  return new RemoteServiceAccess(client);
}
