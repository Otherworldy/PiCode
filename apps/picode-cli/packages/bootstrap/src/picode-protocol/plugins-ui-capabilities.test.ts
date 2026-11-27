import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  installLocalPlugin,
  readPluginCapabilityGrants,
  resolvePluginInstallIdentity,
  writePluginCapabilityGrants,
} from "@picode/adapters/plugins";
import {
  zcodePluginsInstallResultSchema,
  zcodePluginsListResultSchema,
  zcodeProtocolMethods,
} from "@picode/shared";
import { ZCodeProtocolAgentServer } from "./server.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

/**
 * 能力授权协议 v2：在 v1 的 kind 语义之上追加「能力 ID + 版本 + 作用域」的成形状授权。
 * 全部用例都在同一把插件存储锁内走真实安装记录，不用夹具顶替宿主裁决。
 */
const UI_CAPABILITIES = ["session.read", "session.input"];

interface UiState {
  available: boolean;
  contributionIds: string[];
  id: string;
  required: boolean;
  scope: string;
  state: string;
  version: number;
}

interface PluginState {
  capabilities: Array<{ available?: boolean; kind: string; state: string }>;
  epoch: number;
  installDigest?: string;
  installIdentity?: string;
  pluginId: string;
  uiCapabilities?: UiState[];
}

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "picode-ui-capabilities-"));
  const workspacePath = join(root, "workspace");
  const workspaceConfig = join(workspacePath, ".PiCode");
  // 同一 Host 上的第二个工作区：同一份安装库存、同一份授权文件。
  const secondWorkspacePath = join(root, "workspace-b");
  const secondWorkspaceConfig = join(secondWorkspacePath, ".PiCode");
  const storage = join(root, "store");
  const pluginStorage = join(storage, "cli", "plugins");
  const sourcePath = join(root, "source");
  const manifestDir = join(sourcePath, ".picode-plugin");
  const home = join(root, "home");
  const env = {
    HOME: home,
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    ZCODE_STORAGE_DIR: storage,
  };
  const previousEnv = Object.keys(env).map((key) => [key, process.env[key]] as const);
  t.after(async () => {
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { force: true, recursive: true });
  });
  Object.assign(process.env, env);
  await Promise.all(
    [
      workspaceConfig,
      secondWorkspaceConfig,
      pluginStorage,
      manifestDir,
      home,
      env.PI_CODING_AGENT_DIR,
    ].map((dir) => mkdir(dir, { recursive: true })),
  );
  await Promise.all([
    writeFile(join(sourcePath, "ask.mjs"), "export function main() {}\n"),
    writeFile(
      join(manifestDir, "plugin.json"),
      JSON.stringify({
        contributions: {
          entries: [
            {
              capabilities: UI_CAPABILITIES,
              id: "panel",
              kind: "ui",
              renderer: "native",
              required: true,
              scope: "session",
              slot: "workspace.sidePane.tab",
              version: 1,
              view: { text: "Hello", type: "text" },
            },
            {
              entry: "ask.mjs",
              id: "native-ask",
              kind: "ask",
              tool: {
                description: "Ask something",
                inputSchema: { type: "object" },
                name: "ask_something",
              },
              version: 2,
            },
          ],
          schemaVersion: 1,
        },
        name: "ui-sample",
        version: "1.0.0",
      }),
    ),
  ]);
  const {
    installed: [record],
  } = await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
  assert.ok(record);
  await writeFile(
    join(workspaceConfig, "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [record.id]: true } } }),
  );
  await writeFile(
    join(secondWorkspaceConfig, "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [record.id]: true } } }),
  );
  const protocol = new ZCodeProtocolAgentServer({ cwd: workspacePath, env });
  t.after(async () => {
    try {
      await protocol.shutdown();
    } finally {
      protocol.disposeProjections();
    }
  });
  const workspace = { workspaceKey: workspacePath, workspacePath };
  const secondWorkspace = {
    workspaceIdentity: "workspace-b",
    workspaceKey: secondWorkspacePath,
    workspacePath: secondWorkspacePath,
  };
  let nextId = 1;
  const callIn = async (
    target: Record<string, unknown>,
    method: string,
    params: Record<string, unknown>,
  ) => {
    const response = await protocol.handleMessage({
      id: nextId++,
      jsonrpc: "2.0",
      method,
      params: { ...params, workspace: target },
    } as never);
    assert.ok(response);
    if ("error" in response) {
      return { error: response.error as { code: number; data?: { reasonCode?: string } } };
    }
    return { result: response.result as never };
  };
  const call = (method: string, params: Record<string, unknown>) =>
    callIn(workspace, method, params);
  const capabilities = async (protocolVersion?: number) => {
    return capabilitiesIn(workspace, protocolVersion);
  };
  const capabilitiesIn = async (target: Record<string, unknown>, protocolVersion?: number) => {
    const response = await callIn(target, zcodeProtocolMethods.pluginsCapabilities, {
      ...(protocolVersion === undefined ? {} : { protocolVersion }),
    });
    const result = (
      response as {
        result: {
          capability: { protocolVersion: number; supported: boolean };
          plugins: PluginState[];
        };
      }
    ).result;
    return result;
  };
  const pluginStateIn = async (
    target: Record<string, unknown>,
    protocolVersion?: number,
  ): Promise<PluginState> => {
    const result = await capabilitiesIn(target, protocolVersion);
    const state = result.plugins.find((plugin) => plugin.pluginId === record.id);
    assert.ok(state, `capability state must include ${record.id}`);
    return state;
  };
  const pluginState = async (protocolVersion?: number): Promise<PluginState> => {
    return pluginStateIn(workspace, protocolVersion);
  };
  return {
    call,
    callIn,
    capabilities,
    env,
    installRoot: record.installPath,
    manifestDir,
    pluginState,
    pluginStateIn,
    pluginStorage,
    protocol,
    record,
    secondWorkspace,
    sourcePath,
    workspacePath,
  };
}

test("capability protocol keeps v1 kind identity and adds v2 shaped grants", async (t) => {
  const host = await fixture(t);
  const v2 = await host.pluginState(2);
  const identity = resolvePluginInstallIdentity(host.record);
  const ask = v2.capabilities.find((entry) => entry.kind === "ask");
  assert.ok(ask);
  // 安装、启用、授权、可用是四个独立维度：v2 显式给出运行可用性。
  assert.equal(ask.available, true);
  assert.equal(ask.state, "pending");
  assert.equal(v2.installIdentity, identity);
  assert.deepEqual(
    v2.uiCapabilities?.map(({ available, id, required, scope, state, version }) => ({
      available,
      id,
      required,
      scope,
      state,
      version,
    })),
    [
      {
        available: true,
        id: "session.read",
        required: true,
        scope: "session",
        state: "pending",
        version: 1,
      },
      {
        available: true,
        id: "session.input",
        required: true,
        scope: "session",
        state: "pending",
        version: 1,
      },
    ],
  );
  assert.deepEqual(v2.uiCapabilities?.[0]?.contributionIds, ["panel"]);

  // 安装后拒绝授权：状态保持 pending，不写任何授权记录。
  assert.deepEqual(readPluginCapabilityGrants(host.pluginStorage).plugins, {});

  const granted = (await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    expectedInstallDigest: v2.installDigest,
    expectedInstallIdentity: identity,
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
  })) as { result: { state: PluginState } };
  assert.deepEqual(
    granted.result.state.uiCapabilities?.map(({ id, state }) => [id, state]),
    [
      ["session.read", "granted"],
      ["session.input", "pending"],
    ],
  );
  // 逐项授权不牵连 ask/status 的 kind 级授权。
  assert.equal(granted.result.state.capabilities[0]?.state, "pending");

  const revoked = (await host.call(zcodeProtocolMethods.pluginsRevokeCapabilities, {
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilityIds: ["session.read"],
  })) as { result: { state: PluginState } };
  assert.deepEqual(
    revoked.result.state.uiCapabilities?.map(({ id, state }) => [id, state]),
    [
      ["session.read", "revoked"],
      ["session.input", "pending"],
    ],
  );
});

test("capability protocol v1 responses carry no shaped grant fields", async (t) => {
  const host = await fixture(t);
  // 无 protocolVersion 与显式 1 都必须拿到与旧宿主一致的形状。
  for (const state of [await host.pluginState(), await host.pluginState(1)]) {
    assert.equal(state.uiCapabilities, undefined);
    assert.equal(state.installIdentity, undefined);
    assert.deepEqual(Object.keys(state.capabilities[0] ?? {}).toSorted(), [
      "contributionIds",
      "kind",
      "requestedVersion",
      "required",
      "state",
    ]);
  }
  const legacyGrant = (await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    capabilities: ["ask"],
    pluginId: host.record.id,
    protocolVersion: 1,
  })) as { result: { state: PluginState } };
  assert.equal(legacyGrant.result.state.capabilities[0]?.state, "granted");
  assert.equal(legacyGrant.result.state.uiCapabilities, undefined);
  // 旧授权只覆盖旧契约：v2 读回时 ui 能力仍然没有运行权限。
  const v2 = await host.pluginState(2);
  assert.deepEqual(
    v2.uiCapabilities?.map(({ state }) => state),
    ["pending", "pending"],
  );
});

test("capability protocol refuses shaped grants it cannot honour", async (t) => {
  const host = await fixture(t);
  const state = await host.pluginState(2);
  const base = {
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
  };

  // 未声明的能力 ID 不能凭请求参数扩大范围。
  const undeclared = await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    ...base,
    uiCapabilities: [{ id: "projects.read", scope: "workspace", version: 1 }],
  });
  assert.equal(
    (undeclared as { error: { data?: { reasonCode?: string } } }).error.data?.reasonCode,
    "plugin_capability_unsupported",
  );

  // 版本必须与宿主目录一致。
  const wrongVersion = await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    ...base,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 2 }],
  });
  assert.equal(
    (wrongVersion as { error: { data?: { reasonCode?: string } } }).error.data?.reasonCode,
    "plugin_capability_unsupported",
  );

  // 旧协议不接受 v2 形状的授权。
  const v1 = await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    ...base,
    protocolVersion: 1,
  });
  assert.equal(
    (v1 as { error: { data?: { reasonCode?: string } } }).error.data?.reasonCode,
    "plugin_capability_unsupported",
  );

  // 内容或安装实例变了：拒绝旧确认。
  const staleDigest = await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    ...base,
    expectedInstallDigest: "f".repeat(64),
    expectedInstallIdentity: state.installIdentity,
  });
  assert.equal(
    (staleDigest as { error: { data?: { reasonCode?: string } } }).error.data?.reasonCode,
    "plugin_capability_stale_install",
  );
  const staleIdentity = await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    ...base,
    expectedInstallDigest: state.installDigest,
    expectedInstallIdentity: "e".repeat(64),
  });
  assert.equal(
    (staleIdentity as { error: { data?: { reasonCode?: string } } }).error.data?.reasonCode,
    "plugin_capability_stale_install",
  );
  assert.deepEqual(readPluginCapabilityGrants(host.pluginStorage).plugins, {});

  // 不认识的协议版本：明确不支持，而不是按 v1 假装成功。
  const unsupported = await host.call(zcodeProtocolMethods.pluginsCapabilities, {
    protocolVersion: 3,
  });
  const result = unsupported as {
    result: {
      capability: { protocolVersion: number; reason?: string; supported: boolean };
      plugins: unknown[];
    };
  };
  assert.equal(result.result.capability.supported, false);
  assert.equal(result.result.capability.reason, "protocol_version_unsupported");
  assert.deepEqual(result.result.plugins, []);
});

test("capability protocol re-reviews after reinstall and version changes", async (t) => {
  const host = await fixture(t);
  const before = await host.pluginState(2);
  assert.ok(before.installDigest);
  assert.ok(before.installIdentity);
  await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    expectedInstallDigest: before.installDigest,
    expectedInstallIdentity: before.installIdentity,
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
  });
  assert.equal((await host.pluginState(2)).uiCapabilities?.[0]?.state, "granted");

  // 同内容重装：安装实例换了，旧批准需要复核，而不是继续可用。
  const {
    installed: [reinstalled],
  } = await installLocalPlugin({ path: host.sourcePath, storageRoot: host.pluginStorage });
  assert.ok(reinstalled);
  const afterReinstall = await host.pluginState(2);
  assert.notEqual(afterReinstall.installIdentity, before.installIdentity);
  assert.equal(afterReinstall.uiCapabilities?.[0]?.state, "review_required");
  assert.equal(afterReinstall.uiCapabilities?.[1]?.state, "pending");

  // 复核后重新授权绑定新实例。
  const regranted = (await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    expectedInstallDigest: afterReinstall.installDigest,
    expectedInstallIdentity: afterReinstall.installIdentity,
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
  })) as { result: { state: PluginState } };
  assert.equal(regranted.result.state.uiCapabilities?.[0]?.state, "granted");

  // 能力目录升版（旧批准记录来自旧契约）：受影响能力标为待复核。
  const grants = readPluginCapabilityGrants(host.pluginStorage);
  const record = grants.plugins[host.record.id];
  assert.ok(record?.ui);
  const ui = record.ui;
  await writePluginCapabilityGrants(host.pluginStorage, {
    plugins: {
      ...grants.plugins,
      [host.record.id]: {
        ...record,
        ui: {
          ...ui,
          capabilities: ui.capabilities.map((item) =>
            item.id === "session.read" ? { ...item, version: 2 } : item,
          ),
        },
      },
    },
    version: 1,
  });
  assert.equal((await host.pluginState(2)).uiCapabilities?.[0]?.state, "review_required");
});

test("capability protocol keeps legacy revokes away from shaped grants", async (t) => {
  const host = await fixture(t);
  const state = await host.pluginState(2);
  await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    capabilities: ["ask"],
    expectedInstallDigest: state.installDigest,
    expectedInstallIdentity: state.installIdentity,
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilities: [
      { id: "session.read", scope: "session", version: 1 },
      { id: "session.input", scope: "session", version: 1 },
    ],
  });
  const revoked = (await host.call(zcodeProtocolMethods.pluginsRevokeCapabilities, {
    capabilities: ["ask"],
    pluginId: host.record.id,
    protocolVersion: 2,
  })) as { result: { state: PluginState } };
  // 撤掉 kind 级能力不影响成形状授权；两边代次独立，集合也分开。
  assert.equal(revoked.result.state.capabilities[0]?.state, "pending");
  assert.deepEqual(
    revoked.result.state.uiCapabilities?.map(({ state }) => state),
    ["granted", "granted"],
  );
});

test("empty shaped revoke notifies the runtime exactly once after clearing grants", async (t) => {
  const host = await fixture(t);
  const state = await host.pluginState(2);
  const pluginId = host.record.id;
  const grant = await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    expectedInstallDigest: state.installDigest,
    expectedInstallIdentity: state.installIdentity,
    pluginId,
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
  });
  assert.ok("result" in grant);
  assert.equal((await host.pluginState(2)).uiCapabilities?.[0]?.state, "granted");

  const context = Reflect.get(host.protocol, "context") as ZCodeProtocolAgentServerContext;
  assert.ok(context.nativePluginRuntime);
  const notifications: unknown[] = [];
  t.after(context.nativePluginRuntime.onClose((event) => {
    if (event.kind !== "grantsRevoked") return;
    const grants = readPluginCapabilityGrants(host.pluginStorage).plugins[pluginId]?.ui;
    notifications.push({ event, remaining: grants?.capabilities });
  }));

  const revoked = await host.call(zcodeProtocolMethods.pluginsRevokeCapabilities, {
    pluginId,
    protocolVersion: 2,
    uiCapabilityIds: [],
  });
  assert.ok("result" in revoked);
  assert.deepEqual(notifications, [{ event: { kind: "grantsRevoked", pluginId }, remaining: [] }]);
  assert.equal((await host.pluginState(2)).uiCapabilities?.[0]?.state, "revoked");
});

test("capability protocol shares shaped grants across workspaces and revokes globally", async (t) => {
  const host = await fixture(t);
  const second = host.secondWorkspace;
  const state = await host.pluginState(2);
  const grantIn = (target: Record<string, unknown>, capability: { id: string; scope: string; version: number }) =>
    host.callIn(target, zcodeProtocolMethods.pluginsGrantCapabilities, {
      expectedInstallDigest: state.installDigest,
      expectedInstallIdentity: state.installIdentity,
      pluginId: host.record.id,
      protocolVersion: 2,
      uiCapabilities: [capability],
    }) as Promise<{ result?: { state: PluginState }; error?: { data?: { reasonCode?: string } } }>;

  const first = await grantIn({ workspaceKey: host.workspacePath, workspacePath: host.workspacePath }, {
    id: "session.read",
    scope: "session",
    version: 1,
  });
  assert.deepEqual(
    first.result?.state.uiCapabilities?.map(({ id, state }) => [id, state]),
    [
      ["session.read", "granted"],
      ["session.input", "pending"],
    ],
  );

  // 在第二个工作区批准另一条能力：两条能力均写入 Host 全局并同时对两个工作区生效。
  const other = await grantIn(second, { id: "session.input", scope: "session", version: 1 });
  assert.deepEqual(
    other.result?.state.uiCapabilities?.map(({ id, state }) => [id, state]),
    [
      ["session.read", "granted"],
      ["session.input", "granted"],
    ],
  );
  const grants = readPluginCapabilityGrants(host.pluginStorage).plugins[host.record.id]?.ui;
  assert.deepEqual(
    grants?.capabilities.map((item) => [item.id, item.workspaceKey]),
    [
      ["session.read", ""],
      ["session.input", ""],
    ],
  );

  // 从任一工作区撤销即对全 Host 生效，切换工作区不会重新变成未撤销。
  await host.callIn(second, zcodeProtocolMethods.pluginsRevokeCapabilities, {
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilityIds: ["session.input"],
  });
  assert.deepEqual(
    (await host.pluginState(2)).uiCapabilities?.map(({ id, state }) => [id, state]),
    [
      ["session.read", "granted"],
      ["session.input", "revoked"],
    ],
  );
  assert.deepEqual(
    (await host.pluginStateIn(second, 2)).uiCapabilities?.map(({ id, state }) => [id, state]),
    [
      ["session.read", "granted"],
      ["session.input", "revoked"],
    ],
  );
});

test("install receipt returns the written identity and rejects stale receipts", async (t) => {
  const host = await fixture(t);
  const preview = (await host.call(zcodeProtocolMethods.pluginsInstallLocal, {
    path: host.sourcePath,
    review: "preview",
  })) as { result: { reviewedPlugins: Array<Record<string, unknown>> } };
  const reviewed = preview.result.reviewedPlugins;
  assert.ok(reviewed.length > 0);

  // v1 安装回执形状不变：不带安装实例身份。
  const v1 = (await host.call(zcodeProtocolMethods.pluginsInstallLocal, {
    path: host.sourcePath,
    protocolVersion: 1,
    review: reviewed,
  })) as { result: { installedPlugins: Array<{ id: string; installIdentity?: string }> } };
  assert.equal(v1.result.installedPlugins[0]?.installIdentity, undefined);

  // v2 回执按已安装插件返回实际落盘的身份，并与当前安装记录一致。
  const v2 = (await host.call(zcodeProtocolMethods.pluginsInstallLocal, {
    path: host.sourcePath,
    protocolVersion: 2,
    review: reviewed,
  })) as {
    result: { installedPlugins: Array<{ id: string; installIdentity?: string }> };
  };
  const receipt = v2.result.installedPlugins[0];
  assert.ok(receipt?.installIdentity);
  const current = await host.pluginState(2);
  assert.equal(receipt.installIdentity, current.installIdentity);
  assert.ok(current.installDigest);

  // 回执之后同一内容又被重装：旧回执身份不能授权。
  await installLocalPlugin({ path: host.sourcePath, storageRoot: host.pluginStorage });
  const afterRace = await host.pluginState(2);
  assert.notEqual(afterRace.installIdentity, receipt.installIdentity);
  const stale = await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    expectedInstallDigest: current.installDigest,
    expectedInstallIdentity: receipt.installIdentity,
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
  });
  assert.equal(
    (stale as { error?: { data?: { reasonCode?: string } } }).error?.data?.reasonCode,
    "plugin_capability_stale_install",
  );
  assert.deepEqual(readPluginCapabilityGrants(host.pluginStorage).plugins, {});
});

test("shaped-only grant and revoke keep live legacy kind authority", async (t) => {
  const host = await fixture(t);
  const state = await host.pluginState(2);
  assert.ok(state.installDigest && state.installIdentity);

  // 先只授 kind 级 ask：这是会话侧绑定看到的 legacy epoch。
  const legacy = (await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    capabilities: ["ask"],
    expectedInstallDigest: state.installDigest,
    pluginId: host.record.id,
    protocolVersion: 1,
  })) as { result: { state: PluginState } };
  assert.equal(legacy.result.state.epoch, 1);
  assert.equal(legacy.result.state.capabilities[0]?.state, "granted");

  // 只授 shaped：legacy epoch 与 kind 集合都不动，旧绑定继续有效。
  const shaped = (await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    expectedInstallDigest: state.installDigest,
    expectedInstallIdentity: state.installIdentity,
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
  })) as { result: { state: PluginState } };
  assert.equal(shaped.result.state.epoch, 1);
  assert.equal(shaped.result.state.capabilities[0]?.state, "granted");
  assert.equal(shaped.result.state.uiCapabilities?.[0]?.state, "granted");

  // 只撤 shaped：legacy epoch 与 ask 授权保持原样。
  const revoked = (await host.call(zcodeProtocolMethods.pluginsRevokeCapabilities, {
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilityIds: ["session.read"],
  })) as { result: { state: PluginState } };
  assert.equal(revoked.result.state.epoch, 1);
  assert.equal(revoked.result.state.capabilities[0]?.state, "granted");
  assert.equal(revoked.result.state.uiCapabilities?.[0]?.state, "revoked");
});

test("v1 default revoke only clears kinds and v1 shaped selectors are refused", async (t) => {
  const host = await fixture(t);
  const state = await host.pluginState(2);
  assert.ok(state.installDigest && state.installIdentity);
  await host.call(zcodeProtocolMethods.pluginsGrantCapabilities, {
    capabilities: ["ask"],
    expectedInstallDigest: state.installDigest,
    expectedInstallIdentity: state.installIdentity,
    pluginId: host.record.id,
    protocolVersion: 2,
    uiCapabilities: [{ id: "session.read", scope: "session", version: 1 }],
  });

  // v1 缺省撤销：只撤 kind 集合，成形状授权保留。
  const cleared = (await host.call(zcodeProtocolMethods.pluginsRevokeCapabilities, {
    pluginId: host.record.id,
    protocolVersion: 1,
  })) as { result: { state: PluginState } };
  assert.equal(cleared.result.state.capabilities[0]?.state, "pending");
  // v1 回应不带 shaped 字段；用 v2 读回验证成形状授权仍在。
  assert.equal(cleared.result.state.uiCapabilities, undefined);
  assert.deepEqual(
    (await host.pluginState(2)).uiCapabilities?.map(({ id, state: uiState }) => [id, uiState]),
    [
      ["session.read", "granted"],
      ["session.input", "pending"],
    ],
  );

  // v1 请求带 shaped 选择器：明确拒绝，不按 kind 语义静默处理。
  const rejected = await host.call(zcodeProtocolMethods.pluginsRevokeCapabilities, {
    pluginId: host.record.id,
    protocolVersion: 1,
    uiCapabilityIds: ["session.read"],
  });
  assert.equal(
    (rejected as { error?: { data?: { reasonCode?: string } } }).error?.data?.reasonCode,
    "plugin_capability_unsupported",
  );
  assert.equal((await host.pluginState(2)).uiCapabilities?.[0]?.state, "granted");
});

test("plugins/setEnabled prepares or invalidates nativePluginRuntime immediately", async (t) => {
  const host = await fixture(t);
  const attach = await host.call(zcodeProtocolMethods.nativePluginAttachment, {
    action: "attach",
    attachmentId: "att-toggle",
    clientKind: "desktop",
    connectionGeneration: 1,
  });
  assert.equal((attach as { result: { status: string } }).result.status, "ok");

  const attachSecond = await host.callIn(host.secondWorkspace, zcodeProtocolMethods.nativePluginAttachment, {
    action: "attach",
    attachmentId: "att-toggle-b",
    clientKind: "desktop",
    connectionGeneration: 1,
  });
  assert.equal((attachSecond as { result: { status: string } }).result.status, "ok");

  // 第二个工作区先装配一次，验证第一个工作区按 workspace 禁用不会波及第二个工作区。
  await host.callIn(host.secondWorkspace, zcodeProtocolMethods.pluginsSetEnabled, {
    enabled: true,
    pluginId: host.record.id,
    scope: "workspace",
  });

  await host.call(zcodeProtocolMethods.pluginsSetEnabled, {
    enabled: false,
    pluginId: host.record.id,
    scope: "workspace",
  });
  const afterDisable = (await host.call(zcodeProtocolMethods.nativePluginGui, {
    attachmentId: "att-toggle",
    clientKind: "desktop",
    connectionGeneration: 1,
    operation: {
      kind: "call",
      workspace: { workspacePath: host.workspacePath },
      pluginId: host.record.id,
      method: "nonexistent",
      commandId: "cmd-disabled",
    },
  })) as { result: { code?: string; outcome?: string } };
  assert.equal(afterDisable.result.code, "plugin_unavailable");

  const siblingAfterDisable = (await host.callIn(host.secondWorkspace, zcodeProtocolMethods.nativePluginGui, {
    attachmentId: "att-toggle-b",
    clientKind: "desktop",
    connectionGeneration: 1,
    operation: {
      kind: "call",
      workspace: { workspacePath: host.secondWorkspace.workspacePath, workspaceIdentity: host.secondWorkspace.workspaceIdentity },
      pluginId: host.record.id,
      method: "nonexistent",
      commandId: "cmd-sibling-still-active",
    },
  })) as { result: { code?: string; outcome?: string } };
  assert.equal(siblingAfterDisable.result.code, "method_not_found");

  await host.call(zcodeProtocolMethods.pluginsSetEnabled, {
    enabled: true,
    pluginId: host.record.id,
    scope: "workspace",
  });
  const afterEnable = (await host.call(zcodeProtocolMethods.nativePluginGui, {
    attachmentId: "att-toggle",
    clientKind: "desktop",
    connectionGeneration: 1,
    operation: {
      kind: "call",
      workspace: { workspacePath: host.workspacePath },
      pluginId: host.record.id,
      method: "nonexistent",
      commandId: "cmd-enabled",
    },
  })) as { result: { code?: string; outcome?: string } };
  // 启用后立即装配出当前代次，不再停留在 plugin_unavailable（只会因未声明 method 拒为 method_not_found）。
  assert.equal(afterEnable.result.code, "method_not_found");
});

test("marketplace plugins/install preview and commit conform to strict protocol schema even with piExtensions", async (t) => {
  const host = await fixture(t);
  const marketplaceDir = join(host.pluginStorage, "marketplaces", "demo-market");
  const pluginDir = join(marketplaceDir, "plugins", "ext-demo");
  await mkdir(join(pluginDir, ".picode-plugin"), { recursive: true });
  await mkdir(join(pluginDir, "extensions"), { recursive: true });
  await writeFile(join(pluginDir, "extensions", "index.mjs"), "export default function () {}\n");
  await writeFile(
    join(pluginDir, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: {
        entries: [
          {
            capabilities: ["session.read"],
            id: "panel",
            kind: "ui",
            renderer: "native",
            required: true,
            scope: "session",
            slot: "workspace.sidePane.tab",
            version: 1,
            view: { text: "Demo", type: "text" },
          },
        ],
        schemaVersion: 1,
      },
      name: "ext-demo",
      piExtensions: ["extensions/index.mjs"],
      userConfig: {
        enabled: {
          default: false,
          description: "Demo description",
          descriptionI18n: { "en-US": "Demo description", "zh-CN": "示例说明" },
          title: "Enable Demo",
          titleI18n: { "en-US": "Enable Demo", "zh-CN": "启用示例" },
          type: "boolean",
          unexpectedAdapterNoise: "must-be-stripped",
        },
      },
      version: "0.1.0",
    }),
  );
  await writeFile(
    join(marketplaceDir, "marketplace.json"),
    JSON.stringify({
      name: "demo-market",
      plugins: [
        {
          description: "Marketplace plugin with piExtensions",
          name: "ext-demo",
          source: "./plugins/ext-demo",
          version: "0.1.0",
        },
      ],
    }),
  );
  await writeFile(
    join(host.pluginStorage, "known_marketplaces.json"),
    JSON.stringify({
      "demo-market": {
        installLocation: marketplaceDir,
        name: "demo-market",
        source: { path: marketplaceDir, source: "directory" },
      },
    }),
  );

  const changedEvents: string[] = [];
  const context = (host.protocol as unknown as { context: ZCodeProtocolAgentServerContext }).context;
  const unsubscribe = context.pluginGuiHub?.onEvent((_seq, wKey, ev) => {
    if (ev.type === "contributionsChanged") changedEvents.push(wKey);
  });
  t.after(() => unsubscribe?.());

  // 市场安装预览结果必须经过协议投影，不得泄漏 adapter 内部字段（例如 hasPiExtensions）。
  const preview = (await host.call(zcodeProtocolMethods.pluginsInstall, {
    marketplace: "demo-market",
    pluginName: "ext-demo",
    protocolVersion: 2,
    review: "preview",
  })) as { result: unknown };
  const parsedPreview = zcodePluginsInstallResultSchema.parse(preview.result);
  assert.equal(parsedPreview.reviewedPlugins?.length, 1);
  assert.equal(parsedPreview.reviewedPlugins?.[0]?.pluginId, "ext-demo@demo-market");
  assert.equal(changedEvents.length, 0);

  // 客户端将 preview 返回的 reviewedPlugins 原样回传提交安装，也必须通过严格 schema 校验并成功落盘。
  const commit = (await host.call(zcodeProtocolMethods.pluginsInstall, {
    marketplace: "demo-market",
    pluginName: "ext-demo",
    protocolVersion: 2,
    review: parsedPreview.reviewedPlugins,
  })) as { result: unknown };
  const parsedCommit = zcodePluginsInstallResultSchema.parse(commit.result);
  assert.equal(parsedCommit.diagnostics.filter((d) => d.severity === "error").length, 0);
  assert.equal(parsedCommit.installedPlugins[0]?.id, "ext-demo@demo-market");
  assert.deepEqual(changedEvents, [host.workspacePath]);

  // plugins/list 返回的 userConfig 必须保留 titleI18n/descriptionI18n、剥离未声明键并通过 strict schema。
  const listed = (await host.call(zcodeProtocolMethods.pluginsList, {})) as { result: unknown };
  const parsedList = zcodePluginsListResultSchema.parse(listed.result);
  const installedDemo = parsedList.plugins.find((p) => p.id === "ext-demo@demo-market");
  assert.deepEqual(installedDemo?.userConfig?.enabled, {
    default: false,
    description: "Demo description",
    descriptionI18n: { "en-US": "Demo description", "zh-CN": "示例说明" },
    title: "Enable Demo",
    titleI18n: { "en-US": "Enable Demo", "zh-CN": "启用示例" },
    type: "boolean",
  });
});
