/**
 * 运行时 runner 装配（task 1.4）验收：真实安装记录 + 真实授权库存 + 真实私有安装视图 +
 * 真实 `.mjs` 子进程。
 *
 * 覆盖：
 * - 贡献声明与入口只从绑定所属装配代次捕获的私有副本读取，调用方不能自带清单；
 * - `generationSnapshotForBinding` 按绑定工作区取代次；
 * - 同版本重导入后旧装配代次不能再用新副本启动；
 * - 清单声明的能力之外，未签发的能力不进入已授予集合；
 * - 授权复核是「主绑定 + 动作要求」：主绑定被回收后，动作能力仍有效也不再写帧、不再交付结果；
 * - 动作要求只能由同一附件、同一 owner 租约、同一次装配签发的绑定补上；
 * - `app.settings.read` 只在 app 作用域、同一已签发绑定与授权都在时才经私有请求读取；
 *   入参严格为空、读取前后各复核一次，注入读端口不改变 `session.read` 路径；
 * - 插件私有存储两条方向都按公开目录判定：生产口径（不注入 `capabilitySupported`）下即使授权已批准，
 *   读与写帧都只能拿到 `denied`；测试通过隔离开关才覆盖可用路径。
 * - 子进程只执行捕获副本里的入口，不跟随安装树后续改写。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-runtime-runner.test.ts`
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  listInstalledPluginRecords,
  readPluginPrivateStorageDocument,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  resolvePluginPrivateStorageLocation,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import { zcodeProtocolMethods, type PluginHostPreferencesSnapshot } from "@picode/shared";
import {
  NativePluginModelCompletionGate,
  type NativePluginGrantTarget,
  type NativePluginScope,
  type NativePluginUiRunnerOptions,
} from "@picode/pi-host";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import {
  createNativePluginHostPreferencesReader,
  type NativePluginHostPreferencesReader,
} from "./native-plugin-host-preferences.js";
import { createNativePluginRuntimeUiRunner } from "./native-plugin-runtime-runner.js";

const WORKSPACE_KEY = "D:/work/runner-demo";
const OTHER_WORKSPACE_KEY = "D:/work/runner-demo-other";
const PLUGIN_NAME = "runner-demo";
const MARKETPLACE = "fixture-market";
const CAPABILITY = { id: "plugin.settings.read", scope: "workspace", version: 1 } as const;
const WRITE_CAPABILITY = { id: "plugin.settings.write", scope: "workspace", version: 1 } as const;
const SIBLING_CAPABILITY = { id: "session.list", scope: "workspace", version: 1 } as const;
const TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: CAPABILITY.id,
  version: CAPABILITY.version,
};
const APP_SETTINGS_CAPABILITY = { id: "app.settings.read", scope: "app", version: 1 } as const;
const APP_SETTINGS_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: APP_SETTINGS_CAPABILITY.id,
  version: APP_SETTINGS_CAPABILITY.version,
};
const HISTORY_CAPABILITY = { id: "session.read", scope: "session", version: 1 } as const;
const HISTORY_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: HISTORY_CAPABILITY.id,
  version: HISTORY_CAPABILITY.version,
};
const SESSION_ID = "session-host-read";
const WORKER_ENTRY = "worker.mjs";
const SNAPSHOT: PluginHostPreferencesSnapshot = {
  contractVersion: 1,
  revision: 7,
  values: {
    "appearance.locale": "system",
    "appearance.theme": "zai-dark",
    "notifications.task.enabled": true,
    "notifications.task.soundEnabled": false,
  },
};

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

interface Harness {
  authority: NativePluginRuntimeAuthority;
  env: Record<string, string>;
  installPath: string;
  pluginId: string;
  pluginStorage: string;
  otherWorkspacePath: string;
  reimportGeneration: (generation: string) => Promise<void>;
  workspacePath: string;
}

function workerScript(version: string): string {
  return `
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");

export async function main() {
  send({ type: "ready", version: 1 });
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const frame = JSON.parse(line);
    switch (frame.type) {
      case "call":
        send({
          type: "result",
          version: 1,
          id: frame.id,
          output: { action: frame.action, input: frame.input ?? null, version: ${JSON.stringify(version)} },
        });
        break;
      case "shutdown":
        process.exit(0);
    }
  }
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
`;
}

/**
 * 写受管清单。默认面板只声明主能力、`ping` 只要求主能力；需要「动作要求另一个能力」的
 * 场景（主绑定与动作绑定不同源）由测试改这两处声明。
 */
async function writeManifest(
  installPath: string,
  contributions: { capabilities: readonly string[]; actionRequires: readonly string[] } = {
    actionRequires: [CAPABILITY.id],
    capabilities: [CAPABILITY.id],
  },
  extraEntries: readonly unknown[] = [],
): Promise<void> {
  await mkdir(join(installPath, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: {
        entries: [
          {
            actions: [
              {
                access: "read",
                id: "ping",
                requires: [...contributions.actionRequires],
                title: "Ping",
              },
            ],
            capabilities: [...contributions.capabilities],
            id: "panel",
            kind: "ui",
            page: { entry: "ui/index.html" },
            renderer: "page",
            runner: WORKER_ENTRY,
            scope: CAPABILITY.scope,
            slot: "settings.tab",
            version: 1,
          },
          {
            capabilities: [SIBLING_CAPABILITY.id],
            id: "sibling",
            kind: "ui",
            page: { entry: "ui/index.html" },
            renderer: "page",
            scope: SIBLING_CAPABILITY.scope,
            slot: "settings.tab",
            version: 1,
          },
          ...extraEntries,
        ],
        schemaVersion: 1,
      },
      name: PLUGIN_NAME,
      version: "1.0.0",
    }),
  );
}

async function writeInstallTree(input: {
  installPath: string;
  workerVersion: string;
}): Promise<void> {
  await mkdir(join(input.installPath, "ui"), { recursive: true });
  await writeManifest(input.installPath);
  await writeFile(
    join(input.installPath, "ui", "index.html"),
    "<!doctype html><title>runner</title>",
  );
  await writeFile(join(input.installPath, WORKER_ENTRY), workerScript(input.workerVersion));
}

async function writeRecords(pluginStorage: string, records: readonly InstalledPluginRecord[]) {
  await mkdir(pluginStorage, { recursive: true });
  await writeFile(
    join(pluginStorage, "installed_plugins.json"),
    JSON.stringify({ plugins: records, version: 1 }),
  );
}

async function writeWorkspaceConfig(workspacePath: string, pluginId: string): Promise<void> {
  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
  );
}

async function createHarness(root: string): Promise<Harness> {
  const workspacePath = join(root, "workspace");
  const otherWorkspacePath = join(root, "workspace-b");
  const storageRoot = join(root, "store");
  const env = {
    HOME: join(root, "home"),
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: join(root, "home"),
    ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
    ZCODE_STORAGE_DIR: storageRoot,
  };
  await Promise.all([
    mkdir(env.HOME, { recursive: true }),
    mkdir(env.PI_CODING_AGENT_DIR, { recursive: true }),
  ]);
  const pluginStorage = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
  const pluginId = `${PLUGIN_NAME}@${MARKETPLACE}`;
  const installPath = join(root, "installs", PLUGIN_NAME);
  await writeInstallTree({ installPath, workerVersion: "captured" });
  const record = (generation: string): InstalledPluginRecord => ({
    id: pluginId,
    installGeneration: generation,
    installPath,
    installedAt: new Date(0).toISOString(),
    marketplace: MARKETPLACE,
    name: PLUGIN_NAME,
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "1.0.0",
  });
  await Promise.all([
    writeRecords(pluginStorage, [record("generation-1")]),
    writeWorkspaceConfig(workspacePath, pluginId),
    writeWorkspaceConfig(otherWorkspacePath, pluginId),
  ]);
  const authority = new NativePluginRuntimeAuthority({
    env,
    logger: silentLogger as never,
    storageRoot: pluginStorage,
  });
  return {
    authority,
    env,
    installPath,
    otherWorkspacePath,
    pluginId,
    pluginStorage,
    async reimportGeneration(generation) {
      await writeRecords(pluginStorage, [record(generation)]);
    },
    workspacePath,
  };
}

async function grantShapedCapability(harness: Harness, workspaceKey = WORKSPACE_KEY) {
  const [record] = listInstalledPluginRecords(harness.pluginStorage);
  assert.ok(record, "expected an installed plugin record");
  return grantPluginCapabilities({
    storageRoot: harness.pluginStorage,
    target: {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: harness.installPath,
    },
    ui: {
      capabilities: [
        CAPABILITY,
        WRITE_CAPABILITY,
        SIBLING_CAPABILITY,
        APP_SETTINGS_CAPABILITY,
        HISTORY_CAPABILITY,
      ],
      expectedInstallDigest: computePluginInstallDigest(harness.installPath),
      expectedInstallIdentity: resolvePluginInstallIdentity(record),
      workspaceKey,
    },
  });
}

function prepare(
  harness: Harness,
  workspaceKey = WORKSPACE_KEY,
  workspacePath = harness.workspacePath,
): Promise<void> {
  return harness.authority.prepare({ workspaceKey, workspacePath });
}

function attach(harness: Harness, workspaceKey = WORKSPACE_KEY) {
  return harness.authority.clientAttachments.attachClient({
    connectionGeneration: 1,
    attachmentId: `desktop-${workspaceKey}`,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey,
  });
}

function issueBinding(harness: Harness, workspaceKey = WORKSPACE_KEY, scope?: NativePluginScope) {
  return harness.authority.issueBinding({
    attachmentId: `desktop-${workspaceKey}`,
    pluginId: harness.pluginId,
    scope: scope ?? { kind: "workspace", workspaceKey },
    target: TARGET,
  });
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-runner-"));
  const harness = await createHarness(root);
  try {
    await run(harness);
  } finally {
    await harness.authority.dispose();
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

test("runner uses the contribution and entry captured for the binding generation", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const binding = issueBinding(harness);
    const generation = harness.authority.generationSnapshotForBinding(binding);
    assert.ok(generation);

    // 装配后改写安装树：runner 仍必须从同一份私有副本的清单与入口启动。
    await writeFile(join(harness.installPath, WORKER_ENTRY), workerScript("changed"));
    const runtime = await createNativePluginRuntimeUiRunner({
      bindings: [binding],
      contributionId: "panel",
      owner: harness.authority,
    });
    try {
      assert.equal(runtime.binding.contribution.runner, WORKER_ENTRY);
      assert.equal(runtime.binding.installViewId, binding.viewId);
      assert.deepEqual(runtime.binding.grantedCapabilities, [CAPABILITY.id]);
      assert.deepEqual(await runtime.runner.invoke("ping", { value: 1 }), {
        action: "ping",
        input: { value: 1 },
        version: "captured",
      });
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner uses the assembly generation of the binding's workspace", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness, OTHER_WORKSPACE_KEY);
    // 只为另一个工作区装配：按插件 ID 取「当前代次」会落空，按绑定工作区才拿得到。
    await prepare(harness, OTHER_WORKSPACE_KEY, harness.otherWorkspacePath);
    attach(harness, OTHER_WORKSPACE_KEY);
    const binding = issueBinding(harness, OTHER_WORKSPACE_KEY);
    const runtime = await createNativePluginRuntimeUiRunner({
      bindings: [binding],
      contributionId: "panel",
      owner: harness.authority,
    });
    try {
      assert.ok(harness.authority.generationSnapshotForBinding(binding));
      assert.deepEqual(await runtime.runner.invoke("ping", { value: 2 }), {
        action: "ping",
        input: { value: 2 },
        version: "captured",
      });
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner rejects a contribution that is not in the captured copy", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const binding = issueBinding(harness);
    await assert.rejects(
      createNativePluginRuntimeUiRunner({
        bindings: [binding],
        contributionId: "shadow",
        owner: harness.authority,
      }),
      (error) => (error as { code?: unknown }).code === "plugin_runner_authority_rejected",
    );
  });
});

test("runner rejects bindings whose captured copy is no longer the assembled generation", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const binding = issueBinding(harness);
    assert.ok(harness.authority.generationSnapshotForBinding(binding));

    // 记录换代但 owner 还没重新装配：新副本不能冒充旧代次。
    await harness.reimportGeneration("generation-2");
    await assert.rejects(
      createNativePluginRuntimeUiRunner({
        bindings: [binding],
        contributionId: "panel",
        owner: harness.authority,
      }),
      (error) => (error as { code?: unknown }).code === "plugin_runner_authority_rejected",
    );
  });
});

test("runner distinguishes a rebuilt copy with the same install identity", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const binding = issueBinding(harness);
    const generation = harness.authority.generationSnapshotForBinding(binding);
    assert.ok(generation);

    // owner 仍持有旧副本租约时清空视图缓存：下一次取得会按同一安装代次重建一份新副本，
    // viewId 不变但 copyId 不同。runner 必须按 copyId 拒绝，不能把新副本当旧声明。
    await resetPluginInstallViews();
    await assert.rejects(
      createNativePluginRuntimeUiRunner({
        bindings: [binding],
        contributionId: "panel",
        owner: harness.authority,
      }),
      (error) => (error as { code?: unknown }).code === "plugin_runner_authority_rejected",
    );
  });
});

test("runner only grants capabilities declared by the selected contribution", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    // 同一作用域里还有另一个 UI 贡献的已签发能力绑定：它不能进入这个 runner 的已授予集合。
    const binding = issueBinding(harness);
    const sibling = harness.authority.issueBinding({
      attachmentId: `desktop-${WORKSPACE_KEY}`,
      pluginId: harness.pluginId,
      scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
      target: { family: "capability", id: SIBLING_CAPABILITY.id, version: 1 },
    });
    assert.equal(sibling.target.family, "capability");
    const runtime = await createNativePluginRuntimeUiRunner({
      bindings: [binding, sibling],
      contributionId: "panel",
      owner: harness.authority,
    });
    try {
      assert.deepEqual(runtime.binding.grantedCapabilities, [CAPABILITY.id]);
    } finally {
      await runtime.dispose();
    }
  });
});

function issueSiblingBinding(harness: Harness, attachmentId = `desktop-${WORKSPACE_KEY}`) {
  return harness.authority.issueBinding({
    attachmentId,
    pluginId: harness.pluginId,
    scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
    target: { family: "capability", id: SIBLING_CAPABILITY.id, version: 1 },
  });
}

test("runner re-verifies the primary binding before sending and delivering a result", async () => {
  await withHarness(async (harness) => {
    // 动作只要求另一个能力：主绑定（面板自身的能力）不再是动作要求里的那一份。
    await writeManifest(harness.installPath, {
      actionRequires: [SIBLING_CAPABILITY.id],
      capabilities: [CAPABILITY.id, SIBLING_CAPABILITY.id],
    });
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const primary = issueBinding(harness);
    const action = issueSiblingBinding(harness);
    const runtime = await createNativePluginRuntimeUiRunner({
      bindings: [primary, action],
      contributionId: "panel",
      // 子进程保持存活：后续调用不再靠 spawn 前复核兜底。
      options: { idleStopMs: 60_000 },
      owner: harness.authority,
    });
    try {
      assert.deepEqual(runtime.binding.grantedCapabilities, [
        CAPABILITY.id,
        SIBLING_CAPABILITY.id,
      ]);
      // 主绑定有效时先跑一次：子进程启动并交付结果。
      assert.deepEqual(await runtime.runner.invoke("ping"), {
        action: "ping",
        input: null,
        version: "captured",
      });
      assert.equal(runtime.runner.stats.children, 1);
      // 主绑定被回收（页面实例关闭），动作能力自己的绑定与授权仍然有效。
      assert.equal(harness.authority.authority.releaseBinding(primary.bindingId), true);
      harness.authority.authority.verifyBinding(action);
      // 子进程已就绪，不会再有 spawn 前复核：写帧前与交付前都必须复核主绑定。
      await assert.rejects(
        runtime.runner.invoke("ping"),
        (error) => (error as { code?: unknown }).code === "plugin_authority_binding",
      );
      assert.equal(runtime.runner.stats.children, 1);
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner rejects an action binding issued for another attachment, lease or assembly", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const primary = issueBinding(harness);
    // 同一工作区的第二条连接：作用域与安装代次都相同，只有附件不同。
    harness.authority.clientAttachments.attachClient({
      attachmentId: `mobile-${WORKSPACE_KEY}`,
      connectionGeneration: 1,
      kind: "mobile",
      profile: "web-remote-replayable",
      workspaceKey: WORKSPACE_KEY,
    });
    const otherAttachment = issueSiblingBinding(harness, `mobile-${WORKSPACE_KEY}`);
    await assert.rejects(
      createNativePluginRuntimeUiRunner({
        bindings: [primary, otherAttachment],
        contributionId: "panel",
        owner: harness.authority,
      }),
      (error) => (error as { code?: unknown }).code === "plugin_runner_authority_rejected",
    );

    // 另一份 owner 租约、另一次装配同样不能用来补动作要求。
    const sibling = issueSiblingBinding(harness);
    await assert.rejects(
      createNativePluginRuntimeUiRunner({
        bindings: [primary, { ...sibling, lease: { ...sibling.lease, leaseId: "lease:other" } }],
        contributionId: "panel",
        owner: harness.authority,
      }),
      (error) => (error as { code?: unknown }).code === "plugin_runner_authority_rejected",
    );
    await assert.rejects(
      createNativePluginRuntimeUiRunner({
        bindings: [primary, { ...sibling, assemblyId: "assembly:other" }],
        contributionId: "panel",
        owner: harness.authority,
      }),
      (error) => (error as { code?: unknown }).code === "plugin_runner_authority_rejected",
    );
  });
});

/** app 作用域设置贡献：只声明读已提交偏好，没有写入口。 */
function appSettingsContribution() {
  return {
    actions: [
      {
        access: "read",
        id: "readPreferences",
        requires: [APP_SETTINGS_CAPABILITY.id],
        title: "Read preferences",
      },
    ],
    capabilities: [APP_SETTINGS_CAPABILITY.id],
    id: "app-settings",
    kind: "ui",
    page: { entry: "ui/index.html" },
    renderer: "page",
    runner: WORKER_ENTRY,
    scope: APP_SETTINGS_CAPABILITY.scope,
    slot: "app.mainView",
    version: 1,
  };
}

/** 会话作用域历史贡献：runner 原有的 `session.read` 路径。 */
function historyContribution() {
  return {
    actions: [
      {
        access: "read",
        id: "readHistory",
        requires: [HISTORY_CAPABILITY.id],
        title: "Read history",
      },
    ],
    capabilities: [HISTORY_CAPABILITY.id],
    id: "history",
    kind: "ui",
    page: { entry: "ui/index.html" },
    renderer: "page",
    runner: WORKER_ENTRY,
    scope: HISTORY_CAPABILITY.scope,
    slot: "workspace.sidePane.tab",
    version: 1,
  };
}

/**
 * 子进程每收到一个动作就向 Host 发一次 hostRead：能力由动作名决定（`ping` 故意请求
 * app 作用域的能力），入参照抄调用方给的动作入参，结果把状态原样回给 Host。
 */
function hostReadWorkerScript(): string {
  return `
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
const CAPABILITIES = { ping: "app.settings.read", readPreferences: "app.settings.read", readHistory: "session.read" };

export async function main() {
  send({ type: "ready", version: 1 });
  let action = null;
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    switch (frame.type) {
      case "call":
        action = frame.action;
        send({
          type: "hostRead",
          version: 1,
          id: frame.id,
          sequence: 1,
          capability: CAPABILITIES[frame.action],
          ...(frame.input === undefined ? {} : { input: frame.input }),
        });
        break;
      case "hostReadResult":
        send({
          type: "result",
          version: 1,
          id: frame.id,
          output: { action, status: frame.status, output: frame.output === undefined ? null : frame.output },
        });
        break;
      case "shutdown":
        process.exit(0);
    }
  }
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
`;
}

/** 清单与入口都必须在装配（`prepare`）之前落地：runner 只读捕获的那一份副本。 */
async function installHostReadWorker(harness: Harness, entries: readonly unknown[]): Promise<void> {
  await writeManifest(harness.installPath, undefined, entries);
  await writeFile(join(harness.installPath, WORKER_ENTRY), hostReadWorkerScript());
}

/** 有界等待：读取没被调用时让用例失败，而不是挂住整个测试进程。 */
function withinTest<T>(promise: Promise<T>, why: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`timed out waiting for ${why}`)), 5_000).unref();
    }),
  ]);
}

async function prepareAppSettingsRunner(
  harness: Harness,
  readHostPreferences: NativePluginHostPreferencesReader | undefined,
  options?: NativePluginUiRunnerOptions,
) {
  await installHostReadWorker(harness, [appSettingsContribution()]);
  await grantShapedCapability(harness);
  await prepare(harness);
  attach(harness);
  const binding = harness.authority.issueBinding({
    attachmentId: `desktop-${WORKSPACE_KEY}`,
    pluginId: harness.pluginId,
    scope: { kind: "app" },
    target: APP_SETTINGS_TARGET,
  });
  const runtime = await createNativePluginRuntimeUiRunner({
    bindings: [binding],
    contributionId: "app-settings",
    owner: harness.authority,
    ...(readHostPreferences ? { readHostPreferences } : {}),
    ...(options ? { options } : {}),
  });
  return { binding, runtime };
}

test("runner reads committed Host preferences through the injected private request", async () => {
  await withHarness(async (harness) => {
    const signals: AbortSignal[] = [];
    const requests: unknown[] = [];
    const reader = createNativePluginHostPreferencesReader({
      async requestClient(method, params, schema, options) {
        requests.push({ method, params });
        if (options?.signal) signals.push(options.signal);
        const response = schema.safeParse({ status: "available", snapshot: SNAPSHOT });
        if (!response.success) throw new Error("Invalid test transport response");
        return response.data;
      },
    });
    const { runtime } = await prepareAppSettingsRunner(harness, reader);
    try {
      assert.deepEqual(runtime.binding.grantedCapabilities, [APP_SETTINGS_CAPABILITY.id]);
      assert.deepEqual(await runtime.runner.invoke("readPreferences"), {
        action: "readPreferences",
        output: SNAPSHOT,
        status: "ok",
      });
      assert.equal(signals.length, 1);
      assert.deepEqual(requests, [{
        method: zcodeProtocolMethods.nativePluginRequestHostPreferences,
        params: {},
      }]);
      // 读取带自己的取消信号：调用被取消时 CLI 侧等待同步放弃。
      assert.ok(signals[0] instanceof AbortSignal);
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner rejects a non-empty Host preferences input without reading", async () => {
  await withHarness(async (harness) => {
    let reads = 0;
    const { runtime } = await prepareAppSettingsRunner(harness, async () => {
      reads += 1;
      return SNAPSHOT;
    });
    try {
      // 参数是严格空对象：带附件、工作区或任意字段的请求都不进入读取。
      for (const input of [{ attachment: "other" }, { workspaceKey: WORKSPACE_KEY }, "help", null]) {
        assert.deepEqual(await runtime.runner.invoke("readPreferences", input), {
          action: "readPreferences",
          output: null,
          status: "unavailable",
        });
      }
      // 省略入参按空对象处理。
      assert.deepEqual(await runtime.runner.invoke("readPreferences"), {
        action: "readPreferences",
        output: SNAPSHOT,
        status: "ok",
      });
      assert.equal(reads, 1);
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner replies unavailable when the Host preferences read fails", async () => {
  await withHarness(async (harness) => {
    const { runtime } = await prepareAppSettingsRunner(harness, async () => {
      throw new Error("Host shared preferences are unavailable");
    });
    try {
      // 未初始化 / 未接入对插件是同一件事：不交付值，也不透传失败原因。
      assert.deepEqual(await runtime.runner.invoke("readPreferences"), {
        action: "readPreferences",
        output: null,
        status: "unavailable",
      });
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner re-verifies the settings binding before delivering a read", async () => {
  await withHarness(async (harness) => {
    let releaseRead: (snapshot: PluginHostPreferencesSnapshot) => void = () => undefined;
    let markEntered: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const { binding, runtime } = await prepareAppSettingsRunner(harness, () => {
      markEntered();
      return new Promise<PluginHostPreferencesSnapshot>((resolve) => {
        releaseRead = resolve;
      });
    });
    try {
      const invoked = runtime.runner.invoke("readPreferences");
      await withinTest(entered, "the Host preferences read");
      // 读取期间的回收/换代：迟到快照不能写回子进程，也不能改借别的绑定。
      assert.equal(harness.authority.authority.releaseBinding(binding.bindingId), true);
      releaseRead(SNAPSHOT);
      await assert.rejects(
        invoked,
        (error) => (error as { code?: unknown }).code === "plugin_authority_binding",
      );
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner rejects the read when the settings grant is revoked during the await", async () => {
  await withHarness(async (harness) => {
    let releaseRead: (snapshot: PluginHostPreferencesSnapshot) => void = () => undefined;
    let markEntered: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const { runtime } = await prepareAppSettingsRunner(harness, () => {
      markEntered();
      return new Promise<PluginHostPreferencesSnapshot>((resolve) => {
        releaseRead = resolve;
      });
    });
    try {
      const invoked = runtime.runner.invoke("readPreferences");
      await withinTest(entered, "the Host preferences read");
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [APP_SETTINGS_CAPABILITY.id],
        workspaceKey: WORKSPACE_KEY,
      });
      releaseRead(SNAPSHOT);
      await assert.rejects(
        invoked,
        (error) => (error as { code?: unknown }).code === "plugin_authority_revoked",
      );
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner leaves the Host preferences path closed without an injected read port", async () => {
  await withHarness(async (harness) => {
    const { runtime } = await prepareAppSettingsRunner(harness, undefined);
    try {
      // 没接入就不宣告可用：子进程拿到 denied，而不是默认值或空快照。
      assert.deepEqual(await runtime.runner.invoke("readPreferences"), {
        action: "readPreferences",
        output: null,
        status: "denied",
      });
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner denies a Host preferences read from a non app-scoped runner", async () => {
  await withHarness(async (harness) => {
    await writeFile(join(harness.installPath, WORKER_ENTRY), hostReadWorkerScript());
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    // 工作区作用域的面板：即使注入了读端口，也不能借用 app 作用域的偏好。
    const binding = issueBinding(harness);
    let reads = 0;
    const runtime = await createNativePluginRuntimeUiRunner({
      bindings: [binding],
      contributionId: "panel",
      owner: harness.authority,
      readHostPreferences: async () => {
        reads += 1;
        return SNAPSHOT;
      },
    });
    try {
      assert.deepEqual(await runtime.runner.invoke("ping"), {
        action: "ping",
        output: null,
        status: "denied",
      });
      assert.equal(reads, 0);
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner keeps session.read dispatch when Host preferences are injected", async () => {
  await withHarness(async (harness) => {
    await installHostReadWorker(harness, [historyContribution()]);
    await grantShapedCapability(harness);
    const releaseScope = harness.authority.openSessionScope({
      reason: "open",
      sessionId: SESSION_ID,
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    try {
      await harness.authority.waitForAssembly();
      attach(harness);
      const binding = harness.authority.issueBinding({
        attachmentId: `desktop-${WORKSPACE_KEY}`,
        pluginId: harness.pluginId,
        scope: { kind: "session", sessionId: SESSION_ID, workspaceKey: WORKSPACE_KEY },
        target: HISTORY_TARGET,
      });
      const historyInputs: unknown[] = [];
      let preferenceReads = 0;
      const runtime = await createNativePluginRuntimeUiRunner({
        bindings: [binding],
        contributionId: "history",
        owner: harness.authority,
        readHostPreferences: async () => {
          preferenceReads += 1;
          return SNAPSHOT;
        },
        readSessionHistory: (_binding, input) => {
          historyInputs.push(input);
          return { total: 3 };
        },
      });
      try {
        // 注入偏好读端口不改变历史读取：两条路径各自路由，不互相回退。
        assert.deepEqual(await runtime.runner.invoke("readHistory", { op: "overview" }), {
          action: "readHistory",
          output: { total: 3 },
          status: "ok",
        });
        assert.deepEqual(historyInputs, [{ op: "overview" }]);
        assert.equal(preferenceReads, 0);
      } finally {
        await runtime.dispose();
      }
    } finally {
      releaseScope?.();
    }
  });
});

/**
 * 插件私有存储（task 4.1 runner 切片）。
 *
 * 覆盖：子进程经 `hostWrite` 写自己的私有文档、经 `hostRead` 读回；文档落在
 * `<storageRoot>/data/<pluginId>/settings-private/workspace-<hash>`；作用域来自 Host 绑定，
 * 另一个工作区读不到；帧里带插件/工作区字段按协议错误拒绝，不落到任何命名空间。
 */
const PRIVATE_STORAGE_SLOT = "settings.tab";

function privateStorageContribution() {
  return {
    actions: [
      { access: "read", id: "read", requires: [CAPABILITY.id], title: "Read storage" },
      { access: "write", id: "write", requires: [WRITE_CAPABILITY.id], title: "Write storage" },
      {
        access: "write",
        id: "writeBespoke",
        requires: [WRITE_CAPABILITY.id],
        title: "Write with self-reported scope",
      },
      // 不看宿主的广告位直接发帧：用来验证目录未宣告可用时宿主按 `denied` 回执，而不是落盘。
      {
        access: "read",
        id: "readForced",
        requires: [CAPABILITY.id],
        title: "Read regardless of advertisement",
      },
      {
        access: "write",
        id: "writeForced",
        requires: [WRITE_CAPABILITY.id],
        title: "Write regardless of advertisement",
      },
    ],
    capabilities: [CAPABILITY.id, WRITE_CAPABILITY.id],
    id: "storage",
    kind: "ui",
    page: { entry: "ui/index.html" },
    renderer: "page",
    runner: WORKER_ENTRY,
    scope: "workspace",
    slot: PRIVATE_STORAGE_SLOT,
    version: 1,
  };
}

/**
 * 子进程只用读写帧：`read` 发一次 `hostRead`，`write` 发一次 `hostWrite`，
 * `writeBespoke` 故意在帧里自报插件与工作区（必须被帧层拒绝）；`readForced`/`writeForced`
 * 不看广告位直接发帧，用来验证宿主在目录未宣告可用时按 `denied` 回执。
 */
function privateStorageWorkerScript(): string {
  return `
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");

export async function main() {
  send({ type: "ready", version: 1 });
  let pending = null;
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") process.exit(0);
    if (frame.type === "cancel") continue;
    if (frame.type === "call") {
      if (frame.action === "read") {
        if (frame.hostRead !== true) {
          send({ type: "error", version: 1, id: frame.id, code: "read-not-advertised", message: "hostRead missing" });
          continue;
        }
        pending = frame.id;
        send({ type: "hostRead", version: 1, id: frame.id, sequence: 1, capability: "plugin.settings.read" });
        continue;
      }
      if (frame.action === "write") {
        if (frame.hostWrite !== true) {
          send({ type: "error", version: 1, id: frame.id, code: "write-not-advertised", message: "hostWrite missing" });
          continue;
        }
        pending = frame.id;
        send({ type: "hostWrite", version: 1, id: frame.id, sequence: 1, capability: "plugin.settings.write", input: frame.input });
        continue;
      }
      if (frame.action === "readForced") {
        pending = frame.id;
        send({ type: "hostRead", version: 1, id: frame.id, sequence: 1, capability: "plugin.settings.read" });
        continue;
      }
      if (frame.action === "writeForced") {
        pending = frame.id;
        send({
          type: "hostWrite",
          version: 1,
          id: frame.id,
          sequence: 1,
          capability: "plugin.settings.write",
          input: { set: { forced: "x" } },
        });
        continue;
      }
      if (frame.action === "writeBespoke") {
        send({
          type: "hostWrite",
          version: 1,
          id: frame.id,
          sequence: 1,
          capability: "plugin.settings.write",
          input: { set: { injected: "x" } },
          pluginId: "other@fixture-market",
          workspaceKey: "D:/work/elsewhere",
        });
        continue;
      }
      send({ type: "result", version: 1, id: frame.id, output: { action: frame.action } });
      continue;
    }
    if (frame.type === "hostReadResult" || frame.type === "hostWriteResult") {
      if (pending !== frame.id) continue;
      pending = null;
      send({
        type: "result",
        version: 1,
        id: frame.id,
        output: { output: frame.output === undefined ? null : frame.output, status: frame.status },
      });
    }
  }
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
`;
}

/**
 * 装配一个工作区区块 runner：读写两条私有存储绑定都由 Host 签发。
 *
 * 两个方向在公开目录里仍是 `supported: false`，所以正常用例要显式 `capabilitySupported` 只对这两条
 * 能力放行（隔离开关）；`productionCatalog` 不注入，按生产口径（真目录）判定。
 */
async function preparePrivateStorageRunner(
  harness: Harness,
  input: {
    workspaceKey?: string;
    workspacePath?: string;
    read?: boolean;
    write?: boolean;
    productionCatalog?: boolean;
  } = {},
) {
  const workspaceKey = input.workspaceKey ?? WORKSPACE_KEY;
  const workspacePath = input.workspacePath ?? harness.workspacePath;
  const bindings = [];
  for (const [capability, enabled] of [
    [CAPABILITY, input.read !== false],
    [WRITE_CAPABILITY, input.write !== false],
  ] as const) {
    if (!enabled) continue;
    bindings.push(
      harness.authority.issueBinding({
        attachmentId: `desktop-${workspaceKey}`,
        pluginId: harness.pluginId,
        scope: { kind: "workspace", workspaceKey },
        target: { family: "capability", id: capability.id, version: capability.version },
      }),
    );
  }
  const runtime = await createNativePluginRuntimeUiRunner({
    bindings,
    ...(input.productionCatalog
      ? { capabilitySupported: () => false }
      : {
          capabilitySupported: (id: string) => id === CAPABILITY.id || id === WRITE_CAPABILITY.id,
        }),
    contributionId: "storage",
    owner: harness.authority,
    pluginPrivateStorage: { workspaceIdentity: workspaceKey, workspacePath },
  });
  return runtime;
}

function privateStorageDocument(harness: Harness, workspaceKey = WORKSPACE_KEY) {
  return resolvePluginPrivateStorageLocation({
    pluginId: harness.pluginId,
    scope: "workspace",
    storageRoot: harness.pluginStorage,
    workspaceKey,
  }).documentPath;
}

async function installPrivateStorageWorker(harness: Harness): Promise<void> {
  await writeManifest(harness.installPath, undefined, [privateStorageContribution()]);
  await writeFile(join(harness.installPath, WORKER_ENTRY), privateStorageWorkerScript());
}

test("runner writes and reads its own private storage through the settings owner", async () => {
  await withHarness(async (harness) => {
    await installPrivateStorageWorker(harness);
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const runtime = await preparePrivateStorageRunner(harness);
    try {
      assert.deepEqual(
        [...runtime.binding.grantedCapabilities].sort(),
        [CAPABILITY.id, WRITE_CAPABILITY.id].sort(),
      );
      // 写入经 hostWrite 帧 → 设置 owner 的文件锁提交：文档落在该插件该工作区的命名空间里。
      assert.deepEqual(
        await runtime.runner.invoke("write", { set: { note: "draft", pinned: true } }),
        {
          output: { appliedKeys: ["note", "pinned"], status: "ok" },
          status: "ok",
        },
      );
      assert.deepEqual(
        await readPluginPrivateStorageDocument({
          documentPath: privateStorageDocument(harness),
          root: harness.pluginStorage,
        }),
        { note: "draft", pinned: true },
      );
      // 读回只交出该插件的值：身份与作用域不回给子进程。
      assert.deepEqual(await runtime.runner.invoke("read"), {
        output: { values: { note: "draft", pinned: true } },
        status: "ok",
      });
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner keeps private storage per Host binding workspace", async () => {
  await withHarness(async (harness) => {
    await installPrivateStorageWorker(harness);
    // 授权文件只有一份：两次授权串行落盘，避免后写覆盖先写。
    await grantShapedCapability(harness);
    await grantShapedCapability(harness, OTHER_WORKSPACE_KEY);
    await prepare(harness);
    await prepare(harness, OTHER_WORKSPACE_KEY, harness.otherWorkspacePath);
    attach(harness);
    attach(harness, OTHER_WORKSPACE_KEY);
    const first = await preparePrivateStorageRunner(harness);
    const second = await preparePrivateStorageRunner(harness, {
      workspaceKey: OTHER_WORKSPACE_KEY,
      workspacePath: harness.otherWorkspacePath,
    });
    try {
      await first.runner.invoke("write", { set: { scope: "first" } });
      assert.deepEqual(await second.runner.invoke("read"), {
        output: { values: {} },
        status: "ok",
      });
      await second.runner.invoke("write", { set: { scope: "second" } });
      assert.deepEqual(await first.runner.invoke("read"), {
        output: { values: { scope: "first" } },
        status: "ok",
      });
    } finally {
      await first.dispose();
      await second.dispose();
    }
  });
});

test("runner rejects private storage frames that self-report a plugin or workspace", async () => {
  await withHarness(async (harness) => {
    await installPrivateStorageWorker(harness);
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const runtime = await preparePrivateStorageRunner(harness);
    try {
      await assert.rejects(
        runtime.runner.invoke("writeBespoke"),
        (error) => (error as { code?: unknown }).code === "plugin_runner_protocol_error",
      );
      // 帧层拒绝后没有任何写入落到该命名空间（也没有第二个命名空间）。
      assert.deepEqual(
        await readPluginPrivateStorageDocument({
          documentPath: privateStorageDocument(harness),
          root: harness.pluginStorage,
        }),
        {},
      );
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner requires an issued binding for each private storage direction", async () => {
  await withHarness(async (harness) => {
    await installPrivateStorageWorker(harness);
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    // 只签发写绑定：读动作没有对应绑定，连子进程都不启动，也没有任何写入落盘。
    const runtime = await preparePrivateStorageRunner(harness, { read: false });
    try {
      await assert.rejects(
        runtime.runner.invoke("read"),
        (error) => (error as { code?: unknown }).code === "plugin_runner_capability_not_granted",
      );
      assert.deepEqual(
        await readPluginPrivateStorageDocument({
          documentPath: privateStorageDocument(harness),
          root: harness.pluginStorage,
        }),
        {},
      );
    } finally {
      await runtime.dispose();
    }
  });
});

test("production refuses both private storage directions while the catalog marks them unsupported", async () => {
  await withHarness(async (harness) => {
    await installPrivateStorageWorker(harness);
    // 两条授权都已批准：目录判定不能被授权绕过。
    await grantShapedCapability(harness);
    await prepare(harness);
    attach(harness);
    const runtime = await preparePrivateStorageRunner(harness, { productionCatalog: true });
    try {
      assert.deepEqual(
        [...runtime.binding.grantedCapabilities].sort(),
        [CAPABILITY.id, WRITE_CAPABILITY.id].sort(),
      );
      // 不看广告位直接发帧也一样：宿主没装端口，两个方向都只能拿到 denied。
      assert.deepEqual(await runtime.runner.invoke("writeForced"), { output: null, status: "denied" });
      assert.deepEqual(await runtime.runner.invoke("readForced"), { output: null, status: "denied" });
      // 一字节都没落盘：没有创建任何命名空间文档。
      assert.deepEqual(
        await readPluginPrivateStorageDocument({
          documentPath: privateStorageDocument(harness),
          root: harness.pluginStorage,
        }),
        {},
      );
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner reads merged non-sensitive layered config and writes workspace overrides without touching user layer or private storage", async () => {
  await withHarness(async (harness) => {
    const CONFIG_READ = { id: "plugin.config.read", scope: "workspace", version: 1 } as const;
    const CONFIG_WRITE = { id: "plugin.config.write", scope: "workspace", version: 1 } as const;
    await writeFile(
      join(harness.installPath, ".picode-plugin", "plugin.json"),
      JSON.stringify({
        userConfig: {
          enabled: { type: "boolean", default: false },
          expiryDays: { type: "number", default: 90 },
          secretToken: { type: "string", sensitive: true },
        },
        contributions: {
          schemaVersion: 1,
          entries: [
            {
              actions: [
                { access: "read", id: "readConfig", requires: [CONFIG_READ.id], title: "Read config" },
                { access: "write", id: "writeConfig", requires: [CONFIG_WRITE.id], title: "Write config" },
              ],
              capabilities: [CONFIG_READ.id, CONFIG_WRITE.id],
              id: "config-pane",
              kind: "ui",
              page: { entry: "ui/index.html" },
              renderer: "page",
              runner: WORKER_ENTRY,
              scope: "workspace",
              slot: "workspace.sidePane.tab",
              version: 1,
            },
          ],
        },
        name: PLUGIN_NAME,
        version: "1.0.0",
      }),
    );
    await writeFile(
      join(harness.installPath, WORKER_ENTRY),
      `
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");

export async function main() {
  send({ type: "ready", version: 1 });
  let pending = null;
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") process.exit(0);
    if (frame.type === "cancel") continue;
    if (frame.type === "call") {
      pending = frame.id;
      if (frame.action === "readConfig") {
        send({ type: "hostRead", version: 1, id: frame.id, sequence: 1, capability: "plugin.config.read" });
      } else if (frame.action === "writeConfig") {
        send({ type: "hostWrite", version: 1, id: frame.id, sequence: 1, capability: "plugin.config.write", input: frame.input });
      }
      continue;
    }
    if (frame.type === "hostReadResult" || frame.type === "hostWriteResult") {
      if (pending !== frame.id) continue;
      pending = null;
      send({
        type: "result",
        version: 1,
        id: frame.id,
        output: { output: frame.output === undefined ? null : frame.output, status: frame.status },
      });
    }
  }
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
`,
    );

    const [record] = listInstalledPluginRecords(harness.pluginStorage);
    assert.ok(record);
    await grantPluginCapabilities({
      storageRoot: harness.pluginStorage,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: harness.installPath,
      },
      ui: {
        capabilities: [CONFIG_READ, CONFIG_WRITE],
        expectedInstallDigest: computePluginInstallDigest(harness.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(record),
        workspaceKey: WORKSPACE_KEY,
      },
    });
    // Seed User-layer global default in <HOME>/.PiCode/cli/config.json
    const userConfigDir = join(harness.env.HOME!, ".PiCode", "cli");
    await mkdir(userConfigDir, { recursive: true });
    await writeFile(
      join(userConfigDir, "config.json"),
      JSON.stringify({
        plugins: {
          options: {
            [harness.pluginId]: { enabled: true, expiryDays: 30 },
          },
        },
      }),
    );
    await prepare(harness);
    attach(harness);
    const bindings = [CONFIG_READ, CONFIG_WRITE].map((cap) =>
      harness.authority.issueBinding({
        attachmentId: `desktop-${WORKSPACE_KEY}`,
        pluginId: harness.pluginId,
        scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
        target: { family: "capability", id: cap.id, version: cap.version },
      }),
    );
    const runtime = await createNativePluginRuntimeUiRunner({
      bindings,
      contributionId: "config-pane",
      owner: harness.authority,
      pluginConfigWorkspace: { workspaceIdentity: WORKSPACE_KEY, workspacePath: harness.workspacePath },
    });
    try {
      // Reads merged User defaults and excludes sensitive fields
      const read1 = await runtime.runner.invoke("readConfig");
      assert.deepEqual(read1, {
        status: "ok",
        output: {
          sources: { enabled: "user", expiryDays: "user" },
          values: { enabled: true, expiryDays: 30 },
        },
      });

      // Writes Workspace override only (enabled=false); User layer remains enabled=true
      const write1 = await runtime.runner.invoke("writeConfig", { set: { enabled: false } });
      assert.deepEqual(write1, {
        status: "ok",
        output: { appliedKeys: ["enabled"], status: "ok" },
      });
      const read2 = await runtime.runner.invoke("readConfig");
      assert.deepEqual(read2, {
        status: "ok",
        output: {
          sources: { enabled: "workspace", expiryDays: "user" },
          values: { enabled: false, expiryDays: 30 },
        },
      });

      // Clears workspace override -> falls back to User layer; User config file untouched
      await runtime.runner.invoke("writeConfig", { clear: ["enabled"] });
      const read3 = await runtime.runner.invoke("readConfig");
      assert.deepEqual(read3, {
        status: "ok",
        output: {
          sources: { enabled: "user", expiryDays: "user" },
          values: { enabled: true, expiryDays: 30 },
        },
      });

      // Rejects writing sensitive field, undeclared key, or user-layer fields
      assert.deepEqual(
        await runtime.runner.invoke("writeConfig", { set: { secretToken: "abc" } }),
        { status: "unavailable", output: null },
      );
      assert.deepEqual(
        await runtime.runner.invoke("writeConfig", { set: { unknownKey: "x" } }),
        { status: "unavailable", output: null },
      );
      // Private storage was never polluted
      assert.deepEqual(
        await readPluginPrivateStorageDocument({
          documentPath: privateStorageDocument(harness),
          root: harness.pluginStorage,
        }),
        {},
      );
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner enforces pathPrefixes on workspace.files.read and runs scoped workspace.files.write batches", async () => {
  await withHarness(async (harness) => {
    const FILES_READ = {
      id: "workspace.files.read",
      pathPrefixes: [".pi/memory", ".pi/picode.json"],
      scope: "workspace" as const,
      version: 1,
    };
    const FILES_WRITE = {
      id: "workspace.files.write",
      pathPrefixes: [".pi/memory"],
      scope: "workspace" as const,
      version: 1,
    };
    await writeFile(join(harness.workspacePath, ".env"), "SECRET=abc\n", "utf8");
    await mkdir(join(harness.workspacePath, ".pi"), { recursive: true });
    await writeFile(join(harness.workspacePath, ".pi", "picode.json"), '{"features":{"memory":true}}\n', "utf8");

    await writeFile(
      join(harness.installPath, ".picode-plugin", "plugin.json"),
      JSON.stringify({
        contributions: {
          schemaVersion: 1,
          entries: [
            {
              actions: [
                { access: "read", id: "readFiles", requires: [FILES_READ.id], title: "Read files" },
                { access: "write", id: "writeFiles", requires: [FILES_WRITE.id], title: "Write files" },
              ],
              capabilities: [
                { id: FILES_READ.id, pathPrefixes: FILES_READ.pathPrefixes },
                { id: FILES_WRITE.id, pathPrefixes: FILES_WRITE.pathPrefixes },
              ],
              id: "files-pane",
              kind: "ui",
              page: { entry: "ui/index.html" },
              renderer: "page",
              runner: WORKER_ENTRY,
              scope: "workspace",
              slot: "workspace.sidePane.tab",
              version: 1,
            },
          ],
        },
        name: PLUGIN_NAME,
        version: "1.0.0",
      }),
    );
    await writeFile(
      join(harness.installPath, WORKER_ENTRY),
      `
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");

export async function main() {
  send({ type: "ready", version: 1 });
  let pending = null;
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") process.exit(0);
    if (frame.type === "cancel") continue;
    if (frame.type === "call") {
      pending = frame.id;
      if (frame.action === "readFiles") {
        send({ type: "hostRead", version: 1, id: frame.id, sequence: 1, capability: "workspace.files.read", input: frame.input });
      } else if (frame.action === "writeFiles") {
        send({ type: "hostWrite", version: 1, id: frame.id, sequence: 1, capability: "workspace.files.write", input: frame.input });
      }
      continue;
    }
    if (frame.type === "hostReadResult" || frame.type === "hostWriteResult") {
      if (pending !== frame.id) continue;
      pending = null;
      send({
        type: "result",
        version: 1,
        id: frame.id,
        output: { output: frame.output === undefined ? null : frame.output, status: frame.status },
      });
    }
  }
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
`,
    );

    const [record] = listInstalledPluginRecords(harness.pluginStorage);
    assert.ok(record);
    await grantPluginCapabilities({
      storageRoot: harness.pluginStorage,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: harness.installPath,
      },
      ui: {
        capabilities: [FILES_READ, FILES_WRITE],
        expectedInstallDigest: computePluginInstallDigest(harness.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(record),
        workspaceKey: WORKSPACE_KEY,
      },
    });
    await prepare(harness);
    attach(harness);
    const bindings = [FILES_READ, FILES_WRITE].map((cap) =>
      harness.authority.issueBinding({
        attachmentId: `desktop-${WORKSPACE_KEY}`,
        pluginId: harness.pluginId,
        scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
        target: { family: "capability", id: cap.id, version: cap.version },
      }),
    );
    let legacyReadCalls = 0;
    const runtime = await createNativePluginRuntimeUiRunner({
      bindings,
      contributionId: "files-pane",
      owner: harness.authority,
      readWorkspaceFiles: async () => {
        legacyReadCalls += 1;
        return { status: "unavailable" };
      },
      scopedWorkspaceTarget: { workspaceIdentity: WORKSPACE_KEY, workspacePath: harness.workspacePath },
    });
    try {
      // Scoped readBatch works on .pi/picode.json
      const readCfg = (await runtime.runner.invoke("readFiles", {
        op: "readBatch",
        paths: [".pi/picode.json"],
      })) as { status: string; output: { files: Array<{ path: string; content: string }> } };
      assert.equal(readCfg.status, "ok");
      assert.equal(readCfg.output.files[0]?.path, ".pi/picode.json");

      // Scoped readBatch blocks .env outside pathPrefixes
      assert.deepEqual(
        await runtime.runner.invoke("readFiles", { op: "readBatch", paths: [".env"] }),
        { status: "unavailable", output: null },
      );

      // Legacy view: "range" on .env is ALSO blocked BEFORE reaching legacyRead!
      assert.deepEqual(
        await runtime.runner.invoke("readFiles", { view: "range", path: ".env" }),
        { status: "unavailable", output: null },
      );
      assert.equal(legacyReadCalls, 0);

      // Scoped applyBatch writes inside .pi/memory and refuses outside .pi/memory
      const writeOk = (await runtime.runner.invoke("writeFiles", {
        op: "applyBatch",
        ops: [{ content: "# Memory\n", expectedMissing: true, op: "write", path: ".pi/memory/MEMORY.md" }],
      })) as { status: string; output: { status: string; applied: Array<{ sha256?: string }> } };
      assert.equal(writeOk.status, "ok");
      assert.equal(writeOk.output.status, "ok");
      assert.ok(writeOk.output.applied[0]?.sha256);

      assert.deepEqual(
        await runtime.runner.invoke("writeFiles", {
          op: "applyBatch",
          ops: [{ content: "pwn", op: "write", path: ".pi/picode.json" }],
        }),
        { status: "unavailable", output: null },
      );
    } finally {
      await runtime.dispose();
    }
  });
});

test("runner supports cross-scope app.models.read + governed app.models.complete and aborts on revoke", async () => {
  await withHarness(async (harness) => {
    const MODELS_READ = { id: "app.models.read", scope: "app" as const, version: 1 };
    const MODELS_COMPLETE = { id: "app.models.complete", scope: "workspace" as const, version: 1 };
    await writeFile(
      join(harness.installPath, ".picode-plugin", "plugin.json"),
      JSON.stringify({
        contributions: {
          schemaVersion: 1,
          entries: [
            {
              actions: [
                { access: "read", id: "listModels", requires: [MODELS_READ.id], title: "List models" },
                { access: "write", id: "complete", requires: [MODELS_COMPLETE.id], title: "Complete" },
              ],
              capabilities: [MODELS_READ.id, MODELS_COMPLETE.id],
              id: "models-pane",
              kind: "ui",
              page: { entry: "ui/index.html" },
              renderer: "page",
              runner: WORKER_ENTRY,
              scope: "workspace",
              slot: "workspace.sidePane.tab",
              version: 1,
            },
          ],
        },
        name: PLUGIN_NAME,
        version: "1.0.0",
      }),
    );
    await writeFile(
      join(harness.installPath, WORKER_ENTRY),
      `
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");

export async function main() {
  send({ type: "ready", version: 1 });
  let pending = null;
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") process.exit(0);
    if (frame.type === "cancel") continue;
    if (frame.type === "call") {
      pending = frame.id;
      if (frame.action === "listModels") {
        send({ type: "hostRead", version: 1, id: frame.id, sequence: 1, capability: "app.models.read" });
      } else if (frame.action === "complete") {
        send({ type: "hostWrite", version: 1, id: frame.id, sequence: 1, capability: "app.models.complete", input: frame.input });
      }
      continue;
    }
    if (frame.type === "hostReadResult" || frame.type === "hostWriteResult") {
      if (pending !== frame.id) continue;
      pending = null;
      send({
        type: "result",
        version: 1,
        id: frame.id,
        output: { output: frame.output === undefined ? null : frame.output, status: frame.status },
      });
    }
  }
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
`,
    );

    const [record] = listInstalledPluginRecords(harness.pluginStorage);
    assert.ok(record);
    await grantPluginCapabilities({
      storageRoot: harness.pluginStorage,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: harness.installPath,
      },
      ui: {
        capabilities: [MODELS_READ, MODELS_COMPLETE],
        expectedInstallDigest: computePluginInstallDigest(harness.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(record),
        workspaceKey: WORKSPACE_KEY,
      },
    });
    await prepare(harness);
    attach(harness);
    const bindings = [
      harness.authority.issueBinding({
        attachmentId: `desktop-${WORKSPACE_KEY}`,
        contributionId: "models-pane",
        pluginId: harness.pluginId,
        scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
        target: { family: "capability", id: MODELS_COMPLETE.id, version: MODELS_COMPLETE.version },
      }),
      harness.authority.issueBinding({
        attachmentId: `desktop-${WORKSPACE_KEY}`,
        contributionId: "models-pane",
        pluginId: harness.pluginId,
        scope: { kind: "app" },
        target: { family: "capability", id: MODELS_READ.id, version: MODELS_READ.version },
      }),
    ];

    let streamAborted = false;
    let releaseStream: (() => void) | undefined;
    let mode: "instant" | "hang" = "instant";
    const modelGate = new NativePluginModelCompletionGate({
      completePrompt: ({ providerId, modelId, signal }) => {
        if (mode === "instant") return Promise.resolve(`ok:${providerId}/${modelId}`);
        return new Promise((_resolve, reject) => {
          releaseStream = () => reject(new Error("aborted"));
          signal?.addEventListener("abort", () => {
            streamAborted = true;
            releaseStream?.();
          });
        });
      },
    });
    const unsubClose = harness.authority.onClose((event) => {
      if (event.kind === "grantsRevoked") modelGate.abortPlugin(event.pluginId);
    });

    const runtime = await createNativePluginRuntimeUiRunner({
      bindings,
      contributionId: "models-pane",
      modelGate,
      owner: harness.authority,
    });
    try {
      // Cross-scope app.models.read works on workspace runner
      const catalog = (await runtime.runner.invoke("listModels")) as {
        status: string;
        output: { models: unknown[] };
      };
      assert.equal(catalog.status, "ok");
      assert.ok(Array.isArray(catalog.output.models));

      // Authorized completion works
      const completed = await runtime.runner.invoke("complete", {
        modelId: "glm-4.5-air",
        prompt: "consolidate",
        providerId: "glm",
      });
      assert.deepEqual(completed, {
        status: "ok",
        output: {
          modelId: "glm-4.5-air",
          providerId: "glm",
          status: "ok",
          text: "ok:glm/glm-4.5-air",
        },
      });

      // Revoking app.models.complete mid-flight aborts stream and rejects call
      mode = "hang";
      const inflight = runtime.runner.invoke("complete", {
        modelId: "glm-4.5-air",
        prompt: "consolidate-2",
        providerId: "glm",
      });
      await new Promise((r) => setTimeout(r, 80));
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [MODELS_COMPLETE.id],
        workspaceKey: WORKSPACE_KEY,
      });
      await harness.authority.revalidateRevokedGrants(harness.pluginId, harness.pluginStorage);
      await assert.rejects(inflight);
      assert.equal(streamAborted, true);
    } finally {
      unsubClose();
      await runtime.dispose();
    }
  });
});
