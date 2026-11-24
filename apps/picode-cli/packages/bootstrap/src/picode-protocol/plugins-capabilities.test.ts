import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zcodeProtocolMethods } from "@picode/shared";
import { ZCodeProtocolAgentServer } from "./server.js";

/**
 * 能力授权的协议面：版本协商与错 Host 语义。
 * 这里不安装插件，只验证「旧壳拿不到能力状态时显示不支持」和
 * 「本机没装这个插件时授权请求被拒绝」，不冒充成功。
 */
test("capability protocol negotiates its own version and fails closed", async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), "picode-capability-protocol-"));
  const workspacePath = await mkdtemp(join(tmpdir(), "picode-capability-workspace-"));
  const previous = process.env.ZCODE_STORAGE_DIR;
  process.env.ZCODE_STORAGE_DIR = storageRoot;
  const server = new ZCodeProtocolAgentServer({
    createZCodeApp() {
      assert.fail("Capability management must not create a legacy app");
    },
  });
  try {
    const supported = await server.handleMessage({
      id: 1,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsCapabilities,
      params: { protocolVersion: 1, workspace: { workspaceKey: workspacePath, workspacePath } },
    });
    assert.ok(
      supported && "result" in supported,
      `capabilities must answer: ${JSON.stringify(supported)}`,
    );
    const supportedResult = supported.result as {
      capability: { protocolVersion: number; supported: boolean };
      plugins: unknown[];
    };
    assert.equal(supportedResult.capability.supported, true);
    assert.equal(supportedResult.capability.protocolVersion, 1);
    // 宿主自带的官方包会列出来，但没声明贡献也就没有可授权能力，epoch 保持 0。
    for (const plugin of supportedResult.plugins as Array<{
      capabilities: unknown[];
      epoch: number;
    }>) {
      assert.deepEqual(plugin.capabilities, []);
      assert.equal(plugin.epoch, 0);
    }

    // 不认识的协议版本：明确不支持，且不返回任何能力状态。
    // v2（成形状 UI 授权）已在本期接入，见 plugins-ui-capabilities.test.ts。
    const unsupported = await server.handleMessage({
      id: 2,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsCapabilities,
      params: { protocolVersion: 3, workspace: { workspaceKey: workspacePath, workspacePath } },
    });
    assert.ok(unsupported && "result" in unsupported);
    const unsupportedResult = unsupported.result as {
      capability: { reason?: string; supported: boolean };
      plugins: unknown[];
    };
    assert.equal(unsupportedResult.capability.supported, false);
    assert.equal(unsupportedResult.capability.reason, "protocol_version_unsupported");
    assert.deepEqual(unsupportedResult.plugins, []);

    // 本机没有这个插件的安装记录：拒绝授权，不写空授权。
    const granted = await server.handleMessage({
      id: 3,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsGrantCapabilities,
      params: {
        capabilities: ["ask"],
        pluginId: "ghost@remote",
        workspace: { workspaceKey: workspacePath, workspacePath },
      },
    });
    assert.ok(granted && "error" in granted);
    assert.equal((granted.error.data as { reasonCode?: string }).reasonCode, "plugin_not_found");

    const revoked = await server.handleMessage({
      id: 4,
      jsonrpc: "2.0",
      method: zcodeProtocolMethods.pluginsRevokeCapabilities,
      params: { pluginId: "ghost@remote", workspace: { workspaceKey: workspacePath, workspacePath } },
    });
    assert.ok(revoked && "result" in revoked);
    // 没装过的插件撤销是幂等空操作：不伪造状态。
    assert.deepEqual((revoked.result as { diagnostics: unknown[] }).diagnostics, []);
  } finally {
    await server.shutdown();
    server.disposeProjections();
    if (previous === undefined) delete process.env.ZCODE_STORAGE_DIR;
    else process.env.ZCODE_STORAGE_DIR = previous;
    await rm(storageRoot, { force: true, recursive: true });
    await rm(workspacePath, { force: true, recursive: true });
  }
});