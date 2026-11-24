import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { zcodeProtocolMethods } from "@picode/shared";
import { ZCodeProtocolAgentServer } from "./server.js";

const workspace = { workspacePath: "/demo", workspaceKey: "/demo" };

/** 真实协议服务器：任何面板帧都不允许顺带启动工作区运行时（Agent、runner 或 MCP）。 */
async function withServer(run: (server: ZCodeProtocolAgentServer) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-panel-stdio-"));
  const server = new ZCodeProtocolAgentServer({
    createZCodeApp() {
      assert.fail("observing a static plugin panel must not start an application runtime");
    },
    env: {
      HOME: join(root, "home"),
      PI_CODING_AGENT_DIR: join(root, "agent"),
      USERPROFILE: join(root, "home"),
      ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
      ZCODE_STORAGE_DIR: join(root, "store"),
    },
  });
  try {
    await run(server);
  } finally {
    await server.shutdown();
    server.disposeProjections();
    await rm(root, { force: true, recursive: true });
  }
}

/** 面板帧：附件身份只能由端口 facade 写入，这里模拟 Host 注入的那一份。 */
function panelRequest(operation: Record<string, unknown>, id: number) {
  return {
    id,
    jsonrpc: "2.0" as const,
    method: zcodeProtocolMethods.nativePluginPanel,
    params: {
      attachmentId: "host-port-1",
      connectionGeneration: 1,
      operation,
      sessionId: "cold-session",
      workspace,
    },
  };
}

test("routes private page control before runtime startup and refuses forged frames", async () => {
  await withServer(async (server) => {
    const params = {
      kind: "list",
      connectionAttachmentId: "host-port-1",
      connectionGeneration: 1,
      workspace: { workspacePath: workspace.workspacePath },
    };
    const request = (id: number, value: unknown) => server.handleMessage({
      id, method: "nativePlugin/page", params: value,
    });
    const detached = await request(1, params);
    assert.ok(detached && "error" in detached);
    assert.deepEqual(detached.error.data, { code: "plugin_page_instance_detached" });
    const forged = await request(2, { ...params, token: "unexpected" });
    assert.ok(forged && "error" in forged);
    assert.deepEqual(forged.error.data, { code: "plugin_page_instance_invalid" });
  });
});

test("the real protocol routes static panel frames before any workspace runtime startup", async () => {
  await withServer(async (server) => {
    // 这个工作区未被端口登记，也没有活会话。视图查询不能顺带把会话唤醒。
    const result = await server.handleMessage(
      panelRequest({ kind: "list" }, 1),
    );
    assert.ok(result && "error" in result, JSON.stringify(result));
    assert.equal(
      (result.error.data as { code?: unknown } | undefined)?.code,
      "plugin_capability_detached",
    );
  });
});

test("routes cold panel history before startup and rejects an identity inside the query", async () => {
  await withServer(async (server) => {
    const operation = {
      kind: "readHistory",
      pluginId: "fixture@local",
      contributionId: "history",
      query: { kind: "page", limit: 1 },
    };
    const detached = await server.handleMessage(panelRequest(operation, 51));
    assert.ok(detached && "error" in detached);
    assert.deepEqual(detached.error.data, { code: "plugin_capability_detached" });
    const forged = await server.handleMessage(panelRequest({
      ...operation,
      query: { ...operation.query, sessionId: "other" },
    }, 52));
    assert.ok(forged && "error" in forged);
    assert.deepEqual(forged.error.data, { code: "plugin_capability_invalid" });
  });
});

test("routes runner panel invoke and close frames before any workspace runtime startup", async () => {
  await withServer(async (server) => {
    // 派发新增的两个操作走同一条私有通道：没有受信附件就一律 detached，
    // 既不回「非法请求」，也不启动 Agent、runner 或 MCP。
    for (const [index, operation] of [
      { actionId: "run", commandId: "c-1", instanceId: "instance-1", kind: "invoke" },
      { instanceId: "instance-1", kind: "close" },
      // 未知实例与别人的实例回答同一个码：不确认句柄归属。
      { actionId: "run", commandId: "c-2", instanceId: "instance-2", kind: "invoke" },
    ].entries()) {
      const result = await server.handleMessage(panelRequest(operation, index + 2));
      assert.ok(result && "error" in result, JSON.stringify(result));
      assert.equal(
        (result.error.data as { code?: unknown } | undefined)?.code,
        "plugin_capability_detached",
      );
    }
  });
});

test("rejects malformed runner panel frames as invalid requests", async () => {
  await withServer(async (server) => {
    for (const [index, operation] of [
      // 身份字段不能由插件请求补齐。
      { actionId: "run", commandId: "c-1", instanceId: "i-1", kind: "invoke", pluginId: "x" },
      // 输入只接受有界标量表单。
      {
        actionId: "run",
        commandId: "c-1",
        input: { nested: { value: 1 } },
        instanceId: "i-1",
        kind: "invoke",
      },
      { instanceId: "i-1", kind: "subscribe" },
    ].entries()) {
      const result = await server.handleMessage(panelRequest(operation, index + 10));
      assert.ok(result && "error" in result, JSON.stringify(result));
      assert.equal(
        (result.error.data as { code?: unknown } | undefined)?.code,
        "plugin_capability_invalid",
      );
    }
  });
});
