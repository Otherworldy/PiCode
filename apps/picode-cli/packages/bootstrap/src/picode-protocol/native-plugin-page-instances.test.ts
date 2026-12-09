/**
 * 原生插件独立页面（`app.page`）实例生命周期（task 2.3 CLI 切片）验收。
 *
 * 覆盖 `docs/specs/picode-native-plugin-page-instances.md`：
 * - 只有当前装配代次里「已声明页面渲染器 + 已获批展示授权」的 `app.page` 贡献可以列出/打开；
 * - 实例严格绑定同一附件代次与工作区，令牌不透明且只对本实例生效；
 * - 令牌资源入口经 `NativePluginPageAssetResolver` 交付有界字节，越界路径、别的插件/贡献、
 *   旧令牌与换代后的旧 URL 都返回同一个拒绝；
 * - 附件 detach 与 Host dispose 回收实例，会话结束不回收（`app` 作用域）；
 * - 等待与读取之后都重新核对附件、绑定与实例存活状态；
 * - 撤权与装配换代使旧实例失效，重新打开按当前授权换新令牌。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-page-instances.test.ts`
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  installLocalPlugin,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
  withPluginStorageLock,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE, PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY, PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY } from "@picode/contracts";
import {
  NativePluginPageInstances,
  type NativePluginPageClientInput,
  type NativePluginPageHandle,
} from "./native-plugin-page-instances.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import { zcodeNativePluginPageControlResultSchema } from "@picode/shared";
import { createProtocolNativePluginPage } from "./native-plugin-page.js";
import type { NativePluginRuntimeAssetRequest } from "./native-plugin-runtime-contract.js";

const PLUGIN_NAME = "page-instances";
const SECOND_PLUGIN_NAME = "page-instances-second";
const MARKETPLACE = "fixture-market";
const DISPLAY_CAPABILITY = { id: "app.client.read", scope: "app", version: 1 } as const;
/** 4.6 的文件选择能力：声明在工作区作用域，默认目录 `supported: false`。 */
const SELECT_FILE_CAPABILITY = {
  id: PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
  scope: "workspace",
  version: 1,
} as const;
/** 4.6 的复制文本能力：客户端设备动作，`app` 作用域，默认目录 `supported: false`。 */
const COPY_TEXT_CAPABILITY = {
  id: PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
  scope: "app",
  version: 1,
} as const;
type UiCapability = { id: string; scope: "app" | "workspace"; version: number };
const BOARD_ENTRY = "app/index.html";
const BOARD_HTML =
  '<!doctype html><title>board</title><script type="module" src="./app.js"></script>\n';
const BOARD_JS = "export const value = 1;\n";
const BOARD_CSS = "body { color: #111; }\n";
const BOARD_JSON = '{"value":1}\n';
const ANNOUNCEMENT_ENTRY = "announce/index.html";
const ANNOUNCEMENT_HTML = "<!doctype html><title>announcement</title>\n";

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

/** 原生 UI 贡献的清单条目。 */
interface UiEntry {
  capabilities?: string[];
  subscriptions?: string[];
  fallback?: Record<string, unknown>;
  id: string;
  page?: { entry: string };
  pageContributionId?: string;
  renderer: "native" | "page";
  scope: "app" | "workspace" | "session";
  slot: string;
  title?: string;
  view?: Record<string, unknown>;
}

const BOARD_PAGE: UiEntry = {
  // 同时声明展示、文件选择与复制文本（4.6）：每一条是否投影取决于目录与逐目标授予。
  capabilities: [
    DISPLAY_CAPABILITY.id,
    PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
    PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
  ],
  id: "board",
  page: { entry: BOARD_ENTRY },
  renderer: "page",
  scope: "app",
  slot: "app.mainView",
  title: "Board",
};

const PRIMARY_ENTRIES: UiEntry[] = [
  BOARD_PAGE,
  {
    capabilities: [DISPLAY_CAPABILITY.id],
    id: "native-board",
    renderer: "native",
    scope: "app",
    slot: "app.mainView",
    view: { type: "text", text: "native board" },
    fallback: { page: { entry: "native/index.html" }, renderer: "page" },
  },
  {
    capabilities: [DISPLAY_CAPABILITY.id],
    id: "workspace-board",
    page: { entry: "workspace/index.html" },
    renderer: "page",
    scope: "workspace",
    slot: "app.mainView",
  },
  {
    id: "undeclared",
    page: { entry: "bare/index.html" },
    renderer: "page",
    scope: "app",
    slot: "app.mainView",
    title: "Bare",
  },
  {
    capabilities: [DISPLAY_CAPABILITY.id],
    id: "settings",
    page: { entry: "settings/index.html" },
    renderer: "page",
    scope: "app",
    slot: "settings.tab",
    title: "Settings",
  },
];

const SECOND_ENTRIES: UiEntry[] = [
  {
    capabilities: [DISPLAY_CAPABILITY.id],
    id: "announcement",
    page: { entry: ANNOUNCEMENT_ENTRY },
    renderer: "page",
    scope: "app",
    slot: "app.mainView",
    title: "Announcement",
  },
];

const PRIMARY_FILES: Readonly<Record<string, string>> = {
  "app/app.css": BOARD_CSS,
  "app/app.js": BOARD_JS,
  "app/data.json": BOARD_JSON,
  "app/index.html": BOARD_HTML,
  "bare/index.html": "<!doctype html><title>bare</title>\n",
  "docs/notes.html": "<!doctype html><title>outside surface</title>\n",
  "index.html": "<!doctype html><title>root</title>\n",
  "native/index.html": "<!doctype html><title>native fallback</title>\n",
  "settings/index.html": "<!doctype html><title>settings</title>\n",
  "workspace/index.html": "<!doctype html><title>workspace</title>\n",
};

const SECOND_FILES: Readonly<Record<string, string>> = {
  "announce/index.html": ANNOUNCEMENT_HTML,
};

/** 页面实例与资源解析都要求「读取之后仍有交付价值」：这里把那一刻交回测试。 */
class RaceAuthority extends NativePluginRuntimeAuthority {
  afterRead?: () => Promise<void> | void;
  beforeAssemblyWait?: () => void;

  override waitForAssembly(): Promise<void> {
    this.beforeAssemblyWait?.();
    return super.waitForAssembly();
  }

  override async readAsset(input: NativePluginRuntimeAssetRequest): Promise<Uint8Array> {
    const bytes = await super.readAsset(input);
    // 副本字节已经读出来了：之后的撤权、关闭或换代都不得把在途字节交给页面。
    await this.afterRead?.();
    return bytes;
  }
}

interface Harness {
  authority: RaceAuthority;
  client: NativePluginPageClientInput;
  otherClient: NativePluginPageClientInput;
  instances: NativePluginPageInstances;
  otherWorkspacePath: string;
  pluginId: string;
  pluginStorage: string;
  secondPluginId: string;
  workspacePath: string;
  detach: () => void;
  regrant: (pluginId?: string, capabilities?: readonly UiCapability[]) => Promise<void>;
  revoke: (pluginId?: string) => Promise<void>;
  reattach: (generation: number) => void;
}

async function writeInstallTree(input: {
  entries: readonly UiEntry[];
  files: Readonly<Record<string, string>>;
  installPath: string;
  name: string;
}): Promise<void> {
  await mkdir(join(input.installPath, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(input.installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: {
        entries: input.entries.map((entry) => ({ ...entry, kind: "ui", version: 1 })),
        schemaVersion: 1,
      },
      name: input.name,
      userConfig: { region: { type: "string" }, token: { type: "string", sensitive: true } },
      version: "1.0.0",
    }),
  );
  for (const [relativePath, content] of Object.entries(input.files)) {
    const target = join(input.installPath, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function writeRecords(
  pluginStorage: string,
  records: readonly InstalledPluginRecord[],
): Promise<void> {
  await mkdir(pluginStorage, { recursive: true });
  await writeFile(
    join(pluginStorage, "installed_plugins.json"),
    JSON.stringify({ plugins: records, version: 1 }),
  );
}

async function writeWorkspaceConfig(input: {
  enabledPlugins: Record<string, boolean>;
  workspacePath: string;
}): Promise<void> {
  await mkdir(join(input.workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(input.workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: input.enabledPlugins } }),
  );
}

async function createHarness(root: string, local = false, extra: UiEntry[] = []): Promise<Harness> {
  const workspacePath = join(root, "workspace");
  const otherWorkspacePath = join(root, "workspace-other");
  const env = {
    HOME: join(root, "home"),
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: join(root, "home"),
    ZCODE_DESKTOP_HOME_DIR: join(root, "home"),
    ZCODE_STORAGE_DIR: join(root, "store"),
  };
  await Promise.all([
    mkdir(env.HOME, { recursive: true }),
    mkdir(env.PI_CODING_AGENT_DIR, { recursive: true }),
    mkdir(workspacePath, { recursive: true }),
    mkdir(otherWorkspacePath, { recursive: true }),
  ]);
  const pluginStorage = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
  const marketplace = local ? "picode-local" : MARKETPLACE;
  const pluginId = `${PLUGIN_NAME}@${marketplace}`;
  const secondPluginId = `${SECOND_PLUGIN_NAME}@${marketplace}`;
  const installPath = join(root, "installs", PLUGIN_NAME);
  const secondInstallPath = join(root, "installs", SECOND_PLUGIN_NAME);
  await Promise.all([
    writeInstallTree({
      entries: local ? PRIMARY_ENTRIES.filter(({ id }) => id === "settings" || id === "board") : [...PRIMARY_ENTRIES, ...extra],
      files: PRIMARY_FILES,
      installPath,
      name: PLUGIN_NAME,
    }),
    writeInstallTree({
      entries: SECOND_ENTRIES,
      files: SECOND_FILES,
      installPath: secondInstallPath,
      name: SECOND_PLUGIN_NAME,
    }),
  ]);
  const record = (
    id: string,
    name: string,
    path: string,
    generation: string,
  ): InstalledPluginRecord => ({
    id,
    installGeneration: generation,
    installPath: path,
    installedAt: new Date(0).toISOString(),
    marketplace,
    name,
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "1.0.0",
  });
  const records = (generation: string): InstalledPluginRecord[] => [
    record(pluginId, PLUGIN_NAME, installPath, generation),
    record(secondPluginId, SECOND_PLUGIN_NAME, secondInstallPath, generation),
  ];
  const installed = local
    ? (await installLocalPlugin({ path: installPath, storageRoot: pluginStorage })).installed
    : records("generation-1");
  if (!local) await writeRecords(pluginStorage, installed);
  // 工作区 A 启用两个插件；工作区 B 保持未启用，用来验证「未装配就不列出/不可打开」。
  await writeWorkspaceConfig({ enabledPlugins: Object.fromEntries(installed.map(({ id }) => [id, true])), workspacePath });
  await writeWorkspaceConfig({ enabledPlugins: {}, workspacePath: otherWorkspacePath });

  const authority = new RaceAuthority({
    env,
    logger: silentLogger as never,
    storageRoot: pluginStorage,
  });

  const regrant = async (targetPluginId = pluginId, capabilities: readonly UiCapability[] = [DISPLAY_CAPABILITY]) => {
    const current = installed.find((item) => item.id === targetPluginId);
    assert.ok(current, "expected an installed plugin record");
    const path = current.installPath;
    await grantPluginCapabilities({
      storageRoot: pluginStorage,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record: current,
        rootPath: path,
      },
      ui: {
        capabilities: [...capabilities],
        expectedInstallDigest: computePluginInstallDigest(path),
        expectedInstallIdentity: resolvePluginInstallIdentity(current),
        workspaceKey: workspacePath,
      },
    });
  };
  await regrant(pluginId);
  if (!local) await regrant(secondPluginId);
  await authority.prepare({ workspaceKey: workspacePath, workspacePath });
  await authority.prepare({ workspaceKey: otherWorkspacePath, workspacePath: otherWorkspacePath });
  const attach = (connectionAttachmentId: string, path: string, generation: number) =>
    authority.clientAttachments.attachClient({
      attachmentId: `${connectionAttachmentId}#${path}`,
      connectionGeneration: generation,
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: path,
    });
  attach("desktop-connection-1", workspacePath, 1);
  attach("desktop-connection-2", otherWorkspacePath, 1);
  const instances = new NativePluginPageInstances({ runtime: authority });

  return {
    authority,
    client: {
      connectionAttachmentId: "desktop-connection-1",
      connectionGeneration: 1,
      workspace: { workspacePath },
    },
    detach: () => {
      authority.clientAttachments.detachClient(`${"desktop-connection-1"}#${workspacePath}`, 1);
    },
    instances,
    otherClient: {
      connectionAttachmentId: "desktop-connection-2",
      connectionGeneration: 1,
      workspace: { workspacePath: otherWorkspacePath },
    },
    otherWorkspacePath,
    pluginId,
    pluginStorage,
    reattach: (generation) => {
      authority.clientAttachments.attachClient({
        attachmentId: `desktop-connection-1#${workspacePath}`,
        connectionGeneration: generation,
        kind: "desktop",
        profile: "desktop-continuous",
        workspaceKey: workspacePath,
      });
    },
    async regrant(targetPluginId, capabilities) {
      await regrant(targetPluginId ?? pluginId, capabilities);
    },
    async revoke(targetPluginId) {
      await revokePluginCapabilities({
        pluginId: targetPluginId ?? pluginId,
        storageRoot: pluginStorage,
        uiCapabilityIds: [DISPLAY_CAPABILITY.id],
        workspaceKey: workspacePath,
      });
    },
    secondPluginId,
    workspacePath,
  };
}

async function withHarness(run: (harness: Harness) => Promise<void>, local = false, extra: UiEntry[] = []): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-page-instances-"));
  let harness: Harness | undefined;
  try {
    harness = await createHarness(root, local, extra);
    await run(harness);
  } finally {
    harness?.instances.dispose();
    await harness?.authority.dispose();
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

async function openBoard(harness: Harness): Promise<NativePluginPageHandle> {
  const outcome = await harness.instances.open({
    ...harness.client,
    contributionId: "board",
    pluginId: harness.pluginId,
  });
  assert.equal(outcome.status, "opened", JSON.stringify(outcome));
  return (outcome as { instance: NativePluginPageHandle }).instance;
}

function read(
  harness: Harness,
  instance: Pick<NativePluginPageHandle, "instanceId" | "token">,
  relativePath: string,
) {
  return harness.instances.read({
    instanceId: instance.instanceId,
    relativePath,
    token: instance.token,
  });
}

function failureCode(outcome: { status: string; code?: unknown }): unknown {
  return outcome.status === "ok" || outcome.status === "listed" || outcome.status === "opened" || outcome.status === "closed"
    ? undefined
    : outcome.code;
}

test("lists page contributions including self-contained pages and granted capability pages", async () => {
  await withHarness(async (harness) => {
    const first = await harness.instances.list(harness.client);
    assert.equal(first.status, "listed", JSON.stringify(first));
    const pages = (first as { pages: Array<{ contributionId: string; pluginId: string; title: string }> })
      .pages;
    assert.deepEqual(
      pages.map((page) => `${page.pluginId}/${page.contributionId}`),
      [
        `${harness.secondPluginId}/announcement`,
        `${harness.pluginId}/board`,
        `${harness.pluginId}/settings`,
        `${harness.pluginId}/undeclared`,
      ],
    );
    assert.deepEqual(await harness.instances.list(harness.client), first);
    // 自通信页面不需 app.client.read 即可打开；声明了 app.client.read 的页面仍受撤权阻断。
    const bare = await harness.instances.open({
      ...harness.client,
      contributionId: "undeclared",
      pluginId: harness.pluginId,
    });
    assert.equal(bare.status, "opened");
    await harness.revoke();
    const afterRevokeBoard = await harness.instances.open({
      ...harness.client,
      contributionId: "board",
      pluginId: harness.pluginId,
    });
    assert.equal(failureCode(afterRevokeBoard), "plugin_page_instance_not_granted");
  });
});

test("does not list or open a plugin that is not assembled in the caller workspace", async () => {
  await withHarness(async (harness) => {
    assert.deepEqual(await harness.instances.list(harness.otherClient), {
      pages: [],
      status: "listed",
    });
    const outcome = await harness.instances.open({
      ...harness.otherClient,
      contributionId: "board",
      pluginId: harness.pluginId,
    });
    assert.equal(failureCode(outcome), "plugin_page_instance_unavailable");
  });
});

test("rejects page instance requests for a remote workspace", async () => {
  await withHarness(async (harness) => {
    const remote = {
      ...harness.client,
      workspace: { remoteSessionId: "remote-session-1", workspacePath: harness.workspacePath },
    };
    assert.equal(failureCode(await harness.instances.list(remote)), "plugin_page_instance_unsupported");
    assert.equal(
      failureCode(
        await harness.instances.open({ ...remote, contributionId: "board", pluginId: harness.pluginId }),
      ),
      "plugin_page_instance_unsupported",
    );
  });
});

test("queries only the page declaration and live authority without issuing or exercising capabilities", async t => {
  await withHarness(async h => {
    const self = await openBoard(h);
    const issue = t.mock.method(h.authority, "issueBinding");
    const prepare = t.mock.method(h.authority, "prepare");
    const query = (id: string, versions = [1]) => h.instances.queryApi({
      ...h.client, kind: "queryApi", instanceId: self.instanceId, query: { kind: "capability", id, versions },
    }).availability;
    assert.deepEqual(query("app.client.read", [2, 1]), { status: "available", version: 1 });
    assert.deepEqual(query("app.client.read", [2]), { status: "unsupported_version" });
    assert.deepEqual(query("session.read"), query("does.not.exist"));
    assert.deepEqual(query("session.read"), { status: "unknown" });
    assert.deepEqual(query(COPY_TEXT_CAPABILITY.id), { status: "not_granted", version: 1 });
    assert.equal(issue.mock.callCount(), 0);
    assert.equal(prepare.mock.callCount(), 0);
    await h.regrant(h.pluginId, [DISPLAY_CAPABILITY, COPY_TEXT_CAPABILITY]);
    const again = await openBoard(h);
    const request = { ...h.client, instanceId: again.instanceId, kind: "queryApi" as const,
      query: { kind: "capability" as const, id: COPY_TEXT_CAPABILITY.id, versions: [1] } };
    assert.deepEqual(h.instances.queryApi(request).availability, { status: "gesture_required", version: 1 });
    await h.revoke();
    assert.deepEqual(h.instances.recheckCopyText({ ...h.client, instanceId: again.instanceId }), { status: "copyTextRecheck", authorized: false });
    assert.equal(h.instances.queryApi(request).availability.status, "stale_binding");
    assert.equal(h.instances.queryApi({ ...request, workspace: { ...h.client.workspace, remoteSessionId: "ssh" } }).availability.status, "unsupported_route");
  });
});

test("checks the frozen session and actual producer for each panel, including a paired attachment", async () => {
  await withHarness(async h => {
    const release = h.authority.openSessionScope({ sessionId: "live", workspaceKey: h.workspacePath, workspacePath: h.workspacePath });
    const mobile = { ...h.client, connectionAttachmentId: "paired" };
    h.authority.clientAttachments.attachClient({ attachmentId: "paired#" + h.workspacePath, connectionGeneration: 1,
      kind: "mobile", profile: "web-remote-replayable", workspaceKey: h.workspacePath });
    const open = async (client: NativePluginPageClientInput, sessionId: string) => {
      const page = await h.instances.open({ ...client, pluginId: h.pluginId, contributionId: "status-page", sessionId });
      assert.equal(page.status, "opened");
      return page.instance.instanceId;
    };
    const live = await open(h.client, "live"), cold = await open(mobile, "cold");
    const query = (client: NativePluginPageClientInput, instanceId: string) => h.instances.queryApi({
      ...client, kind: "queryApi", instanceId, query: { kind: "event", id: "session.status.changed", versions: [1] },
    }).availability;
    assert.deepEqual(query(h.client, live), { status: "unsupported_route", version: 1 });
    assert.deepEqual(query(mobile, cold), { status: "missing_target", version: 1 });
    assert.deepEqual(query(h.client, cold), { status: "stale_binding" });
    // 同 ID 重载不会先释放旧 owner；原面板的工作区能力查询仍必须看到租约失效。
    const replaced = h.authority.openSessionScope({reason: "reload", sessionId: "live", workspaceKey: h.workspacePath, workspacePath: h.workspacePath});
    assert.deepEqual(h.instances.queryApi({...h.client, kind: "queryApi", instanceId: live,
      query: {kind: "capability", id: "app.client.read", versions: [1]}}).availability, {status: "stale_binding"});
    release?.();
    replaced?.();
    assert.deepEqual(query(h.client, live), { status: "stale_binding" });
    assert.deepEqual(query(mobile, cold), { status: "missing_target", version: 1 });
    assert.equal(h.authority.authority.readLease({ kind: "session", workspaceKey: h.workspacePath, sessionId: "cold" }), undefined);
  }, false, [{ id: "status-page", page: { entry: BOARD_ENTRY }, renderer: "page", scope: "session", slot: "workspace.sidePane.tab",
    subscriptions: ["session.status.changed"], capabilities: ["session.read"] }]);
});

test("separates session mounts without copying the assets or starting cold sessions", async () => {
  await withHarness(async ({ authority, instances, client, workspacePath, pluginId }) => {
    const open = async (sessionId?: string) => {
      const res = await instances.open({ ...client, pluginId, contributionId: "per-session", sessionId });
      assert.equal(res.status, "opened");
      return res.instance;
    };
    const a = await open("a"), b = await open("b"), legacy = await open();
    assert.notEqual(a.instanceId, b.instanceId);
    assert.notEqual(a.token, b.token);
    assert.equal(a.entry, b.entry);
    assert.notEqual(a.instanceId, legacy.instanceId);
    assert.equal((await open("b")).instanceId, b.instanceId);
    const aScope = { kind: "session" as const, workspaceKey: workspacePath, sessionId: "a" };
    assert.equal(authority.authority.readLease(aScope), undefined);
    assert.equal(instances.close({ ...client, instanceId: a.instanceId }).status, "closed");
    assert.equal((await open("b")).instanceId, b.instanceId);
    const read = await instances.read({ instanceId: b.instanceId, token: b.token, relativePath: b.entry });
    assert.equal(read.status, "ok");
  }, false, [{ id: "per-session", page: { entry: BOARD_ENTRY }, renderer: "page", scope: "session", slot: "workspace.sidePane.tab" }]);
});

test("opens an opaque per-instance handle and reuses it for the same contribution", async () => {
  await withHarness(async (harness) => {
    const board = await openBoard(harness);
    assert.equal(board.entry, BOARD_ENTRY);
    assert.match(board.token, /^[A-Za-z0-9_-]{43}$/u);
    assert.notEqual(board.token, board.instanceId);
    assert.ok(board.generation > 0);

    // 同一附件、工作区与贡献重复打开收口到同一个实例：令牌不因重新渲染而轮换。
    const again = await openBoard(harness);
    assert.equal(again.instanceId, board.instanceId);
    assert.equal(again.token, board.token);

    const announcement = await harness.instances.open({
      ...harness.client,
      contributionId: "announcement",
      pluginId: harness.secondPluginId,
    });
    assert.equal(announcement.status, "opened", JSON.stringify(announcement));
    const handle = (announcement as { instance: NativePluginPageHandle }).instance;
    assert.equal(handle.entry, ANNOUNCEMENT_ENTRY);
    assert.notEqual(handle.instanceId, board.instanceId);
    assert.notEqual(handle.token, board.token);

    // 非页面声明、跨工作区能力不合规声明不能打开；settings.tab 等统一面板槽位可打开。
    for (const contributionId of ["native-board", "workspace-board"]) {
      const outcome = await harness.instances.open({
        ...harness.client,
        contributionId,
        pluginId: harness.pluginId,
      });
      assert.equal(
        failureCode(outcome),
        "plugin_page_instance_unsupported",
        `${contributionId}: ${JSON.stringify(outcome)}`,
      );
    }
  });
});

test("serves declared page assets through the instance token only", async () => {
  await withHarness(async (harness) => {
    const board = await openBoard(harness);

    const html = await read(harness, board, BOARD_ENTRY);
    assert.equal(html.status, "ok", JSON.stringify(html));
    const htmlAsset = (html as { asset: { bytes: Uint8Array; contentLength: number; contentType: string } })
      .asset;
    assert.equal(Buffer.from(htmlAsset.bytes).toString("utf8"), BOARD_HTML);
    assert.equal(htmlAsset.contentLength, Buffer.byteLength(BOARD_HTML));
    assert.equal(htmlAsset.contentType, "text/html; charset=utf-8");

    const js = await read(harness, board, "app/app.js");
    assert.equal((js as { asset: { contentType: string } }).asset.contentType, "text/javascript; charset=utf-8");
    const css = await read(harness, board, "app/app.css");
    assert.equal((css as { asset: { contentType: string } }).asset.contentType, "text/css; charset=utf-8");
    const json = await read(harness, board, "app/data.json");
    assert.equal((json as { asset: { contentType: string } }).asset.contentType, "application/json; charset=utf-8");

    // 包外资源、越界路径、盘符路径、查询串、片段与绝对路径都是同一个拒绝。
    for (const relativePath of [
      "docs/notes.html",
      "index.html",
      "app/../../docs/notes.html",
      "C:/secret.html",
      "/app/index.html",
      "app/index.html?x=1",
      "app/index.html#hash",
    ]) {
      const denied = await read(harness, board, relativePath);
      assert.equal(failureCode(denied), "plugin_page_instance_denied", `${relativePath}`);
    }

    // 令牌与实例 ID 必须同时对上：别的实例的令牌不生效。
    const announcement = await harness.instances.open({
      ...harness.client,
      contributionId: "announcement",
      pluginId: harness.secondPluginId,
    });
    const other = (announcement as { instance: NativePluginPageHandle }).instance;
    assert.equal(
      failureCode(
        await harness.instances.read({
          instanceId: board.instanceId,
          relativePath: "announce/index.html",
          token: other.token,
        }),
      ),
      "plugin_page_instance_denied",
    );
    // 跨插件/跨贡献的包内路径也读不到：绑定只证明这一个贡献。
    assert.equal(failureCode(await read(harness, board, "announce/index.html")), "plugin_page_instance_denied");

    // 关闭之后同一令牌不再交付，令牌入口也不确认实例是否曾经存在。
    assert.deepEqual(
      harness.instances.close({ ...harness.client, instanceId: board.instanceId }),
      { status: "closed" },
    );
    assert.equal(failureCode(await read(harness, board, BOARD_ENTRY)), "plugin_page_instance_denied");
    assert.equal(
      failureCode(harness.instances.close({ ...harness.client, instanceId: board.instanceId })),
      "plugin_page_instance_detached",
    );
  });
});

test("keeps page instances on their own attachment and workspace", async () => {
  await withHarness(async (harness) => {
    const board = await openBoard(harness);

    // 另一条连接的附件：同样的实例 ID 也关不掉、读不到别人的页面。
    assert.equal(
      failureCode(harness.instances.close({ ...harness.otherClient, instanceId: board.instanceId })),
      "plugin_page_instance_detached",
    );
    assert.equal((await read(harness, board, BOARD_ENTRY)).status, "ok");
    // 另一工作区的目录里没有别人的页面。
    assert.deepEqual(await harness.instances.list(harness.otherClient), { pages: [], status: "listed" });

    // 连接代次必须仍是 Host 记录的活动值。
    for (const connectionGeneration of [2]) {
      const stale = { ...harness.client, connectionGeneration };
      assert.equal(failureCode(await harness.instances.list(stale)), "plugin_page_instance_detached");
      assert.equal(
        failureCode(
          await harness.instances.open({ ...stale, contributionId: "board", pluginId: harness.pluginId }),
        ),
        "plugin_page_instance_detached",
      );
      assert.equal(
        failureCode(harness.instances.close({ ...stale, instanceId: board.instanceId })),
        "plugin_page_instance_detached",
      );
    }

    // 调用方不能自带身份/路径字段：插件、贡献与入口只能来自 Host 的装配快照。
    for (const extra of [
      { entry: "docs/notes.html" },
      { binding: "binding:forged" },
      { workspaceKey: harness.otherWorkspacePath },
    ]) {
      const outcome = await harness.instances.open({
        ...harness.client,
        contributionId: "board",
        pluginId: harness.pluginId,
        ...extra,
      } as never);
      assert.equal(failureCode(outcome), "plugin_page_instance_invalid", JSON.stringify(extra));
    }
    assert.equal(
      failureCode(
        await harness.instances.read({
          instanceId: board.instanceId,
          pluginId: harness.pluginId,
          relativePath: BOARD_ENTRY,
          token: board.token,
        } as never),
      ),
      "plugin_page_instance_denied",
    );
  });
});

test("closes only the detached attachment's page instances and keeps other clients", async () => {
  await withHarness(async (harness) => {
    const board = await openBoard(harness);
    harness.detach();

    assert.equal(failureCode(await read(harness, board, BOARD_ENTRY)), "plugin_page_instance_denied");
    assert.equal(
      failureCode(harness.instances.close({ ...harness.client, instanceId: board.instanceId })),
      "plugin_page_instance_detached",
    );

    // 重新连接是一条新代次的附件：旧令牌仍然无效，新打开拿到新实例与新令牌。
    harness.reattach(2);
    assert.equal(failureCode(await read(harness, board, BOARD_ENTRY)), "plugin_page_instance_denied");
    const reopened = await harness.instances.open({
      ...harness.client,
      connectionGeneration: 2,
      contributionId: "board",
      pluginId: harness.pluginId,
    });
    assert.equal(reopened.status, "opened", JSON.stringify(reopened));
    const handle = (reopened as { instance: NativePluginPageHandle }).instance;
    assert.notEqual(handle.token, board.token);
    assert.equal((await read(harness, handle, BOARD_ENTRY)).status, "ok");
  });
});

test("drops every page instance when the host disposes", async () => {
  await withHarness(async (harness) => {
    const board = await openBoard(harness);
    await harness.authority.dispose();
    assert.equal(failureCode(await read(harness, board, BOARD_ENTRY)), "plugin_page_instance_denied");
    assert.equal(
      failureCode(
        await harness.instances.open({
          ...harness.client,
          contributionId: "board",
          pluginId: harness.pluginId,
        }),
      ),
      "plugin_page_instance_unavailable",
    );
  });
});

test("keeps app-scoped page instances across session close", async () => {
  await withHarness(async (harness) => {
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: "session-1",
      workspaceKey: harness.workspacePath,
      workspacePath: harness.workspacePath,
    });
    const board = await openBoard(harness);
    release?.();
    // 独立页面绑定 app 作用域：会话结束不回收它，附件换代才回收。
    assert.equal((await read(harness, board, BOARD_ENTRY)).status, "ok");
  });
});

test("revalidates the attachment after awaiting assembly", async () => {
  await withHarness(async (harness) => {
    harness.authority.beforeAssemblyWait = () => harness.detach();
    assert.equal(failureCode(await harness.instances.list(harness.client)), "plugin_page_instance_detached");
    assert.equal(
      failureCode(
        await harness.instances.open({
          ...harness.client,
          contributionId: "board",
          pluginId: harness.pluginId,
        }),
      ),
      "plugin_page_instance_detached",
    );
  });
});

test("does not deliver bytes when the display grant is revoked after the read", async () => {
  await withHarness(async (harness) => {
    const board = await openBoard(harness);
    harness.authority.afterRead = () => harness.revoke();
    assert.equal(failureCode(await read(harness, board, BOARD_ENTRY)), "plugin_page_instance_denied");
    harness.authority.afterRead = undefined;

    // 撤权只隐藏需要该授权的贡献；自通信页面与其余插件继续可见，旧实例不再交付字节。
    assert.deepEqual(await harness.instances.list(harness.client), {
      pages: [
        { contributionId: "announcement", pluginId: harness.secondPluginId, title: "Announcement" },
        { contributionId: "undeclared", pluginId: harness.pluginId, title: "Bare" },
      ],
      status: "listed",
    });
    assert.equal(
      failureCode(
        await harness.instances.open({
          ...harness.client,
          contributionId: "board",
          pluginId: harness.pluginId,
        }),
      ),
      "plugin_page_instance_not_granted",
    );
    assert.equal(failureCode(await read(harness, board, BOARD_ENTRY)), "plugin_page_instance_denied");
  });
});

test("revokes page instances when the assembled generation changes", async () => {
  await withHarness(async (harness) => {
    const board = await openBoard(harness);
    assert.equal((await read(harness, board, BOARD_ENTRY)).status, "ok");

    // 同一份安装重新装配：代次前进，冻结绑定的副本不再是当前代次。
    await harness.authority.invalidate();
    await harness.authority.prepare({
      workspaceKey: harness.workspacePath,
      workspacePath: harness.workspacePath,
    });
    assert.equal(failureCode(await read(harness, board, BOARD_ENTRY)), "plugin_page_instance_denied");

    const reopened = await harness.instances.open({
      ...harness.client,
      contributionId: "board",
      pluginId: harness.pluginId,
    });
    assert.equal(reopened.status, "opened", JSON.stringify(reopened));
    const handle = (reopened as { instance: NativePluginPageHandle }).instance;
    assert.notEqual(handle.instanceId, board.instanceId);
    assert.notEqual(handle.token, board.token);
    assert.ok(handle.generation > board.generation);
    assert.equal((await read(harness, handle, BOARD_ENTRY)).status, "ok");
  });
});

test("bounds the number of open page instances", async () => {
  await withHarness(async (harness) => {
    const bounded = new NativePluginPageInstances({
      limits: { maxInstances: 1 },
      runtime: harness.authority,
    });
    try {
      const open = (contributionId: string, pluginId: string) =>
        bounded.open({ ...harness.client, contributionId, pluginId });
      assert.equal((await open("board", harness.pluginId)).status, "opened");
      assert.equal(
        failureCode(await open("announcement", harness.secondPluginId)),
        "plugin_page_instance_limit",
      );
      // 已有实例不因额度满而失效。
      const again = await open("board", harness.pluginId);
      assert.equal(again.status, "opened", JSON.stringify(again));
    } finally {
      bounded.dispose();
    }
  });
});
test("answers the selection instance reader only for the live instance of this connection", async () => {
  await withHarness(async (harness) => {
    const board = await openBoard(harness);
    const query = {
      ...harness.client,
      instanceId: board.instanceId,
      pluginId: harness.pluginId,
      surface: "page" as const,
    };
    const identity = harness.instances.readSelectionInstance(query);
    assert.ok(identity, "a live page instance must answer its binding identity");
    assert.equal(identity.pluginId, harness.pluginId);
    assert.equal(identity.instanceId, board.instanceId);
    assert.equal(identity.surface, "page");
    // 身份只与 `NativePluginBinding` 同源：读回来的绑定与代次必须就是实例自己的那一份。
    const binding = harness.authority.authority.readBinding(identity.bindingId);
    assert.ok(binding, "the answered binding must still be issued");
    assert.equal(identity.bindingGeneration, binding.generation);

    // 句柄、插件 id 与渲染面都不是身份：任一项不符都读不到，也不确认别人的实例是否存在。
    assert.equal(
      harness.instances.readSelectionInstance({ ...query, instanceId: "page-instance-forged" }),
      undefined,
    );
    assert.equal(
      harness.instances.readSelectionInstance({ ...query, pluginId: harness.secondPluginId }),
      undefined,
    );
    assert.equal(
      harness.instances.readSelectionInstance({ ...query, surface: "section" }),
      undefined,
    );
    // 别的连接（另一个工作区）同样读不到这条连接的实例。
    assert.equal(
      harness.instances.readSelectionInstance({
        ...harness.otherClient,
        instanceId: board.instanceId,
        pluginId: harness.pluginId,
        surface: "page",
      }),
      undefined,
    );
    // 旧连接代次不是当前值：迟到的复核不能拿新连接的实例。
    assert.equal(
      harness.instances.readSelectionInstance({ ...query, connectionGeneration: 2 }),
      undefined,
    );

    // 实例关闭即释放绑定：读不到就是在回答「这条连接没有当前实例」。
    assert.equal(
      (await harness.instances.close({ ...harness.client, instanceId: board.instanceId })).status,
      "closed",
    );
    assert.equal(harness.instances.readSelectionInstance(query), undefined);
  });
});

test("rechecks copy-text for the current instance without changing it", async () => {
  await withHarness(async (harness) => {
    // 隔离其它平台意图，复核仍只取决于复制授权与页面实例。
    const acceptance = new NativePluginPageInstances({
      capabilitySupported: (id) => id === PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
      runtime: harness.authority,
    });
    const separateInstances = harness.instances;
    try {
      await harness.regrant(harness.pluginId, [DISPLAY_CAPABILITY, COPY_TEXT_CAPABILITY]);
      const page = await openWith(acceptance, harness.client, harness.pluginId, "board");
      const recheck = (
        target: NativePluginPageInstances,
        client = harness.client,
        instanceId = page.instanceId,
      ) => target.recheckCopyText({ ...client, instanceId });
      assert.deepEqual(page.scopedPlatformIntents, ["copy-text"]);

      // 目录可用、贡献自己声明且逐目标已授予：授权；同一查询重复两次给出同一答案（无缓存）。
      assert.deepEqual(recheck(acceptance), { authorized: true, status: "copyTextRecheck" });
      assert.deepEqual(recheck(acceptance), { authorized: true, status: "copyTextRecheck" });
      // 复核只读：实例仍然可读，令牌与代次都没有因此前进。
      assert.equal(
        (
          await acceptance.read({
            instanceId: page.instanceId,
            relativePath: BOARD_ENTRY,
            token: page.token,
          })
        ).status,
        "ok",
      );

      // 有授予也不能从另一实例注册表复核。
      assert.deepEqual(recheck(separateInstances), { authorized: false, status: "copyTextRecheck" });

      // 严格形状：多写一个身份、文本或不知道的字段就不再是这条只读操作。
      assert.equal(
        acceptance.recheckCopyText({
          ...harness.client,
          instanceId: page.instanceId,
          token: page.token,
        }).authorized,
        false,
      );
      assert.equal(
        acceptance.recheckCopyText({ ...harness.client, instanceId: page.instanceId, text: "hi" })
          .authorized,
        false,
      );

      // 连接代次、工作区、附件与实例都必须是当前值：任一项不符就不确认任何实例的存在。
      assert.equal(
        acceptance.recheckCopyText({
          ...harness.client,
          connectionGeneration: 2,
          instanceId: page.instanceId,
        }).authorized,
        false,
      );
      assert.equal(
        acceptance.recheckCopyText({
          ...harness.client,
          instanceId: page.instanceId,
          workspace: { workspacePath: harness.otherWorkspacePath },
        }).authorized,
        false,
      );
      assert.equal(recheck(acceptance, harness.otherClient).authorized, false);
      assert.equal(recheck(acceptance, harness.client, "page-missing").authorized, false);

      // 撤权：实例仍在，但逐目标授予不再成立。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY],
        workspaceKey: harness.workspacePath,
      });
      assert.equal(recheck(acceptance).authorized, false);

      // 装配换代（重装/更新）后旧实例的复核一律失败。
      await harness.regrant(harness.pluginId, [DISPLAY_CAPABILITY, COPY_TEXT_CAPABILITY]);
      await harness.authority.invalidate();
      await harness.authority.prepare({
        workspaceKey: harness.workspacePath,
        workspacePath: harness.workspacePath,
      });
      assert.equal(recheck(acceptance).authorized, false);

      // 关闭后：这条连接不再有可复核的复制实例。
      assert.equal(
        (await acceptance.close({ ...harness.client, instanceId: page.instanceId })).status,
        "closed",
      );
      assert.equal(recheck(acceptance).authorized, false);
    } finally {
      acceptance.dispose();
    }
  });
});

async function openWith(
  instances: NativePluginPageInstances,
  client: NativePluginPageClientInput,
  pluginId: string,
  contributionId: string,
): Promise<NativePluginPageHandle> {
  const outcome = await instances.open({ ...client, contributionId, pluginId });
  assert.equal(outcome.status, "opened", JSON.stringify(outcome));
  return (outcome as { instance: NativePluginPageHandle }).instance;
}

test("projects select-file only when that contribution declares it, the catalog allows it and it is granted", async () => {
  await withHarness(async (harness) => {
    const unavailable = new NativePluginPageInstances({
      capabilitySupported: () => false,
      runtime: harness.authority,
    });
    const published = new NativePluginPageInstances({ runtime: harness.authority });
    try {
      // 目录可用但未授予：不宣称任何选择能力。
      const ungranted = await openWith(published, harness.client, harness.pluginId, "board");
      assert.equal(ungranted.scopedPlatformIntents, undefined);

      await harness.regrant(harness.pluginId, [DISPLAY_CAPABILITY, SELECT_FILE_CAPABILITY]);
      const unsupported = await openWith(unavailable, harness.client, harness.pluginId, "board");
      assert.equal(unsupported.scopedPlatformIntents, undefined);
      const granted = await openWith(published, harness.client, harness.pluginId, "board");
      assert.deepEqual(granted.scopedPlatformIntents, ["select-file"]);
      // 同一注册表重复打开仍收口到同一个实例，投影不因重取而改变。
      const again = await openWith(published, harness.client, harness.pluginId, "board");
      assert.equal(again.instanceId, granted.instanceId);
      assert.deepEqual(again.scopedPlatformIntents, ["select-file"]);

      // 授予写在插件上，但公告贡献自己没有声明该能力：不投影。
      await harness.regrant(harness.secondPluginId, [DISPLAY_CAPABILITY, SELECT_FILE_CAPABILITY]);
      const undeclared = await openWith(
        published,
        harness.client,
        harness.secondPluginId,
        "announcement",
      );
      assert.equal(undeclared.scopedPlatformIntents, undefined);
    } finally {
      unavailable.dispose();
      published.dispose();
    }
  });
});

test("projects copy-text only when that contribution declares it, the catalog allows it and it is granted", async () => {
  await withHarness(async (harness) => {
    // 只宣告复制文本：投影与 select-file 互不隐含，各自的目录门也是分开的。
    const acceptance = new NativePluginPageInstances({
      capabilitySupported: (id) => id === PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY,
      runtime: harness.authority,
    });
    const both = new NativePluginPageInstances({
      capabilitySupported: (id) =>
        id === PLUGIN_UI_PLATFORM_COPY_TEXT_CAPABILITY ||
        id === PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
      runtime: harness.authority,
    });
    const published = new NativePluginPageInstances({ runtime: harness.authority });
    try {
      // 目录可用但未授予：不宣称任何复制能力。
      const ungranted = await openWith(acceptance, harness.client, harness.pluginId, "board");
      assert.equal(ungranted.scopedPlatformIntents, undefined);

      await harness.regrant(harness.pluginId, [DISPLAY_CAPABILITY, COPY_TEXT_CAPABILITY]);
      // 正式目录与同一贡献声明和授予同时成立时投影复制意图。
      const production = await openWith(published, harness.client, harness.pluginId, "board");
      assert.deepEqual(production.scopedPlatformIntents, ["copy-text"]);
      // 隔离验收构建：同一条贡献声明且逐目标已授予，才投影该意图。
      const granted = await openWith(acceptance, harness.client, harness.pluginId, "board");
      assert.deepEqual(granted.scopedPlatformIntents, ["copy-text"]);
      // 只授予复制时，选择能力仍不被宣告。
      const selectOnly = await openWith(both, harness.client, harness.pluginId, "board");
      assert.deepEqual(selectOnly.scopedPlatformIntents, ["copy-text"]);

      // 两条都授予：按固定顺序同时给出两个意图。
      await harness.regrant(harness.pluginId, [
        DISPLAY_CAPABILITY,
        COPY_TEXT_CAPABILITY,
        SELECT_FILE_CAPABILITY,
      ]);
      const bothIntents = await openWith(both, harness.client, harness.pluginId, "board");
      assert.deepEqual(bothIntents.scopedPlatformIntents, ["copy-text", "select-file"]);

      // 授予写在插件上，但公告贡献自己没有声明该能力：不投影。
      await harness.regrant(harness.secondPluginId, [DISPLAY_CAPABILITY, COPY_TEXT_CAPABILITY]);
      const undeclared = await openWith(
        acceptance,
        harness.client,
        harness.secondPluginId,
        "announcement",
      );
      assert.equal(undeclared.scopedPlatformIntents, undefined);
    } finally {
      acceptance.dispose();
      both.dispose();
      published.dispose();
    }
  });
});

test("rejects settings page listing and opening when explicitly disabled", async () => {
  await withHarness(async (harness) => {
    const gateway = createProtocolNativePluginPage(() => harness.authority, { settingsPageSupported: false });
    try {
      const target = { ...harness.client, installedPluginId: harness.pluginId };
      const generation = harness.authority.listAssembledContributions(harness.workspacePath)
        .find(({ pluginId }) => pluginId === harness.pluginId);
      assert.ok(generation);
      assert.equal(
        failureCode(await gateway.request({ ...target, kind: "listSettingsPages" })),
        "plugin_page_instance_unsupported",
      );
      assert.equal(failureCode(await gateway.request({
        ...target,
        kind: "openSettingsPage",
        viewId: generation.viewId,
        contributionId: "settings",
      })), "plugin_page_instance_unsupported");
    } finally {
      await gateway.dispose();
    }
  }, true);
});

test("settings page selection is confined to the installed detail, view and attachment", async () => {
  await withHarness(async (harness) => {
    const gateway = createProtocolNativePluginPage(() => harness.authority, { settingsPageSupported: true });
    try {
      const target = { ...harness.client, installedPluginId: harness.pluginId };
      const list = await gateway.request({ ...target, kind: "listSettingsPages" });
      assert.equal(list.status, "listedSettingsPages");
      if (list.status !== "listedSettingsPages") return;
      assert.deepEqual(list.pages.map(({ contributionId, pluginId }) => [contributionId, pluginId]), [
        ["settings", harness.pluginId],
      ]);
      const { viewId } = list.pages[0]!;
      const open = { ...target, kind: "openSettingsPage", viewId, contributionId: "settings" };
      assert.equal(failureCode(await gateway.request({ ...open, viewId: "old-view" })), "plugin_page_instance_stale");
      assert.equal(failureCode(await gateway.request({ ...open, contributionId: "board" })), "plugin_page_instance_unsupported");
      const opened = await gateway.request(open);
      assert.equal(opened.status, "openedSettingsPage");
      if (opened.status !== "openedSettingsPage") return;
      const { instance } = opened;
      assert.equal(instance.scopedPlatformIntents, undefined);
      const read = { kind: "read", instanceId: instance.instanceId, token: instance.token, relativePath: "settings/index.html" };
      assert.equal((await gateway.request(read)).status, "resource");
      assert.equal((await gateway.request({ ...read, relativePath: BOARD_ENTRY })).status, "error");
      const save = { ...harness.client, kind: "configureSettingsPage", instanceId: instance.instanceId, scope: "workspace", options: { region: "west" } };
      assert.equal((await gateway.request({ ...save, ...harness.otherClient })).status, "error");
      assert.equal((await gateway.request({ ...save, workspace: { ...harness.client.workspace, workspaceIdentity: "different" } })).status, "error");
      assert.equal((await gateway.request({ ...save, options: { undeclared: "value" } })).status, "error");
      assert.equal((await gateway.request({ ...save, options: { token: "synthetic" } })).status, "error");
      assert.deepEqual(await gateway.request({ ...save, options: { region: "west", token: "synthetic" }, credentialOptionKeys: ["token"] }), { status: "saved" });
      const configPath = join(harness.workspacePath, ".PiCode", "config.json");
      const savedConfig = await readFile(configPath, "utf8");
      assert.equal(JSON.parse(savedConfig).plugins.options[harness.pluginId].region, "west");
      assert.ok(!savedConfig.includes("synthetic"));
      const { resolve: releaseLock, promise: held } = Promise.withResolvers<void>();
      const { resolve: signalLocked, promise: locked } = Promise.withResolvers<void>();
      const holder = withPluginStorageLock(harness.pluginStorage, async () => {
        signalLocked();
        await held;
      });
      await locked;
      const lateSave = gateway.request({ ...save, options: { region: "late" } });
      try {
        assert.equal((await gateway.request({ ...harness.client, kind: "close", instanceId: instance.instanceId })).status, "closed");
      } finally {
        releaseLock();
        await holder;
      }
      assert.equal((await lateSave).status, "error");
      assert.equal(await readFile(configPath, "utf8"), savedConfig);
      assert.equal((await gateway.request(read)).status, "error");
      assert.equal((await gateway.request(save)).status, "error");
      await harness.revoke();
      assert.equal((await gateway.request(open)).status, "error");
    } finally {
      await gateway.dispose();
    }
  }, true);
});
