import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JsonRpcMessage } from "@earendil-works/pi-mcp";
import type { PluginContribution } from "@picode/contracts";
import { McpConnectionTap, McpTapRegistry } from "./mcp-connection-tap.js";
import {
  compilePathPattern,
  NativePluginCapabilityHost,
  type NativePluginCapabilityBinding,
  type NativePluginCapabilityPorts,
} from "./native-plugin-capabilities.js";

const WORKSPACE = "D:/work/app";

interface FakeServer {
  hostRequestResults: Map<string, unknown>;
  inbound: (message: JsonRpcMessage) => void;
  setInbound: (handler: (message: JsonRpcMessage) => void) => void;
  replies: Array<{ error?: { message: string }; id: unknown; result?: unknown }>;
  sent: Array<{ method?: string; params?: unknown }>;
  serverRequest(method: string, params?: unknown): Promise<{ error?: string; result?: unknown }>;
}

function createFakeServer(): FakeServer {
  const replies: FakeServer["replies"] = [];
  const sent: FakeServer["sent"] = [];
  const hostRequestResults = new Map<string, unknown>();
  let inbound: ((message: JsonRpcMessage) => void) | undefined;
  const serverRequest = async (
    method: string,
    params?: unknown,
  ): Promise<{ error?: string; result?: unknown }> => {
    const id = `srv-${replies.length + 1}`;
    const index = replies.length;
    inbound?.({ id, jsonrpc: "2.0", method, params } as JsonRpcMessage);
    // 等宿主 tap 把应答写回（同步微任务内完成）。
    for (let attempt = 0; attempt < 20 && replies.length === index; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const reply = replies[index];
    if (!reply) return { error: "no reply" };
    return reply.error ? { error: reply.error.message } : { result: reply.result };
  };
  return {
    hostRequestResults,
    inbound: (message) => inbound?.(message),
    setInbound: (handler) => {
      inbound = handler;
    },
    replies,
    sent,
    serverRequest,
  };
}

function createBinding(input: {
  capabilities: NativePluginCapabilityBinding["capabilities"];
  contributions: PluginContribution[];
  serverName?: string;
}): NativePluginCapabilityBinding {
  return {
    capabilities: input.capabilities,
    contributions: input.contributions,
    epoch: 3,
    installDigest: "d".repeat(64),
    pluginId: "sample@remote",
    serverName: input.serverName ?? "plugin:sample:app",
  };
}

function createHost(input: {
  binding: NativePluginCapabilityBinding;
  ports?: NativePluginCapabilityPorts;
}): { host: NativePluginCapabilityHost; server: FakeServer; taps: McpTapRegistry } {
  const server = createFakeServer();
  const taps = new McpTapRegistry();
  const tap = taps.ensure(input.binding.serverName);
  tap.bind(async (message) => {
    const request = message as { id?: unknown; method?: string; params?: unknown };
    if (request.method) {
      server.sent.push({ method: request.method, params: request.params });
      const result = server.hostRequestResults.get(request.method) ?? {};
      // 宿主请求的应答走同一条入站通道。
      tap.consumeInbound({ id: request.id, jsonrpc: "2.0", result } as JsonRpcMessage);
      return;
    }
    server.replies.push(message as never);
  });
  const host = new NativePluginCapabilityHost({
    bindings: [input.binding],
    ports: input.ports,
    sessionId: "session-1",
    taps,
    workspaceIdentity: WORKSPACE,
    workspacePath: WORKSPACE,
  });
  const inbound = (message: JsonRpcMessage): void => {
    tap.consumeInbound(message);
  };
  server.setInbound(inbound);
  return { host, server, taps };
}

describe("native plugin capability host", () => {
  it("hands the binding down and never widens it from plugin claims", async () => {
    const { host, server } = createHost({
      binding: createBinding({ capabilities: ["status"], contributions: [{ id: "s", kind: "status", required: true, version: 1 }] }),
    });
    await host.attach();
    const handshake = server.sent.find((entry) => entry.method === "picode/handshake");
    assert.ok(handshake);
    assert.deepEqual(
      (handshake.params as { capabilities: string[] }).capabilities,
      ["status"],
    );
    assert.equal((handshake.params as { epoch: number }).epoch, 3);
    host.dispose();
  });

  it("does not register ask without the grant", async () => {
    const asked: unknown[] = [];
    const { host, server } = createHost({
      binding: createBinding({ capabilities: ["status"], contributions: [{ id: "s", kind: "status", required: true, version: 1 }] }),
      ports: { ask: async (input) => (asked.push(input), { answers: [] }) },
    });
    await host.attach();
    const answer = await server.serverRequest("picode/ask", { questions: [] });
    assert.equal(answer.error?.includes("Method not found"), true);
    assert.deepEqual(asked, []);
    host.dispose();
  });

  it("routes ask through the host port when granted", async () => {
    const { host, server } = createHost({
      binding: createBinding({ capabilities: ["ask"], contributions: [{ id: "a", kind: "ask", required: true, version: 1 }] }),
      ports: { ask: async (input) => ({ answers: [{ optionId: "yes" }], pluginId: input.pluginId }) },
    });
    await host.attach();
    const answer = await server.serverRequest("picode/ask", {
      questions: [{ header: "Pick", options: [{ label: "Yes" }], question: "Ready?" }],
    });
    assert.deepEqual(answer.result, { answers: [{ optionId: "yes" }], pluginId: "sample@remote" });
    host.dispose();
  });

  it("caps status keys and event rate instead of projecting unbounded data", async () => {
    const statuses: string[] = [];
    const { host, server } = createHost({
      binding: createBinding({ capabilities: ["status"], contributions: [{ id: "s", kind: "status", required: true, version: 1 }] }),
      ports: { status: (input) => statuses.push(input.key) },
    });
    await host.attach();
    for (let index = 0; index < 80; index += 1) {
      server.inbound({
        jsonrpc: "2.0",
        method: "picode/status",
        params: { key: `k${index}`, text: "x" },
      } as JsonRpcMessage);
    }
    // 64 个 key 上限 + 每秒 20 条限流：两者都生效，不能无界投影。
    assert.equal(statuses.length, 20);
    host.dispose();
    const before = statuses.length;
    server.inbound({
      jsonrpc: "2.0",
      method: "picode/status",
      params: { key: "late", text: "x" },
    } as JsonRpcMessage);
    assert.equal(statuses.length, before);
  });

  it("enforces tool policy: whitelisted paths only, shell and nested entries blocked", async () => {
    const { host, taps } = createHost({
      binding: createBinding({
        capabilities: ["toolPolicy"],
        contributions: [
          {
            denyShell: true,
            id: "designs",
            kind: "toolPolicy",
            pathPatterns: ["designs/*.html"],
            required: true,
            tools: ["write", "edit"],
            version: 1,
          },
        ],
      }),
    });
    await host.attach();
    await host.checkToolPolicy("write", { file_path: `${WORKSPACE}/designs/page.html` });
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: `${WORKSPACE}/src/app.ts` }),
      /rejects path/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: `${WORKSPACE}/designs/nested/page.html` }),
      /rejects path/,
    );
    await assert.rejects(() => host.checkToolPolicy("bash", { command: "ls" }), /denies shell/);
    await assert.rejects(() => host.checkToolPolicy("codemode", { script: "x" }), /Nested tool/);
    taps.closeAll();
  });

  it("keeps the base permission check inside the policy layer", async () => {
    const { host } = createHost({
      binding: createBinding({
        capabilities: ["toolPolicy"],
        contributions: [
          {
            denyShell: false,
            id: "designs",
            kind: "toolPolicy",
            pathPatterns: ["designs/*.html"],
            required: true,
            tools: ["write"],
            version: 1,
          },
        ],
      }),
    });
    await host.attach();
    const check = host.wrapPermissionCheck(async () => "deny");
    await assert.rejects(
      () => check({ args: { file_path: `${WORKSPACE}/src/a.ts` }, toolName: "write" }),
      /rejects path/,
    );
    assert.equal(await check({ args: { file_path: `${WORKSPACE}/designs/a.html` }, toolName: "write" }), "deny");
    host.dispose();
  });

  it("budgets limited continuation and refuses once exhausted", async () => {
    const accepted: string[] = [];
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["turnSignal"],
        contributions: [
          { id: "signals", kind: "turnSignal", maxContinuations: 1, required: true, version: 1 },
        ],
      }),
      ports: {
        continuation: async (input) => {
          accepted.push(input.pluginId);
          return true;
        },
      },
    });
    await host.attach();
    const first = await server.serverRequest("picode/continue", { reason: "nudge" });
    const second = await server.serverRequest("picode/continue", { reason: "nudge" });
    assert.deepEqual(first.result, { accepted: true });
    assert.deepEqual(second.result, { accepted: false });
    assert.deepEqual(accepted, ["sample@remote"]);
    host.dispose();
  });

  it("stops background work through the plugin's own channel", async () => {
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["backgroundWork"],
        contributions: [{ id: "jobs", kind: "backgroundWork", required: true, version: 1 }],
      }),
    });
    server.hostRequestResults.set("picode/backgroundWork/stop", { stopped: true });
    await host.attach();
    assert.equal(await host.stopBackgroundWork("sample@remote", "w1"), true);
    assert.deepEqual(
      server.sent.find((entry) => entry.method === "picode/backgroundWork/stop")?.params,
      { workId: "w1" },
    );
    assert.equal(await host.stopBackgroundWork("other@remote", "w1"), false);
    host.dispose();
  });

  it("refuses ports that are not wired instead of faking success", async () => {
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["modelCatalog"],
        contributions: [
          {
            id: "models",
            kind: "modelCatalog",
            providerName: "sample",
            required: true,
            version: 1,
          },
        ],
      }),
    });
    await host.attach();
    await assert.rejects(() => host.refreshModelCatalog("sample@remote"), /port is unavailable/);
    host.dispose();
    await assert.rejects(() => host.refreshModelCatalog("sample@remote"), /detached/);
  });
});

describe("capability path patterns", () => {
  it("matches single-segment globs and does not leak across directories", () => {
    const pattern = compilePathPattern("designs/*.html");
    assert.equal(pattern.test("designs/page.html"), true);
    assert.equal(pattern.test("designs/nested/page.html"), false);
    assert.equal(compilePathPattern("designs/**/*.html").test("designs/nested/page.html"), true);
  });

  it("escapes regex characters in the declared path", () => {
    const pattern = compilePathPattern("docs/a+b (1).md");
    assert.equal(pattern.test("docs/a+b (1).md"), true);
    assert.equal(pattern.test("docs/aab (1).md"), false);
  });
});

describe("tap registry", () => {
  it("keeps one tap per server and closes them together", async () => {
    const taps = new McpTapRegistry();
    const tap = taps.ensure("plugin:sample:app");
    assert.equal(taps.ensure("plugin:sample:app"), tap);
    assert.deepEqual(taps.names(), ["plugin:sample:app"]);
    taps.closeAll("session closed");
    await assert.rejects(tap.request("picode/handshake", {}), /closed/);
    assert.deepEqual(taps.names(), []);
    assert.equal(tap instanceof McpConnectionTap, true);
  });
});