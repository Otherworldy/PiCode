import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { McpConnectionTap, McpTapRegistry, type HostedSession } from "@picode/pi-host";
import type { JsonRpcMessage } from "@earendil-works/pi-mcp";
import { McpUiServerScopeError, McpUiToolAccessError } from "./contract.js";
import {
  createHostedMcpUiSessionAccess,
  hostedMcpUiSnapshot,
  onHostedMcpUiConnectionInvalidated,
  watchHostedResourceNotifications,
} from "./hostedAccess.js";
import { mcpUiInstances } from "./instances.js";

/**
 * Pi 会话的 MCP Apps 通道：页面读写与工具调用都走会话自己的那一条连接。
 * 夹具是进程内 MCP 服务器，不启动子进程、不使用旧 Core bridge。
 */

const SERVER = "plugin:sample:app";

function createSession(input: { methods?: Record<string, (params: unknown) => unknown> } = {}) {
  const taps = new McpTapRegistry();
  const tap: McpConnectionTap = taps.ensure(SERVER);
  const requests: string[] = [];
  tap.bind(async (message) => {
    const request = message as { id?: unknown; method?: string; params?: unknown };
    if (!request.method) return;
    requests.push(request.method);
    const handler = input.methods?.[request.method];
    if (!handler) {
      tap.consumeInbound({
        error: { code: -32601, message: `no handler ${request.method}` },
        id: request.id,
        jsonrpc: "2.0",
      } as JsonRpcMessage);
      return;
    }
    tap.consumeInbound({ id: request.id, jsonrpc: "2.0", result: handler(request.params) } as JsonRpcMessage);
  });
  const session = { mcpTaps: taps, sessionId: "session-1" } as unknown as HostedSession;
  return { requests, session, tap, taps };
}

function openInstance(session: HostedSession) {
  const source = hostedMcpUiSnapshot(session, SERVER);
  assert.ok(source);
  const binding = {
    ownerWebContentsId: 1,
    pluginId: "sample@remote",
    resourceUri: "ui://sample/page.html",
    scopeId: "scope-1",
    serverName: SERVER,
    sessionId: "session-1",
    workspace: "D:/work/app",
  };
  const instance = mcpUiInstances.open(binding, source);
  return {
    binding,
    instance,
    scope: {
      instance,
      pluginId: binding.pluginId,
      serverName: binding.serverName,
      sessionId: binding.sessionId,
      workspace: { workspacePath: binding.workspace },
    },
  };
}

describe("hosted MCP Apps access", () => {
  it("reports no connection until the session has the server tapped", () => {
    const { session } = createSession();
    assert.deepEqual(hostedMcpUiSnapshot(session, SERVER), {
      generation: 1,
      identity: `session-1:${SERVER}`,
    });
    assert.equal(hostedMcpUiSnapshot(session, "plugin:other:app"), null);
  });

  it("increments the connection generation on a same-name reconnect", () => {
    const { session, taps } = createSession();
    const before = hostedMcpUiSnapshot(session, SERVER);
    assert.ok(before);
    taps.connect(SERVER);
    assert.deepEqual(hostedMcpUiSnapshot(session, SERVER), {
      ...before,
      generation: before.generation + 1,
    });
  });

  it("closes instances when the connection goes away", () => {
    const { session, taps } = createSession();
    let invalidated = 0;
    const off = onHostedMcpUiConnectionInvalidated(session, SERVER, () => {
      invalidated += 1;
    });
    taps.closeAll();
    assert.equal(invalidated, 1);
    assert.equal(hostedMcpUiSnapshot(session, SERVER), null);
    off();
  });

  it("reads resources and calls app-visible tools on the same connection", async () => {
    const { session, requests } = createSession({
      methods: {
        "resources/read": (params) => ({
          contents: [
            {
              mimeType: "text/html",
              text: `<html>${String((params as { uri: string }).uri)}</html>`,
              uri: (params as { uri: string }).uri,
            },
          ],
        }),
        "tools/list": () => ({
          tools: [
            { _meta: { ui: { visibility: ["model", "app"] } }, name: "save" },
            { _meta: { ui: { visibility: ["model"] } }, name: "internal" },
          ],
        }),
        "tools/call": (params) => ({
          content: [{ text: `called:${String((params as { name: string }).name)}`, type: "text" }],
          structuredContent: { saved: true },
        }),
      },
    });
    const { scope } = openInstance(session);
    const access = createHostedMcpUiSessionAccess({ scope, session });

    const resource = await access.readResource(SERVER, "ui://sample/page.html");
    assert.match(resource.contents[0]?.text ?? "", /ui:\/\/sample\/page\.html/);

    const result = await access.callTool(SERVER, "save", { id: 1 });
    assert.equal((result.content[0] as { text: string }).text, "called:save");
    assert.deepEqual(result.structuredContent, { saved: true });

    await assert.rejects(
      () => access.callTool(SERVER, "internal", {}),
      (error: unknown) => error instanceof McpUiToolAccessError && error.reason === "tool_not_app_visible",
    );
    await assert.rejects(
      () => access.callTool(SERVER, "missing", {}),
      (error: unknown) => error instanceof McpUiToolAccessError && error.reason === "tool_not_found",
    );
    assert.deepEqual(await access.getToolVisibility(SERVER, "save"), ["model", "app"]);
    assert.deepEqual(await access.getToolVisibility(SERVER, "internal"), ["model"]);
    assert.equal(await access.getToolVisibility(SERVER, "missing"), null);
    assert.ok(requests.includes("tools/call"));
  });

  it("lists, subscribes and unsubscribes resources through the session", async () => {
    const { session, requests } = createSession({
      methods: {
        "resources/list": (params) =>
          (params as { cursor?: string }).cursor
            ? { resources: [{ name: "b", uri: "ui://sample/b.html" }] }
            : { nextCursor: "p2", resources: [{ name: "a", uri: "ui://sample/a.html" }] },
        "resources/subscribe": () => ({}),
        "resources/templates/list": () => ({ resourceTemplates: [{ uriTemplate: "ui://s/{id}" }] }),
        "resources/unsubscribe": () => ({}),
      },
    });
    const { scope } = openInstance(session);
    const access = createHostedMcpUiSessionAccess({ scope, session });
    const first = await access.listResourcesForUi(SERVER);
    assert.equal(first.nextCursor, "p2");
    assert.equal(first.resources[0]?.uri, "ui://sample/a.html");
    const second = await access.listResourcesForUi(SERVER, "p2");
    assert.equal(second.resources[0]?.uri, "ui://sample/b.html");
    assert.equal(
      (await access.listResourceTemplatesForUi(SERVER)).resourceTemplates[0]?.uriTemplate,
      "ui://s/{id}",
    );
    await access.subscribeResourceForUi(SERVER, "ui://sample/a.html", "session-1|scope-1|1");
    await access.unsubscribeResourceForUi(SERVER, "ui://sample/a.html", "session-1|scope-1|1");
    assert.ok(requests.includes("resources/subscribe"));
    assert.ok(requests.includes("resources/unsubscribe"));
  });

  it("delivers resource updates the instance subscribed to", async () => {
    const { session } = createSession({
      methods: {
        "resources/subscribe": () => ({}),
        "resources/unsubscribe": () => ({}),
      },
    });
    const { instance, scope } = openInstance(session);
    const access = createHostedMcpUiSessionAccess({ scope, session });
    const events: Array<{ kind: string; uri?: string }> = [];
    const stop = watchHostedResourceNotifications({
      instanceToken: instance.token,
      onEvent: (event) => events.push(event),
      serverName: SERVER,
      session,
    });
    const tap = session.mcpTaps?.get(SERVER);
    // 没订阅的 uri 不投递。
    tap?.consumeInbound({
      jsonrpc: "2.0",
      method: "notifications/resources/updated",
      params: { uri: "ui://sample/other.html" },
    } as JsonRpcMessage);
    assert.deepEqual(events, []);
    await access.subscribeResourceForUi(SERVER, "ui://sample/page.html", "session-1|scope-1|1");
    tap?.consumeInbound({
      jsonrpc: "2.0",
      method: "notifications/resources/updated",
      params: { uri: "ui://sample/page.html" },
    } as JsonRpcMessage);
    tap?.consumeInbound({
      jsonrpc: "2.0",
      method: "notifications/resources/list_changed",
    } as JsonRpcMessage);
    assert.deepEqual(events, [
      { kind: "updated", uri: "ui://sample/page.html" },
      { kind: "list_changed" },
    ]);
    stop();
  });

  it("fails closed for servers the session never connected", async () => {
    const { session } = createSession();
    const { scope } = openInstance(session);
    const access = createHostedMcpUiSessionAccess({ scope, session });
    await assert.rejects(
      () => access.callTool("plugin:ghost:app", "save", {}),
      (error: unknown) => error instanceof McpUiServerScopeError,
    );
    assert.equal(await access.hasMcpServer("plugin:ghost:app"), false);
    assert.equal(await access.hasMcpServer(SERVER), true);
  });
});