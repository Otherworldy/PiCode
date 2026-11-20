import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { McpClient, type JsonRpcMessage, type McpTransport } from "@earendil-works/pi-mcp";
import { McpConnectionTap, createTappedTransport } from "./mcp-connection-tap.js";

/**
 * 单连接最小验证：Pi 自己的 McpClient 与宿主 tap 共用同一个 transport。
 * 只允许一次 initialize；tap 的请求/应答、反向请求、通知都不能漏进 Pi 客户端。
 */

interface FakeServer {
  client: McpTransport;
  close: () => void;
  count: {
    ask: number;
    initialize: number;
    readResource: number;
    status: number;
    toolCalls: number;
  };
  sendReverseAsk: () => Promise<unknown>;
}

function createFakeServer(): FakeServer {
  // toClient 是「服务器 → 客户端」的监听器；client.send 收到的才是客户端上行。
  const toClient = new Set<(message: JsonRpcMessage) => void>();
  const closeListeners = new Set<() => void>();
  const reverseReplies = new Map<unknown, (result: unknown) => void>();
  const count = { ask: 0, initialize: 0, readResource: 0, status: 0, toolCalls: 0 };
  const reply = (payload: Record<string, unknown>): void => {
    for (const listener of [...toClient]) listener({ jsonrpc: "2.0", ...payload } as JsonRpcMessage);
  };
  const client: McpTransport = {
    start: async () => undefined,
    close: async () => {
      for (const listener of [...closeListeners]) listener();
    },
    send: async (message) => {
      if (!("method" in message)) {
        const resolve = reverseReplies.get(message.id);
        if (resolve) {
          reverseReplies.delete(message.id);
          resolve("result" in message ? message.result : undefined);
        }
        return;
      }
      const params = (message.params ?? {}) as Record<string, unknown>;
      switch (message.method) {
        case "initialize":
          count.initialize += 1;
          reply({
            id: message.id,
            result: {
              capabilities: { tools: {} },
              protocolVersion: "2025-11-25",
              serverInfo: { name: "fixture", version: "1" },
            },
          });
          return;
        case "notifications/initialized":
          return;
        case "tools/call":
          count.toolCalls += 1;
          reply({
            id: message.id,
            result: { content: [{ text: `called:${String(params.name)}`, type: "text" }] },
          });
          // 同一连接上再推一条宿主关心的通知。
          reply({ method: "picode/status", params: { key: "job", text: "running" } });
          return;
        case "resources/read":
          count.readResource += 1;
          reply({
            id: message.id,
            result: { contents: [{ text: `<html>${String(params.uri)}</html>`, uri: params.uri }] },
          });
          return;
        case "picode/handshake":
          reply({ id: message.id, result: { capabilities: ["ask", "status"], version: 1 } });
          return;
        case "picode/modelCatalog/refresh":
          reply({ id: message.id, result: { entries: [] } });
          return;
        case "picode/backgroundWork/stop":
          reply({ id: message.id, result: { stopped: true } });
          return;
        default:
          // 未实现的方法不应答：用例据此验证关闭结算。
          return;
      }
    },
    onMessage: (listener) => {
      toClient.add(listener);
      return () => toClient.delete(listener);
    },
    onError: () => () => undefined,
    onClose: (listener) => {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
  };
  return {
    client,
    close: () => {
      for (const listener of [...closeListeners]) listener();
    },
    count,
    sendReverseAsk: () => {
      count.ask += 1;
      const id = "server-ask-1";
      return new Promise((resolve) => {
        reverseReplies.set(id, resolve);
        reply({
          id,
          method: "picode/ask",
          params: { questions: [{ header: "Pick", options: [], question: "Which?" }] },
        });
      });
    },
  };
}

function createFixture(): {
  client: McpClient;
  errors: Error[];
  server: FakeServer;
  tap: McpConnectionTap;
  transport: McpTransport;
} {
  const server = createFakeServer();
  const tap = new McpConnectionTap("plugin:sample:app");
  const transport = createTappedTransport({
    inner: server.client,
    stamp: (message) => message,
    tap,
  });
  const client = new McpClient({ name: "pi", version: "0" });
  const errors: Error[] = [];
  client.onError((error) => errors.push(error));
  return { client, errors, server, tap, transport };
}

describe("MCP single-connection tap", () => {
  it("shares one initialize with Pi's client and routes host traffic separately", async () => {
    const { client, errors, server, tap, transport } = createFixture();
    await client.connect(transport);
    assert.equal(server.count.initialize, 1);

    // Pi 的工具调用走自己的客户端。
    const toolResult = await client.callTool("do", { value: 1 });
    assert.equal(server.count.toolCalls, 1);
    assert.equal((toolResult.content[0] as { text: string }).text, "called:do");

    // 宿主在同一连接上读资源、握手、刷新目录、停止工作。
    const resource = (await tap.request("resources/read", { uri: "ui://sample/page.html" })) as {
      contents: Array<{ text: string }>;
    };
    assert.equal(server.count.readResource, 1);
    assert.match(resource.contents[0]?.text ?? "", /page\.html/);
    assert.deepEqual(await tap.request("picode/handshake", {}), {
      capabilities: ["ask", "status"],
      version: 1,
    });
    assert.deepEqual(await tap.request("picode/modelCatalog/refresh", {}), { entries: [] });
    assert.deepEqual(await tap.request("picode/backgroundWork/stop", { workId: "w1" }), {
      stopped: true,
    });

    // Pi 客户端没有收到宿主 id 的响应，也没有把宿主的通知当错误。
    assert.deepEqual(errors, []);
    assert.equal(server.count.initialize, 1);
    await client.close();
    tap.close();
  });

  it("answers a server reverse request and delivers notifications", async () => {
    const { client, errors, server, tap, transport } = createFixture();
    await client.connect(transport);
    const statuses: unknown[] = [];
    tap.onNotification("picode/status", (params) => statuses.push(params));
    const off = tap.onRequest("picode/ask", (params) => ({
      answers: [{ optionId: "a" }],
      echoed: params,
    }));

    const answer = (await server.sendReverseAsk()) as { answers: Array<{ optionId: string }> };
    assert.equal(answer.answers[0]?.optionId, "a");
    assert.equal(server.count.ask, 1);

    await client.callTool("do", {});
    assert.deepEqual(statuses, [{ key: "job", text: "running" }]);
    assert.deepEqual(errors, []);

    off();
    assert.equal(tap.isOpen, true);
    await client.close();
  });

  it("settles when a replacement closes the tap during a pending send", async () => {
    const tap = new McpConnectionTap("sample");
    const sending = Promise.withResolvers<void>();
    tap.bind(() => sending.promise);
    const pending = tap.request("picode/handshake");
    try {
      tap.close("connection replaced");
      await assert.rejects(pending, { code: "plugin_capability_detached" });
    } finally {
      sending.resolve();
    }
  });

  it("rejects pending host requests when the connection closes", async () => {
    const { client, errors, server, tap } = createFixture();
    await client.connect(server.client);
    // 服务器不认识的宿主方法永远不应答，关闭时必须结算掉。
    const pending = tap.request("picode/unknown", {}, { timeoutMs: 5000 });
    server.close();
    await assert.rejects(pending, /detached|closed/);
    tap.close();
    await assert.rejects(tap.request("picode/handshake", {}), /closed/);
    assert.deepEqual(errors, []);
    await client.close();
  });
});