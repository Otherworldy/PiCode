/**
 * 静态原生会话面板（bootstrap 侧）验收：真实安装记录 + 真实 UII 授权库存 + 真实私有安装视图。
 *
 * 覆盖 `docs/specs/picode-native-plugin-host-api.md` 的「静态原生会话面板」：
 * - 只有已启用、来源受信、授予 `session.panel.view` 且声明该能力的静态 `session.panel`
 *   原生贡献可被列出与打开；桌面与手机附件走同一套校验；
 * - 动作声明 ID 只用于渲染禁用状态：授权只覆盖 `session.panel.view`，不授予任何动作权限；
 * - 未登记附件、远端工作区、无活动会话租约、撤权、旧连接代次与旧安装代次一律不可打开；
 * - 未声明该能力的贡献不进入列表；声明 `runner` 却没声明 `session.panel.run` 的条目同样不接受；
 * - 声明了执行能力的 runner 面板照常展示（是否可执行由 `native-plugin-panel-runner.test.ts` 覆盖）；
 * - 列表按插件与贡献 ID 确定性排序（含两份独立安装）并受上限约束，打开的 viewJson 超过协议上限时整体拒绝。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel.test.ts`
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
  PLUGIN_UI_LIMITS,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type PluginUiCapabilityGrantRequest,
} from "@picode/contracts";
import { workspaceKey } from "@picode/pi-host";
import { NATIVE_PLUGIN_PANEL_LIMIT, zcodeNativePluginPanelWatermarkSchema } from "@picode/shared";
import { attachmentIdFor } from "./native-plugin-attachment.js";
import {
  createProtocolNativePluginPanel,
  type NativePluginPanelOutcome,
} from "./native-plugin-panel.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import type { NativePluginStoredSessionResolver } from "./native-plugin-stored-session.js";

const WORKSPACE_IDENTITY = "D:/work/panel-session";
const SESSION_ID = "session-panel";
const PLUGIN_NAME = "panel-demo";
const MARKETPLACE = "fixture-market";
const PANEL_CAPABILITY = { id: "session.panel.view", scope: "session", version: 1 } as const;
const WRITE_CAPABILITY = { id: "session.input", scope: "session", version: 1 } as const;
const PANEL_ID = "summary";
const NO_DECLARATION_ID = "notes";
const RUNNER_ID = "live";
/** 已存会话：本 Host 从未打开过它（没有 owner 租约）。 */
const STORED_SESSION_ID = "session-stored";
/** 声明 `runner` 且拿到了 `session.panel.run` 的贡献：活会话可执行，存储会话只展示。 */
const GRANTED_RUNNER_ID = "live-granted";
const GRANTED_RUNNER_ENTRY = {
  actions: [
    {
      access: "write",
      gesture: true,
      id: "run",
      requires: ["session.panel.run"],
      title: "Run",
    },
  ],
  capabilities: ["session.panel.view", "session.panel.run"],
  id: GRANTED_RUNNER_ID,
  kind: "ui",
  renderer: "native",
  runner: "ui/panel.mjs",
  scope: "session",
  slot: "session.panel",
  title: "Live",
  version: 1,
  view: { text: GRANTED_RUNNER_ID, type: "text" },
} as const;

/** 会话状态胶囊的两个扩展点：同能力、同作用域，只是挂载位置不同。 */
const CAPSULE_ENTRY_ID = "capsule-entry";
const CAPSULE_BODY_ID = "capsule-body";
/**
 * 入口用 `bodyContributionId` 显式指向正文：贡献 ID 在插件内唯一，入口不能拿自己的 ID
 * 当正文目标（见 docs/specs/picode-native-plugin-session-capsule.md）。
 */
const CAPSULE_ENTRY = {
  actions: [],
  bodyContributionId: CAPSULE_BODY_ID,
  capabilities: [PANEL_CAPABILITY.id],
  id: CAPSULE_ENTRY_ID,
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.capsule.entry",
  title: "Capsule entry",
  version: 1,
  view: { text: CAPSULE_ENTRY_ID, type: "text" },
} as const;
const CAPSULE_BODY = {
  actions: [],
  capabilities: [PANEL_CAPABILITY.id],
  id: CAPSULE_BODY_ID,
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.capsule.body",
  title: "Capsule body",
  version: 1,
  view: { text: CAPSULE_BODY_ID, type: "text" },
} as const;
/**
 * 胶囊展开后自动显示的独立区块：同一胶囊面板、同一份授权，只是第三个挂载点。
 * 它不需要 `bodyContributionId` 绑定，也不能被当成入口或正文。
 */
const CAPSULE_SECTION_ID = "capsule-section";
const CAPSULE_SECTION = {
  actions: [],
  capabilities: [PANEL_CAPABILITY.id],
  id: CAPSULE_SECTION_ID,
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.capsule.section",
  title: "Capsule section",
  version: 1,
  view: { text: CAPSULE_SECTION_ID, type: "text" },
} as const;

/**
 * 会话页头与输入工具栏的入口组（见 docs/specs/picode-native-plugin-session-header-composer.md）：
 * 与胶囊、侧栏面板同能力同作用域，只是挂载位置不同。
 */
const HEADER_ENTRY_ID = "header-entry";
const HEADER_ENTRY = {
  actions: [],
  capabilities: [PANEL_CAPABILITY.id],
  id: HEADER_ENTRY_ID,
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.header",
  title: "Header entry",
  version: 1,
  view: { text: HEADER_ENTRY_ID, type: "text" },
} as const;
const COMPOSER_TOOLBAR_ENTRY_ID = "composer-toolbar-entry";
const COMPOSER_TOOLBAR_ENTRY = {
  actions: [],
  capabilities: [PANEL_CAPABILITY.id],
  id: COMPOSER_TOOLBAR_ENTRY_ID,
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.composer.toolbar",
  title: "Composer toolbar entry",
  version: 1,
  view: { text: COMPOSER_TOOLBAR_ENTRY_ID, type: "text" },
} as const;

/**
 * 会话消息操作栏（`session.message.actions`）：只接受静态贡献。
 * 手势冻结的消息身份由 Host 证明（`verifySessionMessage`），声明 `runner` 的条目在本扩展点上
 * 既不列举也不能打开——本切片没有把选中消息交给 runner 的契约
 * （见 docs/specs/picode-native-plugin-session-message-actions.md）。
 */
const MESSAGE_ACTION_ID = "message-action";
const MESSAGE_ACTION = {
  actions: [],
  capabilities: [PANEL_CAPABILITY.id],
  id: MESSAGE_ACTION_ID,
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.message.actions",
  title: "Message action",
  version: 1,
  view: { text: MESSAGE_ACTION_ID, type: "text" },
} as const;
const MESSAGE_ACTION_RUNNER_ID = "message-action-runner";
const MESSAGE_ACTION_RUNNER = {
  actions: [
    {
      access: "write",
      gesture: true,
      id: "run",
      requires: [PANEL_CAPABILITY.id, "session.panel.run"],
      title: "Run",
    },
  ],
  capabilities: [PANEL_CAPABILITY.id, "session.panel.run"],
  id: MESSAGE_ACTION_RUNNER_ID,
  kind: "ui",
  renderer: "native",
  runner: "ui/panel.mjs",
  scope: "session",
  slot: "session.message.actions",
  title: "Message action runner",
  version: 1,
  view: { text: MESSAGE_ACTION_RUNNER_ID, type: "text" },
} as const;
/** 校验口回答的行为：`unverified` 表示这条消息不属于本会话。 */
type MessageProbe = { status: "verified"; messageId: string } | { status: "unverified"; messageId: string };

/**
 * 工具附页（`session.tool.detail`）：同样只接受静态贡献。冻结的（消息，工具调用）由 Host
 * 用消息归属证明与工具元数据投影复合证明
 * （见 docs/specs/picode-native-plugin-session-tool-detail.md）。
 */
const TOOL_DETAIL_ID = "tool-detail";
const TOOL_DETAIL = {
  actions: [],
  capabilities: [PANEL_CAPABILITY.id],
  id: TOOL_DETAIL_ID,
  kind: "ui",
  renderer: "native",
  scope: "session",
  slot: "session.tool.detail",
  title: "Tool detail",
  version: 1,
  view: { text: TOOL_DETAIL_ID, type: "text" },
} as const;
const TOOL_DETAIL_RUNNER_ID = "tool-detail-runner";
const TOOL_DETAIL_RUNNER = {
  actions: [
    {
      access: "write",
      gesture: true,
      id: "run",
      requires: [PANEL_CAPABILITY.id, "session.panel.run"],
      title: "Run",
    },
  ],
  capabilities: [PANEL_CAPABILITY.id, "session.panel.run"],
  id: TOOL_DETAIL_RUNNER_ID,
  kind: "ui",
  renderer: "native",
  runner: "ui/panel.mjs",
  scope: "session",
  slot: "session.tool.detail",
  title: "Tool detail runner",
  version: 1,
  view: { text: TOOL_DETAIL_RUNNER_ID, type: "text" },
} as const;
type ToolProbe = (
  input: { messageId: string; sessionId: string; toolCallId: string; workspaceKey: string },
) => Promise<
  { status: "verified"; messageId: string; toolCallId: string } | { status: "unverified" }
>;

/** 第二份独立安装：另一个插件 ID 与安装目录，用来验证跨插件的列举顺序。 */
const SECOND_PLUGIN_NAME = "aaa-panel-demo";
const SECOND_MARKETPLACE = "fixture-market-aaa";
const SECOND_PLUGIN_ID = `${SECOND_PLUGIN_NAME}@${SECOND_MARKETPLACE}`;
/** 声明顺序与排序结果相反：顺序只看插件 ID 与贡献 ID，与清单声明顺序无关。 */
const SECOND_PANEL_IDS = ["zeta", "alpha"] as const;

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
  panel: ReturnType<typeof createProtocolNativePluginPanel>;
  pluginId: string;
  pluginStorage: string;
  workspacePath: string;
}

interface HarnessOptions {
  extraEntries?: readonly Record<string, unknown>[];
  /** 存储会话只读作用域解析；缺省时无活会话仍然不可展示（既有行为）。 */
  readStoredSession?: NativePluginStoredSessionResolver;
  /** 失效观察的停等窗口；用例取短窗口，靠确定性事件而不是长时间等待。 */
  observationHoldMs?: number;
  scheduleObservationDeadline?: (run: () => void) => () => void;
  /** 选中消息归属证明口；缺省时消息操作栏不可打开。 */
  verifySessionMessage?: (
    input: { messageId: string; sessionId: string; workspaceKey: string },
  ) => Promise<{ status: "verified"; messageId: string } | { status: "unverified" }>;
  /** 选中工具调用归属证明口；缺省时工具附页不可打开。 */
  verifySessionTool?: ToolProbe;
  /** 同一附件的观察上限；缺省用共享协议的默认值。 */
  observationMaxPerAttachment?: number;
  view?: Record<string, unknown>;
}

/** 一份原生视图；`rows` / `items` 用来构造接近协议上限的声明树。 */
function nativeView(id: string): Record<string, unknown> {
  return { text: id, type: "text" };
}

/** 真实安装树：一个静态会话面板、一个未声明能力的静态面板、一个 runner 面板。 */
async function writeInstallTree(input: {
  installPath: string;
  extraEntries?: readonly Record<string, unknown>[];
  view?: Record<string, unknown>;
}): Promise<void> {
  await mkdir(join(input.installPath, ".picode-plugin"), { recursive: true });
  const entries = [
    {
      actions: [
        { access: "read", id: "refresh", requires: [], title: "Refresh" },
        { access: "write", id: "reset", requires: [WRITE_CAPABILITY.id], title: "Reset" },
      ],
      capabilities: [PANEL_CAPABILITY.id, WRITE_CAPABILITY.id],
      id: PANEL_ID,
      kind: "ui",
      renderer: "native",
      scope: "session",
      slot: "session.panel",
      title: "Session summary",
      version: 1,
      view: input.view ?? nativeView(PANEL_ID),
    },
    {
      capabilities: [],
      id: NO_DECLARATION_ID,
      kind: "ui",
      renderer: "native",
      scope: "session",
      slot: "session.panel",
      title: "Notes",
      version: 1,
      view: nativeView(NO_DECLARATION_ID),
    },
    {
      capabilities: [PANEL_CAPABILITY.id],
      id: RUNNER_ID,
      kind: "ui",
      renderer: "native",
      runner: "ui/panel.mjs",
      scope: "session",
      slot: "session.panel",
      title: "Live",
      version: 1,
      view: nativeView(RUNNER_ID),
    },
    ...(input.extraEntries ?? []),
  ];
  await writeFile(
    join(input.installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: { entries, schemaVersion: 1 },
      name: PLUGIN_NAME,
      version: "1.0.0",
    }),
  );
}

async function writeWorkspaceConfig(workspacePath: string, pluginId: string): Promise<void> {
  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
  );
}

async function writeRecords(pluginStorage: string, records: readonly InstalledPluginRecord[]) {
  await mkdir(pluginStorage, { recursive: true });
  await writeFile(
    join(pluginStorage, "installed_plugins.json"),
    JSON.stringify({ plugins: records, version: 1 }),
  );
}

/**
 * 追加第二份独立安装：另一份安装目录与另一条安装记录，并在工作区配置里同时启用。
 * 记录排在既有一份之后，因此装配顺序与期望的列举顺序相反。
 */
async function installSecondPlugin(
  harness: Harness,
): Promise<{ installPath: string; record: InstalledPluginRecord }> {
  const installPath = join(dirname(harness.installPath), SECOND_PLUGIN_NAME);
  await mkdir(join(installPath, ".picode-plugin"), { recursive: true });
  await writeFile(
    join(installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: {
        entries: SECOND_PANEL_IDS.map((id) => ({
          capabilities: [PANEL_CAPABILITY.id],
          id,
          kind: "ui",
          renderer: "native",
          scope: "session",
          slot: "session.panel",
          title: `Panel ${id}`,
          version: 1,
          view: nativeView(id),
        })),
        schemaVersion: 1,
      },
      name: SECOND_PLUGIN_NAME,
      version: "2.0.0",
    }),
  );
  const record: InstalledPluginRecord = {
    id: SECOND_PLUGIN_ID,
    installGeneration: "generation-1",
    installPath,
    installedAt: new Date(0).toISOString(),
    marketplace: SECOND_MARKETPLACE,
    name: SECOND_PLUGIN_NAME,
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "2.0.0",
  };
  const records = [...listInstalledPluginRecords(harness.pluginStorage), record];
  await writeRecords(harness.pluginStorage, records);
  await writeFile(
    join(harness.workspacePath, ".PiCode", "config.json"),
    JSON.stringify({
      plugins: {
        enabledPlugins: Object.fromEntries(records.map((entry) => [entry.id, true])),
      },
    }),
  );
  return { installPath, record };
}

async function createHarness(root: string, options: HarnessOptions = {}): Promise<Harness> {
  const workspacePath = join(root, "workspace");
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
  await writeInstallTree({
    ...(options.extraEntries ? { extraEntries: options.extraEntries } : {}),
    ...(options.view ? { view: options.view } : {}),
    installPath,
  });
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
  ]);
  const authority = new NativePluginRuntimeAuthority({
    env,
    logger: silentLogger as never,
    storageRoot: pluginStorage,
  });
  return {
    authority,
    installPath,
    panel: createProtocolNativePluginPanel(
      () => authority,
      undefined,
      undefined,
      options.readStoredSession,
      undefined,
      undefined,
      undefined,
      {
        holdMs: options.observationHoldMs ?? 50,
        ...(options.scheduleObservationDeadline
          ? { scheduleDeadline: options.scheduleObservationDeadline }
          : {}),
        ...(options.observationMaxPerAttachment === undefined
          ? {}
          : { maxPerAttachment: options.observationMaxPerAttachment }),
      },
      options.verifySessionMessage,
      undefined,
      options.verifySessionTool,
    ),
    pluginId,
    pluginStorage,
    workspacePath,
  };
}

/** 只授予某一份安装的 UI 能力：不写任何 kind 级授权，证明面板授权独立于旧能力族。 */
async function grantPanelViewFor(
  harness: Harness,
  install: { installPath: string; record: InstalledPluginRecord },
  workspaceKeyValue = workspaceKey(WORKSPACE_IDENTITY, harness.workspacePath),
) {
  return grantPluginCapabilities({
    storageRoot: harness.pluginStorage,
    target: {
      officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
      record: install.record,
      rootPath: install.installPath,
    },
    ui: {
      capabilities: [PANEL_CAPABILITY as PluginUiCapabilityGrantRequest],
      expectedInstallDigest: computePluginInstallDigest(install.installPath),
      expectedInstallIdentity: resolvePluginInstallIdentity(install.record),
      workspaceKey: workspaceKeyValue,
    },
  });
}

async function grantPanelView(
  harness: Harness,
  workspaceKeyValue = workspaceKey(WORKSPACE_IDENTITY, harness.workspacePath),
) {
  const [record] = listInstalledPluginRecords(harness.pluginStorage);
  assert.ok(record, "expected an installed plugin record");
  return grantPanelViewFor(
    harness,
    { installPath: harness.installPath, record },
    workspaceKeyValue,
  );
}

function workspaceRef(harness: Harness) {
  return {
    workspaceIdentity: WORKSPACE_IDENTITY,
    workspaceKey: workspaceKey(WORKSPACE_IDENTITY, harness.workspacePath),
    workspacePath: harness.workspacePath,
  };
}

/** 存储会话解析结果里的实际路径：面板只把它当证明，这里不做任何读盘。 */
function harnessStorePath(workspaceKey: string): string {
  return join("store", "pi-host-sessions", Buffer.from(workspaceKey).toString("base64url"));
}

/** 面板请求与存储会话解析用同一个 Host 派生 key：两处都只认这一份作用域。 */
function sessionScope(ref: { workspaceKey: string }, sessionId: string) {
  return { kind: "session" as const, sessionId, workspaceKey: ref.workspaceKey };
}

/** 只登记附件与工作区装配、不打开会话：这就是「本 Host 没有活会话」的已存会话状态。 */
async function attachStoredWorkspace(harness: Harness) {
  const ref = workspaceRef(harness);
  const attachmentId = attachmentIdFor("host-port-1", ref);
  harness.authority.clientAttachments.attachClient({
    attachmentId,
    connectionGeneration: 1,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: ref.workspaceKey,
  });
  await harness.authority.prepare({
    workspaceKey: ref.workspaceKey,
    workspacePath: harness.workspacePath,
  });
  return { attachmentId, connectionId: "host-port-1", ref };
}

/** 桌面端口：附件与活动会话租约都按真实生命周期取得。 */
async function openDesktop(harness: Harness, input: { sessionId?: string } = {}) {
  const ref = workspaceRef(harness);
  harness.authority.openSessionScope({
    reason: "open",
    sessionId: input.sessionId ?? SESSION_ID,
    workspaceKey: ref.workspaceKey,
    workspacePath: harness.workspacePath,
  });
  await harness.authority.prepare({
    workspaceKey: ref.workspaceKey,
    workspacePath: harness.workspacePath,
  });
  const attachmentId = attachmentIdFor("host-port-1", ref);
  harness.authority.clientAttachments.attachClient({
    attachmentId,
    connectionGeneration: 1,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: ref.workspaceKey,
  });
  return { attachmentId, connectionId: "host-port-1", ref };
}

function frame(
  input: {
    connectionId: string;
    connectionGeneration?: number;
    operation: Record<string, unknown>;
  },
  ref: { workspacePath: string; workspaceIdentity?: string; workspaceKey: string },
  sessionId = SESSION_ID,
) {
  return {
    attachmentId: input.connectionId,
    connectionGeneration: input.connectionGeneration ?? 1,
    operation: input.operation,
    sessionId,
    workspace: ref,
  };
}

function expectOk(outcome: NativePluginPanelOutcome) {
  assert.equal(outcome.status, "ok", JSON.stringify(outcome));
  assert.ok(outcome.status === "ok");
  return outcome.result;
}

function expectError(outcome: NativePluginPanelOutcome, code: string) {
  assert.equal(outcome.status, "error", JSON.stringify(outcome));
  assert.ok(outcome.status === "error");
  assert.equal(outcome.code, code);
}

async function withHarness(
  run: (harness: Harness) => Promise<void>,
  options: HarnessOptions = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-panel-"));
  try {
    await run(await createHarness(root, options));
  } finally {
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

test("discovery waits for the active session's current assembly and rejects a closed port", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const ref = workspaceRef(harness);
    const attach = (id: string) =>
      harness.authority.clientAttachments.attachClient({
        attachmentId: attachmentIdFor(id, ref),
        connectionGeneration: 1,
        kind: "desktop",
        profile: "desktop-continuous",
        workspaceKey: ref.workspaceKey,
      });
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: SESSION_ID,
      workspaceKey: ref.workspaceKey,
      workspacePath: harness.workspacePath,
    });
    attach("remaining-port");
    const list = (id: string) =>
      harness.panel.request(frame({ connectionId: id, operation: { kind: "list" } }, ref));
    const valid = list("remaining-port");
    attach("closing-port");
    const closed = list("closing-port");
    harness.authority.clientAttachments.detachClient(attachmentIdFor("closing-port", ref), 1);
    try {
      const result = expectOk(await valid);
      assert.ok(
        result.status === "listed" &&
          result.panels.some((panel) => panel.contributionId === PANEL_ID),
      );
      expectError(await closed, "plugin_capability_detached");
    } finally {
      release?.();
      await harness.authority.dispose();
    }
  });
});

test("lists and opens the granted static session panel for desktop and mobile attachments", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const desktop = await openDesktop(harness);

    const listed = expectOk(
      await harness.panel.request(
        frame({ connectionId: desktop.connectionId, operation: { kind: "list" } }, desktop.ref),
      ),
    );
    assert.deepEqual(listed, {
      panels: [
        {
          contributionId: PANEL_ID,
          pluginId: harness.pluginId,
          slot: "session.panel",
          title: "Session summary",
        },
      ],
      status: "listed",
    });

    const opened = expectOk(
      await harness.panel.request(
        frame(
          {
            connectionId: desktop.connectionId,
            operation: { kind: "open", contributionId: PANEL_ID, pluginId: harness.pluginId },
          },
          desktop.ref,
        ),
      ),
    );
    assert.equal(opened.status, "opened");
    assert.ok(opened.status === "opened");
    assert.deepEqual(JSON.parse(opened.panel.viewJson), nativeView(PANEL_ID));
    // 动作声明 ID 只用于渲染禁用状态：快照不授予任何动作权限，也不返回会话内容。
    assert.deepEqual(opened.panel.actionIds, ["refresh", "reset"]);
    assert.equal(JSON.stringify(opened).includes("session content"), false);

    // 配对手机走可恢复链路，但仍是同一份受信附件与授权校验。
    const mobileAttachmentId = attachmentIdFor("host-port-mobile", desktop.ref);
    harness.authority.clientAttachments.attachClient({
      attachmentId: mobileAttachmentId,
      connectionGeneration: 1,
      kind: "mobile",
      profile: "web-remote-replayable",
      workspaceKey: desktop.ref.workspaceKey,
    });
    const mobile = expectOk(
      await harness.panel.request(
        frame(
          {
            connectionId: "host-port-mobile",
            operation: { kind: "open", contributionId: PANEL_ID, pluginId: harness.pluginId },
          },
          desktop.ref,
        ),
      ),
    );
    assert.ok(mobile.status === "opened");
    assert.deepEqual(JSON.parse(mobile.panel.viewJson), nativeView(PANEL_ID));

    // 只授予 session.panel.view 不会派生 session.read 或任何动作权限。
    assert.equal(
      harness.authority.read({
        attachmentWorkspaceKey: desktop.ref.workspaceKey,
        pluginId: harness.pluginId,
        target: { family: "capability", id: "session.read", version: 1 },
        workspaceKey: desktop.ref.workspaceKey,
      })?.granted,
      false,
    );
  });
});

test("selects capsule extensions by slot without widening the panel grant", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const request = (operation: Record<string, unknown>) =>
        harness.panel.request(
          frame({ connectionId: desktop.connectionId, operation }, desktop.ref),
        );

      // 缺省（不带选择器）仍裁决 session.panel：胶囊贡献不混进侧栏列表。
      assert.deepEqual(expectOk(await request({ kind: "list" })), {
        panels: [
          {
            contributionId: PANEL_ID,
            pluginId: harness.pluginId,
            slot: "session.panel",
            title: "Session summary",
          },
        ],
        status: "listed",
      });
      // 显式选择器只返回该扩展点的贡献，并逐项回报 slot。
      // 入口项带 Host 派生的正文绑定：本体是自己的 ID，正文目标是清单声明的另一个 ID。
      assert.deepEqual(expectOk(await request({ kind: "list", slot: "session.capsule.entry" })), {
        panels: [
          {
            bodyContributionId: CAPSULE_BODY_ID,
            contributionId: CAPSULE_ENTRY_ID,
            pluginId: harness.pluginId,
            slot: "session.capsule.entry",
            title: "Capsule entry",
          },
        ],
        status: "listed",
      });

      const opened = expectOk(
        await request({
          contributionId: CAPSULE_BODY_ID,
          kind: "open",
          pluginId: harness.pluginId,
          slot: "session.capsule.body",
        }),
      );
      assert.ok(opened.status === "opened");
      assert.equal(opened.panel.slot, "session.capsule.body");
      assert.deepEqual(JSON.parse(opened.panel.viewJson), { text: CAPSULE_BODY_ID, type: "text" });

      // 打开只在本扩展点内裁决：胶囊贡献不当侧栏面板交付，侧栏面板也不进胶囊。
      expectError(
        await request({
          contributionId: CAPSULE_BODY_ID,
          kind: "open",
          pluginId: harness.pluginId,
          slot: "session.panel",
        }),
        "plugin_capability_unsupported",
      );
      expectError(
        await request({
          contributionId: PANEL_ID,
          kind: "open",
          pluginId: harness.pluginId,
          slot: "session.capsule.body",
        }),
        "plugin_capability_unsupported",
      );

      // 展开后自动显示的独立区块：同一份授权、另一个扩展点，不需要入口到正文的绑定。
      assert.deepEqual(expectOk(await request({ kind: "list", slot: "session.capsule.section" })), {
        panels: [
          {
            contributionId: CAPSULE_SECTION_ID,
            pluginId: harness.pluginId,
            slot: "session.capsule.section",
            title: "Capsule section",
          },
        ],
        status: "listed",
      });
      const openedSection = expectOk(
        await request({
          contributionId: CAPSULE_SECTION_ID,
          kind: "open",
          pluginId: harness.pluginId,
          slot: "session.capsule.section",
        }),
      );
      assert.ok(openedSection.status === "opened");
      assert.equal(openedSection.panel.slot, "session.capsule.section");
      assert.deepEqual(JSON.parse(openedSection.panel.viewJson), {
        text: CAPSULE_SECTION_ID,
        type: "text",
      });
      // 展开区块不借用入口或正文的扩展点，也仍然只能按提供的 slot 打开。
      for (const slot of ["session.capsule.body", "session.capsule.entry", "session.panel"]) {
        expectError(
          await request({
            contributionId: CAPSULE_SECTION_ID,
            kind: "open",
            pluginId: harness.pluginId,
            slot,
          }),
          "plugin_capability_unsupported",
        );
      }

      // 选择器不放宽授权：同一份 session.panel.view 撤销后，胶囊列举与打开同样失效。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [PANEL_CAPABILITY.id],
        workspaceKey: desktop.ref.workspaceKey,
      });
      assert.deepEqual(expectOk(await request({ kind: "list", slot: "session.capsule.entry" })), {
        panels: [],
        status: "listed",
      });
      assert.deepEqual(
        expectOk(await request({ kind: "list", slot: "session.capsule.section" })),
        { panels: [], status: "listed" },
      );
      expectError(
        await request({
          contributionId: CAPSULE_ENTRY_ID,
          kind: "open",
          pluginId: harness.pluginId,
          slot: "session.capsule.entry",
        }),
        "plugin_capability_revoked",
      );
      expectError(
        await request({
          contributionId: CAPSULE_SECTION_ID,
          kind: "open",
          pluginId: harness.pluginId,
          slot: "session.capsule.section",
        }),
        "plugin_capability_revoked",
      );
    },
    { extraEntries: [CAPSULE_ENTRY, CAPSULE_BODY, CAPSULE_SECTION] },
  );
});

/**
 * 会话页头与输入工具栏的入口组（见 docs/specs/picode-native-plugin-session-header-composer.md）。
 * 两个扩展点与胶囊、侧栏面板同能力同作用域：选择器只决定挂载位置，不放宽授权。
 */
test("mounts session header and composer toolbar entries by slot", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const request = (operation: Record<string, unknown>) =>
        harness.panel.request(
          frame({ connectionId: desktop.connectionId, operation }, desktop.ref),
        );

      // 缺省仍只裁决 session.panel：新挂载点不混进侧栏列表。
      assert.deepEqual(expectOk(await request({ kind: "list" })), {
        panels: [
          {
            contributionId: PANEL_ID,
            pluginId: harness.pluginId,
            slot: "session.panel",
            title: "Session summary",
          },
        ],
        status: "listed",
      });
      const mounts = [
        { contributionId: HEADER_ENTRY_ID, slot: "session.header", title: "Header entry" },
        {
          contributionId: COMPOSER_TOOLBAR_ENTRY_ID,
          slot: "session.composer.toolbar",
          title: "Composer toolbar entry",
        },
      ] as const;
      for (const mount of mounts) {
        assert.deepEqual(expectOk(await request({ kind: "list", slot: mount.slot })), {
          panels: [
            {
              contributionId: mount.contributionId,
              pluginId: harness.pluginId,
              slot: mount.slot,
              title: mount.title,
            },
          ],
          status: "listed",
        });
        const opened = expectOk(
          await request({
            contributionId: mount.contributionId,
            kind: "open",
            pluginId: harness.pluginId,
            slot: mount.slot,
          }),
        );
        assert.ok(opened.status === "opened");
        assert.equal(opened.panel.slot, mount.slot);
        assert.deepEqual(JSON.parse(opened.panel.viewJson), {
          text: mount.contributionId,
          type: "text",
        });
        // 同一贡献不能在另一个扩展点打开：挂载位置只按请求的 slot 裁决。
        const otherSlot = mounts.find((entry) => entry.slot !== mount.slot)?.slot;
        expectError(
          await request({
            contributionId: mount.contributionId,
            kind: "open",
            pluginId: harness.pluginId,
            slot: otherSlot,
          }),
          "plugin_capability_unsupported",
        );
      }

      // 选择器不放宽授权：同一份 session.panel.view 撤销后两处列举与打开都失效。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [PANEL_CAPABILITY.id],
        workspaceKey: desktop.ref.workspaceKey,
      });
      for (const mount of mounts) {
        assert.deepEqual(expectOk(await request({ kind: "list", slot: mount.slot })), {
          panels: [],
          status: "listed",
        });
        expectError(
          await request({
            contributionId: mount.contributionId,
            kind: "open",
            pluginId: harness.pluginId,
            slot: mount.slot,
          }),
          "plugin_capability_revoked",
        );
      }
    },
    { extraEntries: [HEADER_ENTRY, COMPOSER_TOOLBAR_ENTRY] },
  );
});

/**
 * 会话消息操作栏（2.1）：列表是会话级的，打开必须带手势冻结的 `messageId`，并由 Host 用
 * 自己派生的（会话，工作区，消息）重新证明归属。插件侧没有入口，声明 `runner` 的条目在
 * 这个扩展点上既不列举也不能打开。
 */
test("opens a message action only for a message this session proves", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const request = (operation: Record<string, unknown>) =>
        harness.panel.request(
          frame({ connectionId: desktop.connectionId, operation }, desktop.ref),
        );

      // 列举不需要消息身份，也不把声明 runner 的条目算作候选。
      assert.deepEqual(expectOk(await request({ kind: "list", slot: "session.message.actions" })), {
        panels: [
          {
            contributionId: MESSAGE_ACTION_ID,
            pluginId: harness.pluginId,
            slot: "session.message.actions",
            title: "Message action",
          },
        ],
        status: "listed",
      });

      const opened = expectOk(
        await request({
          contributionId: MESSAGE_ACTION_ID,
          kind: "open",
          messageId: "entry-1",
          pluginId: harness.pluginId,
          slot: "session.message.actions",
        }),
      );
      assert.ok(opened.status === "opened");
      assert.equal(opened.panel.slot, "session.message.actions");
      // 只展示：没有执行实例，也没有动作授权子集。
      assert.equal(opened.panel.runner, undefined);
      assert.deepEqual(JSON.parse(opened.panel.viewJson), {
        text: MESSAGE_ACTION_ID,
        type: "text",
      });

      // 不属于本会话的消息：不交付任何快照。
      expectError(
        await request({
          contributionId: MESSAGE_ACTION_ID,
          kind: "open",
          messageId: "entry-other",
          pluginId: harness.pluginId,
          slot: "session.message.actions",
        }),
        "plugin_capability_target_unverified",
      );
      // 消息身份缺失、或把消息选择器带到别的扩展点：严格帧直接拒绝。
      for (const operation of [
        {
          contributionId: MESSAGE_ACTION_ID,
          kind: "open",
          pluginId: harness.pluginId,
          slot: "session.message.actions",
        },
        {
          contributionId: PANEL_ID,
          kind: "open",
          messageId: "entry-1",
          pluginId: harness.pluginId,
          slot: "session.panel",
        },
      ]) {
        expectError(await request(operation), "plugin_capability_invalid");
      }
      // 声明 runner 的条目即使消息已证明也不能打开：本扩展点不接受执行贡献。
      expectError(
        await request({
          contributionId: MESSAGE_ACTION_RUNNER_ID,
          kind: "open",
          messageId: "entry-1",
          pluginId: harness.pluginId,
          slot: "session.message.actions",
        }),
        "plugin_capability_unsupported",
      );
      // 同一份 session.panel.view 撤销后列举与打开一起失效，证明不绕过授权。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [PANEL_CAPABILITY.id],
        workspaceKey: desktop.ref.workspaceKey,
      });
      assert.deepEqual(expectOk(await request({ kind: "list", slot: "session.message.actions" })), {
        panels: [],
        status: "listed",
      });
      expectError(
        await request({
          contributionId: MESSAGE_ACTION_ID,
          kind: "open",
          messageId: "entry-1",
          pluginId: harness.pluginId,
          slot: "session.message.actions",
        }),
        "plugin_capability_revoked",
      );
    },
    {
      extraEntries: [MESSAGE_ACTION, MESSAGE_ACTION_RUNNER],
      verifySessionMessage: async ({ messageId }) =>
        messageId === "entry-1"
          ? { messageId, status: "verified" as const }
          : { status: "unverified" as const },
    },
  );
});

test("refuses the message action surface without a proof port or with a failing read", async () => {
  const cases: Array<{
    code: string;
    verifySessionMessage?: HarnessOptions["verifySessionMessage"];
  }> = [
    // 没接证明口：缺读口与未授权同义，不降级成"不证明就交付"。
    { code: "plugin_capability_unavailable" },
    // 读失败不当成"没有这条消息"，但也不向客户端交付快照。
    {
      code: "plugin_capability_unavailable",
      verifySessionMessage: async () => {
        throw new Error("transcript unavailable");
      },
    },
    // 证明失败：这条消息不属于本会话。
    {
      code: "plugin_capability_target_unverified",
      verifySessionMessage: async () => ({ status: "unverified" as const }),
    },
  ];
  for (const testCase of cases) {
    const { verifySessionMessage } = testCase;
    await withHarness(
      async (harness) => {
        await grantPanelView(harness);
        const desktop = await openDesktop(harness);
        // 列举只回答"本会话有哪些消息操作贡献"，不需要证明，因此照旧可用。
        assert.equal(
          expectOk(
            await harness.panel.request(
              frame(
                {
                  connectionId: desktop.connectionId,
                  operation: { kind: "list", slot: "session.message.actions" },
                },
                desktop.ref,
              ),
            ),
          ).status,
          "listed",
        );
        expectError(
          await harness.panel.request(
            frame(
              {
                connectionId: desktop.connectionId,
                operation: {
                  contributionId: MESSAGE_ACTION_ID,
                  kind: "open",
                  messageId: "entry-1",
                  pluginId: harness.pluginId,
                  slot: "session.message.actions",
                },
              },
              desktop.ref,
            ),
          ),
          testCase.code,
        );
      },
      {
        extraEntries: [MESSAGE_ACTION],
        ...(verifySessionMessage ? { verifySessionMessage } : {}),
      },
    );
  }
});

/**
 * 工具附页（2.1）：打开必须同时带手势冻结的 `messageId` 与 `toolCallId`，Host 用消息归属
 * 证明与工具元数据投影复合证明。声明 `runner` 的条目在该扩展点上既不列举也不能打开。
 */
test("opens a tool detail only for a tool call this session proves", async () => {
  const verifySessionTool: ToolProbe = async ({ messageId, toolCallId }) =>
    messageId === "entry-1" && toolCallId === "tool-1"
      ? { messageId, status: "verified", toolCallId }
      : { status: "unverified" };
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const request = (operation: Record<string, unknown>) =>
        harness.panel.request(
          frame({ connectionId: desktop.connectionId, operation }, desktop.ref),
        );

      // 列举不需要目标选择器，也不把声明 runner 的条目算作候选。
      assert.deepEqual(expectOk(await request({ kind: "list", slot: "session.tool.detail" })), {
        panels: [
          {
            contributionId: TOOL_DETAIL_ID,
            pluginId: harness.pluginId,
            slot: "session.tool.detail",
            title: "Tool detail",
          },
        ],
        status: "listed",
      });

      const opened = expectOk(
        await request({
          contributionId: TOOL_DETAIL_ID,
          kind: "open",
          messageId: "entry-1",
          pluginId: harness.pluginId,
          slot: "session.tool.detail",
          toolCallId: "tool-1",
        }),
      );
      assert.ok(opened.status === "opened");
      assert.equal(opened.panel.slot, "session.tool.detail");
      // 只展示：没有执行实例，也没有动作授权子集。
      assert.equal(opened.panel.runner, undefined);
      assert.deepEqual(JSON.parse(opened.panel.viewJson), { text: TOOL_DETAIL_ID, type: "text" });

      // 别的工具调用、别的消息，或把工具选择器带到消息操作栏：都不交付快照。
      for (const operation of [
        {
          contributionId: TOOL_DETAIL_ID,
          kind: "open",
          messageId: "entry-1",
          pluginId: harness.pluginId,
          slot: "session.tool.detail",
          toolCallId: "tool-other",
        },
        {
          contributionId: TOOL_DETAIL_ID,
          kind: "open",
          messageId: "entry-other",
          pluginId: harness.pluginId,
          slot: "session.tool.detail",
          toolCallId: "tool-1",
        },
      ]) {
        expectError(await request(operation), "plugin_capability_target_unverified");
      }

      // 声明 runner 的条目即使目标已证明也不能打开：本扩展点不接受执行贡献。
      expectError(
        await request({
          contributionId: TOOL_DETAIL_RUNNER_ID,
          kind: "open",
          messageId: "entry-1",
          pluginId: harness.pluginId,
          slot: "session.tool.detail",
          toolCallId: "tool-1",
        }),
        "plugin_capability_unsupported",
      );
      // 同一份 session.panel.view 撤销后列举与打开一起失效。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [PANEL_CAPABILITY.id],
        workspaceKey: desktop.ref.workspaceKey,
      });
      assert.deepEqual(expectOk(await request({ kind: "list", slot: "session.tool.detail" })), {
        panels: [],
        status: "listed",
      });
      expectError(
        await request({
          contributionId: TOOL_DETAIL_ID,
          kind: "open",
          messageId: "entry-1",
          pluginId: harness.pluginId,
          slot: "session.tool.detail",
          toolCallId: "tool-1",
        }),
        "plugin_capability_revoked",
      );
    },
    {
      extraEntries: [TOOL_DETAIL, TOOL_DETAIL_RUNNER],
      verifySessionTool,
    },
  );
});

test("refuses the tool detail surface without a proof port or with a failing read", async () => {
  const cases: Array<{
    code: string;
    verifySessionMessage?: HarnessOptions["verifySessionMessage"];
    verifySessionTool?: HarnessOptions["verifySessionTool"];
  }> = [
    // 没接复合证明口：消息证明口不能单独打开工具附页。
    {
      code: "plugin_capability_unavailable",
      verifySessionMessage: async ({ messageId }) => ({ messageId, status: "verified" as const }),
    },
    // 读失败不当成"没有这次调用"，但也不向客户端交付快照。
    {
      code: "plugin_capability_unavailable",
      verifySessionTool: async () => {
        throw new Error("transcript unavailable");
      },
    },
    // 证明失败：这次工具调用不属于本会话的这条消息。
    {
      code: "plugin_capability_target_unverified",
      verifySessionTool: async () => ({ status: "unverified" as const }),
    },
    // 回执回错了身份：即使 status 是 verified 也不能改投别的目标。
    {
      code: "plugin_capability_target_unverified",
      verifySessionTool: async () => ({
        messageId: "entry-1",
        status: "verified" as const,
        toolCallId: "tool-other",
      }),
    },
  ];
  for (const testCase of cases) {
    const { verifySessionMessage, verifySessionTool } = testCase;
    await withHarness(
      async (harness) => {
        await grantPanelView(harness);
        const desktop = await openDesktop(harness);
        // 列举只回答"本会话有哪些工具附页贡献"，不需要证明，因此照旧可用。
        assert.equal(
          expectOk(
            await harness.panel.request(
              frame(
                {
                  connectionId: desktop.connectionId,
                  operation: { kind: "list", slot: "session.tool.detail" },
                },
                desktop.ref,
              ),
            ),
          ).status,
          "listed",
        );
        expectError(
          await harness.panel.request(
            frame(
              {
                connectionId: desktop.connectionId,
                operation: {
                  contributionId: TOOL_DETAIL_ID,
                  kind: "open",
                  messageId: "entry-1",
                  pluginId: harness.pluginId,
                  slot: "session.tool.detail",
                  toolCallId: "tool-1",
                },
              },
              desktop.ref,
            ),
          ),
          testCase.code,
        );
      },
      {
        extraEntries: [TOOL_DETAIL],
        ...(verifySessionMessage ? { verifySessionMessage } : {}),
        ...(verifySessionTool ? { verifySessionTool } : {}),
      },
    );
  }
});

/**
 * 胶囊入口 → 正文绑定的负向覆盖（见 docs/specs/picode-native-plugin-session-capsule.md）。
 * 入口与正文是两个不同的贡献 ID；入口只在正文确实可展示、且同属一份装配代次时才被列举。
 * 跨插件引用在清单校验阶段就无法解析（同一份清单 = 同一插件，见 SDK `parse.test.ts`），
 * 这里覆盖 Host 能观察到的那一层：未声明绑定、正文不可展示、目标缺失或错位、以及换代。
 */
test("lists a capsule entry only when its declared body is displayable", async () => {
  const entryList = async (harness: Harness) => {
    const desktop = await openDesktop(harness);
    return harness.panel.request(
      frame(
        {
          connectionId: desktop.connectionId,
          operation: { kind: "list", slot: "session.capsule.entry" },
        },
        desktop.ref,
      ),
    );
  };

  // 入口没有声明绑定：不列举，胶囊里不出现「点开是空的」入口。
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      assert.deepEqual(expectOk(await entryList(harness)), { panels: [], status: "listed" });
    },
    { extraEntries: [{ ...CAPSULE_ENTRY, bodyContributionId: undefined }, CAPSULE_BODY] },
  );

  // 正文存在但不声明 `session.panel.view`：不是可展示的正文，入口同样不列举。
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      assert.deepEqual(expectOk(await entryList(harness)), { panels: [], status: "listed" });
    },
    {
      extraEntries: [
        CAPSULE_ENTRY,
        { ...CAPSULE_BODY, capabilities: [], title: "Undisplayable body" },
      ],
    },
  );

  // 目标未声明（含指向另一个插件的贡献）：清单校验丢弃该入口。
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      assert.deepEqual(expectOk(await entryList(harness)), { panels: [], status: "listed" });
    },
    { extraEntries: [{ ...CAPSULE_ENTRY, bodyContributionId: "capsule-missing" }, CAPSULE_BODY] },
  );

  // 目标不是正文扩展点：清单校验丢弃该入口，侧栏面板不会被复用成正文。
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      assert.deepEqual(expectOk(await entryList(harness)), { panels: [], status: "listed" });
    },
    {
      extraEntries: [
        CAPSULE_ENTRY,
        { ...CAPSULE_BODY, id: CAPSULE_BODY_ID, slot: "session.panel", title: "Side panel" },
      ],
    },
  );

  // 安装代次换代后不交付旧快照：旧的入口到正文映射不会被当成当前事实。
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const listed = expectOk(
        await harness.panel.request(
          frame(
            {
              connectionId: desktop.connectionId,
              operation: { kind: "list", slot: "session.capsule.entry" },
            },
            desktop.ref,
          ),
        ),
      );
      assert.ok(listed.status === "listed");
      assert.equal(listed.panels.length, 1);
      assert.equal(listed.panels[0]?.bodyContributionId, CAPSULE_BODY_ID);

      const [record] = listInstalledPluginRecords(harness.pluginStorage);
      assert.ok(record);
      await writeRecords(harness.pluginStorage, [{ ...record, installGeneration: "generation-2" }]);
      // 授权绑定旧安装代次：换代后不再交付任何入口，也不把旧的入口到正文映射当当前事实。
      assert.deepEqual(
        expectOk(
          await harness.panel.request(
            frame(
              {
                connectionId: desktop.connectionId,
                operation: { kind: "list", slot: "session.capsule.entry" },
              },
              desktop.ref,
            ),
          ),
        ),
        { panels: [], status: "listed" },
      );
      expectError(
        await harness.panel.request(
          frame(
            {
              connectionId: desktop.connectionId,
              operation: {
                contributionId: CAPSULE_BODY_ID,
                kind: "open",
                pluginId: harness.pluginId,
                slot: "session.capsule.body",
              },
            },
            desktop.ref,
          ),
        ),
        "plugin_capability_stale_install",
      );
    },
    { extraEntries: [CAPSULE_ENTRY, CAPSULE_BODY] },
  );
});

test("rejects unregistered attachments, remote workspaces and stale connection generations", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const desktop = await openDesktop(harness);

    expectError(
      await harness.panel.request(
        frame({ connectionId: "host-port-unknown", operation: { kind: "list" } }, desktop.ref),
      ),
      "plugin_capability_detached",
    );

    expectError(
      await harness.panel.request(
        frame(
          { connectionId: desktop.connectionId, operation: { kind: "list" } },
          { ...desktop.ref, remoteSessionId: "remote-1" },
        ),
      ),
      "plugin_capability_unsupported",
    );

    // 同一附件重连换代：旧连接迟到的请求不交付旧快照。
    harness.authority.clientAttachments.attachClient({
      attachmentId: desktop.attachmentId,
      connectionGeneration: 2,
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: desktop.ref.workspaceKey,
    });
    expectError(
      await harness.panel.request(
        frame({ connectionId: desktop.connectionId, operation: { kind: "list" } }, desktop.ref),
      ),
      "plugin_capability_detached",
    );
    expectOk(
      await harness.panel.request(
        frame(
          {
            connectionId: desktop.connectionId,
            connectionGeneration: 2,
            operation: { kind: "list" },
          },
          desktop.ref,
        ),
      ),
    );

    // 工作区 key 不是 CLI 推导出的规范身份：按无效帧拒绝，不套用别的附件。
    expectError(
      await harness.panel.request(
        frame(
          {
            connectionId: desktop.connectionId,
            connectionGeneration: 2,
            operation: { kind: "list" },
          },
          { ...desktop.ref, workspaceKey: "D:/other" },
        ),
      ),
      "plugin_capability_invalid",
    );
  });
});

test("requires the active session owner lease and current grant", async () => {
  await withHarness(async (harness) => {
    const ref = workspaceRef(harness);
    // 只有附件、没有活动会话：面板不能借装配代次打开。
    const attachmentId = attachmentIdFor("host-port-1", ref);
    harness.authority.clientAttachments.attachClient({
      attachmentId,
      connectionGeneration: 1,
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: ref.workspaceKey,
    });
    await harness.authority.prepare({
      workspaceKey: ref.workspaceKey,
      workspacePath: harness.workspacePath,
    });
    expectError(
      await harness.panel.request(
        frame(
          {
            connectionId: "host-port-1",
            operation: { kind: "open", contributionId: PANEL_ID, pluginId: harness.pluginId },
          },
          ref,
        ),
      ),
      "plugin_capability_detached",
    );

    // 会话打开后同一附件可以读取。
    harness.authority.openSessionScope({
      reason: "open",
      sessionId: SESSION_ID,
      workspaceKey: ref.workspaceKey,
      workspacePath: harness.workspacePath,
    });
    const list = frame({ connectionId: "host-port-1", operation: { kind: "list" } }, ref);
    assert.deepEqual(expectOk(await harness.panel.request(list)), { panels: [], status: "listed" });

    // 活会话中首次获批：无需重载或重新装配，但下一次读取才发布授权后的声明。
    await grantPanelView(harness);
    const discovered = expectOk(await harness.panel.request(list));
    assert.equal(discovered.status, "listed");
    assert.equal(discovered.panels[0]?.contributionId, PANEL_ID);

    // 撤权立即生效，不需要重载会话。
    await revokePluginCapabilities({
      pluginId: harness.pluginId,
      storageRoot: harness.pluginStorage,
      uiCapabilityIds: [PANEL_CAPABILITY.id],
      workspaceKey: ref.workspaceKey,
    });
    expectError(
      await harness.panel.request(
        frame(
          {
            connectionId: "host-port-1",
            operation: { kind: "open", contributionId: PANEL_ID, pluginId: harness.pluginId },
          },
          ref,
        ),
      ),
      "plugin_capability_revoked",
    );
    assert.deepEqual(
      expectOk(
        await harness.panel.request(
          frame({ connectionId: "host-port-1", operation: { kind: "list" } }, ref),
        ),
      ),
      {
        panels: [],
        status: "listed",
      },
    );
  });
});

test("distinguishes a pending workspace grant from a revoked one", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness, "another-workspace");
    const desktop = await openDesktop(harness);
    expectError(
      await harness.panel.request(
        frame(
          {
            connectionId: desktop.connectionId,
            operation: { kind: "open", contributionId: PANEL_ID, pluginId: harness.pluginId },
          },
          desktop.ref,
        ),
      ),
      "plugin_capability_not_granted",
    );
  });
});

test("skips contributions without the view declaration or without the execution declaration", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const desktop = await openDesktop(harness);
    const listed = expectOk(
      await harness.panel.request(
        frame({ connectionId: desktop.connectionId, operation: { kind: "list" } }, desktop.ref),
      ),
    );
    assert.ok(listed.status === "listed");
    assert.deepEqual(
      listed.panels.map((panel) => panel.contributionId),
      [PANEL_ID],
    );

    for (const contributionId of [NO_DECLARATION_ID, RUNNER_ID]) {
      expectError(
        await harness.panel.request(
          frame(
            {
              connectionId: desktop.connectionId,
              operation: { kind: "open", contributionId, pluginId: harness.pluginId },
            },
            desktop.ref,
          ),
        ),
        "plugin_capability_unsupported",
      );
    }
  });
});

test("lists a runner panel for display but never dispatches it without the run grant", async () => {
  const runnerEntry = {
    actions: [
      {
        access: "write",
        gesture: true,
        id: "run",
        requires: ["session.panel.run"],
        title: "Run",
      },
    ],
    capabilities: [PANEL_CAPABILITY.id, "session.panel.run"],
    id: "live-granted",
    kind: "ui",
    renderer: "native",
    runner: "ui/panel.mjs",
    scope: "session",
    slot: "session.panel",
    title: "Live",
    version: 1,
    view: nativeView("live"),
  };
  await withHarness(
    async (harness) => {
      // 只授予展示能力：执行授权缺失时面板仍可展示，但没有任何实例句柄。
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const listed = expectOk(
        await harness.panel.request(
          frame({ connectionId: desktop.connectionId, operation: { kind: "list" } }, desktop.ref),
        ),
      );
      assert.ok(listed.status === "listed");
      assert.deepEqual(
        listed.panels.map((panel) => panel.contributionId),
        [PANEL_ID, "live-granted"].toSorted((left, right) => left.localeCompare(right)),
      );

      const opened = expectOk(
        await harness.panel.request(
          frame(
            {
              connectionId: desktop.connectionId,
              operation: {
                kind: "open",
                contributionId: "live-granted",
                pluginId: harness.pluginId,
              },
            },
            desktop.ref,
          ),
        ),
      );
      assert.ok(opened.status === "opened");
      assert.deepEqual(opened.panel.actionIds, ["run"]);
      assert.equal(JSON.stringify(opened.panel).includes("instanceId"), false);
    },
    { extraEntries: [runnerEntry] },
  );
});

test("retires the assembled generation when the persistent install changes", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const desktop = await openDesktop(harness);
    expectOk(
      await harness.panel.request(
        frame({ connectionId: desktop.connectionId, operation: { kind: "list" } }, desktop.ref),
      ),
    );

    // 安装实例换代（同内容重导入）：装配代次作废，旧快照不再交付。
    const [record] = listInstalledPluginRecords(harness.pluginStorage);
    assert.ok(record);
    await writeRecords(harness.pluginStorage, [{ ...record, installGeneration: "generation-2" }]);
    expectError(
      await harness.panel.request(
        frame(
          {
            connectionId: desktop.connectionId,
            operation: { kind: "open", contributionId: PANEL_ID, pluginId: harness.pluginId },
          },
          desktop.ref,
        ),
      ),
      "plugin_capability_unavailable",
    );
  });
});

test("returns a bounded deterministic list and refuses an oversized view", async () => {
  const extraEntries = Array.from({ length: NATIVE_PLUGIN_PANEL_LIMIT + 3 }, (_, index) => ({
    capabilities: [PANEL_CAPABILITY.id],
    id: `panel-${String(index).padStart(2, "0")}`,
    kind: "ui",
    renderer: "native",
    scope: "session",
    slot: "session.panel",
    title: `Panel ${index}`,
    version: 1,
    view: nativeView(`panel-${index}`),
  }));
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const listed = expectOk(
        await harness.panel.request(
          frame({ connectionId: desktop.connectionId, operation: { kind: "list" } }, desktop.ref),
        ),
      );
      assert.ok(listed.status === "listed");
      assert.equal(listed.panels.length, NATIVE_PLUGIN_PANEL_LIMIT);
      const ids = listed.panels.map((panel) => panel.contributionId);
      assert.deepEqual(
        ids,
        [...ids].sort((left, right) => left.localeCompare(right)),
      );
      // 同一份装配代的重复读取必须得到同样的顺序（不依赖 Map 遍历以外的状态）。
      assert.deepEqual(
        expectOk(
          await harness.panel.request(
            frame({ connectionId: desktop.connectionId, operation: { kind: "list" } }, desktop.ref),
          ),
        ),
        listed,
      );
    },
    { extraEntries },
  );

  // 最大节点数的声明树仍可能超过协议 256_000 字符上限：整体拒绝而不截断。
  const cell = "x".repeat(PLUGIN_UI_LIMITS.maxTextChars);
  const table = {
    columns: Array.from({ length: PLUGIN_UI_LIMITS.maxTableColumns }, () => cell),
    rows: Array.from({ length: PLUGIN_UI_LIMITS.maxTableRows }, () =>
      Array.from({ length: PLUGIN_UI_LIMITS.maxTableColumns }, () => cell),
    ),
    type: "table",
  };
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      expectError(
        await harness.panel.request(
          frame(
            {
              connectionId: desktop.connectionId,
              operation: { kind: "open", contributionId: PANEL_ID, pluginId: harness.pluginId },
            },
            desktop.ref,
          ),
        ),
        "plugin_capability_too_large",
      );
    },
    { view: { items: [table, table, table], type: "list" } },
  );
});

test("sorts two distinct installs by plugin then contribution, not by assembly or manifest order", async () => {
  await withHarness(async (harness) => {
    const second = await installSecondPlugin(harness);
    await grantPanelView(harness);
    await grantPanelViewFor(harness, second);
    const desktop = await openDesktop(harness);
    const list = async () =>
      expectOk(
        await harness.panel.request(
          frame({ connectionId: desktop.connectionId, operation: { kind: "list" } }, desktop.ref),
        ),
      );

    const listed = await list();
    // 跨插件按插件 ID、插件内按贡献 ID：与安装记录顺序和清单声明顺序都无关。
    assert.deepEqual(listed.panels, [
      {
        contributionId: "alpha",
        pluginId: SECOND_PLUGIN_ID,
        slot: "session.panel",
        title: "Panel alpha",
      },
      {
        contributionId: "zeta",
        pluginId: SECOND_PLUGIN_ID,
        slot: "session.panel",
        title: "Panel zeta",
      },
      {
        contributionId: PANEL_ID,
        pluginId: harness.pluginId,
        slot: "session.panel",
        title: "Session summary",
      },
    ]);
    // 同一装配代重复读取得到同一顺序。
    assert.deepEqual(await list(), listed);
  });
});

test("serves a read-only stored-session snapshot without an owner lease", async () => {
  const resolutions: string[] = [];
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const cold = await attachStoredWorkspace(harness);
      // 前提：本 Host 没有该会话的 owner 租约，也没有把附件变成活会话。
      assert.equal(
        harness.authority.authority.readLease(sessionScope(cold.ref, STORED_SESSION_ID)),
        undefined,
      );
      const request = (operation: Record<string, unknown>) =>
        harness.panel.request(
          frame({ connectionId: cold.connectionId, operation }, cold.ref, STORED_SESSION_ID),
        );

      const listed = expectOk(await request({ kind: "list" }));
      assert.ok(listed.status === "listed");
      // 列表口径与活会话相同：声明了展示能力的贡献都出现（含声明 runner 的那一个）。
      assert.deepEqual(
        listed.panels.map((panel) => panel.contributionId).toSorted(),
        [GRANTED_RUNNER_ID, PANEL_ID].toSorted(),
      );

      const opened = expectOk(
        await request({ contributionId: PANEL_ID, kind: "open", pluginId: harness.pluginId }),
      );
      assert.ok(opened.status === "opened");
      assert.deepEqual(JSON.parse(opened.panel.viewJson), nativeView(PANEL_ID));
      assert.deepEqual(opened.panel.actionIds, ["refresh", "reset"]);
      // 只读：没有实例句柄，因此渲染器拿不到任何可触发动作。
      assert.equal("runner" in opened.panel, false);

      const runnerOpened = expectOk(
        await request({
          contributionId: GRANTED_RUNNER_ID,
          kind: "open",
          pluginId: harness.pluginId,
        }),
      );
      assert.ok(runnerOpened.status === "opened");
      assert.deepEqual(runnerOpened.panel.actionIds, ["run"]);
      assert.equal("runner" in runnerOpened.panel, false);

      // 没有实例：invoke/close 一律 detached，不会启动 runner 子进程。
      expectError(
        await request({
          actionId: "run",
          commandId: "c-1",
          instanceId: "instance-1",
          kind: "invoke",
        }),
        "plugin_capability_detached",
      );
      expectError(
        await request({ instanceId: "instance-1", kind: "close" }),
        "plugin_capability_detached",
      );

      // 请求内作用域已归还：该会话仍然不是活会话，也没有留下可复用绑定。
      assert.equal(
        harness.authority.authority.readLease(sessionScope(cold.ref, STORED_SESSION_ID)),
        undefined,
      );
      assert.equal(resolutions.length, 3);
      for (const call of resolutions)
        assert.equal(call, `${cold.ref.workspaceKey}|${STORED_SESSION_ID}`);
    },
    {
      extraEntries: [GRANTED_RUNNER_ENTRY],
      readStoredSession: (input) => {
        resolutions.push(`${input.workspaceKey}|${input.sessionId}`);
        return Promise.resolve({
          scope: {
            sessionFile: join(harnessStorePath(input.workspaceKey), `${input.sessionId}.jsonl`),
            sessionId: input.sessionId,
            workspaceKey: input.workspaceKey,
            workspacePath: input.workspaceKey,
          },
          status: "verified",
        });
      },
    },
  );
});

/**
 * 胶囊展开区块只在真实展开的活会话里挂载：没有 owner 租约时既不交付，也不进入存储会话证明
 * （连「这个会话是否存在」都不确认）。其它扩展点的冷面板语义保持原样。
 */
test("refuses capsule sections without an owner lease before proving a stored session", async () => {
  const resolutions: string[] = [];
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const cold = await attachStoredWorkspace(harness);
      assert.equal(
        harness.authority.authority.readLease(sessionScope(cold.ref, STORED_SESSION_ID)),
        undefined,
      );
      const request = (operation: Record<string, unknown>) =>
        harness.panel.request(
          frame({ connectionId: cold.connectionId, operation }, cold.ref, STORED_SESSION_ID),
        );

      // 贡献本身装配完整且已授权：拒绝只来自「没有活会话租约」。
      expectError(
        await request({ kind: "list", slot: "session.capsule.section" }),
        "plugin_capability_detached",
      );
      expectError(
        await request({
          contributionId: CAPSULE_SECTION_ID,
          kind: "open",
          pluginId: harness.pluginId,
          slot: "session.capsule.section",
        }),
        "plugin_capability_detached",
      );
      // 两次请求都没有走到冷解析器。
      assert.deepEqual(resolutions, []);

      // 其它扩展点的冷面板语义不变：同一解析器仍能证明归属并交付只读快照。
      const listed = expectOk(await request({ kind: "list" }));
      assert.ok(listed.status === "listed");
      assert.deepEqual(
        listed.panels.map((panel) => panel.contributionId),
        [PANEL_ID],
      );
      const opened = expectOk(
        await request({ contributionId: PANEL_ID, kind: "open", pluginId: harness.pluginId }),
      );
      assert.ok(opened.status === "opened");
      assert.equal(opened.panel.slot, "session.panel");
      assert.equal(resolutions.length, 2);
    },
    {
      extraEntries: [CAPSULE_SECTION],
      readStoredSession: (input) => {
        resolutions.push(`${input.workspaceKey}|${input.sessionId}`);
        return Promise.resolve({
          scope: {
            sessionFile: join(harnessStorePath(input.workspaceKey), `${input.sessionId}.jsonl`),
            sessionId: input.sessionId,
            workspaceKey: input.workspaceKey,
            workspacePath: input.workspaceKey,
          },
          status: "verified",
        });
      },
    },
  );
});

test("refuses a stored-session snapshot unless the resolution matches this exact scope", async () => {
  // 解析器回答了「另一个会话已确认」：面板仍按本次目标复核，不放大到已验证的会话。
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const cold = await attachStoredWorkspace(harness);
      const request = (operation: Record<string, unknown>) =>
        harness.panel.request(
          frame({ connectionId: cold.connectionId, operation }, cold.ref, "session-other"),
        );
      expectError(await request({ kind: "list" }), "plugin_capability_detached");
      expectError(
        await request({ contributionId: PANEL_ID, kind: "open", pluginId: harness.pluginId }),
        "plugin_capability_detached",
      );
      assert.equal(
        harness.authority.authority.readLease(sessionScope(cold.ref, "session-other")),
        undefined,
      );
    },
    {
      readStoredSession: (input) =>
        Promise.resolve({
          scope: {
            sessionFile: join(harnessStorePath(input.workspaceKey), `${STORED_SESSION_ID}.jsonl`),
            sessionId: STORED_SESSION_ID,
            workspaceKey: input.workspaceKey,
            workspacePath: input.workspaceKey,
          },
          status: "verified",
        }),
    },
  );

  // 两个事实没有同时成立：没有视图，也不确认会话是否存在。
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const cold = await attachStoredWorkspace(harness);
      expectError(
        await harness.panel.request(
          frame(
            {
              connectionId: cold.connectionId,
              operation: { contributionId: PANEL_ID, kind: "open", pluginId: harness.pluginId },
            },
            cold.ref,
            STORED_SESSION_ID,
          ),
        ),
        "plugin_capability_detached",
      );
    },
    {
      readStoredSession: () =>
        Promise.resolve({ reason: "stored_session_metadata_conflict", status: "unverified" }),
    },
  );

  // 读失败不当成「没有会话」，也不把内部错误交给客户端。
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const cold = await attachStoredWorkspace(harness);
      expectError(
        await harness.panel.request(
          frame(
            { connectionId: cold.connectionId, operation: { kind: "list" } },
            cold.ref,
            STORED_SESSION_ID,
          ),
        ),
        "plugin_capability_unavailable",
      );
    },
    {
      readStoredSession: () => Promise.reject(new Error("EACCES")),
    },
  );
});

test("a stored-session read scope is request-only and never displaces the live owner", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const cold = await attachStoredWorkspace(harness);
    const scope = sessionScope(cold.ref, STORED_SESSION_ID);
    const issue = () =>
      harness.authority.issueBinding({
        attachmentId: cold.attachmentId,
        pluginId: harness.pluginId,
        scope,
        target: {
          family: "capability",
          id: PANEL_CAPABILITY.id,
          version: PANEL_CAPABILITY.version,
        },
      });

    // 没有活会话：作用域可以借给一次请求，produce 内能签发并复核绑定。
    let inside: ReturnType<typeof issue> | undefined;
    const produced = harness.authority.withStoredSessionReadScope(
      { sessionId: STORED_SESSION_ID, workspaceKey: cold.ref.workspaceKey },
      () => {
        inside = issue();
        harness.authority.authority.verifyBinding(inside);
        return "served";
      },
    );
    assert.equal(produced, "served");
    assert.ok(inside);
    // 请求结束即失效：绑定不能再复核，作用域上也没有残留租约。
    assert.equal(harness.authority.authority.readLease(scope), undefined);
    assert.throws(() => harness.authority.authority.verifyBinding(inside!), /owner lease/u);
    assert.equal(
      harness.authority.withStoredSessionReadScope(
        { sessionId: " ", workspaceKey: " " },
        () => "x",
      ),
      undefined,
    );

    // 活会话优先：已有 owner 时不借出、不换代，也不执行 produce。
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: STORED_SESSION_ID,
      workspaceKey: cold.ref.workspaceKey,
      workspacePath: harness.workspacePath,
    });
    const live = harness.authority.authority.readLease(scope);
    const liveBinding = issue();
    let called = false;
    assert.equal(
      harness.authority.withStoredSessionReadScope(
        { sessionId: STORED_SESSION_ID, workspaceKey: cold.ref.workspaceKey },
        () => {
          called = true;
          return "x";
        },
      ),
      undefined,
    );
    assert.equal(called, false);
    // 活会话的租约与绑定都还立着。
    assert.equal(harness.authority.authority.readLease(scope), live);
    harness.authority.authority.verifyBinding(liveBinding);
    release?.();
    await harness.authority.dispose();
    // Host 退出后不再借出。
    assert.equal(
      harness.authority.withStoredSessionReadScope(
        { sessionId: STORED_SESSION_ID, workspaceKey: cold.ref.workspaceKey },
        () => "x",
      ),
      undefined,
    );
  });
});

/**
 * 面板快照的失效观察（`observe` / `await`）：撤权、附件 detach、会话租约归还与 Host dispose
 * 都在停等窗口没有被推进时即时结算；窗口到期只是 `idle`；结算过的水位不能重放。
 * 停等窗口取短值，事件是确定性信号，不靠固定时长断言。
 */
function observationPorts(
  harness: Harness,
  input: { connectionId?: string; sessionId?: string } = {},
) {
  const ref = workspaceRef(harness);
  const request = (
    operation: Record<string, unknown>,
    connectionId = input.connectionId ?? "host-port-1",
    connectionGeneration = 1,
  ) =>
    harness.panel.request(
      frame(
        { connectionGeneration, connectionId, operation },
        ref,
        input.sessionId ?? SESSION_ID,
      ),
    );
  const observe = (connectionId?: string, extra: Record<string, unknown> = {}) =>
    request(
      { contributionId: PANEL_ID, kind: "observe", pluginId: harness.pluginId, ...extra },
      connectionId,
    );
  const park = (watermark: string, connectionId?: string, connectionGeneration?: number) =>
    request(
      {
        contributionId: PANEL_ID,
        kind: "await",
        pluginId: harness.pluginId,
        watermark,
      },
      connectionId,
      connectionGeneration,
    );
  /** 归还只带自己拿到的水位：不需要贡献选择器，也不需要重新裁决授权。 */
  const release = (watermark: string, connectionId?: string, connectionGeneration?: number) =>
    request({ kind: "release", watermark }, connectionId, connectionGeneration);
  return { observe, park, ref, release, request };
}

/**
 * 让停等请求真正挂起：只推进事件循环（微任务排空），不引入任何时长假设。
 * 停等窗口本身由事件或注入的短窗口推进，断言不看耗时。
 */
function flushPending(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function observedWatermark(outcome: NativePluginPanelOutcome): Promise<string> {
  const result = expectOk(outcome);
  assert.equal(result.status, "observed", JSON.stringify(result));
  assert.ok(result.status === "observed");
  // 水位是不透明编号：协议层只校验形状，不解析内容。
  assert.equal(zcodeNativePluginPanelWatermarkSchema.safeParse(result.watermark).success, true);
  return result.watermark;
}

test("observes a granted panel and settles the parked wait as soon as the grant is revoked", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const desktop = await openDesktop(harness);
    const ports = observationPorts(harness, { connectionId: desktop.connectionId });
    const watermark = await observedWatermark(await ports.observe());
    // 同一视图重复 observe 复用同一水位，不泄漏第二份观察。
    assert.deepEqual(expectOk(await ports.observe()), { status: "observed", watermark });

    const parked = ports.park(watermark);
    await flushPending();
    // 真实撤权路径：管理面持久化成形状撤销后，结算运行期 owner（两件事都不碰观察本身）。
    await revokePluginCapabilities({
      pluginId: harness.pluginId,
      storageRoot: harness.pluginStorage,
      uiCapabilityIds: [PANEL_CAPABILITY.id],
      workspaceKey: desktop.ref.workspaceKey,
    });
    await harness.authority.revalidateRevokedGrants(harness.pluginId, harness.pluginStorage);
    assert.deepEqual(expectOk(await parked), { status: "invalidated" });

    // 撤权后重新观察不成立：客户端必须先走 open 的授权复核。
    expectError(await ports.observe(), "plugin_capability_revoked");
  });
});

test("releases a static panel's own watermark on close without touching other attachments", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const mobileAttachmentId = attachmentIdFor("host-port-mobile", desktop.ref);
      harness.authority.clientAttachments.attachClient({
        attachmentId: mobileAttachmentId,
        connectionGeneration: 1,
        kind: "mobile",
        profile: "web-remote-replayable",
        workspaceKey: desktop.ref.workspaceKey,
      });
      const desktopPort = observationPorts(harness, { connectionId: desktop.connectionId });
      const mobilePort = observationPorts(harness, { connectionId: "host-port-mobile" });
      const desktopWatermark = await observedWatermark(await desktopPort.observe());
      const mobileWatermark = await observedWatermark(await mobilePort.observe());

      // 静态面板没有 runner 实例，卸载时只按自己的水位归还。
      assert.deepEqual(expectOk(await desktopPort.release(desktopWatermark)), {
        status: "closed",
      });
      // 归还过的水位已退休：再停等是 `closed`，重复归还仍是同一个幂等终态。
      assert.deepEqual(expectOk(await desktopPort.park(desktopWatermark)), { status: "closed" });
      assert.deepEqual(expectOk(await desktopPort.release(desktopWatermark)), {
        status: "closed",
      });

      // 别的附件拿这个水位归还：不生效，也不连带结算。
      assert.deepEqual(expectOk(await mobilePort.release(desktopWatermark)), { status: "closed" });
      assert.deepEqual(expectOk(await mobilePort.park(mobileWatermark)), {
        status: "idle",
        watermark: mobileWatermark,
      });
    },
    { observationHoldMs: 40 },
  );
});

test("keeps release working after a revoke so teardown cannot leak an observation slot", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const ports = observationPorts(harness, { connectionId: desktop.connectionId });
      const watermark = await observedWatermark(await ports.observe());
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [PANEL_CAPABILITY.id],
        workspaceKey: desktop.ref.workspaceKey,
      });
      await harness.authority.revalidateRevokedGrants(harness.pluginId, harness.pluginStorage);
      // 归还不是一次授权裁决：它只退休自己那份观察，因此撤权之后仍会成功。
      assert.deepEqual(expectOk(await ports.release(watermark)), { status: "closed" });
      // 归还后同一水位已退休；不再为它重新裁决授权或重建观察。
      assert.deepEqual(expectOk(await ports.release(watermark)), { status: "closed" });
      expectError(await ports.observe(), "plugin_capability_revoked");
    },
    { observationHoldMs: 40 },
  );
});

test("returns the observation slot on release so repeated opens stay under the cap", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const ports = observationPorts(harness, { connectionId: desktop.connectionId });
      // 上限只有一份：不归还的话下一次 `observe` 就会被拒。
      for (let round = 0; round < 3; round += 1) {
        const watermark = await observedWatermark(await ports.observe());
        assert.deepEqual(expectOk(await ports.release(watermark)), { status: "closed" });
      }
      const last = await observedWatermark(await ports.observe());
      assert.deepEqual(expectOk(await ports.park(last)), {
        status: "idle",
        watermark: last,
      });
    },
    { observationHoldMs: 40, observationMaxPerAttachment: 1 },
  );
});

test("invalidates per attachment so a new physical connection cannot reuse the watermark", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const mobileAttachmentId = attachmentIdFor("host-port-mobile", desktop.ref);
      harness.authority.clientAttachments.attachClient({
        attachmentId: mobileAttachmentId,
        connectionGeneration: 1,
        kind: "mobile",
        profile: "web-remote-replayable",
        workspaceKey: desktop.ref.workspaceKey,
      });
      const desktopPort = observationPorts(harness, { connectionId: desktop.connectionId });
      const mobilePort = observationPorts(harness, { connectionId: "host-port-mobile" });
      const desktopWatermark = await observedWatermark(await desktopPort.observe());
      const mobileWatermark = await observedWatermark(await mobilePort.observe());
      // 两端共用同一套私有帧与授权，但各自的附件是各自的观察。
      assert.notEqual(desktopWatermark, mobileWatermark);

      const mobileParked = mobilePort.park(mobileWatermark);
      await flushPending();
      harness.authority.clientAttachments.detachClient(mobileAttachmentId, 1);
      assert.deepEqual(expectOk(await mobileParked), { status: "invalidated" });

      // 新物理连接 = 新附件代次：旧水位在这条连接上按已退休处理，不重放。
      harness.authority.clientAttachments.attachClient({
        attachmentId: mobileAttachmentId,
        connectionGeneration: 2,
        kind: "mobile",
        profile: "web-remote-replayable",
        workspaceKey: desktop.ref.workspaceKey,
      });
      assert.deepEqual(
        expectOk(await mobilePort.park(mobileWatermark, "host-port-mobile", 2)),
        { status: "closed" },
      );

      // 桌面附件没有被别人的 detach 波及：窗口到期仍是 `idle`，水位不变。
      assert.deepEqual(expectOk(await desktopPort.park(desktopWatermark)), {
        status: "idle",
        watermark: desktopWatermark,
      });
    },
    { observationHoldMs: 40 },
  );
});

test("settles the parked wait when the session owner lease is returned", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const desktop = await openDesktop(harness);
    const ports = observationPorts(harness, { connectionId: desktop.connectionId });
    const watermark = await observedWatermark(await ports.observe());
    const parked = ports.park(watermark);
    await flushPending();
    // 会话关闭/重载归还 owner 租约：这份快照不再代表当前事实。
    harness.authority.openSessionScope({
      reason: "close",
      sessionId: SESSION_ID,
      workspaceKey: desktop.ref.workspaceKey,
      workspacePath: harness.workspacePath,
    });
    const lease = harness.authority.authority.readLease(sessionScope(desktop.ref, SESSION_ID));
    assert.ok(lease, "expected a live session lease before the close");
    harness.authority.authority.releaseLease(lease.leaseId);
    assert.deepEqual(expectOk(await parked), { status: "invalidated" });
  });
});

test("settles the parked wait when the host disposes the plugin owner", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const desktop = await openDesktop(harness);
    const ports = observationPorts(harness, { connectionId: desktop.connectionId });
    const watermark = await observedWatermark(await ports.observe());
    const parked = ports.park(watermark);
    await flushPending();
    await harness.authority.dispose();
    assert.deepEqual(expectOk(await parked), { status: "invalidated" });
  });
});

test("answers idle at the window deadline and refuses a second parked wait", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const ports = observationPorts(harness, { connectionId: desktop.connectionId });
      const watermark = await observedWatermark(await ports.observe());
      const first = ports.park(watermark);
      await flushPending();
      // 同一水位只有一个停等窗口：第二个并发请求回稳定拒绝码，不排队。
      expectError(await ports.park(watermark), "plugin_capability_busy");
      assert.deepEqual(expectOk(await first), { status: "idle", watermark });
      // `idle` 之后同一水位仍可继续停等。
      assert.deepEqual(expectOk(await ports.park(watermark)), { status: "idle", watermark });
    },
    { observationHoldMs: 20 },
  );
});

test("rechecks the install generation at the window boundary", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const ports = observationPorts(harness, { connectionId: desktop.connectionId });
      const watermark = await observedWatermark(await ports.observe());
      const parked = ports.park(watermark);
      await flushPending();
      // 记录换代但 owner 未重新装配：撤权之外的第二条失效来源，只在停等边界被发现。
      await harness.authority.invalidate([harness.pluginId]);
      assert.deepEqual(expectOk(await parked), { status: "invalidated" });
    },
    { observationHoldMs: 20 },
  );
});

test("detects a grant written by another process at the wait boundary", async () => {
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const ports = observationPorts(harness, { connectionId: desktop.connectionId });
      const watermark = await observedWatermark(await ports.observe());
      const parked = ports.park(watermark);
      await flushPending();
      // 管理进程重新写授权，展示权限保持有效，但旧快照的授权代次已经退休。
      await grantPanelView(harness);
      assert.deepEqual(expectOk(await parked), { status: "invalidated" });
      assert.notEqual(await observedWatermark(await ports.observe()), watermark);
    },
    { observationHoldMs: 100 },
  );
});

test("rejects a display-only composer read on paired Web before the revoked observation settles", async () => {
  let finishWindow: (() => void) | undefined;
  await withHarness(
    async (harness) => {
      await grantPanelView(harness);
      const desktop = await openDesktop(harness);
      const connectionId = "host-port-mobile";
      harness.authority.clientAttachments.attachClient({
        attachmentId: attachmentIdFor(connectionId, desktop.ref),
        connectionGeneration: 1,
        kind: "mobile",
        profile: "web-remote-replayable",
        workspaceKey: desktop.ref.workspaceKey,
      });
      const { request } = observationPorts(harness, { connectionId });
      const selection = {
        contributionId: COMPOSER_TOOLBAR_ENTRY_ID,
        pluginId: harness.pluginId,
        slot: "session.composer.toolbar",
      };
      const displayOnlyRead = () => request({ ...selection, displayOnly: true, kind: "open" });
      const watermark = await observedWatermark(await request({ ...selection, kind: "observe" }));
      const opened = expectOk(await displayOnlyRead());
      assert.ok(opened.status === "opened");
      assert.equal(opened.panel.runner, undefined);
      let settled = false;
      const parked = request({ ...selection, kind: "await", watermark }).then((result) => {
        settled = true;
        return result;
      });
      await flushPending();
      assert.ok(finishWindow, "wait must be parked before the grant is revoked");
      // 独立管理进程只对会话进程产生落盘变化，不触发这个 runtime 的关闭事件。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [PANEL_CAPABILITY.id],
        workspaceKey: desktop.ref.workspaceKey,
      });
      expectError(await displayOnlyRead(), "plugin_capability_revoked");
      assert.equal(settled, false);
      finishWindow();
      assert.deepEqual(expectOk(await parked), { status: "invalidated" });
      expectError(await request({ ...selection, kind: "observe" }), "plugin_capability_revoked");
    },
    {
      extraEntries: [COMPOSER_TOOLBAR_ENTRY],
      scheduleObservationDeadline: (run) => {
        finishWindow = run;
        return () => {
          finishWindow = undefined;
        };
      },
    },
  );
});

test("refuses to observe without a live lease, a displayable contribution or a granted capability", async () => {
  await withHarness(async (harness) => {
    await grantPanelView(harness);
    const cold = await attachStoredWorkspace(harness);
    const ref = workspaceRef(harness);
    // 只有存储会话只读作用域：没有可失效的 owner 租约，不签发水位。
    expectError(
      await harness.panel.request(
        frame(
          {
            connectionId: cold.connectionId,
            operation: { contributionId: PANEL_ID, kind: "observe", pluginId: harness.pluginId },
          },
          ref,
        ),
      ),
      "plugin_capability_detached",
    );

    const desktop = await openDesktop(harness);
    const ports = observationPorts(harness, { connectionId: desktop.connectionId });
    // 没有声明该扩展点/能力的贡献不是可观察面板。
    expectError(
      await ports.request({
        contributionId: NO_DECLARATION_ID,
        kind: "observe",
        pluginId: harness.pluginId,
      }),
      "plugin_capability_unsupported",
    );
    // 观察沿用 open 的严格帧：多写宿主字段整帧无效。
    expectError(
      await ports.observe(undefined, { attachmentId: "injected" }),
      "plugin_capability_invalid",
    );
    // 自造水位与真实水位一样被当已退休：观察不是可以猜出来的。
    assert.deepEqual(expectOk(await ports.park("npw-forged")), { status: "closed" });
  });
});
