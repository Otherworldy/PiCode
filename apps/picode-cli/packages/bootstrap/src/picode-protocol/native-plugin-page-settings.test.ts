import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import type { PluginHostPreferencesEvent } from "@picode/shared";
import { createProtocolNativePluginPage } from "./native-plugin-page.js";
import {
  NativePluginPageInstances,
  type NativePluginPageClientInput,
  type NativePluginPageHandle,
  type NativePluginPageSettingsCommand,
  type NativePluginPageSettingsOutcome,
} from "./native-plugin-page-instances.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";

const PLUGIN_NAME = "page-settings";
const DENIED_PLUGIN_NAME = "page-settings-denied";
const MARKETPLACE = "fixture-market";
const DISPLAY_CAPABILITY = { id: "app.client.read", scope: "app", version: 1 } as const;
const SETTINGS_CAPABILITY = { id: "app.settings.read", scope: "app", version: 1 } as const;
const SETTINGS_EVENT = "app.settings.changed";

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

interface UiEntry {
  capabilities?: string[];
  id: string;
  page?: { entry: string };
  renderer: "page";
  scope: "app";
  slot: "app.mainView";
  subscriptions?: string[];
  title?: string;
}

const BOARD_PAGE: UiEntry = {
  capabilities: [DISPLAY_CAPABILITY.id, SETTINGS_CAPABILITY.id],
  id: "board",
  page: { entry: "board/index.html" },
  renderer: "page",
  scope: "app",
  slot: "app.mainView",
  subscriptions: [SETTINGS_EVENT],
  title: "Board",
};

const DISPLAY_ONLY_PAGE: UiEntry = {
  capabilities: [DISPLAY_CAPABILITY.id],
  id: "display-only",
  page: { entry: "display/index.html" },
  renderer: "page",
  scope: "app",
  slot: "app.mainView",
};

const READ_ONLY_PAGE: UiEntry = {
  capabilities: [DISPLAY_CAPABILITY.id, SETTINGS_CAPABILITY.id],
  id: "read-only",
  page: { entry: "read/index.html" },
  renderer: "page",
  scope: "app",
  slot: "app.mainView",
};

const PENDING_PAGE: UiEntry = {
  capabilities: [DISPLAY_CAPABILITY.id, SETTINGS_CAPABILITY.id],
  id: "pending",
  page: { entry: "pending/index.html" },
  renderer: "page",
  scope: "app",
  slot: "app.mainView",
  subscriptions: [SETTINGS_EVENT],
};

const BOARD_FILES: Readonly<Record<string, string>> = {
  "board/index.html": "<!doctype html><title>board</title>\n",
  "display/index.html": "<!doctype html><title>display</title>\n",
  "pending/index.html": "<!doctype html><title>pending</title>\n",
  "read/index.html": "<!doctype html><title>read</title>\n",
};

const BOARD_VALUES = {
  "appearance.locale": "system",
  "appearance.theme": "dark",
  "notifications.task.enabled": true,
  "notifications.task.soundEnabled": false,
} as const;

function settingsEvent(revision: number): PluginHostPreferencesEvent {
  return {
    changed: ["appearance.theme"],
    contractVersion: 1,
    revision,
    values: { ...BOARD_VALUES },
  };
}

interface Harness {
  authority: NativePluginRuntimeAuthority;
  client: NativePluginPageClientInput;
  instances: NativePluginPageInstances;
  otherClient: NativePluginPageClientInput;
  otherPluginId: string;
  otherWorkspacePath: string;
  pluginId: string;
  pluginStorage: string;
  workspacePath: string;
  detach: () => void;
  reattach: (generation: number) => void;
  regrant: (capabilities: readonly { id: string; scope: "app" | "workspace"; version: number }[]) => Promise<void>;
  revoke: (capabilityId: string) => Promise<void>;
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
      version: "1.0.0",
    }),
  );
  for (const [relativePath, content] of Object.entries(input.files)) {
    const target = join(input.installPath, relativePath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

async function createHarness(root: string): Promise<Harness> {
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
  const pluginId = `${PLUGIN_NAME}@${MARKETPLACE}`;
  const deniedPluginId = `${DENIED_PLUGIN_NAME}@${MARKETPLACE}`;
  const installPath = join(root, "installs", PLUGIN_NAME);
  const deniedInstallPath = join(root, "installs", DENIED_PLUGIN_NAME);
  await Promise.all([
    writeInstallTree({
      entries: [BOARD_PAGE, DISPLAY_ONLY_PAGE, READ_ONLY_PAGE],
      files: BOARD_FILES,
      installPath,
      name: PLUGIN_NAME,
    }),
    writeInstallTree({
      entries: [PENDING_PAGE],
      files: BOARD_FILES,
      installPath: deniedInstallPath,
      name: DENIED_PLUGIN_NAME,
    }),
  ]);
  const record = (id: string, name: string, path: string, generation: string): InstalledPluginRecord => ({
    id,
    installGeneration: generation,
    installPath: path,
    installedAt: new Date(0).toISOString(),
    marketplace: MARKETPLACE,
    name,
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "1.0.0",
  });
  const records: InstalledPluginRecord[] = [
    record(pluginId, PLUGIN_NAME, installPath, "generation-1"),
    record(deniedPluginId, DENIED_PLUGIN_NAME, deniedInstallPath, "generation-1"),
  ];
  await mkdir(pluginStorage, { recursive: true });
  await writeFile(join(pluginStorage, "installed_plugins.json"), JSON.stringify({ plugins: records, version: 1 }));
  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true, [deniedPluginId]: true } } }),
  );

  const authority = new NativePluginRuntimeAuthority({ env, logger: silentLogger as never, storageRoot: pluginStorage });
  const grant = async (
    target: InstalledPluginRecord,
    capabilities: readonly { id: string; scope: "app" | "workspace"; version: number }[],
  ): Promise<void> => {
    await grantPluginCapabilities({
      storageRoot: pluginStorage,
      target: { officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE, record: target, rootPath: target.installPath },
      ui: {
        capabilities: [...capabilities],
        expectedInstallDigest: computePluginInstallDigest(target.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(target),
        workspaceKey: workspacePath,
      },
    });
  };
  const boardRecord = records[0]!;
  const deniedRecord = records[1]!;
  const regrant = (capabilities: readonly { id: string; scope: "app" | "workspace"; version: number }[]) =>
    grant(boardRecord, capabilities);
  await regrant([DISPLAY_CAPABILITY, SETTINGS_CAPABILITY]);
  await grant(deniedRecord, [DISPLAY_CAPABILITY]);
  await authority.prepare({ workspaceKey: workspacePath, workspacePath });
  const attach = (connectionAttachmentId: string, path: string) =>
    authority.clientAttachments.attachClient({
      attachmentId: `${connectionAttachmentId}#${path}`,
      connectionGeneration: 1,
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: path,
    });
  attach("desktop-connection-1", workspacePath);
  attach("desktop-connection-2", otherWorkspacePath);

  return {
    authority,
    client: { connectionAttachmentId: "desktop-connection-1", connectionGeneration: 1, workspace: { workspacePath } },
    detach: () => {
      authority.clientAttachments.detachClient(`desktop-connection-1#${workspacePath}`, 1);
    },
    instances: new NativePluginPageInstances({ runtime: authority }),
    otherClient: { connectionAttachmentId: "desktop-connection-2", connectionGeneration: 1, workspace: { workspacePath: otherWorkspacePath } },
    otherPluginId: deniedPluginId,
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
    regrant,
    async revoke(capabilityId) {
      await revokePluginCapabilities({ pluginId, storageRoot: pluginStorage, uiCapabilityIds: [capabilityId], workspaceKey: workspacePath });
      await authority.revalidateRevokedGrants(pluginId, pluginStorage);
    },
    workspacePath,
  };
}

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "picode-page-settings-"));
  let harness: Harness | undefined;
  try {
    harness = await createHarness(root);
    await run(harness);
  } finally {
    await harness?.instances.dispose();
    await harness?.authority.dispose();
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  }
}

async function openPage(harness: Harness, contributionId: string, pluginId = harness.pluginId): Promise<NativePluginPageHandle> {
  const outcome = await harness.instances.open({ ...harness.client, contributionId, pluginId });
  assert.equal(outcome.status, "opened", JSON.stringify(outcome));
  return (outcome as { instance: NativePluginPageHandle }).instance;
}

function command(
  instanceId: string,
  rest: { action: "subscribe" } | { action: "offer"; event: PluginHostPreferencesEvent } | { action: "ack"; sequence: number } | { action: "release" },
  client: NativePluginPageClientInput,
): NativePluginPageSettingsCommand {
  return { ...client, instanceId, ...rest } as NativePluginPageSettingsCommand;
}

const subscribe = (h: Harness, i: Pick<NativePluginPageHandle, "instanceId">, c = h.client) =>
  h.instances.settings(command(i.instanceId, { action: "subscribe" }, c));
const offer = (h: Harness, i: Pick<NativePluginPageHandle, "instanceId">, rev: number, c = h.client): NativePluginPageSettingsOutcome =>
  h.instances.settings(command(i.instanceId, { action: "offer", event: settingsEvent(rev) }, c));
const ack = (h: Harness, i: Pick<NativePluginPageHandle, "instanceId">, seq: number, c = h.client): NativePluginPageSettingsOutcome =>
  h.instances.settings(command(i.instanceId, { action: "ack", sequence: seq }, c));
const release = (h: Harness, i: Pick<NativePluginPageHandle, "instanceId">, c = h.client) =>
  h.instances.settings(command(i.instanceId, { action: "release" }, c));

test("subscribes only for a live page that declares read and changed and holds the grant", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    assert.deepEqual(subscribe(harness, board), { status: "subscribed" });
    assert.deepEqual(subscribe(harness, board), { status: "subscribed" });
    for (const contributionId of ["display-only", "read-only"]) {
      const page = await openPage(harness, contributionId);
      assert.deepEqual(subscribe(harness, page), { status: "unavailable" }, contributionId);
      assert.deepEqual(offer(harness, page, 1), { status: "unavailable" }, contributionId);
    }
    const denied = await openPage(harness, "pending", `${DENIED_PLUGIN_NAME}@${MARKETPLACE}`);
    assert.deepEqual(subscribe(harness, denied), { status: "unavailable" });
  });
});

test("keeps one frame in flight and only the latest pending snapshot", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);
    assert.deepEqual(offer(harness, board, 1), { payload: settingsEvent(1), sequence: 1, status: "delivery" });
    assert.deepEqual(offer(harness, board, 2), { status: "idle" });
    assert.deepEqual(offer(harness, board, 3), { status: "idle" });
    assert.deepEqual(ack(harness, board, 1), { payload: settingsEvent(3), sequence: 2, status: "delivery" });
    assert.deepEqual(ack(harness, board, 2), { status: "idle" });
  });
});

test("delivers the first revision zero snapshot and drops later stale revisions", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);
    assert.deepEqual(offer(harness, board, 0), { payload: settingsEvent(0), sequence: 1, status: "delivery" });
    assert.deepEqual(offer(harness, board, 0), { status: "idle" });
    assert.deepEqual(ack(harness, board, 1), { status: "idle" });
  });
});

test("releases the lease once and never opens a second one on the same instance", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);
    offer(harness, board, 1);
    assert.deepEqual(release(harness, board), { status: "idle" });
    assert.deepEqual(subscribe(harness, board), { status: "unavailable" });
    assert.deepEqual(ack(harness, board, 1), { status: "unavailable" });
  });
});

test("terminates the lease when the read grant is revoked and never reopens it", async () => {
  await withHarness(async (harness) => {
    const board = await openPage(harness, "board");
    subscribe(harness, board);
    offer(harness, board, 1);
    await harness.revoke(SETTINGS_CAPABILITY.id);
    assert.deepEqual(ack(harness, board, 1), { status: "unavailable" });
    assert.deepEqual(subscribe(harness, board), { status: "unavailable" });
  });
});

test("tears the lease down on close and detach and never accepts an old ACK in a new instance", async () => {
  await withHarness(async (harness) => {
    const first = await openPage(harness, "board");
    subscribe(harness, first);
    offer(harness, first, 1);
    assert.deepEqual(harness.instances.close({ ...harness.client, instanceId: first.instanceId }), { status: "closed" });
    assert.deepEqual(ack(harness, first, 1), { status: "unavailable" });
    const second = await openPage(harness, "board");
    assert.deepEqual(subscribe(harness, second), { status: "subscribed" });
    offer(harness, second, 2);
    harness.detach();
    assert.deepEqual(ack(harness, second, 1), { status: "unavailable" });
  });
});

test("routes settings frames through the shared page registry and rejects malformed payloads", async () => {
  await withHarness(async (harness) => {
    const page = createProtocolNativePluginPage(() => harness.authority);
    try {
      const opened = await page.request({ ...harness.client, contributionId: "board", kind: "open", pluginId: harness.pluginId });
      assert.equal(opened.status, "opened", JSON.stringify(opened));
      const instanceId = (opened as { instance: NativePluginPageHandle }).instance.instanceId;
      assert.deepEqual(page.settings({ ...harness.client, action: "subscribe", instanceId }), { status: "subscribed" });
      for (const payload of [
        { ...harness.client, action: "subscribe", extra: true, instanceId },
        { ...harness.client, action: "ack", instanceId, sequence: 0 },
      ]) {
        assert.equal(page.settings(payload).status, "error");
      }
    } finally {
      await page.dispose();
    }
  });
});
