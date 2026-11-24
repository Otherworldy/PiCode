/**
 * OpenSpec 3.3「冷会话历史直读」验收：真实安装记录 + 真实授权库存 + 真实私有安装视图 +
 * 真实 `HostSessionRegistry`。
 *
 * 覆盖 `docs/specs/picode-native-plugin-cold-session-history.md`：
 * - 无 owner 租约的已存会话可分页、可搜索，DTO 与活会话同一份；
 * - 载荷里的身份字段一律按无效请求拒绝，且不触发授权、归属解析或会话读取；
 * - 没有 `session.read` 授权或贡献未声明它时不读正文；活会话优先，不换代、不顶替；
 * - 读取期间撤权、重新装配、附件换代或真实打开会话都不交付结果；
 * - 每次调用后作用域上没有残留租约，`createSession` 一次都没调用（冷读不启动 Agent）。
 *
 * 运行（仓库根目录）：
 * `pnpm exec tsx --test apps/picode-cli/packages/bootstrap/src/picode-protocol/native-plugin-cold-session-history.test.ts`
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
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import {
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type MessageId,
  type MessagePart,
  type MessageWithParts,
  type PartId,
  type PluginUiCapabilityGrantRequest,
  type ProjectId,
  type SessionId,
  type SessionInfo,
  type WorkspaceId,
} from "@picode/contracts";
import { HostSessionRegistry, workspaceKey, type RegistryOptions } from "@picode/pi-host";
import { attachmentIdFor } from "./native-plugin-attachment.js";
import { createProtocolNativePluginPanel } from "./native-plugin-panel.js";
import {
  NativePluginColdSessionHistoryError,
  readNativePluginColdSessionHistory,
  type NativePluginColdSessionHistoryErrorCode,
  type NativePluginColdSessionHistoryOptions,
} from "./native-plugin-cold-session-history.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import {
  createNativePluginStoredSessionResolver,
  type NativePluginStoredSessionResolver,
} from "./native-plugin-stored-session.js";
import type {
  PersistedSessionHistorySource,
  PluginSessionHistoryPage,
  PluginSessionHistorySearchPage,
} from "../picode-protocol-v4/plugin-session-history.js";
import type { NativePluginHistoryResult } from "../picode-protocol-v4/native-plugin-history-dispatch.js";

const WORKSPACE_IDENTITY = "D:/work/cold-history";
const SESSION_ID = "session-cold";
const OTHER_WORKSPACE = "D:/work/other";
const PLUGIN_NAME = "cold-reader";
const MARKETPLACE = "fixture-market";
const PANEL_CAPABILITY = { id: "session.panel.view", scope: "session", version: 1 } as const;
const READ_CAPABILITY = { id: "session.read", scope: "session", version: 1 } as const;
const RUN_CAPABILITY = { id: "session.panel.run", scope: "session", version: 1 } as const;
/** 声明 `session.read` 的面板贡献：冷读唯一接受的贡献形状。 */
const READER_ID = "reader";
/** 只声明展示能力：签发时必须因未声明 `session.read` 被拒。 */
const VIEWER_ID = "viewer";
const HEADER_TS = "2026-02-01T00:00:00.000Z";
const HEADER_TIME = Date.parse(HEADER_TS);

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

interface FakeSource extends PersistedSessionHistorySource {
  calls: string[];
}

interface Harness {
  attachmentId: string;
  authority: NativePluginRuntimeAuthority;
  createSessionCalls: () => number;
  installPath: string;
  pluginId: string;
  pluginStorage: string;
  registry: HostSessionRegistry;
  resolveCalls: Array<{ sessionId: string; workspaceKey: string }>;
  resolveStoredSession: NativePluginStoredSessionResolver;
  /** 历史读口被调用前的挂钩：用来在异步读取期间改变授权、附件或装配。 */
  setBeforeMessages: (hook: () => unknown) => void;
  source: FakeSource;
  workspacePath: string;
  workspaceKeyValue: string;
}

interface HarnessOptions {
  skipPrepare?: boolean;
  /** 会话元数据（`getSession` 的权威记录）；缺省用已存会话本身。 */
  session?: (sessionId: string) => SessionInfo | null;
  /** 持久消息；缺省为空，历史走 Pi JSONL。 */
  messages?: () => MessageWithParts[];
}

/** 与 `session-registry.ts` 的 legacy 目录同一表达式：目录名是身份的 base64url。 */
function hostedSessionDir(storageRoot: string, identity: string): string {
  return join(storageRoot, "pi-host-sessions", Buffer.from(identity).toString("base64url"));
}

function jsonlSession(sessionId: string, workspacePath: string): string {
  const message = (id: string, parentId: string | null, text: string, at: number) => ({
    id,
    message: { content: [{ text, type: "text" }], role: "user" },
    parentId,
    timestamp: new Date(HEADER_TIME + at).toISOString(),
    type: "message",
  });
  return `${[
    JSON.stringify({
      cwd: workspacePath,
      id: sessionId,
      timestamp: HEADER_TS,
      type: "session",
      version: 3,
    }),
    JSON.stringify(message("entry-1", null, "cold first question", 1_000)),
    JSON.stringify(message("entry-2", "entry-1", "cold second question", 2_000)),
    JSON.stringify(message("entry-3", "entry-2", "cold third question", 3_000)),
  ].join("\n")}\n`;
}

function sessionInfo(input: {
  sessionId: string;
  workspaceKeyValue: string;
  workspacePath: string;
}): SessionInfo {
  return {
    directory: input.workspacePath,
    id: input.sessionId as SessionId,
    projectID: "project-1" as ProjectId,
    slug: input.sessionId,
    taskType: "interactive",
    time: { created: HEADER_TIME, updated: HEADER_TIME + 5_000 },
    title: "Cold session",
    version: "1.0.0",
    workspaceID: input.workspaceKeyValue as WorkspaceId,
  };
}

function textPart(messageID: string, text: string): MessagePart {
  return {
    id: `${messageID}-text` as PartId,
    messageID: messageID as MessageId,
    sessionID: SESSION_ID as SessionId,
    text,
    type: "text",
  };
}

function userMessage(id: string, text: string): MessageWithParts {
  return {
    info: {
      agent: "picode",
      id: id as MessageId,
      role: "user",
      sessionID: SESSION_ID as SessionId,
      time: { created: HEADER_TIME },
    },
    parts: [textPart(id, text)],
  } as MessageWithParts;
}

/** 清单：两个会话面板贡献，只有 `reader` 声明 `session.read`。 */
async function writeInstallTree(installPath: string): Promise<void> {
  await mkdir(join(installPath, ".picode-plugin"), { recursive: true });
  const panel = (id: string, capabilities: string[]) => ({
    capabilities,
    id,
    kind: "ui",
    renderer: "native",
    scope: "session",
    slot: "session.panel",
    title: id,
    version: 1,
    view: { text: id, type: "text" },
  });
  await writeFile(
    join(installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      contributions: {
        entries: [
          panel(READER_ID, [PANEL_CAPABILITY.id, READ_CAPABILITY.id]),
          panel(VIEWER_ID, [PANEL_CAPABILITY.id]),
        ],
        schemaVersion: 1,
      },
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

async function createHarness(root: string, options: HarnessOptions = {}): Promise<Harness> {
  const workspacePath = join(root, "workspace");
  const storageRoot = join(root, "store");
  const piRoot = join(root, "pi");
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
  await writeInstallTree(installPath);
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
  const workspaceKeyValue = workspaceKey(WORKSPACE_IDENTITY, workspacePath);
  const ref = {
    workspaceIdentity: WORKSPACE_IDENTITY,
    workspaceKey: workspaceKeyValue,
    workspacePath,
  };
  const attachmentId = attachmentIdFor("host-port-1", ref);
  authority.clientAttachments.attachClient({
    attachmentId,
    connectionGeneration: 1,
    kind: "desktop",
    profile: "desktop-continuous",
    workspaceKey: workspaceKeyValue,
  });
  if (!options.skipPrepare)
    await authority.prepare({ workspaceKey: workspaceKeyValue, workspacePath });

  // 真实 Pi JSONL：legacy 身份目录 + header cwd，两个事实都要成立。
  await mkdir(hostedSessionDir(piRoot, workspaceKeyValue), { recursive: true });
  await writeFile(
    join(hostedSessionDir(piRoot, workspaceKeyValue), `${SESSION_ID}.jsonl`),
    jsonlSession(SESSION_ID, workspacePath),
  );
  let createSessionCalls = 0;
  const createSession: RegistryOptions["createSession"] = async (input) => {
    createSessionCalls += 1;
    return {
      abort: () => Promise.resolve(),
      dispose: () => undefined,
      isStreaming: false,
      sessionFile: input.sessionFile,
      sessionId: input.sessionId,
      subscribe: () => () => undefined,
    } as unknown as Awaited<ReturnType<RegistryOptions["createSession"]>>;
  };
  const registry = new HostSessionRegistry({
    createSession,
    nativeSessionsRoot: join(piRoot, "native"),
    storageRoot: piRoot,
  });

  const calls: string[] = [];
  let beforeMessages: (() => unknown) | undefined;
  const persisted =
    options.session ??
    ((id: string) => sessionInfo({ sessionId: id, workspaceKeyValue, workspacePath }));
  const source: FakeSource = {
    calls,
    async getSession(sessionID: SessionId) {
      calls.push("getSession");
      return persisted(String(sessionID)) ?? null;
    },
    async messages() {
      calls.push("messages");
      await beforeMessages?.();
      return options.messages?.() ?? [];
    },
  };
  const resolver = createNativePluginStoredSessionResolver({
    readSession: (sessionID) => source.getSession(sessionID),
    readTranscript: (input) => registry.readScopedSessionHistory(input),
  });
  const resolveCalls: Array<{ sessionId: string; workspaceKey: string }> = [];
  return {
    attachmentId,
    authority,
    createSessionCalls: () => createSessionCalls,
    installPath,
    pluginId,
    pluginStorage,
    registry,
    resolveCalls,
    resolveStoredSession: (input) => {
      resolveCalls.push({ ...input });
      return resolver(input);
    },
    setBeforeMessages: (hook) => {
      beforeMessages = hook;
    },
    source,
    workspaceKeyValue,
    workspacePath,
  };
}

/** 只授予 `session.read` 与展示能力：冷读的授权来自这两项。 */
async function grantHistory(
  harness: Harness,
  capabilities: readonly PluginUiCapabilityGrantRequest[] = [PANEL_CAPABILITY, READ_CAPABILITY],
) {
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
      workspaceKey: harness.workspaceKeyValue,
    },
  });
}

function readOptions(
  harness: Harness,
  patch: Partial<NativePluginColdSessionHistoryOptions> = {},
): NativePluginColdSessionHistoryOptions {
  return {
    attachmentId: harness.attachmentId,
    contributionId: READER_ID,
    pluginId: harness.pluginId,
    readPiHistory: (input) => harness.registry.readScopedSessionHistory(input),
    resolveStoredSession: harness.resolveStoredSession,
    runtime: harness.authority,
    sessionId: SESSION_ID,
    source: harness.source,
    workspaceKey: harness.workspaceKeyValue,
    ...patch,
  };
}

function read(
  harness: Harness,
  payload: unknown,
  patch: Partial<NativePluginColdSessionHistoryOptions> = {},
) {
  return readNativePluginColdSessionHistory(readOptions(harness, patch), payload);
}

function pageOf(result: NativePluginHistoryResult): PluginSessionHistoryPage {
  assert.equal(result.kind, "page");
  if (result.kind !== "page") throw new Error("expected page");
  return result.page;
}

function searchOf(result: NativePluginHistoryResult): PluginSessionHistorySearchPage {
  assert.equal(result.kind, "search");
  if (result.kind !== "search") throw new Error("expected search");
  return result.page;
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

function expectCode(code: string) {
  return (error: unknown): boolean => {
    assert.equal(codeOf(error), code, error instanceof Error ? error.message : String(error));
    return true;
  };
}

async function withHarness(
  run: (harness: Harness) => Promise<void>,
  options: HarnessOptions = {},
): Promise<void> {
  const temp = process.platform === "win32" ? "D:/tmp" : tmpdir();
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, "picode-cold-session-"));
  let harness: Harness | undefined;
  try {
    harness = await createHarness(root, options);
    await run(harness);
  } finally {
    await harness?.authority.dispose();
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

function sessionScope(harness: Harness) {
  return {
    kind: "session" as const,
    sessionId: SESSION_ID,
    workspaceKey: harness.workspaceKeyValue,
  };
}

test("projects and reads cold history through the panel protocol only for the authorized contribution", async () => {
  await withHarness(
    async (harness) => {
      await grantHistory(harness);
      const panel = createProtocolNativePluginPanel(
        () => harness.authority,
        undefined,
        undefined,
        harness.resolveStoredSession,
        undefined,
        ({ operation }) =>
          read(harness, operation.query, { contributionId: operation.contributionId }),
      );
      const request = (operation: Record<string, unknown>) =>
        panel.request({
          attachmentId: "host-port-1",
          connectionGeneration: 1,
          sessionId: SESSION_ID,
          workspace: {
            workspacePath: harness.workspacePath,
            workspaceIdentity: WORKSPACE_IDENTITY,
            workspaceKey: harness.workspaceKeyValue,
          },
          operation:
            operation.kind === "list"
              ? operation
              : { pluginId: harness.pluginId, contributionId: READER_ID, ...operation },
        });

      const listed = await request({ kind: "list" });
      assert.ok(listed.status === "ok" && listed.result.status === "listed");
      assert.ok(listed.result.panels.some((item) => item.contributionId === READER_ID));
      const opened = await request({ kind: "open" });
      assert.ok(
        opened.status === "ok" && opened.result.status === "opened",
        JSON.stringify(opened),
      );
      assert.equal(opened.result.panel.coldHistoryAvailable, true);
      assert.equal(opened.result.panel.runner, undefined);
      const history = await request({ kind: "readHistory", query: { kind: "page", limit: 1 } });
      assert.ok(history.status === "ok" && history.result.status === "history");
      assert.ok(history.result.history.kind === "page");
      assert.equal(history.result.history.page.entries.length, 1);
      assert.equal(history.result.history.page.hasMore, true);

      const viewer = await request({ kind: "open", contributionId: VIEWER_ID });
      assert.ok(viewer.status === "ok" && viewer.result.status === "opened");
      assert.equal(viewer.result.panel.coldHistoryAvailable, undefined);
      const denied = await request({
        kind: "readHistory",
        contributionId: VIEWER_ID,
        query: { kind: "overview" },
      });
      assert.equal(denied.status, "error");
      assert.equal(harness.createSessionCalls(), 0);
      assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);
    },
    { skipPrepare: true },
  );
});

test("serves a stored session's history without an owner lease", async () => {
  await withHarness(async (harness) => {
    await grantHistory(harness);
    assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);

    const overview = await read(harness, { kind: "overview" });
    assert.equal(overview.kind, "overview");
    if (overview.kind !== "overview") return;
    assert.equal(overview.overview.sessionId, SESSION_ID);
    assert.equal(overview.overview.totalEntries, 3);
    assert.equal(overview.overview.userEntries, 3);
    assert.equal(overview.overview.availability.content, "visible-text-only");

    const first = pageOf(await read(harness, { kind: "page", limit: 2 }));
    assert.deepEqual(
      first.entries.map((entry) => entry.messageId),
      ["entry-1", "entry-2"],
    );
    assert.equal(first.hasMore, true);
    assert.ok(first.nextCursor);

    const second = pageOf(
      await read(harness, { kind: "page", cursor: first.nextCursor, limit: 2 }),
    );
    assert.deepEqual(
      second.entries.map((entry) => entry.messageId),
      ["entry-3"],
    );
    assert.equal(second.hasMore, false);
    assert.equal(second.nextCursor, null);

    const search = searchOf(await read(harness, { kind: "search", query: "third" }));
    assert.deepEqual(
      search.matches.map((entry) => entry.messageId),
      ["entry-3"],
    );
    assert.equal(search.query, "third");

    // 每次调用只借出一次请求内作用域：结束后该会话仍不是活会话，也不启动 Agent。
    assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);
    assert.equal(harness.registry.get(SESSION_ID), undefined);
    assert.equal(harness.createSessionCalls(), 0);
    assert.equal(harness.resolveCalls.length, 4);
  });
});

test("rejects payloads that carry identity fields without touching storage", async () => {
  await withHarness(async (harness) => {
    await grantHistory(harness);
    const payloads: unknown[] = [
      { kind: "overview", sessionId: SESSION_ID },
      { kind: "page", workspaceKey: harness.workspaceKeyValue },
      { kind: "search" },
      { kind: "search", pluginId: harness.pluginId, query: "cold" },
      { kind: "overview", attachmentId: harness.attachmentId },
      { kind: "invoke", actionId: "read" },
    ];
    for (const payload of payloads) {
      await assert.rejects(
        () => read(harness, payload),
        (error: unknown) => {
          assert.ok(error instanceof NativePluginColdSessionHistoryError);
          return expectCode("plugin_capability_invalid")(error);
        },
      );
    }
    // 无效载荷不触发归属解析、授权或任何会话读取。
    assert.deepEqual(harness.resolveCalls, []);
    assert.deepEqual(harness.source.calls, []);
    assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);
  });
});

test("requires the session.read grant and the contribution declaration", async () => {
  // 只授予展示能力：签发在读取正文之前失败。
  await withHarness(async (harness) => {
    await grantHistory(harness, [PANEL_CAPABILITY]);
    await assert.rejects(
      () => read(harness, { kind: "overview" }),
      (error: unknown) => {
        assert.equal((error as { denial?: string }).denial, "not_granted");
        return expectCode("plugin_authority_revoked")(error);
      },
    );
    // 未授权在读取前窗口就结束：归属解析与会话读取一次都没发生。
    assert.deepEqual(harness.resolveCalls, []);
    assert.deepEqual(harness.source.calls, []);
    assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);
  });

  // 贡献没有声明 session.read：已授权的插件也不能借另一个贡献读取。
  await withHarness(async (harness) => {
    await grantHistory(harness);
    await assert.rejects(
      () => read(harness, { kind: "overview" }, { contributionId: VIEWER_ID }),
      expectCode("plugin_runtime_surface_unknown"),
    );
    assert.deepEqual(harness.source.calls, []);
    assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);
  });
});

test("never reads a session that still has an owner lease", async () => {
  await withHarness(async (harness) => {
    await grantHistory(harness);
    const scope = sessionScope(harness);
    const release = harness.authority.openSessionScope({
      reason: "open",
      sessionId: SESSION_ID,
      workspaceKey: harness.workspaceKeyValue,
      workspacePath: harness.workspacePath,
    });
    const live = harness.authority.authority.readLease(scope);
    assert.ok(live);
    try {
      await assert.rejects(
        () => read(harness, { kind: "page" }),
        expectCode("plugin_capability_detached"),
      );
      // 活会话优先：不读正文，也不顶替它的租约。
      assert.deepEqual(harness.source.calls, []);
      assert.equal(harness.authority.authority.readLease(scope), live);
    } finally {
      release?.();
    }
  });
});

test("refuses a session whose metadata proves another workspace", async () => {
  // 两个事实不成立：归属证明阶段就结束，历史读口不读正文。
  await withHarness(
    async (harness) => {
      await grantHistory(harness);
      await assert.rejects(
        () => read(harness, { kind: "overview" }),
        expectCode("plugin_capability_detached"),
      );
      assert.deepEqual(harness.source.calls, ["getSession"]);
      assert.equal(harness.resolveCalls.length, 1);
      assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);
    },
    {
      session: (id) =>
        sessionInfo({
          sessionId: id,
          workspaceKeyValue: OTHER_WORKSPACE,
          workspacePath: OTHER_WORKSPACE,
        }),
    },
  );

  // 归属证明之后元数据被改写：历史读口再核对一次，正文不读。
  let reads = 0;
  await withHarness(
    async (harness) => {
      await grantHistory(harness);
      await assert.rejects(
        () => read(harness, { kind: "overview" }),
        expectCode("plugin_capability_detached"),
      );
      assert.deepEqual(harness.source.calls, ["getSession", "getSession"]);
    },
    {
      session: (id) => {
        reads += 1;
        return reads === 1
          ? sessionInfo({
              sessionId: id,
              workspaceKeyValue: WORKSPACE_IDENTITY,
              workspacePath: WORKSPACE_IDENTITY,
            })
          : sessionInfo({
              sessionId: id,
              workspaceKeyValue: OTHER_WORKSPACE,
              workspacePath: OTHER_WORKSPACE,
            });
      },
    },
  );
});

test("an unreadable stored session is unavailable, not an empty history", async () => {
  await withHarness(async (harness) => {
    await grantHistory(harness);
    await assert.rejects(
      () =>
        read(
          harness,
          { kind: "overview" },
          {
            resolveStoredSession: () => Promise.reject(new Error("EACCES")),
          },
        ),
      expectCode("plugin_capability_unavailable"),
    );
    // 读失败不当成空历史，也不触发任何会话读取。
    assert.deepEqual(harness.source.calls, []);
    assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);
  });
});

test("does not deliver when authorization, install or attachment changes during the read", async () => {
  // 冷读自有码之外的两种失败来自既有授权端口，这里按原样断言。
  type ExpectedCode =
    | NativePluginColdSessionHistoryErrorCode
    | "plugin_authority_revoked"
    | "plugin_runtime_surface_unknown";
  const cases: Array<{
    mutate: (harness: Harness) => Promise<unknown> | unknown;
    name: string;
    expected: ExpectedCode;
  }> = [
    {
      expected: "plugin_authority_revoked",
      mutate: (harness) =>
        revokePluginCapabilities({
          pluginId: harness.pluginId,
          storageRoot: harness.pluginStorage,
          uiCapabilityIds: [READ_CAPABILITY.id],
          workspaceKey: harness.workspaceKeyValue,
        }),
      name: "session.read revoked",
    },
    {
      expected: "plugin_capability_revoked",
      mutate: (harness) =>
        grantHistory(harness, [PANEL_CAPABILITY, READ_CAPABILITY, RUN_CAPABILITY]),
      name: "grant epoch advanced",
    },
    {
      expected: "plugin_capability_stale_install",
      mutate: async (harness) => {
        await harness.authority.invalidate();
        await harness.authority.prepare({
          workspaceKey: harness.workspaceKeyValue,
          workspacePath: harness.workspacePath,
        });
      },
      name: "install re-assembled",
    },
    {
      expected: "plugin_capability_detached",
      mutate: (harness) => {
        harness.authority.clientAttachments.attachClient({
          attachmentId: harness.attachmentId,
          connectionGeneration: 2,
          kind: "desktop",
          profile: "desktop-continuous",
          workspaceKey: harness.workspaceKeyValue,
        });
      },
      name: "attachment rotated",
    },
    {
      expected: "plugin_capability_detached",
      mutate: (harness) => {
        harness.authority.openSessionScope({
          reason: "open",
          sessionId: SESSION_ID,
          workspaceKey: harness.workspaceKeyValue,
          workspacePath: harness.workspacePath,
        });
      },
      name: "session opened for real",
    },
  ];
  for (const item of cases) {
    await withHarness(async (harness) => {
      await grantHistory(harness);
      assert.equal(harness.createSessionCalls(), 0);
      harness.setBeforeMessages(() => item.mutate(harness));
      await assert.rejects(
        () => read(harness, { kind: "page", limit: 1 }),
        expectCode(item.expected),
      );
      // 失败发生在读取之后：正文确实读过（`messages` 已调用），只是不交付。
      assert.ok(harness.source.calls.includes("messages"), item.name);
    });
  }
});

test("a live takeover during the read keeps its own lease", async () => {
  await withHarness(async (harness) => {
    await grantHistory(harness);
    const scope = sessionScope(harness);
    harness.setBeforeMessages(() => {
      harness.authority.openSessionScope({
        reason: "open",
        sessionId: SESSION_ID,
        workspaceKey: harness.workspaceKeyValue,
        workspacePath: harness.workspacePath,
      });
    });
    await assert.rejects(
      () => read(harness, { kind: "page" }),
      expectCode("plugin_capability_detached"),
    );
    // 冷读的交付前窗口看到活会话就不交付，也没有清掉真实会话刚取得的租约。
    assert.ok(harness.authority.authority.readLease(scope));
    assert.ok(harness.source.calls.includes("messages"));
  });
});

test("delivers nothing after the caller aborts", async () => {
  await withHarness(async (harness) => {
    await grantHistory(harness);
    const controller = new AbortController();
    harness.setBeforeMessages(() => controller.abort());
    await assert.rejects(
      () => read(harness, { kind: "page" }, { signal: controller.signal }),
      (error: unknown) => (error as Error).name === "AbortError",
    );
    assert.equal(harness.authority.authority.readLease(sessionScope(harness)), undefined);
  });
});

test("a marked import reads durable content without consulting Pi", async () => {
  await withHarness(
    async (harness) => {
      await grantHistory(harness);
      const page = pageOf(
        await read(
          harness,
          { kind: "page" },
          {
            readPiHistory: () => assert.fail("marked imports must not read Pi"),
          },
        ),
      );
      assert.deepEqual(
        page.entries.map((entry) => entry.messageId),
        ["imported-1"],
      );
      assert.equal(harness.createSessionCalls(), 0);
    },
    {
      messages: () => {
        const message = userMessage("imported-1", "imported text");
        return [
          {
            ...message,
            info: { ...message.info, metadata: { migrationSource: "sharedContext" } },
          },
        ];
      },
    },
  );
});
