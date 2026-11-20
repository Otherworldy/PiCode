import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JsonRpcMessage } from "@earendil-works/pi-mcp";
import { pluginMcpServerName, type PluginContribution } from "@picode/contracts";
import { McpConnectionTap, McpTapRegistry } from "./mcp-connection-tap.js";
import {
  compilePathPattern,
  NativePluginCapabilityHost,
  type NativePluginCapabilityBinding,
  type NativePluginCapabilityPorts,
} from "./native-plugin-capabilities.js";

const WORKSPACE = "D:/work/app";
const SERVER = pluginMcpServerName("sample", "app");

interface FakeServer {
  hostRequestResults: Map<string, unknown>;
  inbound: (message: JsonRpcMessage) => void;
  setInbound: (handler: (message: JsonRpcMessage) => void) => void;
  replies: Array<{
    error?: { message: string; data?: { code?: string } };
    id: unknown;
    result?: unknown;
  }>;
  sent: Array<{ method?: string; params?: unknown }>;
  serverRequest(
    method: string,
    params?: unknown,
  ): Promise<{ error?: string; errorCode?: string; result?: unknown }>;
}

function createFakeServer(): FakeServer {
  const replies: FakeServer["replies"] = [];
  const sent: FakeServer["sent"] = [];
  const hostRequestResults = new Map<string, unknown>();
  let inbound: ((message: JsonRpcMessage) => void) | undefined;
  const serverRequest = async (
    method: string,
    params?: unknown,
  ): Promise<{ error?: string; errorCode?: string; result?: unknown }> => {
    const id = `srv-${replies.length + 1}`;
    const index = replies.length;
    inbound?.({ id, jsonrpc: "2.0", method, params } as JsonRpcMessage);
    // 等宿主 tap 把应答写回（同步微任务内完成）。
    for (let attempt = 0; attempt < 20 && replies.length === index; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const reply = replies[index];
    if (!reply) return { error: "no reply" };
    return {
      ...(reply.error
        ? { error: reply.error.message, errorCode: reply.error.data?.code }
        : { result: reply.result }),
    };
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
    serverName: input.serverName ?? SERVER,
  };
}

function createHost(input: {
  binding?: NativePluginCapabilityBinding;
  bindings?: NativePluginCapabilityBinding[];
  ports?: NativePluginCapabilityPorts;
  handshake?: unknown;
  /** 这条连接实际归属的 pluginId；默认就是第一个绑定自己的。 */
  owner?: string;
}): { host: NativePluginCapabilityHost; server: FakeServer; taps: McpTapRegistry } {
  const bindings = input.bindings ?? (input.binding ? [input.binding] : []);
  const server = createFakeServer();
  server.hostRequestResults.set(
    "picode/handshake",
    input.handshake === undefined
      ? { capabilities: bindings[0]?.capabilities ?? [], version: 1 }
      : input.handshake,
  );
  const taps = new McpTapRegistry();
  const tap = taps.ensure(bindings[0]!.serverName, input.owner ?? bindings[0]!.pluginId);
  tap.bind(async (message) => {
    const request = message as { id?: unknown; method?: string; params?: unknown };
    if (request.method) {
      server.sent.push({ method: request.method, params: request.params });
      const result = server.hostRequestResults.get(request.method);
      // 宿主请求的应答走同一条入站通道。
      tap.consumeInbound({ id: request.id, jsonrpc: "2.0", result } as JsonRpcMessage);
      return;
    }
    server.replies.push(message as never);
  });
  tap.markReady();
  const host = new NativePluginCapabilityHost({
    bindings,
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

  it("only activates a connection after its own handshake", async () => {
    const binding = createBinding({
      capabilities: ["ask"],
      contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
    });
    const { host, taps, server } = createHost({ binding });
    const initial = taps.get(binding.serverName)!;
    await host.attach();
    assert.equal(server.sent.filter(({ method }) => method === "picode/handshake").length, 1);

    const first = taps.connect(binding.serverName, binding.pluginId);
    const firstId = Promise.withResolvers<unknown>();
    first.bind(async (message) => {
      assert.ok("id" in message);
      firstId.resolve(message.id);
    });
    first.markReady();
    const staleId = await firstId.promise;

    const next = taps.connect(binding.serverName, binding.pluginId);
    const nextId = Promise.withResolvers<unknown>();
    next.bind(async (message) => {
      assert.ok("id" in message);
      nextId.resolve(message.id);
    });
    next.markReady();
    const currentId = await nextId.promise;
    assert.equal(initial.isOpen, false);
    assert.equal(first.isOpen, false);

    first.consumeInbound({ id: staleId, jsonrpc: "2.0", result: {} } as JsonRpcMessage);
    next.consumeInbound({
      id: currentId,
      jsonrpc: "2.0",
      result: { capabilities: [] },
    } as JsonRpcMessage);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const response = Promise.withResolvers<JsonRpcMessage>();
    next.bind(async (message) => response.resolve(message));
    next.consumeInbound({ id: "ask", jsonrpc: "2.0", method: "picode/ask" } as JsonRpcMessage);
    // 已关闭连接的协商结果不会影响新代次。
    const answer = await response.promise;
    assert.ok("error" in answer);
    assert.deepEqual(answer.error.data, { code: "plugin_capability_not_granted" });
    host.dispose();
  });

  it("answers not_granted for a declared capability without a grant", async () => {
    const asked: unknown[] = [];
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["status"],
        contributions: [
          { id: "a", kind: "ask", required: true, version: 1 },
          { id: "s", kind: "status", required: true, version: 1 },
        ],
      }),
      ports: { ask: async (input) => (asked.push(input), { answers: [] }) },
    });
    await host.attach();
    const answer = await server.serverRequest("picode/ask", { questions: [] });
    // 声明了但没授权：明确告诉我 not_granted，而不是假装没这个方法。
    assert.equal(answer.error?.includes("not granted"), true);
    assert.deepEqual(asked, []);
    host.dispose();
  });

  it("rejects requests after the grant is revoked mid-session", async () => {
    let granted = true;
    const asked: unknown[] = [];
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["ask"],
        contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
      }),
      ports: {
        ask: async (input) => (asked.push(input), { answers: [] }),
        verify: () => granted,
      },
    });
    await host.attach();
    assert.ok((await server.serverRequest("picode/ask", { questions: [] })).result);
    granted = false;
    const after = await server.serverRequest("picode/ask", { questions: [] });
    assert.equal(after.errorCode, "plugin_capability_revoked");
    // 失败码随错误下发，插件不必去匹配文案。
    assert.equal(after.error?.includes("revoked"), true);
    // 撤销后处理器保留（否则下一个请求会退成 Method not found），但不能再进端口。
    assert.equal(asked.length, 1);
    host.dispose();
  });

  it("keeps answering revoked after the first rejected request", async () => {
    let granted = true;
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["ask"],
        contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
      }),
      ports: { ask: async () => ({ answers: [] }), verify: () => granted },
    });
    await host.attach();
    granted = false;
    const first = await server.serverRequest("picode/ask", { questions: [] });
    const second = await server.serverRequest("picode/ask", { questions: [] });
    // 摘掉处理器会让第二次变成 Method not found：插件无法区分「被撤销」和「没这个方法」。
    assert.equal(first.errorCode, "plugin_capability_revoked");
    assert.equal(second.errorCode, "plugin_capability_revoked");
    host.dispose();
  });

  it("settles the plugin's pending asks on revoke", async () => {
    let granted = true;
    const settled: string[] = [];
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["ask"],
        contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
      }),
      ports: {
        ask: async () => ({ answers: [] }),
        settleAsks: (pluginId) => settled.push(pluginId),
        verify: () => granted,
      },
    });
    await host.attach();
    granted = false;
    await server.serverRequest("picode/ask", { questions: [] });
    // 问题不结算就一直挂着，既阻塞会话重载，用户答了也拿不到回执。
    assert.deepEqual(settled, ["sample@remote"]);
    host.dispose();
  });

  it("never attaches to a connection another plugin started", async () => {
    const asked: string[] = [];
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["ask"],
        contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
      }),
      // 连接名不含来源：这条连接其实是同名另一个来源起的。
      owner: "other@remote",
      ports: {
        ask: async (input) => (asked.push(input.pluginId), { answers: [] }),
      },
    });
    await host.attach();
    const answer = await server.serverRequest("picode/ask", { questions: [] });
    assert.deepEqual(asked, []);
    assert.equal(answer.errorCode, undefined);
    assert.equal(answer.error?.includes("Method not found"), true);
    host.dispose();
  });

  it("stops projecting notifications once the grant is revoked", async () => {
    let granted = true;
    const statuses: string[] = [];
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["status"],
        contributions: [{ id: "s", kind: "status", required: true, version: 1 }],
      }),
      ports: { status: (input) => statuses.push(input.key), verify: () => granted },
    });
    await host.attach();
    server.inbound({
      jsonrpc: "2.0",
      method: "picode/status",
      params: { key: "before", text: "1" },
    } as JsonRpcMessage);
    granted = false;
    server.inbound({
      jsonrpc: "2.0",
      method: "picode/status",
      params: { key: "after", text: "2" },
    } as JsonRpcMessage);
    // 通知也要按当前授权复核：撤销后不再进投影，不等会话重开。
    assert.deepEqual(statuses, ["before"]);
    host.dispose();
  });

  it("refuses to hand a result to a plugin revoked while it was waiting", async () => {
    let granted = true;
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["ask"],
        contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
      }),
      ports: {
        ask: async () => {
          granted = false;
          return { answers: [{ optionId: "yes" }] };
        },
        verify: () => granted,
      },
    });
    await host.attach();
    const answer = await server.serverRequest("picode/ask", { questions: [] });
    assert.equal(answer.error?.includes("revoked"), true);
    assert.equal(answer.result, undefined);
    host.dispose();
  });

  it("gives one connection name to a single plugin", async () => {
    const first = createBinding({
      capabilities: ["ask"],
      contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
    });
    const askedFor: string[] = [];
    const { host, server } = createHost({
      bindings: [first, { ...first, pluginId: "other@remote" }],
      ports: {
        ask: async (input) => {
          askedFor.push(input.pluginId);
          return { answers: [] };
        },
      },
    });
    await host.attach();
    await server.serverRequest("picode/ask", { questions: [] });
    // 连接名不含来源：第二个绑定不能接管同一条连接上的处理器。
    assert.deepEqual(askedFor, ["sample@remote"]);
    host.dispose();
  });

  it("blocks host requests when the handshake does not negotiate their capabilities", async () => {
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["modelCatalog", "backgroundWork"],
        contributions: [
          {
            id: "models",
            kind: "modelCatalog",
            providerName: "sample",
            required: true,
            version: 1,
          },
          { id: "jobs", kind: "backgroundWork", required: true, version: 1 },
        ],
      }),
      handshake: { capabilities: ["modelCatalog", "backgroundWork"], version: 2 },
    });
    await host.attach();

    await assert.rejects(() => host.refreshModelCatalog("sample@remote"), {
      code: "plugin_capability_not_granted",
    });
    assert.equal(await host.stopBackgroundWork("sample@remote", "w1"), false);
    assert.deepEqual(
      server.sent.map(({ method }) => method),
      ["picode/handshake"],
    );
    host.dispose();
  });

  it("only enables the capabilities the plugin reports in the handshake", async () => {
    const statuses: string[] = [];
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["ask", "status"],
        contributions: [
          { id: "a", kind: "ask", required: true, version: 1 },
          { id: "s", kind: "status", required: true, version: 1 },
        ],
      }),
      handshake: { capabilities: ["ask"], version: 1 },
      ports: { ask: async () => ({ answers: [] }), status: (input) => statuses.push(input.key) },
    });
    await host.attach();
    server.inbound({
      jsonrpc: "2.0",
      method: "picode/status",
      params: { key: "dropped", text: "x" },
    } as JsonRpcMessage);
    assert.deepEqual(statuses, []);
    assert.ok((await server.serverRequest("picode/ask", { questions: [] })).result);
    host.dispose();
  });

  it("disables every dynamic capability for empty or malformed handshakes", async () => {
    const invalidHandshakes: Array<{ name: string; response: unknown }> = [
      { name: "empty response", response: {} },
      { name: "null response", response: null },
      { name: "missing version", response: { capabilities: ["ask"] } },
      { name: "missing capabilities", response: { version: 1 } },
      { name: "non-array capabilities", response: { capabilities: "ask", version: 1 } },
      { name: "non-string capability", response: { capabilities: ["ask", 1], version: 1 } },
      { name: "non-object response", response: [] },
    ];

    for (const { name, response } of invalidHandshakes) {
      const { host, server } = createHost({
        binding: createBinding({
          capabilities: ["ask"],
          contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
        }),
        handshake: response,
      });
      await host.attach();
      const answer = await server.serverRequest("picode/ask", { questions: [] });
      assert.equal(answer.errorCode, "plugin_capability_not_granted", name);
      host.dispose();
    }
  });

  it("disables every dynamic capability for unsupported lower or higher versions", async () => {
    for (const version of [0, 2, 99]) {
      const { host, server } = createHost({
        binding: createBinding({
          capabilities: ["ask"],
          contributions: [{ id: "a", kind: "ask", required: true, version: 1 }],
        }),
        handshake: { capabilities: ["ask"], version },
      });
      await host.attach();
      const answer = await server.serverRequest("picode/ask", { questions: [] });
      assert.equal(answer.errorCode, "plugin_capability_not_granted", `version ${version}`);
      host.dispose();
    }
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
    // 路径折叠：`designs/../x` 不能被当成 designs 下。
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: "designs/../secret.txt" }),
      /rejects path/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: `${WORKSPACE}/designs/../../etc/passwd` }),
      /rejects path/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("write", { file_path: "C:/Windows/system32/x.html" }),
      /rejects path/,
    );
    // 反斜杠写法的白名单路径仍要放行。
    await host.checkToolPolicy("write", { file_path: `${WORKSPACE}\\designs\\b.html` });
    // 别的 MCP server 能任意读写，不能借它绕过白名单。
    await assert.rejects(
      () => host.checkToolPolicy("mcp__node_repl__js", { code: "await fs.writeFile(...)" }),
      /Nested tool|other servers/,
    );
    await assert.rejects(
      () => host.checkToolPolicy("mcp__other__write", { file_path: `${WORKSPACE}/src/a.ts` }),
      /other servers|rejects path/,
    );
    taps.closeAll();
  });

  it("resets the continuation budget on every new user turn", async () => {
    const { host, server } = createHost({
      binding: createBinding({
        capabilities: ["turnSignal"],
        contributions: [
          { id: "signals", kind: "turnSignal", maxContinuations: 1, required: true, version: 1 },
        ],
      }),
      ports: { continuation: async () => true },
    });
    await host.attach();
    assert.deepEqual((await server.serverRequest("picode/continue", {})).result, { accepted: true });
    assert.deepEqual((await server.serverRequest("picode/continue", {})).result, {
      accepted: false,
    });
    host.resetTurn();
    assert.deepEqual((await server.serverRequest("picode/continue", {})).result, { accepted: true });
    host.dispose();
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
    const tap = taps.ensure(SERVER);
    assert.equal(taps.ensure(SERVER), tap);
    assert.deepEqual(taps.names(), [SERVER]);
    taps.closeAll("session closed");
    await assert.rejects(tap.request("picode/handshake", {}), /closed/);
    assert.deepEqual(taps.names(), []);
    assert.equal(tap instanceof McpConnectionTap, true);
  });

  it("hands out a fresh tap after a reconnect instead of a closed one", async () => {
    const taps = new McpTapRegistry();
    const first = taps.ensure(SERVER);
    assert.equal(taps.generation(SERVER), 1);
    first.close("transport closed");
    const second = taps.ensure(SERVER);
    assert.notEqual(second, first);
    assert.equal(second.isOpen, true);
    assert.equal(taps.generation(SERVER), 2);
    taps.closeAll();
  });

  it("surfaces a failed send to the caller without an orphan rejection", async () => {
    const tap = new McpConnectionTap(SERVER);
    tap.bind(async () => {
      throw new Error("write EPIPE");
    });
    await assert.rejects(() => tap.request("picode/handshake", {}), /EPIPE/);
    assert.equal(tap.isOpen, true);
    tap.close();
  });

  it("keeps the owner and the revoke across a reconnect", async () => {
    const taps = new McpTapRegistry();
    const first = taps.ensure(SERVER, "sample@remote");
    first.close("transport closed");
    taps.revoke("sample@remote");
    // 新 tap 从本次 transport 取归属，同一插件重连仍记住撤销结果。
    const second = taps.connect(SERVER, "sample@remote");
    const replies: Array<{ error?: { data?: { code?: string } } }> = [];
    second.bind(async (message) => {
      replies.push(message as never);
    });
    assert.equal(second.owner, "sample@remote");
    second.consumeInbound({ id: "srv-1", jsonrpc: "2.0", method: "picode/ask" } as JsonRpcMessage);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(replies[0]?.error?.data?.code, "plugin_capability_revoked");
  });
});