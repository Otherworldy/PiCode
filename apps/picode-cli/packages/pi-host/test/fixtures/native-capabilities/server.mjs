#!/usr/bin/env node
/**
 * 原生能力样包 MCP 服务（夹具，不是真实发布件）。
 *
 * 只做三件事：标准的 tools/resources，以及在同一条连接上的 `picode/*` 扩展。
 * 用来证明宿主与插件确实共用一个 MCP 连接，而不是另起一个服务。
 */
import { createInterface } from "node:readline";

const send = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

const state = {
  asks: 0,
  handshake: null,
  modelCatalogCalls: 0,
  toolCalls: 0,
};

const tools = [
  {
    _meta: { ui: { visibility: ["model", "app"] } },
    description: "Ask the user through the host",
    inputSchema: { properties: {}, type: "object" },
    name: "ask_user",
  },
  {
    _meta: { ui: { visibility: ["model"] } },
    description: "Model-only helper",
    inputSchema: { properties: {}, type: "object" },
    name: "internal_helper",
  },
];

const handleRequest = async (message) => {
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
      return send({
        id,
        jsonrpc: "2.0",
        result: {
          capabilities: { resources: { subscribe: true }, tools: {} },
          protocolVersion: "2025-11-25",
          serverInfo: { name: "native-capabilities-fixture", version: "1.0.0" },
        },
      });
    case "notifications/initialized":
      return;
    case "tools/list":
      return send({ id, jsonrpc: "2.0", result: { tools } });
    case "resources/list":
      return send({
        id,
        jsonrpc: "2.0",
        result: { resources: [{ mimeType: "text/html", name: "page", uri: "ui://fixture/page.html" }] },
      });
    case "resources/templates/list":
      return send({ id, jsonrpc: "2.0", result: { resourceTemplates: [] } });
    case "resources/read":
      return send({
        id,
        jsonrpc: "2.0",
        result: { contents: [{ mimeType: "text/html", text: "<html>fixture</html>", uri: params?.uri }] },
      });
    case "resources/subscribe":
    case "resources/unsubscribe":
      return send({ id, jsonrpc: "2.0", result: {} });
    case "picode/handshake":
      state.handshake = params ?? null;
      return send({
        id,
        jsonrpc: "2.0",
        result: {
          capabilities: ["ask", "backgroundWork", "modelCatalog", "status", "toolPolicy"],
          version: 1,
        },
      });
    case "picode/modelCatalog/refresh":
      state.modelCatalogCalls += 1;
      return send({
        id,
        jsonrpc: "2.0",
        result: {
          entries: [{ id: "fixture-small", label: "Fixture Small", provider: params?.providerName }],
        },
      });
    case "picode/backgroundWork/stop":
      return send({ id, jsonrpc: "2.0", result: { stopped: true } });
    case "tools/call": {
      state.toolCalls += 1;
      if (params?.name === "internal_helper") {
        return send({ id, jsonrpc: "2.0", result: { content: [{ text: "internal", type: "text" }] } });
      }
      // 先推一条状态，再向宿主反向提问，最后把答案放进工具结果。
      send({ jsonrpc: "2.0", method: "picode/status", params: { key: "fixture", text: "asking" } });
      state.asks += 1;
      const answer = await new Promise((resolve) => {
        const askId = `fixture-ask-${state.asks}`;
        pending.set(askId, resolve);
        send({
          id: askId,
          jsonrpc: "2.0",
          method: "picode/ask",
          params: {
            questions: [
              {
                header: "Fixture",
                options: [{ label: "Yes", optionId: "yes" }],
                question: "Proceed?",
              },
            ],
          },
        });
      });
      return send({
        id,
        jsonrpc: "2.0",
        result: { content: [{ text: JSON.stringify(answer), type: "text" }] },
      });
    }
    case "picode/diagnostics":
      return send({ id, jsonrpc: "2.0", result: { state } });
    default:
      return send({ error: { code: -32601, message: `unknown ${method}` }, id, jsonrpc: "2.0" });
  }
};

const pending = new Map();

createInterface({ input: process.stdin }).on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  if (message.id !== undefined && message.method === undefined) {
    const resolve = pending.get(String(message.id));
    if (resolve) {
      pending.delete(String(message.id));
      resolve(message.result ?? message.error ?? null);
    }
    return;
  }
  void handleRequest(message);
});
