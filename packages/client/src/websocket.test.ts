import { afterEach, describe, expect, it, vi } from "vitest";
import { connectViaWebSocketConnection } from "./websocket.js";

/**
 * 建立阶段失败必须收回资源并 reject。
 *
 * 之前的实现先把 settled 置为 true 再执行 open 回调，回调里一抛错，promise 既不会
 * resolve 也不会 reject，调用方（手机远控 / 独立 Web）会一直停在连接中。
 */

type Listener = (event: unknown) => void;

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  bufferedAmount = 0;
  binaryType = "blob";
  closeCount = 0;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(): void {}

  close(): void {
    this.closeCount += 1;
    this.readyState = FakeWebSocket.CLOSED;
  }

  fire(type: string, event: unknown = {}): void {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener(event);
    }
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.fire("open");
  }
}

function firstSocket(): FakeWebSocket {
  const [socket] = FakeWebSocket.instances;
  if (!socket) throw new Error("expected a WebSocket instance");
  return socket;
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeWebSocket.instances = [];
});

describe("connectViaWebSocketConnection", () => {
  it("rejects and closes the socket when the open callback setup throws", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const setupError = new Error("tcp bridge setup failed");

    const pending = connectViaWebSocketConnection("ws://host.test/ws", {
      onOpenSocket: () => {
        throw setupError;
      },
    });
    const ws = firstSocket();

    ws.open();

    await expect(pending).rejects.toBe(setupError);
    // 已经建立的浏览器 socket 必须被关闭，不能被一条失败的连接一直占着。
    expect(ws.closeCount).toBe(1);
  });

  it("resolves a usable connection and releases it on dispose", async () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const opened: string[] = [];

    const pending = connectViaWebSocketConnection("ws://host.test/ws", {
      onOpenSocket: (socket) => opened.push(socket.url),
    });
    const ws = firstSocket();
    ws.open();

    const connection = await pending;
    expect(opened).toEqual(["ws://host.test/ws"]);
    expect(ws.closeCount).toBe(0);

    connection.dispose();
    expect(ws.closeCount).toBe(1);
    // 重复 dispose 是 no-op，不会重复关闭或抛错。
    connection.dispose();
    expect(ws.closeCount).toBe(1);
  });
});
