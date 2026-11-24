/**
 * 声明 `runner` 的原生会话面板派发（bootstrap 侧）验收：真实安装记录 + 真实 UI 授权库存 +
 * 真实私有安装视图 + 真实 `.mjs` 子进程。
 *
 * 覆盖 `openspec/changes/add-native-plugin-platform/specs/native-plugin-surfaces` 的
 * 「Runner-backed session panel execution」：
 * - 展示（`session.panel.view`）与执行（`session.panel.run`）是两个独立授权：没有执行授权
 *   只返回视图快照，不发实例句柄，也不启动子进程；
 * - 只有目录发布的显式动作契约（写、真实手势、`requires` 含 `session.panel.run`）进入
 *   可触发集合；追加项只能是已发布的读授权，其它声明照旧展示但不可触发；
 * - 会话正文与六个内容读各自一份绑定：只授予其中一项时要求其它项的（单独或并列）动作
 *   不可触发，读取只以该操作的绑定进入注入的读口，撤权后同一实例立即拒绝；
 * - 实例身份冻结在打开时的附件、会话、安装副本与租约上；别的连接/会话/工作区拿到句柄
 *   也用不了、关不掉，且回答与「未知实例」相同；
 * - 同一 `commandId` 只执行一次，重复请求拿同一份终态；回执只有共享终态 `ok`/`error`/`rejected`
 *   与宿主稳定码，子进程自报的 code 与文案不进入回执；
 * - 归一化输入只接受该动作自己表单声明的控件键与类型，按钮动作不接受载荷；未越过 Host
 *   边界的调用不启动子进程；
 * - close、附件 detach、会话 owner 归还与 Host dispose 都按范围清理实例与子进程；真实在途
 *   调用（已经收到 `call` 帧）按 `plugin_capability_detached` 结算为 `rejected`，不交付迟到
 *   结果；只撤执行授权时迟到的 `result`（含重复帧）同样不交付；
 * - 实例数、已跟踪命令数与在途命令数都有界。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-panel-runner.test.ts`
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  isPluginUiContribution,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type PluginUiCapabilityGrantRequest,
  type PluginUiContribution,
  type PluginUiNode,
} from "@picode/contracts";
import { workspaceKey } from "@picode/pi-host";
import {
  zcodeNativePluginPanelParamsSchema,
  zcodeNativePluginPanelResultSchema,
} from "@picode/shared";
import { CommandInbox } from "../picode-protocol-v4/command-inbox.js";
import { attachmentIdFor } from "./native-plugin-attachment.js";
import { createNativePluginHistoryUpdates, type NativePluginHistoryUpdates } from "./native-plugin-history-updates.js";
import {
  createProtocolNativePluginPanel,
  type NativePluginPanelOpenedPanel,
  type NativePluginPanelOutcome,
} from "./native-plugin-panel.js";
import type { NativePluginPanelSessionInputPort } from "./native-plugin-panel-input.js";
import { createNativePluginPanelSessionInputPort } from "./native-plugin-panel-input.js";
import {
  NATIVE_PLUGIN_PANEL_RUNNER_LIMITS,
  NativePluginPanelRunnerInstances,
} from "./native-plugin-panel-runner.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";

const WORKSPACE_IDENTITY = "D:/work/runner-panel";
const SESSION_ID = "session-runner-panel";
const OTHER_SESSION_ID = "session-runner-panel-other";
const PLUGIN_NAME = "runner-panel-demo";
const MARKETPLACE = "fixture-market";
const VIEW_CAPABILITY = { id: "session.panel.view", scope: "session", version: 1 } as const;
const RUN_CAPABILITY = { id: "session.panel.run", scope: "session", version: 1 } as const;
const INPUT_CAPABILITY = { id: "session.input", scope: "session", version: 1 } as const;
const HISTORY_CAPABILITY = { id: "session.read", scope: "session", version: 1 } as const;
const SELECTION_CAPABILITY = { id: "session.selection.read", scope: "session", version: 1 } as const;
const ATTACHMENT_METADATA_CAPABILITY = {
  id: "session.attachments.metadata",
  scope: "session",
  version: 1,
} as const;
const TOOL_RESULT_CAPABILITY = { id: "session.tools.result", scope: "session", version: 1 } as const;
const RUNNER_PANEL_ID = "live";
const STATIC_PANEL_ID = "summary";
const RUNNER_ENTRY = "ui/panel.mjs";

/** 声明的视图树：`run`/`shared` 各有一份表单，`slow`/`fail`/`hold` 只有按钮。 */
const RUNNER_VIEW: PluginUiNode = {
  items: [
    {
      fields: [
        { id: "value", title: "Value", type: "text" },
        { id: "count", title: "Count", type: "number" },
      ],
      submitAction: "run",
      type: "form",
    },
    {
      fields: [{ id: "note", title: "Note", type: "text" }],
      submitAction: "shared",
      type: "form",
    },
    { action: "slow", title: "Slow", type: "button" },
    { action: "fail", title: "Fail", type: "button" },
    { action: "hold", title: "Hold", type: "button" },
  ],
  type: "list",
};

/** 读能力按钮与会话输入连接点只在对应夹具启用时出现：与清单里声明的动作一一对应。 */
function runnerView(input: {
  history?: boolean;
  selection?: boolean;
  content?: boolean;
  input?: boolean;
}): PluginUiNode {
  assert.ok(RUNNER_VIEW.type === "list");
  return {
    items: [
      ...RUNNER_VIEW.items,
      ...(input.history ? [{ action: "history", title: "History", type: "button" as const }] : []),
      ...(input.selection
        ? [{ action: "selection", title: "Selection", type: "button" as const }]
        : []),
      ...(input.content
        ? [
            { action: "attachments", title: "Attachments", type: "button" as const },
            { action: "tools", title: "Tools", type: "button" as const },
            { action: "both", title: "Both", type: "button" as const },
          ]
        : []),
      // 会话输入：按钮提交声明的固定正文，表单只提交声明文本字段归一后的正文。
      ...(input.input
        ? [
            {
              action: "ask",
              submits: "session-input" as const,
              text: "Summarize this session",
              title: "Ask agent",
              type: "button" as const,
            },
            {
              fields: [
                { id: "note", title: "Note", type: "text" as const },
                { id: "count", title: "Count", type: "number" as const },
              ],
              submitAction: "brief",
              submits: "session-input" as const,
              textField: "note",
              type: "form" as const,
            },
          ]
        : []),
    ],
    type: "list",
  };
}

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
  logPath: string;
  panel: ReturnType<typeof createProtocolNativePluginPanel>;
  pluginId: string;
  pluginStorage: string;
  releasePath: string;
  workspacePath: string;
  historyUpdates?: NativePluginHistoryUpdates;
}

interface WorkspaceRef {
  workspaceIdentity: string;
  workspaceKey: string;
  workspacePath: string;
}

/** 子进程把每次 `call`/`shutdown` 追加到安装副本之外的日志里：用它数真实执行次数。 */
function runnerScript(input: { logPath: string; releasePath: string; historyUpdates?: boolean }): string {
  return `
import { appendFileSync, existsSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const logPath = ${JSON.stringify(input.logPath)};
const releasePath = ${JSON.stringify(input.releasePath)};
const log = (line) => appendFileSync(logPath, line + "\\n");
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");

/** 夹具放行信号：子进程轮询标记文件，测试不靠固定时长赌「调用是否还在途」。 */
async function waitForRelease(deadlineMs) {
  const startedAt = Date.now();
  while (!existsSync(releasePath)) {
    if (Date.now() - startedAt > deadlineMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return true;
}

export async function main() {
  send({ type: "ready", version: 1${input.historyUpdates ? ", sessionHistoryEvents: true" : ""} });
  if (${input.historyUpdates === true}) log("ready:history");
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const frame = JSON.parse(line);
    switch (frame.type) {
      case "call":
        log("call:" + frame.action + ":" + JSON.stringify(frame.input ?? null));
        if (frame.action === "history" && frame.hostRead === true) {
          send({ type: "hostRead", id: frame.id, version: 1, sequence: 1, capability: "session.read", input: { kind: "overview" } });
          break;
        }
        // 内容读取按操作各自的 capability 发帧：子进程没有绑定，也不带任何身份字段。
        if (frame.action === "selection" && frame.hostRead === true) {
          send({ type: "hostRead", id: frame.id, version: 1, sequence: 1, capability: "session.selection.read", input: {} });
          break;
        }
        if (frame.action === "attachments" && frame.hostRead === true) {
          send({ type: "hostRead", id: frame.id, version: 1, sequence: 1, capability: "session.attachments.metadata", input: { kind: "attachment-metadata", messageId: "msg-1" } });
          break;
        }
        if (frame.action === "tools" && frame.hostRead === true) {
          send({ type: "hostRead", id: frame.id, version: 1, sequence: 1, capability: "session.tools.result", input: { kind: "tool-result", toolCallId: "tool-1" } });
          break;
        }
        if (frame.action === "slow") await new Promise((resolve) => setTimeout(resolve, 400));
        // hold 在测试写放行文件前一直是真实的在途调用：关闭/撤权必须与它结算。
        if (frame.action === "hold") {
          await waitForRelease(20000);
          // 先落日志再发帧：测试据此确认子进程真的尝试交付了结果。
          log("result-sent:hold:1");
          send({ type: "result", version: 1, id: frame.id, output: { action: "hold" } });
          // 同一 call 的重复 result：只能当迟到帧丢弃，不得再次交付。
          log("result-sent:hold:2");
          send({ type: "result", version: 1, id: frame.id, output: { action: "hold" } });
          break;
        }
        // 子进程自报的 code 与 message 都不得进入回执：回执只带宿主稳定码。
        if (frame.action === "fail") {
          send({
            type: "error",
            version: 1,
            id: frame.id,
            code: "plugin_child_failure",
            message: "child reported failure",
          });
          break;
        }
        send({ type: "result", version: 1, id: frame.id, output: { action: frame.action } });
        break;
      case "hostSessionHistoryEvent":
        log("history-change:" + frame.sequence);
        send({ type: "hostSessionHistoryEventAck", version: 1, id: frame.id, sequence: frame.sequence });
        send({ type: "hostRead", version: 1, id: frame.id, historyLeaseId: frame.id, sequence: frame.sequence, capability: "session.read", input: { kind: "page" } });
        break;
      case "hostReadResult":
        if (frame.id.startsWith("history:")) {
          log("history-requery:" + frame.status);
          break;
        }
        log("content:" + frame.status + ":" + JSON.stringify(frame.output ?? null));
        log("selection:" + frame.status + ":" + JSON.stringify(frame.output ?? null));
        log("history:" + frame.status + ":" + String(frame.output?.totalEntries ?? ""));
        send({ type: "result", version: 1, id: frame.id });
        break;
      case "shutdown":
        log("shutdown:");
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

/** 真实安装树：一个静态面板 + 一个 runner 面板（含合规与不合规动作） + runner 子进程入口。 */
async function writeInstallTree(input: {
  installPath: string;
  logPath: string;
  releasePath: string;
  history?: boolean;
  historyUpdates?: boolean;
  selection?: boolean;
  content?: boolean;
  input?: boolean;
}): Promise<void> {
  await mkdir(join(input.installPath, ".picode-plugin"), { recursive: true });
  await mkdir(join(input.installPath, "ui"), { recursive: true });
  await writeFile(
    join(input.installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: {
        entries: [
          {
            actions: [{ access: "read", id: "refresh", requires: [], title: "Refresh" }],
            capabilities: [VIEW_CAPABILITY.id],
            id: STATIC_PANEL_ID,
            kind: "ui",
            renderer: "native",
            scope: "session",
            slot: "session.panel",
            title: "Static summary",
            version: 1,
            view: { text: "static", type: "text" },
          },
          {
            actions: [
              ...(input.history
                ? [
                    {
                      access: "write",
                      gesture: true,
                      id: "history",
                      requires: [RUN_CAPABILITY.id, HISTORY_CAPABILITY.id],
                      title: "History",
                    },
                  ]
                : []),
              // 用户选区（3.3）：与会话历史并行的另一份读授权，互不隐含。
              ...(input.selection
                ? [
                    {
                      access: "write",
                      gesture: true,
                      id: "selection",
                      requires: [RUN_CAPABILITY.id, SELECTION_CAPABILITY.id],
                      title: "Selection",
                    },
                  ]
                : []),
              // 内容读：每个操作各一份授权，追加项只能是已发布的读能力。
              ...(input.content
                ? [
                    {
                      access: "write",
                      gesture: true,
                      id: "attachments",
                      requires: [RUN_CAPABILITY.id, ATTACHMENT_METADATA_CAPABILITY.id],
                      title: "Attachments",
                    },
                    {
                      access: "write",
                      gesture: true,
                      id: "tools",
                      requires: [RUN_CAPABILITY.id, TOOL_RESULT_CAPABILITY.id],
                      title: "Tools",
                    },
                    // 同一动作要求两项内容读授权：只授予其中一项仍不可触发。
                    {
                      access: "write",
                      gesture: true,
                      id: "both",
                      requires: [
                        RUN_CAPABILITY.id,
                        ATTACHMENT_METADATA_CAPABILITY.id,
                        TOOL_RESULT_CAPABILITY.id,
                      ],
                      title: "Both",
                    },
                  ]
                : []),
              // 会话输入连接点：仍由 session.panel.run 授权，但手势不执行 runner。
              ...(input.input
                ? [
                    {
                      access: "write",
                      gesture: true,
                      id: "ask",
                      requires: [RUN_CAPABILITY.id],
                      title: "Ask agent",
                    },
                    {
                      access: "write",
                      gesture: true,
                      id: "brief",
                      requires: [RUN_CAPABILITY.id],
                      title: "Brief",
                    },
                  ]
                : []),
              // 唯一合规 runner 动作：写 + 真实手势 + 恰好要求 session.panel.run。
              {
                access: "write",
                gesture: true,
                id: "run",
                requires: [RUN_CAPABILITY.id],
                title: "Run",
              },
              // 追加了更宽的能力：展示保留，不可触发。
              {
                access: "write",
                gesture: true,
                id: "shared",
                requires: [RUN_CAPABILITY.id, INPUT_CAPABILITY.id],
                title: "Shared",
              },
              // 缺少真实手势要求：页面可以转交，不可触发。
              {
                access: "write",
                id: "clickless",
                requires: [RUN_CAPABILITY.id],
                title: "Clickless",
              },
              // 纯展示动作：照旧列出，不进入执行集合。
              { access: "read", id: "inspect", requires: [], title: "Inspect" },
              // 慢动作：用于验证在途限额与关闭结算。
              {
                access: "write",
                gesture: true,
                id: "slow",
                requires: [RUN_CAPABILITY.id],
                title: "Slow",
              },
              // 子进程自报失败：回执只能按宿主码交付 error。
              {
                access: "write",
                gesture: true,
                id: "fail",
                requires: [RUN_CAPABILITY.id],
                title: "Fail",
              },
              // 一直挂着直到测试放行：用于验证真实在途调用的关闭与撤权结算。
              {
                access: "write",
                gesture: true,
                id: "hold",
                requires: [RUN_CAPABILITY.id],
                title: "Hold",
              },
            ],
            capabilities: [
              VIEW_CAPABILITY.id,
              RUN_CAPABILITY.id,
              INPUT_CAPABILITY.id,
              ...(input.history ? [HISTORY_CAPABILITY.id] : []),
              ...(input.selection ? [SELECTION_CAPABILITY.id] : []),
              ...(input.content
                ? [ATTACHMENT_METADATA_CAPABILITY.id, TOOL_RESULT_CAPABILITY.id]
                : []),
            ],
            id: RUNNER_PANEL_ID,
            kind: "ui",
            renderer: "native",
            runner: RUNNER_ENTRY,
            scope: "session",
            slot: "session.panel",
            ...(input.historyUpdates ? { subscriptions: ["session.history.changed"] } : {}),
            title: "Live panel",
            version: 1,
            view: runnerView({
              content: input.content,
              history: input.history,
              input: input.input,
              selection: input.selection,
            }),
          },
        ],
        schemaVersion: 1,
      },
      name: PLUGIN_NAME,
      version: "1.0.0",
    }),
  );
  await writeFile(
    join(input.installPath, RUNNER_ENTRY),
    runnerScript(input),
  );
}

async function writeWorkspaceConfig(workspacePath: string, pluginId: string): Promise<void> {
  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
  );
}

async function createHarness(
  root: string,
  readHistory?: Parameters<typeof createProtocolNativePluginPanel>[1],
  readContent?: Parameters<typeof createProtocolNativePluginPanel>[2],
  panelOptions: { input?: boolean; submitSessionInput?: NativePluginPanelSessionInputPort; historyUpdates?: boolean } = {},
  readSelection?: Parameters<typeof createProtocolNativePluginPanel>[6],
): Promise<Harness> {
  const workspacePath = join(root, "workspace");
  const storageRoot = join(root, "store");
  const logPath = join(root, "runner-calls.log");
  const releasePath = join(root, "runner-release");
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
    content: readContent !== undefined,
    history: readHistory !== undefined,
    historyUpdates: panelOptions.historyUpdates,
    input: panelOptions.input,
    installPath,
    logPath,
    releasePath,
    selection: readSelection !== undefined,
  });
  const record: InstalledPluginRecord = {
    id: pluginId,
    installGeneration: "generation-1",
    installPath,
    installedAt: new Date(0).toISOString(),
    marketplace: MARKETPLACE,
    name: PLUGIN_NAME,
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "1.0.0",
  };
  await mkdir(pluginStorage, { recursive: true });
  await Promise.all([
    writeFile(
      join(pluginStorage, "installed_plugins.json"),
      JSON.stringify({ plugins: [record], version: 1 }),
    ),
    writeWorkspaceConfig(workspacePath, pluginId),
  ]);
  const authority = new NativePluginRuntimeAuthority({
    env,
    logger: silentLogger as never,
    storageRoot: pluginStorage,
  });
  const historyUpdates = panelOptions.historyUpdates ? createNativePluginHistoryUpdates({
    authority: authority.authority,
    activeSession: (sessionId) => sessionId === SESSION_ID
      ? { workspaceKey: workspaceKey(WORKSPACE_IDENTITY, workspacePath) }
      : undefined,
    eventSupported: () => true,
  }) : undefined;
  return {
    authority,
    historyUpdates,
    installPath,
    logPath,
    panel: createProtocolNativePluginPanel(
      () => authority,
      readHistory,
      readContent,
      undefined,
      panelOptions.submitSessionInput,
      undefined,
      readSelection,
      undefined,
      undefined,
      historyUpdates,
    ),
    pluginId,
    pluginStorage,
    releasePath,
    workspacePath,
  };
}

/** 只授予 UI 能力：面板授权独立于任何旧 kind 级授权。 */
async function grantUi(harness: Harness, capabilities: readonly PluginUiCapabilityGrantRequest[]) {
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
      capabilities: [...capabilities],
      expectedInstallDigest: computePluginInstallDigest(harness.installPath),
      expectedInstallIdentity: resolvePluginInstallIdentity(record),
      workspaceKey: workspaceKey(WORKSPACE_IDENTITY, harness.workspacePath),
    },
  });
}

function workspaceRef(harness: Harness): WorkspaceRef {
  return {
    workspaceIdentity: WORKSPACE_IDENTITY,
    workspaceKey: workspaceKey(WORKSPACE_IDENTITY, harness.workspacePath),
    workspacePath: harness.workspacePath,
  };
}

/** 活动会话 owner 租约：与真实会话生命周期一致，归还即换代。 */
function openSession(harness: Harness, sessionId = SESSION_ID) {
  return harness.authority.openSessionScope({
    reason: "open",
    sessionId,
    workspaceKey: workspaceRef(harness).workspaceKey,
    workspacePath: harness.workspacePath,
  });
}

/** 桌面端口：附件由 Host 按真实连接登记（重连必须前进代次）。 */
function attachPort(harness: Harness, connectionId = "host-port-1", connectionGeneration = 1) {
  const ref = workspaceRef(harness);
  harness.authority.clientAttachments.attachClient({
    attachmentId: attachmentIdFor(connectionId, ref),
    connectionGeneration,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: ref.workspaceKey,
  });
  return ref;
}

function frame(
  input: {
    connectionId: string;
    connectionGeneration?: number;
    operation: Record<string, unknown>;
  },
  ref: WorkspaceRef,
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

function openOperation(pluginId: string, contributionId = RUNNER_PANEL_ID) {
  return { contributionId, kind: "open", pluginId };
}

function invokeOperation(input: {
  actionId: string;
  commandId: string;
  instanceId: string;
  payload?: unknown;
}) {
  return {
    actionId: input.actionId,
    commandId: input.commandId,
    instanceId: input.instanceId,
    kind: "invoke",
    ...(input.payload === undefined ? {} : { input: input.payload }),
  };
}

function expectOk(outcome: NativePluginPanelOutcome) {
  assert.equal(outcome.status, "ok", JSON.stringify(outcome));
  assert.ok(outcome.status === "ok");
  // 回执必须能被共享协议的 result schema 读回：那份 schema 是唯一边界，不发布第二套形状。
  const parsed = zcodeNativePluginPanelResultSchema.safeParse(outcome.result);
  assert.equal(parsed.success, true, JSON.stringify(outcome.result));
  assert.deepEqual(parsed.success ? parsed.data : undefined, outcome.result);
  return outcome.result;
}

function expectError(outcome: NativePluginPanelOutcome, code: string) {
  assert.equal(outcome.status, "error", JSON.stringify(outcome));
  assert.ok(outcome.status === "error");
  assert.equal(outcome.code, code);
}

function openedPanel(result: ReturnType<typeof expectOk>): NativePluginPanelOpenedPanel {
  assert.ok(result.status === "opened", JSON.stringify(result));
  return result.panel;
}

function invokedReceipt(result: ReturnType<typeof expectOk>) {
  assert.ok(result.status === "invoked", JSON.stringify(result));
  return result;
}

/** 子进程日志：真实执行次数与关闭次数的唯一证据（回执里没有子进程输出）。 */
async function readLog(harness: Harness): Promise<string[]> {
  try {
    const text = await readFile(harness.logPath, "utf8");
    return text.split("\n").filter((line) => line.length > 0);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return [];
    throw error;
  }
}

async function calls(harness: Harness): Promise<string[]> {
  return (await readLog(harness)).filter((line) => line.startsWith("call:"));
}

async function waitForCalls(harness: Harness, count: number): Promise<string[]> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const lines = await calls(harness);
    if (lines.length >= count) return lines;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return calls(harness);
}

async function waitForLog(harness: Harness, predicate: (lines: string[]) => boolean) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const lines = await readLog(harness);
    if (predicate(lines)) return lines;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return readLog(harness);
}

/** 确定性夹具信号：子进程收到 call 帧才会写下这一行，之后一直挂着等放行。 */
async function waitForCallFrame(harness: Harness, line: string): Promise<void> {
  const lines = await waitForLog(harness, (log) => log.includes(line));
  assert.ok(lines.includes(line), JSON.stringify(lines));
}

/** 夹具放行信号：写下标记文件，子进程才会发回它的 result（含重复帧）。 */
async function releaseHeldCall(harness: Harness): Promise<void> {
  await writeFile(harness.releasePath, "release\n");
}

function resultAttempts(lines: readonly string[]): string[] {
  return lines.filter((line) => line.startsWith("result-sent:"));
}

async function withHarness(
  setup: (harness: Harness) => Promise<void>,
  run: (harness: Harness) => Promise<void>,
  readHistory?: Parameters<typeof createProtocolNativePluginPanel>[1],
  readContent?: Parameters<typeof createProtocolNativePluginPanel>[2],
  panelOptions: { input?: boolean; submitSessionInput?: NativePluginPanelSessionInputPort; historyUpdates?: boolean } = {},
  readSelection?: Parameters<typeof createProtocolNativePluginPanel>[6],
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-native-plugin-panel-runner-"));
  const harness = await createHarness(root, readHistory, readContent, panelOptions, readSelection);
  try {
    await setup(harness);
    await run(harness);
  } finally {
    await harness.authority.dispose();
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

async function openRunnerPanel(harness: Harness, ref: WorkspaceRef, connectionId = "host-port-1") {
  const panel = openedPanel(
    expectOk(
      await harness.panel.request(
        frame({ connectionId, operation: openOperation(harness.pluginId) }, ref),
      ),
    ),
  );
  assert.ok(panel.runner, "expected an execution handle for the granted runner panel");
  return panel.runner;
}

function runnerInvoke(
  harness: Harness,
  ref: WorkspaceRef,
  input: { actionId: string; commandId: string; instanceId: string; payload?: unknown },
  connectionId = "host-port-1",
  sessionId = SESSION_ID,
) {
  return harness.panel.request(
    frame({ connectionId, operation: invokeOperation(input) }, ref, sessionId),
  );
}

test("opens a live display-only snapshot without sharing the side pane handle", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      const operation = { ...openOperation(harness.pluginId), displayOnly: true };
      const display = openedPanel(expectOk(await harness.panel.request(
        frame({ connectionId: "host-port-1", operation }, ref),
      )));
      assert.ok(display.actionIds.includes("run"));
      assert.equal(display.runner, undefined);
      const response = await runnerInvoke(harness, ref, {
        actionId: "run",
        commandId: "run-after-display",
        instanceId: runner.instanceId,
      });
      assert.equal(invokedReceipt(expectOk(response)).outcome, "ok");
    },
  );
});

test("grant revocation aborts a lease requery without waiting for the next notification", async () => {
  const read = Promise.withResolvers<unknown>();
  let signal: AbortSignal | undefined;
  await withHarness(
    async (harness) => { await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY, HISTORY_CAPABILITY]); },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      await openRunnerPanel(harness, ref);
      await waitForCallFrame(harness, "ready:history");
      assert.ok(harness.historyUpdates?.publish(SESSION_ID));
      await waitForCallFrame(harness, "history-change:1");
      await waitForLog(harness, () => signal !== undefined);
      assert.ok(signal);
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [HISTORY_CAPABILITY.id],
        workspaceKey: ref.workspaceKey,
      });
      await harness.authority.revalidateRevokedGrants(harness.pluginId, harness.pluginStorage);
      assert.equal(signal.aborted, true);
      read.resolve({ kind: "page", page: { entries: [] } });
      await harness.authority.dispose();
      assert.deepEqual((await readLog(harness)).filter((line) => line.startsWith("history-requery:")), []);
    },
    (_binding, _input, abortSignal) => {
      signal = abortSignal;
      return read.promise;
    },
    undefined,
    { historyUpdates: true },
  );
});

test("dispatches history only with a separate binding for the panel session", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const before = await openRunnerPanel(harness, ref);
      assert.ok(!before.enabledActionIds.includes("history"));
      assert.ok(before.enabledActionIds.includes("run"));
      await grantUi(harness, [HISTORY_CAPABILITY]);
      const after = await openRunnerPanel(harness, ref);
      assert.ok(after.enabledActionIds.includes("history"));
      const reply = await runnerInvoke(harness, ref, {
        instanceId: after.instanceId,
        actionId: "history",
        commandId: "history-1",
      });
      assert.equal(invokedReceipt(expectOk(reply)).outcome, "ok");
      assert.ok((await readLog(harness)).includes("history:ok:3"));
      assert.ok(!JSON.stringify(reply).includes("totalEntries"));

      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [HISTORY_CAPABILITY.id],
        workspaceKey: ref.workspaceKey,
      });
      const revoked = await runnerInvoke(harness, ref, {
        actionId: "history",
        commandId: "history-revoked",
        instanceId: after.instanceId,
      });
      assert.deepEqual(invokedReceipt(expectOk(revoked)), {
        code: "plugin_capability_revoked",
        commandId: "history-revoked",
        outcome: "rejected",
        status: "invoked",
      });
      expectOk(
        await harness.panel.request(
          frame(
            {
              connectionId: "host-port-1",
              operation: { kind: "close", instanceId: after.instanceId },
            },
            ref,
          ),
        ),
      );
      const reopened = await openRunnerPanel(harness, ref);
      assert.ok(!reopened.enabledActionIds.includes("history"));
      assert.ok(reopened.enabledActionIds.includes("run"));
      const run = await runnerInvoke(harness, ref, {
        actionId: "run",
        commandId: "run-after-history-revoked",
        instanceId: reopened.instanceId,
      });
      assert.equal(invokedReceipt(expectOk(run)).outcome, "ok");
      assert.deepEqual(
        (await readLog(harness)).filter((line) => line.startsWith("history:")),
        ["history:ok:3"],
      );
    },
    (binding, input) => {
      assert.deepEqual(binding.scope, {
        kind: "session",
        sessionId: SESSION_ID,
        workspaceKey: WORKSPACE_IDENTITY,
      });
      assert.deepEqual(binding.target, { family: "capability", id: "session.read", version: 1 });
      assert.deepEqual(input, { kind: "overview" });
      return { totalEntries: 3 };
    },
  );
});

test("reads user selections only with a separate binding for the panel session", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const before = await openRunnerPanel(harness, ref);
      assert.ok(!before.enabledActionIds.includes("selection"));
      assert.ok(before.enabledActionIds.includes("run"));
      // `session.read` 不隐含 `session.selection.read`：只授予会话正文读取仍然不可触发。
      await grantUi(harness, [HISTORY_CAPABILITY]);
      const historyOnly = await openRunnerPanel(harness, ref);
      assert.ok(!historyOnly.enabledActionIds.includes("selection"));
      await grantUi(harness, [SELECTION_CAPABILITY]);
      const after = await openRunnerPanel(harness, ref);
      assert.ok(after.enabledActionIds.includes("selection"));

      const reply = await runnerInvoke(harness, ref, {
        actionId: "selection",
        commandId: "selection-1",
        instanceId: after.instanceId,
      });
      assert.equal(invokedReceipt(expectOk(reply)).outcome, "ok");
      // 子进程拿到的只有宿主判定后的 DTO（替身回答 empty），回执里不带任何选段内容。
      const lines = await waitForLog(harness, (log) =>
        log.some((line) => line.startsWith("selection:ok:")),
      );
      assert.ok(
        lines.some((line) => line === 'selection:ok:{"kind":"empty"}'),
        JSON.stringify(lines),
      );
      assert.ok(!JSON.stringify(reply).includes("empty"));

      // 撤权后同一实例立即拒绝，且不再发起第二次读取。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [SELECTION_CAPABILITY.id],
        workspaceKey: ref.workspaceKey,
      });
      const revoked = await runnerInvoke(harness, ref, {
        actionId: "selection",
        commandId: "selection-revoked",
        instanceId: after.instanceId,
      });
      assert.equal(invokedReceipt(expectOk(revoked)).code, "plugin_capability_revoked");
      assert.equal(
        (await readLog(harness)).filter((line) => line.startsWith("call:selection:")).length,
        1,
      );
    },
    undefined,
    undefined,
    undefined,
    (binding, input) => {
      assert.deepEqual(binding.scope, {
        kind: "session",
        sessionId: SESSION_ID,
        workspaceKey: WORKSPACE_IDENTITY,
      });
      assert.deepEqual(binding.target, {
        family: "capability",
        id: "session.selection.read",
        version: 1,
      });
      // 载荷只能是严格空对象：读哪一条不由插件决定。
      assert.deepEqual(input, {});
      return { kind: "empty" };
    },
  );
});

test("dispatches each content read with its own capability binding for the active session", async () => {
  let harnessRef: Harness | undefined;
  const reads: Array<{
    attachmentId: string;
    capability: string;
    sessionId: string | undefined;
    workspaceKey: string | undefined;
  }> = [];
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY, ATTACHMENT_METADATA_CAPABILITY]);
    },
    async (harness) => {
      harnessRef = harness;
      const ref = attachPort(harness);
      openSession(harness);
      const panel = await openRunnerPanel(harness, ref);
      // 独立授权：只授予附件元数据时，要求工具结果的单独/并列动作都不可触发。
      assert.ok(panel.enabledActionIds.includes("attachments"));
      assert.ok(!panel.enabledActionIds.includes("tools"));
      assert.ok(!panel.enabledActionIds.includes("both"));

      const attachments = await runnerInvoke(harness, ref, {
        actionId: "attachments",
        commandId: "attachments-1",
        instanceId: panel.instanceId,
      });
      assert.equal(invokedReceipt(expectOk(attachments)).outcome, "ok");
      // 读绑定目标恰为该操作的能力 ID，且属于真实附件与活动会话租约。
      assert.deepEqual(reads, [
        {
          attachmentId: attachmentIdFor("host-port-1", ref),
          capability: ATTACHMENT_METADATA_CAPABILITY.id,
          sessionId: SESSION_ID,
          workspaceKey: WORKSPACE_IDENTITY,
        },
      ]);
      const log = await readLog(harness);
      assert.ok(
        log.some(
          (line) => line.startsWith("content:ok:") && line.includes('"totalAttachments":0'),
        ),
        JSON.stringify(log),
      );

      // 未启用的动作在越过 Host 边界之前拒绝：读口不会被调用，子进程也不收帧。
      const denied = await runnerInvoke(harness, ref, {
        actionId: "tools",
        commandId: "tools-denied",
        instanceId: panel.instanceId,
      });
      assert.deepEqual(invokedReceipt(expectOk(denied)), {
        code: "plugin_panel_action_not_enabled",
        commandId: "tools-denied",
        outcome: "rejected",
        status: "invoked",
      });
      assert.equal(reads.length, 1);

      // 撤权后同一实例的读绑定立即失效：不进入读口，动作按已撤权结算。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [ATTACHMENT_METADATA_CAPABILITY.id],
        workspaceKey: ref.workspaceKey,
      });
      const revoked = await runnerInvoke(harness, ref, {
        actionId: "attachments",
        commandId: "attachments-revoked",
        instanceId: panel.instanceId,
      });
      assert.deepEqual(invokedReceipt(expectOk(revoked)), {
        code: "plugin_capability_revoked",
        commandId: "attachments-revoked",
        outcome: "rejected",
        status: "invoked",
      });
      assert.equal(reads.length, 1);
    },
    undefined,
    (binding, input) => {
      reads.push({
        attachmentId: binding.attachment.attachmentId,
        capability: binding.target.family === "capability" ? binding.target.id : "legacy",
        sessionId: binding.scope.sessionId,
        workspaceKey: binding.scope.workspaceKey,
      });
      // 读口收到的是仍在授权中的真实绑定：重新复核一次，证明不是仅靠形状断言。
      assert.ok(harnessRef, "harness must be ready before the content read");
      harnessRef.authority.authority.verifyBinding(binding);
      // 子进程只能提交操作与内容选择器：身份、工作区与附件都来自绑定。
      assert.deepEqual(input, { kind: "attachment-metadata", messageId: "msg-1" });
      assert.deepEqual(binding.target, {
        family: "capability",
        id: "session.attachments.metadata",
        version: 1,
      });
      return {
        attachments: [],
        attachmentsTruncated: false,
        branchGeneration: 1,
        messageId: "msg-1",
        sessionId: SESSION_ID,
        totalAttachments: 0,
      };
    },
  );
});

test("disconnect drops only the paired attachment's pending history read", async () => {
  const entered = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<{ totalEntries: number }>();
  let attempts = 0;
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY, HISTORY_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const desktop = await openRunnerPanel(harness, ref);
      const id = attachmentIdFor("paired-web", ref);
      const attachPhone = (connectionGeneration: number) => {
        harness.authority.clientAttachments.attachClient({
          attachmentId: id,
          connectionGeneration,
          kind: "mobile",
          profile: "web-remote-replayable",
          workspaceKey: ref.workspaceKey,
        });
      };
      attachPhone(1);
      const mobile = await openRunnerPanel(harness, ref, "paired-web");
      const history = {
        actionId: "history",
        commandId: "phone-read",
        instanceId: mobile.instanceId,
      };
      const pending = runnerInvoke(harness, ref, history, "paired-web");
      const signal = await entered.promise;
      try {
        harness.authority.clientAttachments.detachClient(id, 1);
        assert.equal(invokedReceipt(expectOk(await pending)).outcome, "rejected");
        assert.equal(signal.aborted, true);
      } finally {
        release.resolve({ totalEntries: 99 });
      }
      attachPhone(2);
      expectError(
        await runnerInvoke(harness, ref, history, "paired-web"),
        "plugin_capability_detached",
      );
      expectError(
        await harness.panel.request(
          frame(
            {
              connectionId: "paired-web",
              connectionGeneration: 2,
              operation: invokeOperation(history),
            },
            ref,
          ),
        ),
        "plugin_capability_detached",
      );
      assert.equal(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "history",
              commandId: "desktop-read",
              instanceId: desktop.instanceId,
            }),
          ),
        ).outcome,
        "ok",
      );
      assert.deepEqual(
        (await readLog(harness)).filter((line) => line.startsWith("history:")),
        ["history:ok:3"],
      );
      assert.equal(attempts, 2);
    },
    (_binding, _input, signal) => {
      attempts += 1;
      if (attempts !== 1) return { totalEntries: 3 };
      entered.resolve(signal);
      return release.promise;
    },
  );
});

test("opens a runner panel only with the separate execution grant and enables just the published action contract", async () => {
  await withHarness(
    async (harness) => {
      // 只有展示授权：runner 面板照旧可打开，但没有实例句柄。
      await grantUi(harness, [VIEW_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const displayOnly = openedPanel(
        expectOk(
          await harness.panel.request(
            frame({ connectionId: "host-port-1", operation: openOperation(harness.pluginId) }, ref),
          ),
        ),
      );
      assert.equal(displayOnly.runner, undefined);
      // 动作声明 ID 只用于渲染禁用状态：全部保留，但没有一个可触发。
      assert.deepEqual(displayOnly.actionIds, [
        "run",
        "shared",
        "clickless",
        "inspect",
        "slow",
        "fail",
        "hold",
      ]);
      assert.equal(JSON.stringify(displayOnly).includes("instanceId"), false);

      // 首次授予执行授权后，下一次打开按已落盘授权裁决，无需重载会话。
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
      const runner = await openRunnerPanel(harness, ref);
      // 目录发布的那一个显式动作契约之外都不进入可触发集合。
      assert.deepEqual(runner.enabledActionIds, ["run", "slow", "fail", "hold"]);
      assert.match(runner.instanceId, /^[0-9a-f-]{36}$/);
      // 重复打开同一面板收口到同一实例：重新渲染不额外占额度、也不换句柄。
      const reopened = await openRunnerPanel(harness, ref);
      assert.deepEqual(reopened, runner);
      // 没有执行请求就绝不启动子进程。
      assert.deepEqual(await readLog(harness), []);
    },
  );
});

test("executes a granted action once per commandId and replays only the stored receipt", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);

      const first = invokedReceipt(
        expectOk(
          await runnerInvoke(harness, ref, {
            actionId: "run",
            commandId: "c-1",
            instanceId: runner.instanceId,
          }),
        ),
      );
      // 终态只有共享协议的 ok / error / rejected，不再有第二套 succeeded / failed。
      assert.deepEqual(first, { commandId: "c-1", outcome: "ok", status: "invoked" });
      // 回执不含子进程输出或诊断。
      assert.equal("output" in first, false);

      // 相同 commandId 永不重跑：拿回同一份终态，子进程只收到一次 call。
      const replay = invokedReceipt(
        expectOk(
          await runnerInvoke(harness, ref, {
            actionId: "run",
            commandId: "c-1",
            instanceId: runner.instanceId,
          }),
        ),
      );
      assert.deepEqual(replay, first);
      assert.deepEqual(await waitForCalls(harness, 1), ["call:run:null"]);

      // 新 commandId 才真正执行；归一后的表单值只含该动作表单声明的字段。
      const second = invokedReceipt(
        expectOk(
          await runnerInvoke(harness, ref, {
            actionId: "run",
            commandId: "c-2",
            instanceId: runner.instanceId,
            payload: { count: 3, value: "ok" },
          }),
        ),
      );
      assert.equal(second.outcome, "ok");
      assert.deepEqual(await waitForCalls(harness, 2), [
        "call:run:null",
        'call:run:{"count":3,"value":"ok"}',
      ]);

      // 子进程自报的失败只按宿主码交付：插件自报的 code/message 不进回执。
      const failure = invokedReceipt(
        expectOk(
          await runnerInvoke(harness, ref, {
            actionId: "fail",
            commandId: "c-fail",
            instanceId: runner.instanceId,
          }),
        ),
      );
      assert.deepEqual(failure, {
        code: "plugin_runner_failed",
        commandId: "c-fail",
        outcome: "error",
        status: "invoked",
      });
      assert.equal(JSON.stringify(failure).includes("plugin_child_failure"), false);
      assert.equal(JSON.stringify(failure).includes("child reported failure"), false);
    },
  );
});

test("rejects payloads that the action's own form does not declare, before starting the executable", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);

      // 只接受与动作绑定的表单字段与声明类型：别的动作的字段、未知字段、类型不符都不转交。
      for (const payload of [{ note: "secret" }, { other: "x" }, { count: "5" }, { value: 5 }]) {
        const receipt = invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "run",
              commandId: `c-${JSON.stringify(payload)}`,
              instanceId: runner.instanceId,
              payload,
            }),
          ),
        );
        assert.deepEqual(receipt, {
          code: "plugin_panel_input_invalid",
          commandId: receipt.commandId,
          outcome: "rejected",
          status: "invoked",
        });
      }

      // Host 自己的身份字段不能靠动作载荷补：整帧按无效拒绝，连回执都不发。
      expectError(
        await runnerInvoke(harness, ref, {
          actionId: "run",
          commandId: "c-reserved",
          instanceId: runner.instanceId,
          payload: { sessionId: "other-session", value: "x" },
        }),
        "plugin_capability_invalid",
      );

      // 按钮动作没有兼容的表单控件：带载荷一律拒绝，不接受任意 JSON。
      const buttonInput = invokedReceipt(
        expectOk(
          await runnerInvoke(harness, ref, {
            actionId: "slow",
            commandId: "c-button-input",
            instanceId: runner.instanceId,
            payload: { value: "x" },
          }),
        ),
      );
      assert.deepEqual(buttonInput, {
        code: "plugin_panel_input_not_accepted",
        commandId: "c-button-input",
        outcome: "rejected",
        status: "invoked",
      });

      // 未越过 Host 边界的调用不启动子进程：异常输入到达不了可执行入口。
      assert.deepEqual(await readLog(harness), []);
    },
  );
});

test("refuses actions outside the published contract without touching the runner", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      for (const actionId of ["shared", "clickless", "inspect", "undeclared"]) {
        const receipt = invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId,
              commandId: `c-${actionId}`,
              instanceId: runner.instanceId,
            }),
          ),
        );
        assert.deepEqual(receipt, {
          code: "plugin_panel_action_not_enabled",
          commandId: `c-${actionId}`,
          outcome: "rejected",
          status: "invoked",
        });
      }
      // 未接纳的动作不启动进程，也不产生任何子进程帧。
      assert.deepEqual(await readLog(harness), []);
    },
  );
});

test("excludes composer context IDs from Host actions even with conflicting routes", async () => {
  const submitted: string[] = [];
  const instances = new NativePluginPanelRunnerInstances(undefined, undefined, undefined, {
    submitSessionInput: async ({ commandId }) => {
      submitted.push(commandId);
      return { commandId, revisionAtDecision: 1, status: "accepted" };
    },
  });
  await withHarness(
    async (harness) => { await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]); },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      await openRunnerPanel(harness, ref);
      const contribution = harness.authority.listAssembledContributions(ref.workspaceKey)
        .find(({ pluginId }) => pluginId === harness.pluginId)?.contributions
        .find((entry): entry is PluginUiContribution => isPluginUiContribution(entry) && entry.id === RUNNER_PANEL_ID);
      assert.ok(contribution);
      const owner = {
        attachmentId: attachmentIdFor("host-port-1", ref),
        runtime: harness.authority,
        sessionId: SESSION_ID,
        workspaceKey: ref.workspaceKey,
      };
      // 直接送入已类型化视图，测试 Host 准入的独立防线，而不是清单解析器。
      const opened = instances.open({
        ...owner,
        contribution,
        pluginId: harness.pluginId,
        scope: { kind: "session", sessionId: SESSION_ID, workspaceKey: ref.workspaceKey },
        view: {
          items: [
            { action: "run", title: "Run", type: "button" },
            { items: [
              { action: "run", adds: "composer-context", text: "Local rules", title: "Add", type: "button" },
              { action: "slow", adds: "composer-context", text: "Local notes", title: "Add", type: "button" },
            ], type: "list" },
            { action: "slow", submits: "session-input", text: "Send now", title: "Send", type: "button" },
            { action: "fail", title: "Fail", type: "button" },
          ],
          type: "list",
        },
      });
      assert.equal(opened.status, "opened");
      assert.deepEqual(opened.block.enabledActionIds, ["fail", "hold"]);
      for (const actionId of ["run", "slow"]) {
        const commandId = `local-${actionId}`;
        assert.deepEqual(await instances.invoke({ ...owner, actionId, commandId, instanceId: opened.block.instanceId }), {
          code: "plugin_panel_action_not_enabled", commandId, outcome: "rejected", status: "invoked",
        });
      }
      assert.deepEqual(submitted, []);
      assert.deepEqual(await readLog(harness), []);

      const command = { ...owner, commandId: "host-command", instanceId: opened.block.instanceId };
      const settled = await instances.invoke({ ...command, actionId: "fail" });
      assert.deepEqual(settled, {
        code: "plugin_runner_failed", commandId: command.commandId, outcome: "error", status: "invoked",
      });
      assert.deepEqual(await instances.invoke({ ...command, actionId: "run" }), {
        code: "plugin_panel_action_not_enabled", commandId: command.commandId, outcome: "rejected", status: "invoked",
      });
      assert.deepEqual(await calls(harness), ["call:fail:null"]);
    },
  );
});

test("keeps other connections and sessions out of an existing instance", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      // 同一工作区的另一个端口与另一个会话：都各自登记，但不是这个实例的归属。
      attachPort(harness, "host-port-2");
      openSession(harness, OTHER_SESSION_ID);

      const attempt = (
        options: { connectionId: string; sessionId: string },
        operation: Record<string, unknown>,
      ) =>
        harness.panel.request(
          frame({ connectionId: options.connectionId, operation }, ref, options.sessionId),
        );

      for (const options of [
        { connectionId: "host-port-2", sessionId: SESSION_ID },
        { connectionId: "host-port-1", sessionId: OTHER_SESSION_ID },
      ]) {
        expectError(
          await attempt(
            options,
            invokeOperation({
              actionId: "run",
              commandId: "c-foreign",
              instanceId: runner.instanceId,
            }),
          ),
          "plugin_capability_detached",
        );
        // 别人的句柄也关不掉：回答与「未知实例」完全相同。
        expectError(
          await attempt(options, { instanceId: runner.instanceId, kind: "close" }),
          "plugin_capability_detached",
        );
      }
      expectError(
        await attempt(
          { connectionId: "host-port-1", sessionId: SESSION_ID },
          invokeOperation({
            actionId: "run",
            commandId: "c-unknown",
            instanceId: "00000000-0000-4000-8000-000000000000",
          }),
        ),
        "plugin_capability_detached",
      );

      // 归属者仍可执行该实例：别人的尝试没有动过它。
      const receipt = invokedReceipt(
        expectOk(
          await attempt(
            { connectionId: "host-port-1", sessionId: SESSION_ID },
            invokeOperation({
              actionId: "run",
              commandId: "c-owner",
              instanceId: runner.instanceId,
            }),
          ),
        ),
      );
      assert.equal(receipt.outcome, "ok");
    },
  );
});

test("close settles in-flight work and never re-executes afterwards", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      const closeFrame = () =>
        harness.panel.request(
          frame(
            {
              connectionId: "host-port-1",
              operation: { instanceId: runner.instanceId, kind: "close" },
            },
            ref,
          ),
        );
      const slowInvoke = runnerInvoke(harness, ref, {
        actionId: "slow",
        commandId: "c-slow",
        instanceId: runner.instanceId,
      });
      // 关闭先到：实例立刻摘除，在途调用按换代失败结算，不再写帧也不交付结果。
      assert.deepEqual(expectOk(await closeFrame()), { status: "closed" });
      const settled = invokedReceipt(expectOk(await slowInvoke));
      assert.deepEqual(settled, {
        code: "plugin_capability_detached",
        commandId: "c-slow",
        outcome: "rejected",
        status: "invoked",
      });

      expectError(await closeFrame(), "plugin_capability_detached");
      expectError(
        await runnerInvoke(harness, ref, {
          actionId: "run",
          commandId: "c-after",
          instanceId: runner.instanceId,
        }),
        "plugin_capability_detached",
      );
      assert.deepEqual(await calls(harness), []);
    },
  );
});

test("settles an already-pending child call as detached when the panel closes", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      const pending = runnerInvoke(harness, ref, {
        actionId: "hold",
        commandId: "c-hold",
        instanceId: runner.instanceId,
      });
      // 子进程确实收到 call 帧（夹具日志是确定信号），且它还在挂着等放行：
      // 下面关闭的是真实的在途调用，而不是「还没 spawn」的调用。
      await waitForCallFrame(harness, "call:hold:null");

      assert.deepEqual(
        expectOk(
          await harness.panel.request(
            frame(
              {
                connectionId: "host-port-1",
                operation: { instanceId: runner.instanceId, kind: "close" },
              },
              ref,
            ),
          ),
        ),
        { status: "closed" },
      );

      // 关闭期间的在途调用按 detached 结算为 rejected：runner 自己的中断码不作为回执码。
      assert.deepEqual(invokedReceipt(expectOk(await pending)), {
        code: "plugin_capability_detached",
        commandId: "c-hold",
        outcome: "rejected",
        status: "invoked",
      });
      // 关闭之后同一实例再也不能执行：只有原先那一次 call 帧，也没有迟到的结果。
      expectError(
        await runnerInvoke(harness, ref, {
          actionId: "hold",
          commandId: "c-after",
          instanceId: runner.instanceId,
        }),
        "plugin_capability_detached",
      );
      assert.deepEqual(await calls(harness), ["call:hold:null"]);
      assert.deepEqual(resultAttempts(await readLog(harness)), []);
    },
  );
});

test("withholds late results when only the run grant is revoked mid-call", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);

      let settled = false;
      const pending = runnerInvoke(harness, ref, {
        actionId: "hold",
        commandId: "c-hold",
        instanceId: runner.instanceId,
      }).then((outcome) => {
        settled = true;
        return outcome;
      });
      await waitForCallFrame(harness, "call:hold:null");

      // 只撤执行授权，展示授权仍在：撤权不会凭空结算在途调用，也不会代它交付结果。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [RUN_CAPABILITY.id],
        workspaceKey: workspaceKey(WORKSPACE_IDENTITY, harness.workspacePath),
      });
      assert.equal(settled, false);

      // 放行后子进程真的发来 result（连发两次）：两者都只能按失败结算，不得当作已交付。
      await releaseHeldCall(harness);
      const released = await waitForLog(harness, (lines) => resultAttempts(lines).length >= 2);
      assert.deepEqual(resultAttempts(released), ["result-sent:hold:1", "result-sent:hold:2"]);
      assert.deepEqual(invokedReceipt(expectOk(await pending)), {
        code: "plugin_capability_revoked",
        commandId: "c-hold",
        outcome: "rejected",
        status: "invoked",
      });

      // 重复 commandId 拿回同一份 rejected 终态：不会被迟到的 result 重写成 ok。
      const replay = invokedReceipt(
        expectOk(
          await runnerInvoke(harness, ref, {
            actionId: "hold",
            commandId: "c-hold",
            instanceId: runner.instanceId,
          }),
        ),
      );
      assert.deepEqual(replay, {
        code: "plugin_capability_revoked",
        commandId: "c-hold",
        outcome: "rejected",
        status: "invoked",
      });

      // 新 commandId 在授权复核处被拒，不再启动子进程。
      assert.deepEqual(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "hold",
              commandId: "c-after",
              instanceId: runner.instanceId,
            }),
          ),
        ),
        {
          code: "plugin_capability_revoked",
          commandId: "c-after",
          outcome: "rejected",
          status: "invoked",
        },
      );
      assert.deepEqual(await calls(harness), ["call:hold:null"]);

      // 展示授权仍在：面板照旧打开，只是没有执行句柄。
      const displayOnly = openedPanel(
        expectOk(
          await harness.panel.request(
            frame({ connectionId: "host-port-1", operation: openOperation(harness.pluginId) }, ref),
          ),
        ),
      );
      assert.equal(displayOnly.runner, undefined);
    },
  );
});

test("tears instances down with the attachment, the session owner and host dispose", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness, "port-a");
      const session = openSession(harness);
      const runner = await openRunnerPanel(harness, ref, "port-a");
      assert.equal(
        invokedReceipt(
          expectOk(
            await runnerInvoke(
              harness,
              ref,
              { actionId: "run", commandId: "c-before", instanceId: runner.instanceId },
              "port-a",
            ),
          ),
        ).outcome,
        "ok",
      );

      // 附件 detach：该连接的面板实例随连接关闭消失。
      harness.authority.clientAttachments.detachClient(attachmentIdFor("port-a", ref), 1);
      expectError(
        await runnerInvoke(
          harness,
          ref,
          { actionId: "run", commandId: "c-after-detach", instanceId: runner.instanceId },
          "port-a",
        ),
        "plugin_capability_detached",
      );

      // 会话 owner 归还：实例随租约结束关闭，重开的会话拿到全新的实例。
      attachPort(harness, "port-b");
      session?.();
      const resumed = openSession(harness);
      const nextRunner = await openRunnerPanel(harness, ref, "port-b");
      assert.notEqual(nextRunner.instanceId, runner.instanceId);
      resumed?.();
      expectError(
        await runnerInvoke(
          harness,
          ref,
          { actionId: "run", commandId: "c-after-session", instanceId: nextRunner.instanceId },
          "port-b",
        ),
        "plugin_capability_detached",
      );

      // Host dispose：剩余实例与子进程一并回收，回收是异步的但会被等待。
      const lastSession = openSession(harness);
      attachPort(harness, "port-c");
      const lastRunner = await openRunnerPanel(harness, ref, "port-c");
      await harness.authority.dispose();
      expectError(
        await runnerInvoke(
          harness,
          ref,
          { actionId: "run", commandId: "c-after-dispose", instanceId: lastRunner.instanceId },
          "port-c",
        ),
        "plugin_capability_detached",
      );
      const lines = await waitForLog(harness, (log) =>
        log.some((line) => line.startsWith("shutdown:")),
      );
      assert.ok(
        lines.some((line) => line.startsWith("shutdown:")),
        JSON.stringify(lines),
      );
      lastSession?.();
    },
  );
});

test("bounds instances, tracked commands and concurrent commands", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      // 装配是异步的：等当前装配完成，才能从副本里读声明。
      await harness.authority.waitForAssembly();
      const contribution = harness.authority
        .listAssembledContributions(ref.workspaceKey)
        .flatMap((generation) => generation.contributions)
        .find(
          (item): item is PluginUiContribution =>
            isPluginUiContribution(item) && item.id === RUNNER_PANEL_ID,
        );
      assert.ok(contribution);
      const owner = {
        attachmentId: attachmentIdFor("host-port-1", ref),
        runtime: harness.authority,
        scope: { kind: "session" as const, sessionId: SESSION_ID, workspaceKey: ref.workspaceKey },
        sessionId: SESSION_ID,
        view: RUNNER_VIEW,
        workspaceKey: ref.workspaceKey,
      };

      // 重复打开同一附件/会话/贡献收口到同一实例：不额外占额度。
      const registry = new NativePluginPanelRunnerInstances({
        maxInstances: 1,
        maxPendingCommands: 1,
        maxTrackedCommands: 1,
      });
      const opened = registry.open({ ...owner, contribution, pluginId: harness.pluginId });
      assert.equal(opened.status, "opened");
      if (opened.status !== "opened") return;
      assert.deepEqual(opened.block.enabledActionIds, ["run", "slow", "fail", "hold"]);
      assert.deepEqual(registry.open({ ...owner, contribution, pluginId: harness.pluginId }), {
        block: opened.block,
        status: "opened",
      });
      // 额度满时另一个会话只展示，不淘汰别人正在用的实例。
      openSession(harness, OTHER_SESSION_ID);
      assert.deepEqual(
        registry.open({
          ...owner,
          contribution,
          pluginId: harness.pluginId,
          scope: {
            kind: "session",
            sessionId: OTHER_SESSION_ID,
            workspaceKey: ref.workspaceKey,
          },
          sessionId: OTHER_SESSION_ID,
        }),
        { status: "unavailable" },
      );
      const instanceId = opened.block.instanceId;

      // 已跟踪命令额度：达到上限后新 commandId 直接失败，不淘汰旧终态（否则重复 ID 就能重跑）。
      const run = (commandId: string) =>
        registry.invoke({ ...owner, actionId: "run", commandId, instanceId });
      assert.deepEqual(await run("c-1"), {
        commandId: "c-1",
        outcome: "ok",
        status: "invoked",
      });
      assert.deepEqual(await run("c-2"), {
        code: "plugin_panel_command_limit",
        commandId: "c-2",
        outcome: "rejected",
        status: "invoked",
      });
      // 重复 c-1 拿回同一份终态，仍然只有一次真实执行。
      assert.deepEqual(await run("c-1"), {
        commandId: "c-1",
        outcome: "ok",
        status: "invoked",
      });
      assert.deepEqual(await calls(harness), ["call:run:null"]);
      await registry.dispose();

      // 在途命令额度：慢动作占住在途额度时，新 commandId 明确失败而不是排队堆积。
      const concurrent = new NativePluginPanelRunnerInstances({
        maxInstances: 2,
        maxPendingCommands: 1,
        maxTrackedCommands: 4,
      });
      const second = concurrent.open({ ...owner, contribution, pluginId: harness.pluginId });
      assert.equal(second.status, "opened");
      if (second.status !== "opened") return;
      const slow = concurrent.invoke({
        ...owner,
        actionId: "slow",
        commandId: "c-slow",
        instanceId: second.block.instanceId,
      });
      assert.deepEqual(
        await concurrent.invoke({
          ...owner,
          actionId: "run",
          commandId: "c-busy",
          instanceId: second.block.instanceId,
        }),
        {
          code: "plugin_panel_busy",
          commandId: "c-busy",
          outcome: "rejected",
          status: "invoked",
        },
      );
      assert.equal((await slow).status, "invoked");
      await concurrent.dispose();
    },
  );
});

test("keeps the shared panel protocol as the only wire boundary", () => {
  const workspace = { workspaceKey: "/demo", workspacePath: "/demo" };
  const envelope = {
    attachmentId: "host-port-1",
    connectionGeneration: 1,
    sessionId: SESSION_ID,
    workspace,
  };
  // 共享 schema 是唯一的 invoke/close 解析器：成功路径与生产派发同一份形状。
  assert.equal(
    zcodeNativePluginPanelParamsSchema.safeParse({
      ...envelope,
      operation: { actionId: "run", commandId: "c-1", instanceId: "i-1", kind: "invoke" },
    }).success,
    true,
  );
  assert.equal(
    zcodeNativePluginPanelParamsSchema.safeParse({
      ...envelope,
      operation: { instanceId: "i-1", kind: "close" },
    }).success,
    true,
  );
  for (const operation of [
    // 身份字段不能由插件请求补齐或覆盖。
    { actionId: "run", commandId: "c-1", instanceId: "i-1", kind: "invoke", pluginId: "x" },
    { actionId: "run", commandId: "c-1", instanceId: "i-1", kind: "invoke", scope: "session" },
    { actionId: "run", commandId: "c-1", instanceId: "i-1", kind: "invoke", leaseId: "lease" },
    // 输入只接受有界标量；嵌套对象在共享 schema 就被拒，没有第二套更宽松的解析器。
    {
      actionId: "run",
      commandId: "c-1",
      input: { nested: { value: 1 } },
      instanceId: "i-1",
      kind: "invoke",
    },
    // 未知操作不会被这一份 schema 接受。
    { instanceId: "i-1", kind: "subscribe" },
  ]) {
    assert.equal(
      zcodeNativePluginPanelParamsSchema.safeParse({ ...envelope, operation }).success,
      false,
      JSON.stringify(operation),
    );
  }
  // 带实例句柄的 opened 快照仍是同一份 result schema 的形状。
  const opened = zcodeNativePluginPanelResultSchema.safeParse({
    panel: {
      actionIds: ["run"],
      contributionId: RUNNER_PANEL_ID,
      pluginId: "demo@fixture-market",
      runner: { enabledActionIds: ["run"], instanceId: "i-1" },
      title: "Live panel",
      viewJson: JSON.stringify(RUNNER_VIEW),
    },
    status: "opened",
  });
  assert.equal(opened.success, true, JSON.stringify(opened));
  // 终态只发布共享枚举；插件自报的码不在其中。
  assert.deepEqual(
    zcodeNativePluginPanelResultSchema.safeParse({
      commandId: "c-1",
      outcome: "succeeded",
      status: "invoked",
    }).success,
    false,
  );
});
/**
 * task 4.5 的 Host 侧会话输入 admission：声明 `submits: "session-input"` 的连接点由 Host 提交
 * 成一次会话输入，而不是执行 runner。
 *
 * - 目标会话、插件来源与正文来源都取自实例句柄与冻结声明，请求里没有这些字段；
 * - 同一 `commandId` 只写入一次，重复调用拿同一份终态；
 * - 正文无效、实例失效、会话不符与撤权都在越界前拒绝，不产生提交；
 * - 回执只有稳定状态与码，不含会话内容。
 */
test("admits panel session input from the frozen instance instead of running the runner", async () => {
  const commits: Array<Parameters<NativePluginPanelSessionInputPort["submitSessionInput"]>[0]> = [];
  const port: NativePluginPanelSessionInputPort = {
    submitSessionInput: (request) => {
      commits.push(request);
      return Promise.resolve({
        commandId: request.commandId,
        revisionAtDecision: 1,
        status: "accepted",
      });
    },
  };
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      // 会话输入连接点与 runner 动作都由同一份执行授权启用。
      assert.deepEqual(runner.enabledActionIds, ["ask", "brief", "run", "slow", "fail", "hold"]);

      // 按钮：正文取声明文案；实例、会话与来源全部由 Host 给出。
      expectOk(
        await runnerInvoke(harness, ref, {
          actionId: "ask",
          commandId: "input-1",
          instanceId: runner.instanceId,
        }),
      );
      // 同一 commandId 的重放只拿同一份终态，不追加第二条输入。
      assert.deepEqual(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "ask",
              commandId: "input-1",
              instanceId: runner.instanceId,
            }),
          ),
        ),
        { commandId: "input-1", outcome: "ok", status: "invoked" },
      );
      assert.deepEqual(commits, [
        {
          commandId: "input-1",
          sessionId: SESSION_ID,
          source: { contributionId: RUNNER_PANEL_ID, pluginId: harness.pluginId },
          text: "Summarize this session",
        },
      ]);
      // 会话输入不启动也不复用 runner：子进程一次调用都没有。
      assert.deepEqual(await calls(harness), []);

      // 表单：只取声明文本字段归一后的正文，声明过的其它字段不进正文。
      expectOk(
        await runnerInvoke(harness, ref, {
          actionId: "brief",
          commandId: "input-2",
          instanceId: runner.instanceId,
          payload: { count: 3, note: "  这版改了什么？  " },
        }),
      );
      assert.equal(commits[1]?.text, "这版改了什么？");
      assert.equal(commits[1]?.sessionId, SESSION_ID);

      // 正文无效（缺字段、空白、非文本、超长）一律在越界前拒绝，不产生提交：
      // 取值类型对不上声明控件时先由控件校验拒绝，其余由正文归一口径拒绝。
      for (const [commandId, payload, code] of [
        ["invalid-1", {}, "native_panel_input_invalid"],
        ["invalid-2", { note: "   " }, "native_panel_input_invalid"],
        ["invalid-3", { note: 42 }, "plugin_panel_input_invalid"],
        ["invalid-4", { note: "x".repeat(501) }, "native_panel_input_invalid"],
      ] as const) {
        assert.deepEqual(
          invokedReceipt(
            expectOk(
              await runnerInvoke(harness, ref, {
                actionId: "brief",
                commandId,
                instanceId: runner.instanceId,
                payload,
              }),
            ),
          ),
          { code, commandId, outcome: "rejected", status: "invoked" },
        );
      }
      // 按钮不接受任何载荷：带了也不当会话输入执行。
      assert.deepEqual(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "ask",
              commandId: "invalid-button",
              instanceId: runner.instanceId,
              payload: { note: "x" },
            }),
          ),
        ),
        {
          code: "plugin_panel_input_not_accepted",
          commandId: "invalid-button",
          outcome: "rejected",
          status: "invoked",
        },
      );
      assert.equal(commits.length, 2);

      // 别的会话拿到句柄也用不了：拒绝与未知实例相同，且不产生提交。
      expectError(
        await runnerInvoke(
          harness,
          ref,
          { actionId: "ask", commandId: "cross-session", instanceId: runner.instanceId },
          "host-port-1",
          OTHER_SESSION_ID,
        ),
        "plugin_capability_detached",
      );
      assert.equal(commits.length, 2);

      // 关闭后同一句柄不再写入。
      expectOk(
        await harness.panel.request(
          frame(
            {
              connectionId: "host-port-1",
              operation: { instanceId: runner.instanceId, kind: "close" },
            },
            ref,
          ),
        ),
      );
      expectError(
        await runnerInvoke(harness, ref, {
          actionId: "ask",
          commandId: "after-close",
          instanceId: runner.instanceId,
        }),
        "plugin_capability_detached",
      );
      assert.equal(commits.length, 2);
      assert.deepEqual(await calls(harness), []);
    },
    undefined,
    undefined,
    { input: true, submitSessionInput: port },
  );
});

test("settles panel session input with stable codes from the real admission rules", async () => {
  const answers: Array<"accepted" | "confirmation" | "failed" | "rejected"> = [
    "confirmation",
    "failed",
    "rejected",
  ];
  const commits: string[] = [];
  const port: NativePluginPanelSessionInputPort = {
    submitSessionInput: (request) => {
      commits.push(request.commandId);
      const answer = answers.shift() ?? "rejected";
      if (answer === "accepted") {
        return Promise.resolve({
          commandId: request.commandId,
          revisionAtDecision: 1,
          status: "accepted",
        });
      }
      if (answer === "confirmation") {
        return Promise.resolve({
          commandId: request.commandId,
          reasonCode: "heldQueueDispositionRequired",
          revisionAtDecision: 1,
          status: "rejected",
        });
      }
      if (answer === "failed") {
        return Promise.resolve({
          commandId: request.commandId,
          reasonCode: "fault.command.executionFailed",
          revisionAtDecision: 1,
          status: "failed",
        });
      }
      return Promise.resolve({
        commandId: request.commandId,
        reasonCode: "guard.queuePromotionBusy",
        revisionAtDecision: 1,
        status: "rejected",
      });
    },
  };
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      // 暂挂队列：面板不替用户清空或保留队列，只回答需要用户裁决。
      assert.deepEqual(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "ask",
              commandId: "queued-1",
              instanceId: runner.instanceId,
            }),
          ),
        ),
        {
          code: "native_panel_input_confirmation_required",
          commandId: "queued-1",
          outcome: "rejected",
          status: "invoked",
        },
      );
      // 越过边界后失败只交付面板自己的稳定码。
      assert.deepEqual(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "ask",
              commandId: "failed-1",
              instanceId: runner.instanceId,
            }),
          ),
        ),
        {
          code: "native_panel_input_failed",
          commandId: "failed-1",
          outcome: "error",
          status: "invoked",
        },
      );
      // 其它拒绝不复述 guard/队列内部的码或文案。
      assert.deepEqual(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "ask",
              commandId: "rejected-1",
              instanceId: runner.instanceId,
            }),
          ),
        ),
        {
          code: "native_panel_input_rejected",
          commandId: "rejected-1",
          outcome: "rejected",
          status: "invoked",
        },
      );
      assert.deepEqual(commits, ["queued-1", "failed-1", "rejected-1"]);

      // 撤权后同一实例立即拒绝，不再提交任何输入。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [RUN_CAPABILITY.id],
        workspaceKey: ref.workspaceKey,
      });
      assert.deepEqual(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "ask",
              commandId: "after-revoke",
              instanceId: runner.instanceId,
            }),
          ),
        ),
        {
          code: "plugin_capability_revoked",
          commandId: "after-revoke",
          outcome: "rejected",
          status: "invoked",
        },
      );
      assert.ok(!commits.includes("after-revoke"));
      assert.deepEqual(await calls(harness), []);
    },
    undefined,
    undefined,
    { input: true, submitSessionInput: port },
  );
});

test("renews the panel input window and keeps the conversation inbox as the only inbox", async () => {
  // 会话侧的真实 CommandInbox 是输入命令唯一的 admission 与幂等边界：
  // 测试只把它包成一个网关，并记录真正写入的次数。
  const writes: string[] = [];
  const inbox = new CommandInbox({ getLogEpoch: () => "epoch-1", getRevision: () => 1 });
  const port = createNativePluginPanelSessionInputPort(() => ({
    handleCommand: async (raw: unknown) => {
      const outcome = await inbox.handle(raw);
      if (outcome.kind === "ack") return outcome.ack;
      writes.push(outcome.envelope.commandId);
      outcome.settle({ status: "accepted" });
      return outcome.ack;
    },
  }));
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      const submit = async (commandId: string) =>
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, { actionId: "ask", commandId, instanceId: runner.instanceId }),
          ),
        );

      // 额度（与已跟踪命令同一上限）用满：每一次都真的经会话 inbox 接纳。
      for (let index = 0; index < NATIVE_PLUGIN_PANEL_RUNNER_LIMITS.maxTrackedCommands; index += 1) {
        const commandId = `window-${index}`;
        assert.deepEqual(await submit(commandId), { commandId, outcome: "ok", status: "invoked" });
      }
      assert.equal(writes.length, NATIVE_PLUGIN_PANEL_RUNNER_LIMITS.maxTrackedCommands);

      // 下一次仍能提交：窗口滚动退休最早的已结算回执，长驻面板不会永久只读。
      assert.deepEqual(await submit("window-renewed"), {
        commandId: "window-renewed",
        outcome: "ok",
        status: "invoked",
      });
      assert.equal(writes.length, NATIVE_PLUGIN_PANEL_RUNNER_LIMITS.maxTrackedCommands + 1);

      // 已被面板窗口退休的 commandId 交回会话 CommandInbox：该会话仍保存这个键，
      // 按既有幂等边界回答 duplicate（面板收口成 ok），不写第二条输入。
      assert.deepEqual(await submit("window-0"), {
        commandId: "window-0",
        outcome: "ok",
        status: "invoked",
      });
      assert.equal(writes.length, NATIVE_PLUGIN_PANEL_RUNNER_LIMITS.maxTrackedCommands + 1);

      // 窗口内的重复仍原样回放那一份终态，也不再写。
      assert.deepEqual(await submit("window-renewed"), {
        commandId: "window-renewed",
        outcome: "ok",
        status: "invoked",
      });
      assert.equal(writes.length, NATIVE_PLUGIN_PANEL_RUNNER_LIMITS.maxTrackedCommands + 1);
      // 会话输入不启动也不复用 runner。
      assert.deepEqual(await calls(harness), []);
    },
    undefined,
    undefined,
    { input: true, submitSessionInput: port },
  );
});

test("keeps in-flight panel input pinned while the input window renews", async () => {
  const commits: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const port: NativePluginPanelSessionInputPort = {
    submitSessionInput: async (request) => {
      commits.push(request.commandId);
      // 暂挂队列确认（取消）不越过 Host 边界，也不进会话命令终态表。
      if (request.commandId === "c-cancel") {
        return {
          commandId: request.commandId,
          reasonCode: "heldQueueDispositionRequired",
          revisionAtDecision: 1,
          status: "rejected",
        };
      }
      await gate;
      return { commandId: request.commandId, revisionAtDecision: 1, status: "accepted" };
    },
  };
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      await harness.authority.waitForAssembly();
      const contribution = harness.authority
        .listAssembledContributions(ref.workspaceKey)
        .flatMap((generation) => generation.contributions)
        .find(
          (item): item is PluginUiContribution =>
            isPluginUiContribution(item) && item.id === RUNNER_PANEL_ID,
        );
      assert.ok(contribution);
      const owner = {
        attachmentId: attachmentIdFor("host-port-1", ref),
        runtime: harness.authority,
        scope: { kind: "session" as const, sessionId: SESSION_ID, workspaceKey: ref.workspaceKey },
        sessionId: SESSION_ID,
        view: runnerView({ input: true }),
        workspaceKey: ref.workspaceKey,
      };
      // 输入窗口与已跟踪命令同一上限：1 让「在途 pin」「满额不淘汰」「结算后续期」都看得见。
      const registry = new NativePluginPanelRunnerInstances(
        { maxInstances: 1, maxPendingCommands: 4, maxTrackedCommands: 1 },
        undefined,
        undefined,
        port,
      );
      const opened = registry.open({ ...owner, contribution, pluginId: harness.pluginId });
      assert.equal(opened.status, "opened");
      if (opened.status !== "opened") return;
      const ask = (commandId: string) =>
        registry.invoke({
          ...owner,
          actionId: "ask",
          commandId,
          instanceId: opened.block.instanceId,
        });

      // 取消是稳定终态：窗口内重复回放同一份回执，不重复提交。
      const cancelled = {
        code: "native_panel_input_confirmation_required",
        commandId: "c-cancel",
        outcome: "rejected",
        status: "invoked",
      };
      assert.deepEqual(await ask("c-cancel"), cancelled);
      assert.deepEqual(await ask("c-cancel"), cancelled);
      assert.deepEqual(commits, ["c-cancel"]);

      // 在途输入始终 pin：同一 commandId 的并发请求共享那一份终态。
      const first = ask("c-flight");
      const duplicate = ask("c-flight");
      // 窗口被在途回执占满时新 commandId 明确失败，不淘汰在途、也不重发。
      assert.deepEqual(await ask("c-blocked"), {
        code: "plugin_panel_command_limit",
        commandId: "c-blocked",
        outcome: "rejected",
        status: "invoked",
      });
      release();
      const settled = { commandId: "c-flight", outcome: "ok", status: "invoked" };
      assert.deepEqual(await first, settled);
      assert.deepEqual(await duplicate, settled);
      assert.deepEqual(commits, ["c-cancel", "c-flight"]);

      // 结算后窗口续期：新输入让最早结算的回执退休，而不是永久只读。
      assert.deepEqual(await ask("c-after"), {
        commandId: "c-after",
        outcome: "ok",
        status: "invoked",
      });
      assert.deepEqual(commits, ["c-cancel", "c-flight", "c-after"]);
      await registry.dispose();
    },
    undefined,
    undefined,
    { input: true },
  );
});

test("keeps the runner path for actions that declare no session input", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      const run = await runnerInvoke(harness, ref, {
        actionId: "run",
        commandId: "runner-1",
        instanceId: runner.instanceId,
        payload: { value: "x" },
      });
      assert.deepEqual(invokedReceipt(expectOk(run)), {
        commandId: "runner-1",
        outcome: "ok",
        status: "invoked",
      });
      // 声明为会话输入的动作不存在于当前快照：不存在「降级成 runner」的路径。
      assert.deepEqual(
        invokedReceipt(
          expectOk(
            await runnerInvoke(harness, ref, {
              actionId: "ask",
              commandId: "no-route",
              instanceId: runner.instanceId,
            }),
          ),
        ),
        {
          code: "plugin_panel_action_not_enabled",
          commandId: "no-route",
          outcome: "rejected",
          status: "invoked",
        },
      );
      assert.deepEqual(await calls(harness), ['call:run:{"value":"x"}']);
    },
  );
});

test("answers the selection instance reader only for the live panel of this attachment", async () => {
  await withHarness(
    async (harness) => {
      await grantUi(harness, [VIEW_CAPABILITY, RUN_CAPABILITY]);
    },
    async (harness) => {
      const ref = attachPort(harness);
      openSession(harness);
      const runner = await openRunnerPanel(harness, ref);
      const query = {
        attachmentId: attachmentIdFor("host-port-1", ref),
        instanceId: runner.instanceId,
        pluginId: harness.pluginId,
        runtime: harness.authority,
        surface: "panel" as const,
        workspaceKey: ref.workspaceKey,
      };
      const identity = harness.panel.readSelectionInstance(query);
      assert.ok(identity, "a live panel must answer its binding identity");
      assert.equal(identity.pluginId, harness.pluginId);
      assert.equal(identity.instanceId, runner.instanceId);
      assert.equal(identity.surface, "panel");
      // 身份只与 `NativePluginBinding` 同源：读回来的绑定与代次就是实例打开时冻结的那一份。
      const binding = harness.authority.authority.readBinding(identity.bindingId);
      assert.ok(binding, "the answered binding must still be issued");
      assert.equal(identity.bindingGeneration, binding.generation);

      // 句柄、渲染面、附件、工作区与插件 id 都是索引，不是可以被放宽的身份。
      assert.equal(harness.panel.readSelectionInstance({ ...query, surface: "page" }), undefined);
      assert.equal(
        harness.panel.readSelectionInstance({ ...query, instanceId: "panel-forged" }),
        undefined,
      );
      assert.equal(
        harness.panel.readSelectionInstance({ ...query, pluginId: `${harness.pluginId}-other` }),
        undefined,
      );
      assert.equal(
        harness.panel.readSelectionInstance({ ...query, attachmentId: "other-attachment" }),
        undefined,
      );
      assert.equal(
        harness.panel.readSelectionInstance({ ...query, workspaceKey: "D:/work/other" }),
        undefined,
      );
      assert.equal(
        harness.panel.readSelectionInstance({ ...query, runtime: undefined as never }),
        undefined,
      );

      // 撤权后同一份展示绑定不再活：读不到就是在回答「这条连接没有当前实例」。
      await revokePluginCapabilities({
        pluginId: harness.pluginId,
        storageRoot: harness.pluginStorage,
        uiCapabilityIds: [VIEW_CAPABILITY.id],
        workspaceKey: workspaceKey(WORKSPACE_IDENTITY, harness.workspacePath),
      });
      assert.equal(harness.panel.readSelectionInstance(query), undefined);
    },
  );
});
