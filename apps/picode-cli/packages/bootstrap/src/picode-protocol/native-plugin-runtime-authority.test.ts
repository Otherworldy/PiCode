/**
 * 运行时授权装配（task 1.3）验收：真实安装记录 + 真实授权库存 + 真实私有安装视图。
 *
 * 覆盖 `docs/specs/picode-native-plugin-host-api.md` 的「运行时授权装配」：
 * - 装配只登记已启用、来源受信、带页面声明的插件；
 * - 绑定按私有视图签发，页面资源只从该视图交付，路径绑定声明的面板入口；
 * - 撤销（存盘）后同一绑定与资源请求被拒；
 * - 同内容重导入换代次后旧绑定按「安装已失效」失败，新代次可用；
 * - 会话关闭释放作用域租约，owner 释放后私有副本被删除；
 * - 同一 Host 上不同工作区各自装配：一个工作区的启用/停用既不扩大也不抹掉另一个工作区；
 * - `app` 作用域的 Host 级授权仍按附件工作区的装配结果结算；
 * - 并发装配与安装记录替换后只保留一份当前代次；
 * - 贡献声明只从不可变安装副本的受管清单读取，不采用可变的发现结果；
 * - 读取已开始、交付复核之前换代（附件重连、会话重载）时不交付在途资源；
 * - 异步准备期间撤权或会话重载时写入不越过提交点；
 * - 换代后的迟到事件帧不写入投影；
 * - 同一安装路径被两个真实 Host 引用时各持私有副本、授权与租约，互不代签。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-runtime-authority.test.ts`
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  listInstalledPluginRecords,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import {
  ZCODE_INLINE_PLUGIN_MARKETPLACE,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type PluginUiCapabilityGrantRequest,
} from "@picode/contracts";
import type {
  NativePluginBinding,
  NativePluginEventFrame,
  NativePluginGrantTarget,
  NativePluginScope,
} from "@picode/pi-host";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import { createPiCapabilityPorts } from "./pi-capabilities.js";
import { ZCodeProtocolAgentServer } from "./server.js";

const WORKSPACE_KEY = "D:/work/panel-demo";
const OTHER_WORKSPACE_KEY = "D:/work/panel-demo-other";
const SESSION_ID = "session-panel";
const PLUGIN_NAME = "panel-demo";
const MARKETPLACE = "fixture-market";
const CAPABILITY = { id: "plugin.settings.read", scope: "workspace", version: 1 } as const;
const APP_CAPABILITY = { id: "app.client.read", scope: "app", version: 1 } as const;
/** 会话作用域能力：作用域租约由会话生命周期持有，重载即换代。 */
const SESSION_CAPABILITY = { id: "session.panel.view", scope: "session", version: 1 } as const;
const TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: CAPABILITY.id,
  version: CAPABILITY.version,
};
const APP_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: APP_CAPABILITY.id,
  version: APP_CAPABILITY.version,
};
const SESSION_TARGET: NativePluginGrantTarget = {
  family: "capability",
  id: SESSION_CAPABILITY.id,
  version: SESSION_CAPABILITY.version,
};
const PAGE_ENTRY = "ui/index.html";
const INDEX_HTML = "<!doctype html><title>panel</title><p>panel body</p>\n";
const ROOT_HTML = "<!doctype html><title>root</title><p>root body</p>\n";
const DISCOVERY_HTML = "<!doctype html><title>discovery</title>\n";
const APP_JS = "export const state = 'panel';\n";

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

interface Harness {
  authority: NativePluginRuntimeAuthority;
  installPath: string;
  /** 目标插件 id：清单名 @ 发现/安装记录的市场。 */
  pluginId: string;
  pluginStorage: string;
  /** 同一 Host 上的第二个工作区，默认不启用目标插件。 */
  otherWorkspacePath: string;
  reimportGeneration: (generation: string) => Promise<void>;
  /** 夹具根目录：另一台真实 Host 在同一份安装树旁建自己的存储根。 */
  root: string;
  setEnabled: (workspacePath: string, enabled: boolean) => Promise<void>;
  workspacePath: string;
}

/** 真实安装树：`.picode-plugin/plugin.json` 声明一个 `page` 渲染器的 UI 面板。 */
async function writeInstallTree(input: {
  capability?: PluginUiCapabilityGrantRequest;
  files?: Record<string, string>;
  installPath: string;
  slot?: string;
}): Promise<void> {
  const capability = input.capability ?? CAPABILITY;
  await mkdir(join(input.installPath, ".picode-plugin"), { recursive: true });
  const manifest = {
    contributions: {
      entries: [
        {
          capabilities: [capability.id],
          id: "panel",
          kind: "ui",
          page: { entry: PAGE_ENTRY },
          renderer: "page",
          scope: capability.scope,
          slot: input.slot ?? "settings.tab",
          version: 1,
        },
      ],
      schemaVersion: 1,
    },
    name: PLUGIN_NAME,
    version: "1.0.0",
  };
  await writeFile(
    join(input.installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify(manifest),
  );
  const files = input.files ?? {
    [PAGE_ENTRY]: INDEX_HTML,
    "docs/notes.md": "# notes\n",
    "index.html": ROOT_HTML,
    "ui/app.js": APP_JS,
  };
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(input.installPath, relativePath);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content);
  }
}

/**
 * 发现目录里的同名插件：清单把包根当面板作用域，还多声明了一个面板。
 * 它与受管安装树不同，用来证明装配不会把可变的发现结果当成贡献快照。
 */
async function writeDiscoveryTree(root: string): Promise<void> {
  const entries = ["panel", "shadow"].map((id) => ({
    capabilities: [CAPABILITY.id],
    id,
    kind: "ui",
    page: { entry: "index.html" },
    renderer: "page",
    scope: CAPABILITY.scope,
    slot: "settings.tab",
    version: 1,
  }));
  await mkdir(join(root, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(root, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: { entries, schemaVersion: 1 },
      name: PLUGIN_NAME,
      version: "1.0.0",
    }),
  );
  await writeFile(join(root, "index.html"), DISCOVERY_HTML);
}

async function writeRecords(pluginStorage: string, records: readonly InstalledPluginRecord[]) {
  await mkdir(pluginStorage, { recursive: true });
  await writeFile(
    join(pluginStorage, "installed_plugins.json"),
    JSON.stringify({ plugins: records, version: 1 }),
  );
}

/** 工作区配置：启用状态与发现目录都由工作区自己决定，测试用真实 `.PiCode/config.json`。 */
async function writeWorkspaceConfig(
  workspacePath: string,
  pluginId: string,
  config: { dirs?: readonly string[]; enabled: boolean },
): Promise<void> {
  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({
      plugins: {
        ...(config.dirs ? { dirs: [...config.dirs] } : {}),
        enabledPlugins: { [pluginId]: config.enabled },
      },
    }),
  );
}

async function createHarness(
  root: string,
  options: { capability?: PluginUiCapabilityGrantRequest; discovery?: boolean; slot?: string } = {},
): Promise<Harness> {
  const workspacePath = join(root, "workspace");
  const otherWorkspacePath = join(root, "workspace-b");
  const discoveryDir = options.discovery ? join(root, "discovery") : undefined;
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
  // 发现目录里的插件按 `inline` 市场登记：安装记录声称同一市场时两个来源才会撞同一个 id。
  const marketplace = discoveryDir ? ZCODE_INLINE_PLUGIN_MARKETPLACE : MARKETPLACE;
  const pluginId = `${PLUGIN_NAME}@${marketplace}`;
  const installPath = join(root, "installs", PLUGIN_NAME);
  await writeInstallTree({
    ...(options.capability ? { capability: options.capability } : {}),
    ...(options.slot ? { slot: options.slot } : {}),
    installPath,
  });
  if (discoveryDir) await writeDiscoveryTree(discoveryDir);
  const record = (generation: string): InstalledPluginRecord => ({
    id: pluginId,
    installGeneration: generation,
    installPath,
    installedAt: new Date(0).toISOString(),
    marketplace,
    name: PLUGIN_NAME,
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "1.0.0",
  });
  const configs = new Map<string, { dirs?: readonly string[]; enabled: boolean }>([
    [workspacePath, { ...(discoveryDir ? { dirs: [discoveryDir] } : {}), enabled: true }],
    [otherWorkspacePath, { enabled: false }],
  ]);
  const writeConfig = async (path: string): Promise<void> => {
    await writeWorkspaceConfig(path, pluginId, configs.get(path) ?? { enabled: false });
  };
  await Promise.all([
    writeRecords(pluginStorage, [record("generation-1")]),
    writeConfig(workspacePath),
    writeConfig(otherWorkspacePath),
  ]);
  const authority = new NativePluginRuntimeAuthority({
    env,
    logger: silentLogger as never,
    storageRoot: pluginStorage,
  });
  return {
    authority,
    installPath,
    pluginId,
    pluginStorage,
    otherWorkspacePath,
    root,
    async reimportGeneration(generation) {
      await writeRecords(pluginStorage, [record(generation)]);
    },
    async setEnabled(path, enabled) {
      configs.set(path, { ...configs.get(path), enabled });
      await writeConfig(path);
    },
    workspacePath,
  };
}

/** 真实存盘授权：宿主按安装记录重算摘要与安装实例身份，测试不伪造授权字段。 */
async function grantShapedCapability(
  harness: Harness,
  options: {
    capability?: PluginUiCapabilityGrantRequest;
    workspaceKey?: string;
  } = {},
) {
  const [record] = listInstalledPluginRecords(harness.pluginStorage);
  assert.ok(record, "expected an installed plugin record");
  const installDigest = computePluginInstallDigest(harness.installPath);
  return grantPluginCapabilities({
    storageRoot: harness.pluginStorage,
    target: {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: harness.installPath,
    },
    ui: {
      capabilities: [options.capability ?? CAPABILITY],
      expectedInstallDigest: installDigest,
      expectedInstallIdentity: resolvePluginInstallIdentity(record),
      workspaceKey: options.workspaceKey ?? WORKSPACE_KEY,
    },
  });
}

/** Host 装配阶段：附件与作用域租约都由 Host 从真实会话推导，测试照抄这条顺序。 */function openHostSession(
  harness: Harness,
  input: {
    attachmentId?: string;
    sessionId?: string;
    workspaceKey?: string;
    workspacePath?: string;
  } = {},
) {
  const workspaceKey = input.workspaceKey ?? WORKSPACE_KEY;
  harness.authority.openSessionScope({
    reason: "open",
    sessionId: input.sessionId ?? SESSION_ID,
    workspaceKey,
    workspacePath: input.workspacePath ?? harness.workspacePath,
  });
  return harness.authority.clientAttachments.attachClient({
    connectionGeneration: 1,
    attachmentId: input.attachmentId ?? "desktop-connection-1",
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey,
  });
}

function prepare(
  harness: Harness,
  workspaceKey = WORKSPACE_KEY,
  workspacePath = harness.workspacePath,
) {
  return harness.authority.prepare({ workspaceKey, workspacePath });
}

function issueBinding(
  harness: Harness,
  attachmentId: string,
  input: { pluginId?: string; scope?: NativePluginScope; target?: NativePluginGrantTarget } = {},
) {
  return harness.authority.issueBinding({
    attachmentId,
    contributionId: "panel",
    pluginId: input.pluginId ?? harness.pluginId,
    scope: input.scope ?? { kind: "workspace", workspaceKey: WORKSPACE_KEY },
    target: input.target ?? TARGET,
  });
}

/**
 * 同路径不同 Host：真实 Host 的插件存储根就是 Host 身份，所以第二台 Host 有自己的
 * 授权库存、安装记录与私有安装副本，但引用同一份受管安装树（相同安装实例与摘要）。
 */
async function createSiblingHost(harness: Harness, name: string) {
  const [record] = listInstalledPluginRecords(harness.pluginStorage);
  assert.ok(record, "expected an installed plugin record");
  const home = join(harness.root, name);
  const env = {
    HOME: join(home, "home"),
    PI_CODING_AGENT_DIR: join(home, "agent"),
    USERPROFILE: join(home, "home"),
    ZCODE_DESKTOP_HOME_DIR: join(home, "home"),
    ZCODE_STORAGE_DIR: join(home, "store"),
  };
  await Promise.all([
    mkdir(env.HOME, { recursive: true }),
    mkdir(env.PI_CODING_AGENT_DIR, { recursive: true }),
  ]);
  const pluginStorage = resolveHostPluginStorageRoot({
    env,
    workingDirectory: harness.workspacePath,
  });
  await writeRecords(pluginStorage, [record]);
  await grantPluginCapabilities({
    storageRoot: pluginStorage,
    target: {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record,
      rootPath: harness.installPath,
    },
    ui: {
      capabilities: [CAPABILITY],
      expectedInstallDigest: computePluginInstallDigest(harness.installPath),
      expectedInstallIdentity: resolvePluginInstallIdentity(record),
      workspaceKey: WORKSPACE_KEY,
    },
  });
  return {
    authority: new NativePluginRuntimeAuthority({
      env,
      logger: silentLogger as never,
      storageRoot: pluginStorage,
    }),
    pluginStorage,
  };
}

async function readText(
  harness: Harness,
  contributionId: string,
  relativePath: string,
  input: {
    attachmentId?: string;
    scope?: NativePluginScope;
    target?: NativePluginGrantTarget;
    workspaceKey?: string;
  } = {},
) {
  const bytes = await harness.authority.readAsset({
    binding: issueBinding(harness, input.attachmentId ?? "desktop-connection-1", {
      scope: input.scope ?? {
        kind: "workspace",
        workspaceKey: input.workspaceKey ?? WORKSPACE_KEY,
      },
      ...(input.target ? { target: input.target } : {}),
    }),
    contributionId,
    relativePath,
  });
  return Buffer.from(bytes).toString("utf8");
}

function errorCode(error: unknown): unknown {
  return (error as { code?: unknown } | undefined)?.code;
}

async function assertCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error) => {
    assert.equal(errorCode(error), code);
    return true;
  });
}

/** 私有副本目录按 copyId 定位；释放后必须消失，证明租约真的归还给了视图。 */
async function copyExists(storageRoot: string, copyId: string): Promise<boolean> {
  const viewRoot = join(storageRoot, "plugin-runtime", "install-views");
  if (!existsSync(viewRoot)) return false;
  const entries = await readdir(viewRoot, { recursive: true });
  return entries.some((entry) => entry.split(/[\\/]/u).includes(copyId));
}

async function withHarness(
  run: (harness: Harness) => Promise<void>,
  options: { capability?: PluginUiCapabilityGrantRequest; discovery?: boolean; slot?: string } = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-runtime-"));
  try {
    await run(await createHarness(root, options));
  } finally {
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

test("assembly registers only granted page contributions and reads them from its own copy", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await harness.authority.prepare({
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    openHostSession(harness);

    const generation = harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY);
    assert.ok(generation, "expected a captured install view lease");
    const binding = issueBinding(harness, "desktop-connection-1");
    // 绑定必须来自捕获到的那一代私有视图，而不是安装目录里的当前内容。
    assert.equal(binding.viewId, generation.viewId);
    assert.equal(binding.installDigest, generation.installDigest);
    assert.equal(
      harness.authority.read({
        attachmentWorkspaceKey: WORKSPACE_KEY,
        pluginId: harness.pluginId,
        target: TARGET,
        workspaceKey: WORKSPACE_KEY,
      })?.granted,
      true,
    );

    assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);
    assert.equal(await readText(harness, "panel", "ui/app.js"), APP_JS);

    // 就地改写安装树：交付的仍是该代副本的字节，不混入新内容。
    await writeFile(join(harness.installPath, PAGE_ENTRY), "<!doctype html><title>changed</title>");
    assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);

    // 释放 owner 后私有副本删除，租约没有泄漏。
    const copyId = generation.copyId;
    assert.equal(await copyExists(harness.pluginStorage, copyId), true);
    await harness.authority.dispose();
    assert.equal(await copyExists(harness.pluginStorage, copyId), false);
  });
});

test("resource reads are bound to the declared surface and fail with controlled codes", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await harness.authority.prepare({
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    const attachment = openHostSession(harness);
    const binding = issueBinding(harness, attachment.attachmentId);

    const read = (contributionId: string, relativePath: string) =>
      harness.authority.readAsset({ binding, contributionId, relativePath });

    await assertCode(read("missing-panel", PAGE_ENTRY), "plugin_runtime_surface_unknown");
    const capabilityOnly = harness.authority.issueBinding({
      attachmentId: attachment.attachmentId,
      pluginId: harness.pluginId,
      scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
      target: TARGET,
    });
    await assertCode(
      harness.authority.readAsset({
        binding: capabilityOnly,
        contributionId: "panel",
        relativePath: PAGE_ENTRY,
      }),
      "plugin_runtime_surface_unknown",
    );
    // 包内存在但不在声明的面板目录里：不读盘，直接拒绝。
    await assertCode(read("panel", "docs/notes.md"), "plugin_runtime_asset_out_of_surface");
    await assertCode(read("panel", "../outside.html"), "plugin_runtime_asset_out_of_surface");
    await assertCode(read("panel", "ui/missing.html"), "plugin_install_unknown_asset");

    // 换绑定的作用域：请求不能靠参数扩大或改指别的目标。
    await assertCode(
      harness.authority.readAsset({
        binding,
        contributionId: "panel",
        relativePath: PAGE_ENTRY,
        scope: { kind: "workspace", workspaceKey: "D:/work/other" },
      }),
      "plugin_authority_scope",
    );
  });
});

test("revoking the stored grant stops the issued binding without a session reload", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await harness.authority.prepare({
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    const attachment = openHostSession(harness);
    const binding = issueBinding(harness, attachment.attachmentId);
    assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);

    await revokePluginCapabilities({
      pluginId: harness.pluginId,
      storageRoot: harness.pluginStorage,
      uiCapabilityIds: [CAPABILITY.id],
      workspaceKey: WORKSPACE_KEY,
    });

    assert.equal(
      harness.authority.read({
        attachmentWorkspaceKey: WORKSPACE_KEY,
        pluginId: harness.pluginId,
        target: TARGET,
        workspaceKey: WORKSPACE_KEY,
      })?.granted,
      false,
    );
    await assertCode(
      harness.authority.readAsset({ binding, contributionId: "panel", relativePath: PAGE_ENTRY }),
      "plugin_authority_revoked",
    );
    // 撤销后重新装配也不会签发绑定。
    await harness.authority.prepare({
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    assert.throws(
      () => issueBinding(harness, attachment.attachmentId),
      (error) => errorCode(error) === "plugin_authority_revoked",
    );
  });
});

test("a same-content reimport fails the old binding and serves the new generation", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await harness.authority.prepare({
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    const attachment = openHostSession(harness);
    const binding = issueBinding(harness, attachment.attachmentId);
    const before = harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY);
    assert.ok(before);

    // 同内容、新安装代次（安装记录被真实重写）：旧批准按安装实例身份失效。
    await harness.reimportGeneration("generation-2");
    assert.equal(
      harness.authority.read({
        attachmentWorkspaceKey: WORKSPACE_KEY,
        pluginId: harness.pluginId,
        target: TARGET,
        workspaceKey: WORKSPACE_KEY,
      }),
      undefined,
    );
    await assertCode(
      harness.authority.readAsset({ binding, contributionId: "panel", relativePath: PAGE_ENTRY }),
      "plugin_authority_unavailable",
    );

    // 用户重新确认后按新代次装配：新视图、新绑定，字节来自新副本。
    await grantShapedCapability(harness);
    await harness.authority.prepare({
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    const after = harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY);
    assert.ok(after);
    assert.notEqual(after.viewId, before.viewId);
    await assertCode(
      harness.authority.readAsset({ binding, contributionId: "panel", relativePath: PAGE_ENTRY }),
      "plugin_authority_stale_install",
    );
    const next = issueBinding(harness, attachment.attachmentId);
    assert.equal(next.viewId, after.viewId);
    assert.equal(
      Buffer.from(
        await harness.authority.readAsset({
          binding: next,
          contributionId: "panel",
          relativePath: PAGE_ENTRY,
        }),
      ).toString("utf8"),
      INDEX_HTML,
    );
  });
});

test("session scope leases come from the Host and are released on close", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await harness.authority.prepare({
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    const attachment = openHostSession(harness);
    const binding = issueBinding(harness, attachment.attachmentId);
    assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);

    const sessionScope = {
      kind: "session",
      sessionId: SESSION_ID,
      workspaceKey: WORKSPACE_KEY,
    } as const;
    const closeFirst = harness.authority.openSessionScope({
      reason: "reload",
      sessionId: SESSION_ID,
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    const first = harness.authority.authority.readLease(sessionScope);
    assert.ok(first, "opening a session must acquire an owner lease");
    const closeSecond = harness.authority.openSessionScope({
      reason: "reload",
      sessionId: SESSION_ID,
      workspaceKey: WORKSPACE_KEY,
      workspacePath: harness.workspacePath,
    });
    const second = harness.authority.authority.readLease(sessionScope);
    assert.ok(second);
    assert.notEqual(second.leaseId, first.leaseId);
    assert.ok(second.generation > first.generation);

    closeFirst?.();
    assert.equal(harness.authority.authority.readLease(sessionScope), second);
    closeSecond?.();
    assert.equal(harness.authority.authority.readLease(sessionScope), undefined);

    // 断开附件后旧绑定随之回收，资源请求按未知绑定拒绝。
    assert.equal(
      harness.authority.clientAttachments.detachClient(attachment.attachmentId, 1),
      true,
    );
    await assertCode(
      harness.authority.readAsset({ binding, contributionId: "panel", relativePath: PAGE_ENTRY }),
      "plugin_authority_binding",
    );
    await harness.authority.dispose();
    assert.equal(harness.authority.authority.readLease(sessionScope), undefined);
  });
});

test("preparing one workspace neither widens nor erases another workspace", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    openHostSession(harness);
    assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);
    const generationA = harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY);
    const bindingA = issueBinding(harness, "desktop-connection-1");
    assert.ok(generationA);

    // 工作区 B 没有启用该插件：装配 B 不得退休 A 的代次。
    await prepare(harness, OTHER_WORKSPACE_KEY, harness.otherWorkspacePath);
    assert.equal(
      harness.authority.generationSnapshot(harness.pluginId, OTHER_WORKSPACE_KEY),
      undefined,
    );
    assert.deepEqual(
      harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY),
      generationA,
    );
    assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);

    // B 的附件拿不到绑定：B 没有装配这一代，授权库存里有插件条目也不构成权限。
    const attachmentB = openHostSession(harness, {
      attachmentId: "desktop-connection-b",
      sessionId: "session-panel-b",
      workspaceKey: OTHER_WORKSPACE_KEY,
      workspacePath: harness.otherWorkspacePath,
    });
    assert.throws(
      () =>
        issueBinding(harness, attachmentB.attachmentId, {
          scope: { kind: "workspace", workspaceKey: OTHER_WORKSPACE_KEY },
        }),
      (error) => errorCode(error) === "plugin_authority_unavailable",
    );

    // 反过来：B 启用后装配 B，再停用 A 并重新装配，只退休 A 的代次。
    await grantShapedCapability(harness, { workspaceKey: OTHER_WORKSPACE_KEY });
    await harness.setEnabled(harness.otherWorkspacePath, true);
    await prepare(harness, OTHER_WORKSPACE_KEY, harness.otherWorkspacePath);
    const generationB = harness.authority.generationSnapshot(harness.pluginId, OTHER_WORKSPACE_KEY);
    assert.ok(generationB);
    await harness.setEnabled(harness.workspacePath, false);
    await prepare(harness);
    assert.equal(harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY), undefined);
    assert.deepEqual(
      harness.authority.generationSnapshot(harness.pluginId, OTHER_WORKSPACE_KEY),
      generationB,
    );
    assert.equal(
      await readText(harness, "panel", PAGE_ENTRY, {
        attachmentId: attachmentB.attachmentId,
        workspaceKey: OTHER_WORKSPACE_KEY,
      }),
      INDEX_HTML,
    );
    // 停用后 A 的旧绑定按「已不可用」拒绝，不会借 B 的代次继续服务。
    assert.throws(
      () =>
        issueBinding(harness, "desktop-connection-1", {
          scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
        }),
      (error) => errorCode(error) === "plugin_authority_unavailable",
    );
    await harness.setEnabled(harness.workspacePath, true);
    await prepare(harness);
    assert.deepEqual(
      harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY),
      generationA,
    );
    await assertCode(
      harness.authority.readAsset({
        binding: bindingA,
        contributionId: "panel",
        relativePath: PAGE_ENTRY,
      }),
      "plugin_authority_stale_install",
    );
    assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);
  });
});

test("a host-wide app grant stays scoped to the contribution prepared for the attachment workspace", async () => {
  await withHarness(
    async (harness) => {
      // `app` 作用域的授权记成 Host 级空 key：任一工作区批准即对整个 Host 生效。
      await grantShapedCapability(harness, { capability: APP_CAPABILITY });
      await prepare(harness);
      // `app` 作用域没有工作区，Host 级租约由生产装配持有。
      assert.ok(harness.authority.authority.readLease({ kind: "app" }));
      const attachmentA = openHostSession(harness);
      const bindingA = issueBinding(harness, attachmentA.attachmentId, {
        scope: { kind: "app" },
        target: APP_TARGET,
      });
      assert.equal(bindingA.scope.kind, "app");
      // 绑定级快照按附件工作区找装配代次：`app` 作用域本身没有工作区 key。
      assert.equal(
        harness.authority.generationSnapshotForBinding(bindingA)?.viewId,
        harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY)?.viewId,
      );
      assert.equal(
        Buffer.from(
          await harness.authority.readAsset({
            binding: bindingA,
            contributionId: "panel",
            relativePath: PAGE_ENTRY,
          }),
        ).toString("utf8"),
        INDEX_HTML,
      );

      // 工作区 B 没有装配该插件：Host 级授权不能让它借到 A 的安装代次。
      await prepare(harness, OTHER_WORKSPACE_KEY, harness.otherWorkspacePath);
      const attachmentB = openHostSession(harness, {
        attachmentId: "desktop-connection-b",
        sessionId: "session-panel-b",
        workspaceKey: OTHER_WORKSPACE_KEY,
        workspacePath: harness.otherWorkspacePath,
      });
      assert.throws(
        () =>
          issueBinding(harness, attachmentB.attachmentId, {
            scope: { kind: "app" },
            target: APP_TARGET,
          }),
        (error) => errorCode(error) === "plugin_authority_unavailable",
      );
      // A 的 app 绑定仍只按 A 的装配代次交付。
      assert.equal(
        harness.authority.read({
          attachmentWorkspaceKey: WORKSPACE_KEY,
          pluginId: harness.pluginId,
          target: APP_TARGET,
          workspaceKey: "",
        })?.granted,
        true,
      );
    },
    { capability: APP_CAPABILITY, slot: "app.mainView" },
  );
});

test("concurrent preparation shares a workspace flight until invalidation", async () => {
  await withHarness(async (harness) => {
    const input = { workspaceKey: WORKSPACE_KEY, workspacePath: harness.workspacePath };
    const initial = harness.authority.prepare(input);
    assert.equal(harness.authority.prepare(input), initial);
    const invalidated = harness.authority.invalidate([harness.pluginId], WORKSPACE_KEY);
    const refreshed = harness.authority.prepare(input);
    assert.notEqual(refreshed, initial);
    assert.equal(harness.authority.prepare(input), refreshed);
    assert.equal(await initial, "ready");
    await invalidated;
    assert.equal(await refreshed, "ready");
    assert.ok(harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY));
  });
});

test("reimporting a plugin preserves the discovered package order", async () => {
  await withHarness(async (harness) => {
    const [first] = listInstalledPluginRecords(harness.pluginStorage);
    assert.ok(first);
    // 同名、不同市场的安装各自持有一代副本；这里只验证发现次序，不依赖授权。
    const second = { ...first, id: `${PLUGIN_NAME}@other-market`, marketplace: "other-market" };
    await writeRecords(harness.pluginStorage, [first, second]);
    await writeFile(join(harness.workspacePath, ".PiCode", "config.json"), JSON.stringify({
      plugins: { enabledPlugins: { [first.id]: true, [second.id]: true } },
    }));
    const packageOrder = () => harness.authority.listAssembledContributions(WORKSPACE_KEY)
      .map((plugin) => plugin.pluginId);
    await prepare(harness);
    const discoveredOrder = packageOrder();
    assert.equal(discoveredOrder.length, 2);
    const oldGeneration = harness.authority.generationSnapshot(discoveredOrder[0]!, WORKSPACE_KEY);
    const reinstalled = [first, second].map((record) => record.id === discoveredOrder[0]
      ? { ...record, installGeneration: "generation-2" }
      : record);
    await writeRecords(harness.pluginStorage, reinstalled);
    await prepare(harness);
    assert.notEqual(
      harness.authority.generationSnapshot(discoveredOrder[0]!, WORKSPACE_KEY)?.copyId,
      oldGeneration?.copyId,
    );
    assert.deepEqual(packageOrder(), discoveredOrder);
  });
});

test("concurrent assembly across workspaces converges on one current install generation", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await grantShapedCapability(harness, { workspaceKey: OTHER_WORKSPACE_KEY });
    await harness.setEnabled(harness.otherWorkspacePath, true);

    // 两个工作区并发装配，期间真实替换安装记录（同内容、新代次）。
    const preparing = Promise.all([
      prepare(harness),
      prepare(harness, OTHER_WORKSPACE_KEY, harness.otherWorkspacePath),
    ]);
    await harness.reimportGeneration("generation-2");
    await preparing;

    // 重导入后旧批准待复核；重新批准再各自装配，必须落在同一份当前代次。
    await grantShapedCapability(harness);
    await grantShapedCapability(harness, { workspaceKey: OTHER_WORKSPACE_KEY });
    await Promise.all([
      prepare(harness),
      prepare(harness, OTHER_WORKSPACE_KEY, harness.otherWorkspacePath),
    ]);
    const generationA = harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY);
    const generationB = harness.authority.generationSnapshot(harness.pluginId, OTHER_WORKSPACE_KEY);
    assert.ok(generationA);
    assert.ok(generationB);
    // 两个工作区各持一份租约，但只能是同一份不可变副本。
    assert.equal(generationA.viewId, generationB.viewId);
    assert.equal(generationA.copyId, generationB.copyId);

    const attachmentA = openHostSession(harness);
    const attachmentB = openHostSession(harness, {
      attachmentId: "desktop-connection-b",
      sessionId: "session-panel-b",
      workspaceKey: OTHER_WORKSPACE_KEY,
      workspacePath: harness.otherWorkspacePath,
    });
    assert.equal(
      await readText(harness, "panel", PAGE_ENTRY, { attachmentId: attachmentA.attachmentId }),
      INDEX_HTML,
    );
    assert.equal(
      await readText(harness, "panel", PAGE_ENTRY, {
        attachmentId: attachmentB.attachmentId,
        workspaceKey: OTHER_WORKSPACE_KEY,
      }),
      INDEX_HTML,
    );
  });
});

test("assembly takes contributions from the immutable install copy instead of mutable discovery", async () => {
  await withHarness(
    async (harness) => {
      await grantShapedCapability(harness);
      await prepare(harness);
      const attachment = openHostSession(harness);

      // 受管安装树的清单声明 ui/index.html：交付只限于该目录。
      assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);
      const read = (contributionId: string, relativePath: string) =>
        harness.authority.readAsset({
          binding: issueBinding(harness, attachment.attachmentId),
          contributionId,
          relativePath,
        });
      // 发现目录的清单把包根当面板作用域，并多声明了一个 shadow 面板；
      // 装配不采用它，所以包根文件与未声明的面板都不在可交付作用域内。
      await assertCode(read("panel", "index.html"), "plugin_runtime_asset_out_of_surface");
      await assertCode(read("shadow", "index.html"), "plugin_runtime_surface_unknown");
      // 授权描述符同样按副本里的声明结算。
      assert.equal(
        harness.authority.read({
          attachmentWorkspaceKey: WORKSPACE_KEY,
          pluginId: harness.pluginId,
          target: TARGET,
          workspaceKey: WORKSPACE_KEY,
        })?.granted,
        true,
      );
    },
    { discovery: true },
  );
});

test("hosts sharing the same plugin storage have different authority identities", async () => {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-same-store-"));
  const first = new NativePluginRuntimeAuthority({ storageRoot: root });
  const second = new NativePluginRuntimeAuthority({ storageRoot: root });
  try {
    assert.notEqual(first.hostId, second.hostId);
  } finally {
    await Promise.all([first.dispose(), second.dispose()]);
    await rm(root, { force: true, recursive: true });
  }
});

test("an in-flight asset read and a late frame do not survive an attachment reconnect", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    const attachment = openHostSession(harness);
    const binding = issueBinding(harness, attachment.attachmentId);
    const frame: NativePluginEventFrame = {
      bindingId: binding.bindingId,
      eventId: "plugin.settings.changed",
      generation: binding.generation,
      pluginId: harness.pluginId,
      scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
    };
    // 控制组：换代前的帧与资源请求都正常。
    harness.authority.authority.deliverFrame(binding, frame);
    assert.equal(await readText(harness, "panel", PAGE_ENTRY), INDEX_HTML);

    // 读取已进入异步交付、尚未做交付前复核：同一附件按 Host 侧真实重连前进代次。
    const inFlight = harness.authority.readAsset({
      binding,
      contributionId: "panel",
      relativePath: PAGE_ENTRY,
    });
    const reconnected = harness.authority.clientAttachments.attachClient({
      connectionGeneration: 2,
      attachmentId: attachment.attachmentId,
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: WORKSPACE_KEY,
    });
    await assertCode(inFlight, "plugin_authority_attachment");
    // 换代前的绑定既不能再读，也不能把迟到帧写进投影。
    await assertCode(
      harness.authority.readAsset({ binding, contributionId: "panel", relativePath: PAGE_ENTRY }),
      "plugin_authority_attachment",
    );
    assert.throws(
      () => harness.authority.authority.deliverFrame(binding, frame),
      (error) => errorCode(error) === "plugin_authority_attachment",
    );
    // 换代后的新绑定仍从同一代副本交付：拒绝来自附件换代，不是夹具损坏。
    assert.equal(
      await readText(harness, "panel", PAGE_ENTRY, { attachmentId: reconnected.attachmentId }),
      INDEX_HTML,
    );
  });
});

test("a session reload leaves an in-flight read, a prepared write and a late frame unadmitted", async () => {
  await withHarness(
    async (harness) => {
      await grantShapedCapability(harness, { capability: SESSION_CAPABILITY });
      await prepare(harness);
      const attachment = openHostSession(harness);
      const sessionScope: NativePluginScope = {
        kind: "session",
        sessionId: SESSION_ID,
        workspaceKey: WORKSPACE_KEY,
      };
      const reload = () =>
        harness.authority.openSessionScope({
          reason: "reload",
          sessionId: SESSION_ID,
          workspaceKey: WORKSPACE_KEY,
          workspacePath: harness.workspacePath,
        });
      const read = (target: NativePluginBinding) =>
        harness.authority
          .readAsset({ binding: target, contributionId: "panel", relativePath: PAGE_ENTRY })
          .then((bytes) => Buffer.from(bytes).toString("utf8"));

      const binding = issueBinding(harness, attachment.attachmentId, {
        scope: sessionScope,
        target: SESSION_TARGET,
      });
      const frame: NativePluginEventFrame = {
        bindingId: binding.bindingId,
        eventId: "session.status.changed",
        generation: binding.generation,
        pluginId: harness.pluginId,
        scope: sessionScope,
      };
      harness.authority.authority.deliverFrame(binding, frame);
      assert.equal(await read(binding), INDEX_HTML);

      // 读取已进入异步交付：同一会话重载换代该会话作用域的 owner 租约。
      const inFlight = read(binding);
      reload();
      await assertCode(inFlight, "plugin_authority_lease");
      assert.throws(
        () => harness.authority.authority.deliverFrame(binding, frame),
        (error) => errorCode(error) === "plugin_authority_lease",
      );

      // 重载后重新签发的绑定：异步准备期间再重载，写入不得越过提交点。
      const current = issueBinding(harness, attachment.attachmentId, {
        scope: sessionScope,
        target: SESSION_TARGET,
      });
      const committed: string[] = [];
      let prepareStarted = false;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = harness.authority.authority.commit(current, {
        scope: sessionScope,
        prepare: async () => {
          prepareStarted = true;
          await gate;
          return "prepared";
        },
        write: (prepared) => {
          committed.push(`${prepared}:committed`);
          return prepared;
        },
      });
      reload();
      release();
      await assertCode(pending, "plugin_authority_lease");
      // 准备已经开始，说明首次复核已经通过：拒绝来自准备后的再复核。
      assert.equal(prepareStarted, true);
      assert.deepEqual(committed, []);

      // 控制组：最新租约签发的绑定仍能提交，证明上面的拒绝来自租约换代。
      const latest = issueBinding(harness, attachment.attachmentId, {
        scope: sessionScope,
        target: SESSION_TARGET,
      });
      assert.equal(
        await harness.authority.authority.commit(latest, {
          scope: sessionScope,
          prepare: async () => "value",
          write: (prepared) => `${prepared}:committed`,
        }),
        "value:committed",
      );
      await harness.authority.waitForAssembly();
    },
    { capability: SESSION_CAPABILITY, slot: "workspace.sidePane.tab" },
  );
});

test("a write prepared while the stored grant is revoked is never committed", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    const binding = issueBinding(harness, openHostSession(harness).attachmentId);
    const scope: NativePluginScope = { kind: "workspace", workspaceKey: WORKSPACE_KEY };
    const committed: string[] = [];

    // 控制组：无干扰时提交点会被调用。
    assert.equal(
      await harness.authority.authority.commit(binding, {
        scope,
        prepare: async () => "value",
        write: (prepared) => {
          committed.push(prepared);
          return `${prepared}:committed`;
        },
      }),
      "value:committed",
    );

    // 异步准备读取包内资源后等待放行：此期间真实撤权存盘。
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let preparedBytes = 0;
    const pending = harness.authority.authority.commit(binding, {
      scope,
      prepare: async () => {
        preparedBytes = (await readFile(join(harness.installPath, PAGE_ENTRY))).byteLength;
        await gate;
        return preparedBytes;
      },
      write: (size) => {
        committed.push(String(size));
        return "written";
      },
    });
    await revokePluginCapabilities({
      pluginId: harness.pluginId,
      storageRoot: harness.pluginStorage,
      uiCapabilityIds: [CAPABILITY.id],
      workspaceKey: WORKSPACE_KEY,
    });
    release();
    await assertCode(pending, "plugin_authority_revoked");
    // 准备确实执行过，但撤权后的写入没有越过提交点。
    assert.ok(preparedBytes > 0);
    assert.deepEqual(committed, ["value"]);
  });
});

test("two real hosts on the same install path keep their own copy, grants and leases", async () => {
  await withHarness(async (harness) => {
    await grantShapedCapability(harness);
    await prepare(harness);
    const attachmentA = openHostSession(harness);
    const bindingA = issueBinding(harness, attachmentA.attachmentId);
    const generationA = harness.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY);
    assert.ok(generationA);

    const sibling = await createSiblingHost(harness, "sibling");
    try {
      await sibling.authority.prepare({
        workspaceKey: WORKSPACE_KEY,
        workspacePath: harness.workspacePath,
      });
      const generationB = sibling.authority.generationSnapshot(harness.pluginId, WORKSPACE_KEY);
      assert.ok(generationB);
      // 同一份受管安装（同一安装实例与摘要），但各持自己的私有副本。
      assert.equal(generationB.viewId, generationA.viewId);
      assert.equal(generationB.installDigest, generationA.installDigest);
      assert.notEqual(generationB.copyId, generationA.copyId);

      // A 签发的绑定在 B 上不算身份：Host 身份不是安装路径。
      await assertCode(
        sibling.authority.readAsset({
          binding: bindingA,
          contributionId: "panel",
          relativePath: PAGE_ENTRY,
        }),
        "plugin_authority_unavailable",
      );

      sibling.authority.openSessionScope({
        reason: "open",
        sessionId: SESSION_ID,
        workspaceKey: WORKSPACE_KEY,
        workspacePath: harness.workspacePath,
      });
      const attachmentB = sibling.authority.clientAttachments.attachClient({
        connectionGeneration: 1,
        attachmentId: "desktop-connection-b",
        kind: "desktop",
        profile: "desktop-continuous",
        workspaceKey: WORKSPACE_KEY,
      });
      // 附件也属于各自 Host：B 不认 A 认证的附件 ID。
      assert.throws(
        () =>
          sibling.authority.issueBinding({
            attachmentId: attachmentA.attachmentId,
            contributionId: "panel",
            pluginId: harness.pluginId,
            scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
            target: TARGET,
          }),
        (error) => errorCode(error) === "plugin_authority_attachment",
      );
      const bindingB = sibling.authority.issueBinding({
        attachmentId: attachmentB.attachmentId,
        contributionId: "panel",
        pluginId: harness.pluginId,
        scope: { kind: "workspace", workspaceKey: WORKSPACE_KEY },
        target: TARGET,
      });
      const readB = async () =>
        Buffer.from(
          await sibling.authority.readAsset({
            binding: bindingB,
            contributionId: "panel",
            relativePath: PAGE_ENTRY,
          }),
        ).toString("utf8");
      assert.equal(await readB(), INDEX_HTML);
      await assertCode(
        harness.authority.readAsset({
          binding: bindingB,
          contributionId: "panel",
          relativePath: PAGE_ENTRY,
        }),
        "plugin_authority_unavailable",
      );

      // 授权库存按 Host 存储根结算：撤 A 的授权不改变 B 的可用性。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [CAPABILITY.id],
        workspaceKey: WORKSPACE_KEY,
      });
      await assertCode(
        harness.authority.readAsset({
          binding: bindingA,
          contributionId: "panel",
          relativePath: PAGE_ENTRY,
        }),
        "plugin_authority_revoked",
      );
      assert.equal(await readB(), INDEX_HTML);

      // A 退出只退休自己的副本与租约，B 的在用副本不受影响。
      await harness.authority.dispose();
      assert.equal(await copyExists(harness.pluginStorage, generationA.copyId), false);
      assert.equal(await copyExists(sibling.pluginStorage, generationB.copyId), true);
      assert.equal(await readB(), INDEX_HTML);

      await sibling.authority.dispose();
      assert.equal(await copyExists(sibling.pluginStorage, generationB.copyId), false);
    } finally {
      await sibling.authority.dispose();
    }
  });
});

test("host capability ports forward the session lifecycle to the one runtime owner", async () => {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-ports-"));
  try {
    const authority = new NativePluginRuntimeAuthority({
      logger: silentLogger as never,
      storageRoot: join(root, "store", "cli", "plugins"),
    });
    const context = {
      deps: { env: {}, platform: process.platform },
      logger: silentLogger,
      nativePluginRuntime: authority,
    } as unknown as Parameters<typeof createPiCapabilityPorts>[0] extends () => infer C ? C : never;
    const ports = createPiCapabilityPorts(() => context);
    const scope = { kind: "session", sessionId: SESSION_ID, workspaceKey: WORKSPACE_KEY } as const;

    const release = ports.nativePluginRuntimeOwner?.openSessionScope({
      reason: "open",
      sessionId: SESSION_ID,
      workspaceKey: WORKSPACE_KEY,
      workspacePath: join(root, "workspace"),
    });
    const lease = authority.authority.readLease(scope);
    assert.ok(lease, "opening a session must claim the owner scope");
    release?.();
    assert.equal(authority.authority.readLease(scope), undefined);
    await authority.dispose();
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("the stdio server owns one runtime authority and releases it on shutdown", async () => {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-server-"));
  const warnings: string[] = [];
  const logger = {
    child: () => logger,
    debug: () => undefined,
    error: () => undefined,
    info: () => undefined,
    warn: (message: string) => {
      warnings.push(message);
    },
  };
  try {
    const server = new ZCodeProtocolAgentServer({
      createZCodeApp() {
        assert.fail("runtime authority assembly must not create an app");
      },
      env: {
        HOME: join(root, "home"),
        USERPROFILE: join(root, "home"),
        ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
        ZCODE_STORAGE_DIR: join(root, "store"),
      },
      loggerFactory: { createLogger: () => logger } as never,
    });
    // 幂等关闭：owner 已释放时再次 shutdown 不重复释放，也不报错。
    await server.shutdown();
    await server.shutdown();
    server.disposeProjections();
    // 存储根解析成功时不应降级为「不可用」。
    assert.deepEqual(
      warnings.filter((message) => message.includes("native plugin runtime authority unavailable")),
      [],
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
