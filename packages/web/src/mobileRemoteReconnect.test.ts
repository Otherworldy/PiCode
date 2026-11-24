import { describe, expect, it } from "vitest";
import { MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE } from "@picode/shared";
import {
  MOBILE_REMOTE_RETRY_DELAYS_MS,
  MOBILE_REMOTE_TERMINAL_CLOSE_CODES,
  createMobileRemoteReconnector,
  type MobileRemoteCloseEvent,
  type MobileRemoteTerminalReason,
} from "./mobileRemoteReconnect.js";

/**
 * 配对手机 `/mobile` 的重连契约：
 * - 传输断开后只重建到同一 Host `/ws` 的连接，并把新附件交给 UI 换代；
 * - 旧 generation 的 close 与迟到的 connect 结果都不能改写当前附件；
 * - 重试有界，明确的鉴权/配对终结直接进入终态；
 * - 控制器本身不发任何 RPC/写操作（没有 send 路径），因此不存在重连重放。
 */

interface FakeServices {
  attempt: number;
}

interface FakeConnection {
  services: FakeServices;
  disposeCalls: number;
  dispose(reason?: Error): void;
}

const TRANSIENT_CLOSE: MobileRemoteCloseEvent = { code: 1006, reason: "", wasClean: false };

function createFakeTransport(options: { failAfterFirst?: boolean } = {}) {
  const connections: FakeConnection[] = [];
  const closeHandlers: Array<(event: MobileRemoteCloseEvent) => void> = [];
  let connectCalls = 0;

  return {
    connections,
    get connectCalls() {
      return connectCalls;
    },
    connect: async (handlers: { onClose(event: MobileRemoteCloseEvent): void }) => {
      connectCalls += 1;
      if (options.failAfterFirst && connectCalls > 1) {
        throw new Error("handshake failed");
      }
      const connection: FakeConnection = {
        services: { attempt: connectCalls },
        disposeCalls: 0,
        dispose() {
          connection.disposeCalls += 1;
        },
      };
      closeHandlers.push(handlers.onClose);
      connections.push(connection);
      return connection;
    },
    fireClose(index: number, event: MobileRemoteCloseEvent = TRANSIENT_CLOSE) {
      closeHandlers[index]!(event);
    },
  };
}

const settle = (delayMs = 10) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });

async function waitFor(predicate: () => boolean, timeoutMs = 500): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error("waitFor timeout");
    }
    await settle(5);
  }
}

describe("配对手机重连", () => {
  it("连续两次 transient close 都重新挂上并上报新附件", async () => {
    const transport = createFakeTransport();
    const attached: FakeServices[] = [];
    const terminal: MobileRemoteTerminalReason[] = [];
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => true,
      retryDelaysMs: [0, 0],
    });
    reconnector.onAttach((services) => attached.push(services));
    reconnector.onTerminal((reason) => terminal.push(reason));

    const first = await reconnector.start();
    expect(first).toEqual({ attempt: 1 });
    expect(attached).toEqual([{ attempt: 1 }]);

    transport.fireClose(0);
    await waitFor(() => transport.connectCalls === 2);
    await waitFor(() => attached.length === 2);
    expect(attached[1]).toEqual({ attempt: 2 });
    expect(attached[1]).not.toBe(first);

    transport.fireClose(1);
    await waitFor(() => transport.connectCalls === 3);
    await waitFor(() => attached.length === 3);
    expect(attached[2]).toEqual({ attempt: 3 });
    expect(terminal).toEqual([]);

    reconnector.dispose();
  });

  it("旧 generation 的 close 不触发重试，也不释放当前附件", async () => {
    const transport = createFakeTransport();
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => true,
      retryDelaysMs: [0, 0],
    });

    await reconnector.start();
    transport.fireClose(0);
    await waitFor(() => transport.connectCalls === 2);

    // 旧 socket 的 close 迟到：此时当前附件是第二代连接。
    transport.fireClose(0);
    await settle(30);
    expect(transport.connectCalls).toBe(2);
    expect(transport.connections[1]!.disposeCalls).toBe(0);

    reconnector.dispose();
  });

  it("销毁后迟到的 connect 结果被释放且不覆盖当前附件", async () => {
    let resolveConnect!: (connection: FakeConnection) => void;
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: () => new Promise<FakeConnection>((resolve) => (resolveConnect = resolve)),
      isPairingAlive: async () => true,
    });
    const attached: FakeServices[] = [];
    reconnector.onAttach((services) => attached.push(services));

    const startPromise = reconnector.start();
    reconnector.dispose();

    const late: FakeConnection = {
      services: { attempt: 1 },
      disposeCalls: 0,
      dispose() {
        late.disposeCalls += 1;
      },
    };
    resolveConnect(late);

    await expect(startPromise).rejects.toThrow();
    expect(late.disposeCalls).toBe(1);
    expect(attached).toEqual([]);
  });

  it("明确的鉴权/配对关闭码直接进入终态，不重试也不探测配对", async () => {
    const transport = createFakeTransport();
    let probes = 0;
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => {
        probes += 1;
        return true;
      },
      retryDelaysMs: [0],
    });
    const terminal: MobileRemoteTerminalReason[] = [];
    reconnector.onTerminal((reason) => terminal.push(reason));

    await reconnector.start();
    transport.fireClose(0, { code: 4404, reason: "workspace unavailable", wasClean: true });
    await settle(30);

    expect(terminal).toEqual(["pairing-ended"]);
    expect(transport.connectCalls).toBe(1);
    expect(probes).toBe(0);
    expect(MOBILE_REMOTE_TERMINAL_CLOSE_CODES.has(4404)).toBe(true);
  });

  it("被接管（4409）直接进入 superseded 终态：不重试也不探测配对", async () => {
    const transport = createFakeTransport();
    let probes = 0;
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => {
        probes += 1;
        return true;
      },
      retryDelaysMs: [0, 0],
    });
    const terminal: MobileRemoteTerminalReason[] = [];
    reconnector.onTerminal((reason) => terminal.push(reason));

    await reconnector.start();
    transport.fireClose(0, {
      code: MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE,
      reason: "superseded",
      wasClean: true,
    });
    await settle(30);

    // 被新设备接管后，旧设备再重连只会把新设备顶下去，两台无限互换。
    expect(terminal).toEqual(["superseded"]);
    expect(transport.connectCalls).toBe(1);
    expect(probes).toBe(0);
    expect(reconnector.getCurrent()).toBeNull();
    expect(reconnector.getTerminal()).toBe("superseded");
    expect(MOBILE_REMOTE_TERMINAL_CLOSE_CODES.has(MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE)).toBe(true);
  });

  it("旧 socket 迟到的接管关闭码不影响当前附件", async () => {
    const transport = createFakeTransport();
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => true,
      retryDelaysMs: [0, 0],
    });
    const terminal: MobileRemoteTerminalReason[] = [];
    reconnector.onTerminal((reason) => terminal.push(reason));

    await reconnector.start();
    transport.fireClose(0);
    await waitFor(() => reconnector.getCurrent()?.attempt === 2);

    // 上一代 socket 迟到的 close：不能把刚挂上的当前附件判成终态。
    transport.fireClose(0, {
      code: MOBILE_REMOTE_SUPERSEDED_CLOSE_CODE,
      reason: "superseded",
      wasClean: true,
    });
    await settle(30);

    expect(terminal).toEqual([]);
    expect(reconnector.getTerminal()).toBeNull();
    expect(reconnector.getCurrent()).toEqual({ attempt: 2 });
    expect(transport.connectCalls).toBe(2);
    expect(transport.connections[1]!.disposeCalls).toBe(0);

    reconnector.dispose();
  });

  it("配对已失效时停止重试", async () => {
    const transport = createFakeTransport();
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => false,
      retryDelaysMs: [0, 0],
    });
    const terminal: MobileRemoteTerminalReason[] = [];
    reconnector.onTerminal((reason) => terminal.push(reason));

    await reconnector.start();
    transport.fireClose(0);
    await waitFor(() => terminal.length > 0);

    expect(terminal).toEqual(["pairing-ended"]);
    expect(transport.connectCalls).toBe(1);
  });

  it("重试有界：耗尽后进入终态", async () => {
    const transport = createFakeTransport({ failAfterFirst: true });
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => true,
      retryDelaysMs: [0, 0],
    });
    const terminal: MobileRemoteTerminalReason[] = [];
    reconnector.onTerminal((reason) => terminal.push(reason));

    await reconnector.start();
    transport.fireClose(0);
    await waitFor(() => terminal.length > 0);

    expect(terminal).toEqual(["retry-exhausted"]);
    // 1 次成功连接 + 2 次重试，之后不再继续。
    expect(transport.connectCalls).toBe(3);
  });

  it("dispose 取消待执行的重试且不报终态", async () => {
    const transport = createFakeTransport();
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => true,
      retryDelaysMs: [60],
    });
    const terminal: MobileRemoteTerminalReason[] = [];
    reconnector.onTerminal((reason) => terminal.push(reason));

    await reconnector.start();
    transport.fireClose(0);
    await settle(5);
    reconnector.dispose();
    await settle(100);

    expect(transport.connectCalls).toBe(1);
    expect(terminal).toEqual([]);
  });

  it("dispose 释放当前附件，之后的 close 不再重连", async () => {
    const transport = createFakeTransport();
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => true,
      retryDelaysMs: [0],
    });

    await reconnector.start();
    reconnector.dispose();
    expect(transport.connections[0]!.disposeCalls).toBe(1);

    transport.fireClose(0);
    await settle(30);
    expect(transport.connectCalls).toBe(1);
  });

  it("getCurrent 暴露订阅前已完成的换代结果", async () => {
    const transport = createFakeTransport();
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => true,
      retryDelaysMs: [0],
    });

    // 首次连接后不订阅 onAttach，模拟「连接完成到组件挂载」之间的空窗。
    await reconnector.start();
    transport.fireClose(0);
    await settle(30);

    expect(reconnector.getCurrent()).toEqual({ attempt: 2 });
    expect(reconnector.getTerminal()).toBeNull();

    reconnector.dispose();
  });

  it("getTerminal 暴露订阅前已判定的终态", async () => {
    const transport = createFakeTransport();
    const reconnector = createMobileRemoteReconnector<FakeServices>({
      connect: transport.connect,
      isPairingAlive: async () => true,
    });

    await reconnector.start();
    transport.fireClose(0, { code: 4401, reason: "unauthorized", wasClean: true });

    expect(reconnector.getTerminal()).toBe("pairing-ended");
    expect(reconnector.getCurrent()).toBeNull();
  });

  it("默认重试计划有界且递增", () => {
    expect(MOBILE_REMOTE_RETRY_DELAYS_MS.length).toBeGreaterThan(0);
    expect(MOBILE_REMOTE_RETRY_DELAYS_MS.length).toBeLessThanOrEqual(8);
    for (let index = 1; index < MOBILE_REMOTE_RETRY_DELAYS_MS.length; index += 1) {
      expect(MOBILE_REMOTE_RETRY_DELAYS_MS[index]!).toBeGreaterThan(
        MOBILE_REMOTE_RETRY_DELAYS_MS[index - 1]!,
      );
    }
  });
});
