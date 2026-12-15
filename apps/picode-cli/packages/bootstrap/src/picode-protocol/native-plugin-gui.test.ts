import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  getPluginInstallView,
  grantPluginCapabilities,
  installLocalPlugin,
  invalidatePluginInstallView,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import {
  NativePluginModelCompleteError,
  NativePluginModelCompletionGate,
  PluginGuiHub,
} from "@picode/pi-host";
import { zcodeProtocolMethods } from "@picode/shared";
import { createProtocolNativePluginGui } from "./native-plugin-gui.js";
import { createProtocolNativePluginPage } from "./native-plugin-page.js";
import { createPiCapabilityPorts } from "./pi-capabilities.js";
import {
  NativePluginRuntimeAuthority,
  resolveHostPluginStorageRoot,
} from "./native-plugin-runtime-authority.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

const silentLogger = {
  child: () => silentLogger,
  debug: () => undefined,
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

test("nativePlugin/gui routes self-contained state, streams, calls, interactions, and blocks host reads on ui.epoch revoke", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-gui-bridge-"));
  t.after(async () => {
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  });

  const workspacePath = join(root, "workspace");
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
  ]);

  const pluginStorage = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
  const pluginId = "gui-demo@fixture-market";
  const installPath = join(root, "installs", "gui-demo");
  await mkdir(join(installPath, ".picode-plugin"), { recursive: true });
  await mkdir(join(installPath, "extensions"), { recursive: true });
  await writeFile(
    join(installPath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      name: "gui-demo",
      version: "1.0.0",
      piExtensions: ["extensions/main.ts"],
      contributions: {
        schemaVersion: 1,
        entries: [
          {
            id: "bottom-logs",
            kind: "ui",
            version: 1,
            slot: "workspace.bottomPane.tab",
            scope: "session",
            renderer: "native",
            title: "Logs",
            actions: [{ id: "getLogs", title: "Get Logs", access: "read" }],
            view: { type: "log", streamId: "main" },
          },
          {
            id: "model-menu-action",
            kind: "ui",
            version: 1,
            slot: "session.composer.modelMenu",
            scope: "workspace",
            renderer: "native",
            title: "Refresh model notes",
            runner: "runner.mjs",
            actions: [{ id: "refreshModelNotes", title: "Refresh", access: "read" }],
            view: { type: "text", text: "Refresh model notes" },
          },
          {
            id: "model-popup-action",
            kind: "ui",
            version: 1,
            slot: "session.composer.modelPopup",
            scope: "workspace",
            renderer: "native",
            title: "Refresh model notes",
            runner: "runner.mjs",
            actions: [{ id: "popupNotes", title: "Refresh", access: "read" }],
            view: { type: "text", text: "Refresh model notes" },
          },
          {
            id: "git-runner",
            kind: "ui",
            version: 1,
            slot: "workspace.git.actions",
            scope: "workspace",
            renderer: "native",
            title: "Git Runner",
            runner: "runner.mjs",
            capabilities: ["workspace.section.run", "workspace.git.read"],
            actions: [
              {
                id: "readGit",
                title: "Read Git",
                access: "write",
                gesture: true,
                requires: ["workspace.section.run", "workspace.git.read"],
              },
            ],
            view: { type: "button", title: "Read Git", action: "readGit" },
          },
        ],
      },
    }),
  );
  await writeFile(join(installPath, "extensions", "main.ts"), "export default function() {}\n");
  await writeFile(
    join(installPath, "runner.mjs"),
    `
    import { createInterface } from "node:readline";
    const send = (f) => process.stdout.write(JSON.stringify({ version: 1, ...f }) + "\\n");
    export async function main() {
      send({ type: "ready" });
      for await (const line of createInterface({ input: process.stdin })) {
        const frame = JSON.parse(line);
        if (frame.type === "shutdown") return;
        if (frame.type === "call") {
          if (frame.action === "refreshModelNotes" || frame.action === "popupNotes") {
            send({ type: "result", id: frame.id, output: frame.input.frozenContext });
            continue;
          }
          send({ type: "hostRead", id: frame.id, sequence: 1, capability: "workspace.git.read", input: { view: "status" } });
        }
        if (frame.type === "hostReadResult") {
          if (frame.status === "ok") send({ type: "result", id: frame.id, output: frame.output });
          else send({ type: "error", id: frame.id, code: "denied", message: "Host read denied" });
        }
      }
    }
    await main();
    `,
  );

  const record: InstalledPluginRecord = {
    id: pluginId,
    installGeneration: "gen-1",
    installPath,
    installedAt: new Date(0).toISOString(),
    marketplace: "fixture-market",
    name: "gui-demo",
    scope: "user",
    source: { source: "url", type: "zip" },
    version: "1.0.0",
  };
  await mkdir(pluginStorage, { recursive: true });
  await writeFile(join(pluginStorage, "installed_plugins.json"), JSON.stringify({ plugins: [record], version: 1 }));
  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [pluginId]: true } } }),
  );

  const authority = new NativePluginRuntimeAuthority({ env, logger: silentLogger as never, storageRoot: pluginStorage });
  const hub = new PluginGuiHub();
  const gitReads: number[] = [];
  const protocol = createProtocolNativePluginGui({
    getRuntime: () => authority,
    getHub: () => hub,
    runnerPorts: {
      readWorkspaceGit: async () => {
        gitReads.push(1);
        return { view: "status", clean: true };
      },
    },
  });

  try {
    authority.clientAttachments.attachClient({
      attachmentId: `att-1#${workspacePath}`,
      connectionGeneration: 1,
      kind: "mobile",
      profile: "web-remote-replayable",
      workspaceKey: workspacePath,
    });

    const callGui = (operation: Record<string, unknown>) =>
      protocol.request({
        attachmentId: "att-1",
        clientKind: "mobile",
        connectionGeneration: 1,
        workspace: { workspacePath, workspaceKey: workspacePath },
        operation: { workspace: { workspacePath }, ...operation },
      });

    // 1. 自通信插件（零宿主授权）仍可被 listContributions 发现
    const listed = await callGui({ kind: "listContributions", sessionId: "s-1" });
    assert.equal(listed.status, "ok");
    if (listed.status !== "ok" || listed.result.status !== "contributions") throw new Error("expected contributions");
    assert.deepEqual(
      listed.result.contributions.map((c) => c.contributionId),
      ["bottom-logs", "model-menu-action", "git-runner"],
    );
    const modelMenu = await callGui({ kind: "listContributions", slot: "session.composer.modelMenu" });
    assert.equal(modelMenu.status, "ok");
    if (modelMenu.result.status !== "contributions") throw new Error("expected model menu contributions");
    assert.deepEqual(modelMenu.result.contributions.map((c) => c.actionIds), [["refreshModelNotes"]]);
    const frozenContext = { slot: "session.composer.modelMenu", surfaceId: "model-menu-action" };
    const modelAction = await callGui({
      kind: "call",
      commandId: "refresh-model-notes-1",
      pluginId,
      method: "refreshModelNotes",
      frozenContext,
    });
    assert.equal(modelAction.status, "ok");
    assert.deepEqual(modelAction.result, {
      status: "called",
      outcome: "ok",
      commandId: "refresh-model-notes-1",
      data: { workspacePath, ...frozenContext },
    });

    for (const includeModelPopup of [undefined, true]) {
      const directory = await callGui({
        kind: "listPublicContributions", ...(includeModelPopup ? { includeModelPopup } : {}),
      });
      assert.equal(directory.status, "ok");
      if (directory.result.status !== "contributions") throw new Error("expected public directory");
      assert.equal(directory.result.contributions.some((entry) => entry.slot === "session.composer.modelPopup"),
        Boolean(includeModelPopup));
    }
    const popupContext = {
      slot: "session.composer.modelPopup", surfaceId: "model-popup-action",
      modelMenu: { selected: null, models: [] },
    };
    const popup = await callGui({
      kind: "call", commandId: "popup-1", pluginId, method: "popupNotes", frozenContext: popupContext,
    });
    assert.equal(popup.status, "ok");
    assert.deepEqual(popup.result, {
      status: "called", outcome: "ok", commandId: "popup-1", data: { workspacePath, ...popupContext },
    });

    const brokenId = "broken-gui@fixture-market";
    const brokenPath = join(root, "installs", "broken-gui");
    const linkedDirectory = join(brokenPath, "linked-directory");
    await mkdir(join(brokenPath, ".picode-plugin"), { recursive: true });
    await writeFile(join(brokenPath, ".picode-plugin", "plugin.json"), JSON.stringify({
      name: "broken-gui",
      version: "1.0.0",
      contributions: {
        schemaVersion: 1,
        entries: [{
          id: "extra-logs",
          kind: "ui",
          version: 1,
          slot: "workspace.bottomPane.tab",
          scope: "session",
          renderer: "native",
          title: "Extra Logs",
          view: { type: "log", streamId: "main" },
        }],
      },
    }));
    await symlink(env.HOME, linkedDirectory, "junction");
    await writeFile(join(pluginStorage, "installed_plugins.json"), JSON.stringify({
      plugins: [record, { ...record, id: brokenId, name: "broken-gui", installPath: brokenPath }],
      version: 1,
    }));
    await writeFile(join(workspacePath, ".PiCode", "config.json"), JSON.stringify({
      plugins: { enabledPlugins: { [pluginId]: true, [brokenId]: true } },
    }));
    const partial = await callGui({ kind: "listContributions" });
    assert.equal(partial.status, "ok");
    if (partial.result.status !== "contributions") throw new Error("expected contributions");
    assert.equal(partial.result.partial, true);
    assert.deepEqual(partial.result.contributions.map((c) => c.contributionId), ["bottom-logs", "model-menu-action", "git-runner"]);
    await rm(linkedDirectory);
    const recovered = await callGui({ kind: "listContributions" });
    assert.equal(recovered.status, "ok");
    if (recovered.result.status !== "contributions") throw new Error("expected contributions");
    assert.equal(recovered.result.partial, undefined);
    assert.ok(recovered.result.contributions.some((c) => c.contributionId === "extra-logs"));
    await writeFile(join(brokenPath, ".picode-plugin", "plugin.json"), "{");
    const undiscovered = await callGui({ kind: "listContributions" });
    assert.equal(undiscovered.status, "ok");
    if (undiscovered.result.status !== "contributions") throw new Error("expected contributions");
    assert.equal(undiscovered.result.partial, true);
    assert.deepEqual(undiscovered.result.contributions.map((c) => c.contributionId), ["bottom-logs", "model-menu-action", "git-runner"]);

    // 2. 会话内 Pi Extension handle：publishState + pushStream + onCall + requestInteraction
    const minted = hub.mintSessionHandle({ pluginId, workspaceKey: workspacePath, sessionId: "s-1" });
    minted.handle.publishState("bottom-logs", { running: 1 });
    minted.handle.pushStream("main", "line-1\n");
    minted.handle.pushStream("main", "line-2\n");
    minted.handle.onCall("getLogs", async (params, ctx) => ({
      requested: params,
      frozenFile: ctx.filePath,
    }));

    // 初次订阅拿完整窗口 + watermark
    const sub1 = await callGui({
      kind: "subscribeSurface",
      pluginId,
      surfaceId: "bottom-logs",
      sessionId: "s-1",
    });
    assert.equal(sub1.status, "ok");
    if (sub1.status !== "ok" || sub1.result.status !== "surfaceState") throw new Error("expected surfaceState");
    assert.deepEqual(sub1.result.state, { running: 1 });
    assert.equal(sub1.result.streams[0]?.text, "line-1\nline-2\n");
    assert.equal(sub1.result.streams[0]?.reset, true);
    const wm1 = sub1.result.streams[0]!.watermark;

    // 增量推送与断档水位重放
    minted.handle.pushStream("main", "line-3\n");
    const sub2 = await callGui({
      kind: "subscribeSurface",
      pluginId,
      surfaceId: "bottom-logs",
      sessionId: "s-1",
      sinceStreamWatermark: wm1,
    });
    assert.equal(sub2.status, "ok");
    if (sub2.status !== "ok" || sub2.result.status !== "surfaceState") throw new Error("expected surfaceState");
    assert.equal(sub2.result.streams[0]?.reset, false);
    assert.equal(sub2.result.streams[0]?.text, "line-3\n");

    // 传入过期/断裂 watermark 回退全量快照 (reset: true)
    const subReset = await callGui({
      kind: "subscribeSurface",
      pluginId,
      surfaceId: "bottom-logs",
      sessionId: "s-1",
      sinceStreamWatermark: "wm_stale_0",
    });
    assert.equal(subReset.status, "ok");
    if (subReset.status !== "ok" || subReset.result.status !== "surfaceState") throw new Error("expected surfaceState");
    assert.equal(subReset.result.streams[0]?.reset, true);
    assert.equal(subReset.result.streams[0]?.text, "line-1\nline-2\nline-3\n");

    // 带返回值 call + frozenContext
    const called = await callGui({
      kind: "call",
      pluginId,
      method: "getLogs",
      sessionId: "s-1",
      commandId: "cmd-1",
      params: { tail: 10 },
      frozenContext: { filePath: "src/app.ts" },
    });
    assert.deepEqual(called, {
      status: "ok",
      result: {
        status: "called",
        commandId: "cmd-1",
        outcome: "ok",
        data: { requested: { tail: 10 }, frozenFile: "src/app.ts" },
      },
    });

    // 阻塞交互挂起 -> resolveInteraction 唤醒
    const interactionPromise = minted.handle.requestInteraction({ title: "Confirm stop?" });
    const eventsBefore = await callGui({ kind: "pollEvents", sessionId: "s-1", sinceSequence: 0 });
    assert.equal(eventsBefore.status, "ok");
    if (eventsBefore.status !== "ok" || eventsBefore.result.status !== "events") throw new Error("expected events");
    const intEv = eventsBefore.result.events.find((e) => e.type === "interaction" && e.interaction !== null);
    assert.ok(intEv && intEv.type === "interaction" && intEv.interaction);
    const resolved = await callGui({
      kind: "resolveInteraction",
      pluginId,
      sessionId: "s-1",
      interactionId: intEv.interaction.interactionId,
      outcome: "submitted",
      values: { ok: true },
    });
    assert.equal(resolved.status, "ok");
    assert.deepEqual(await interactionPromise, { status: "submitted", values: { ok: true } });

    // 3. 宿主能力授权与 ui.epoch 即时撤权
    const deniedBeforeGrant = await callGui({
      kind: "call",
      pluginId,
      method: "readGit",
      commandId: "cmd-git-1",
      frozenContext: { surfaceId: "git-runner" },
    });
    assert.equal(deniedBeforeGrant.status, "ok");
    if (deniedBeforeGrant.status === "ok" && deniedBeforeGrant.result.status === "called") {
      assert.equal(deniedBeforeGrant.result.outcome, "rejected");
    }

    await grantPluginCapabilities({
      storageRoot: pluginStorage,
      target: { officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE, record, rootPath: installPath },
      ui: {
        capabilities: [
          { id: "workspace.section.run", scope: "workspace", version: 1 },
          { id: "workspace.git.read", scope: "workspace", version: 1 },
        ],
        expectedInstallDigest: computePluginInstallDigest(installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(record),
        workspaceKey: workspacePath,
      },
    });
    const grantedOk = await callGui({
      kind: "call",
      pluginId,
      method: "readGit",
      commandId: "cmd-git-2",
      frozenContext: { surfaceId: "git-runner" },
    });
    assert.deepEqual(grantedOk, {
      status: "ok",
      result: { status: "called", commandId: "cmd-git-2", outcome: "ok", data: { view: "status", clean: true } },
    });

    // 撤销 workspace.git.read -> 立刻阻断后续宿主读取
    await revokePluginCapabilities({
      pluginId,
      storageRoot: pluginStorage,
      uiCapabilityIds: ["workspace.git.read"],
      workspaceKey: workspacePath,
    });
    await authority.revalidateRevokedGrants(pluginId, pluginStorage);

    const revokedAfter = await callGui({
      kind: "call",
      pluginId,
      method: "readGit",
      commandId: "cmd-git-3",
      frozenContext: { surfaceId: "git-runner" },
    });
    assert.equal(revokedAfter.status, "ok");
    if (revokedAfter.status === "ok" && revokedAfter.result.status === "called") {
      assert.equal(revokedAfter.result.outcome, "rejected");
    }
    assert.equal(gitReads.length, 1);

    minted.dispose();
  } finally {
    protocol.dispose();
    hub.dispose();
    await authority.dispose();
  }
});

test("rejects symlink or escaping piExtensions in nativePluginPiExtensions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-piext-sec-"));
  t.after(async () => {
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  });

  const workspacePath = join(root, "workspace");
  const outsideFile = join(root, "outside.ts");
  const pluginDir = join(root, "inline-plugin");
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
    mkdir(join(workspacePath, ".PiCode"), { recursive: true }),
    mkdir(join(pluginDir, ".picode-plugin"), { recursive: true }),
  ]);
  await writeFile(outsideFile, "export default () => {};\n");
  await writeFile(join(pluginDir, "valid.ts"), "export default () => {};\n");
  await writeFile(join(pluginDir, "link.ts"), "export default () => {};\n").catch(() => undefined);
  await rm(join(pluginDir, "link.ts"), { force: true });
  let symlinkCreated = false;
  try {
    await symlink(outsideFile, join(pluginDir, "link.ts"));
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode may forbid file symlinks; still verify ".." escape below.
  }
  await writeFile(
    join(pluginDir, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      name: "sec-ext",
      version: "1.0.0",
      piExtensions: ["valid.ts", "../outside.ts", ...(symlinkCreated ? ["link.ts"] : [])],
    }),
  );
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { dirs: [pluginDir], enabledPlugins: { "sec-ext@inline": true } } }),
  );

  const hub = new PluginGuiHub();
  const ctx = { deps: { env }, logger: silentLogger, pluginGuiHub: hub } as unknown as ZCodeProtocolAgentServerContext;
  const ports = createPiCapabilityPorts(() => ctx);
  const plan = await ports.nativePluginPiExtensions!({ cwd: workspacePath, sessionId: "s-sec" });
  try {
    assert.equal(plan.entries.length, 1);
    assert.equal(plan.entries[0]?.pluginId, "sec-ext@inline");
    assert.equal(plan.entries[0]?.entryPath, join(pluginDir, "valid.ts"));
  } finally {
    plan.dispose();
    hub.dispose();
  }
  void zcodeProtocolMethods;
});

test("installs picode-process ZIP and multi-mount renderer:page package end-to-end", async (t) => {
  // 固定验证旧手写客户端；允许 CI 指向同一版本的真实构建，不依赖开发者的盘符。
  const procZip = process.env.PICODE_PROCESS_010_ZIP ?? join(
    import.meta.dirname, "../../../../../../../PiCode_Plugins/picode-process/dist/picode-process-0.1.0.zip",
  );
  const root = await mkdtemp(join(tmpdir(), "picode-zip-gui-e2e-"));
  t.after(async () => {
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  });

  const workspacePath = join(root, "workspace");
  const pageSrcDir = join(root, "page-sample-src");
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
    mkdir(join(pageSrcDir, ".picode-plugin"), { recursive: true }),
    mkdir(join(pageSrcDir, "ui"), { recursive: true }),
  ]);
  await writeFile(
    join(pageSrcDir, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      name: "page-showcase",
      version: "1.0.0",
      contributions: {
        schemaVersion: 1,
        entries: [
          {
            id: "main-board",
            kind: "ui",
            version: 1,
            slot: "app.mainView",
            scope: "app",
            renderer: "page",
            title: "Main Board",
            page: { entry: "ui/index.html" },
          },
          {
            id: "side-inspector",
            kind: "ui",
            version: 1,
            slot: "workspace.sidePane.tab",
            scope: "workspace",
            renderer: "page",
            title: "Inspector",
            page: { entry: "ui/index.html" },
          },
          {
            id: "tool-page",
            kind: "ui",
            version: 1,
            slot: "session.tool.renderer",
            scope: "session",
            renderer: "page",
            title: "Custom Tool Page",
            toolNames: ["demo_tool"],
            page: { entry: "ui/index.html" },
          },
        ],
      },
    }),
  );
  await writeFile(join(pageSrcDir, "ui", "index.html"), "<!doctype html><html><body>OK</body></html>\n");

  const pluginStorage = resolveHostPluginStorageRoot({ env, workingDirectory: workspacePath });
  await mkdir(pluginStorage, { recursive: true });

  const procInstall = await installLocalPlugin({ path: procZip, storageRoot: pluginStorage });
  const pageInstall = await installLocalPlugin({ path: pageSrcDir, storageRoot: pluginStorage });
  assert.equal(procInstall.installed[0]?.id, "picode-process@picode-local");
  assert.equal(procInstall.installed[0]?.version, "0.1.0");
  assert.equal(pageInstall.installed[0]?.id, "page-showcase@picode-local");

  await mkdir(join(workspacePath, ".PiCode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({
      plugins: {
        enabledPlugins: {
          "picode-process@picode-local": true,
          "page-showcase@picode-local": true,
        },
      },
    }),
  );

  const authority = new NativePluginRuntimeAuthority({ env, logger: silentLogger as never, storageRoot: pluginStorage });
  const hub = new PluginGuiHub();
  const protocolGui = createProtocolNativePluginGui({ getRuntime: () => authority, getHub: () => hub });
  const protocolPage = createProtocolNativePluginPage(() => authority);
  const ctx = { deps: { env }, logger: silentLogger, pluginGuiHub: hub, nativePluginRuntime: authority } as unknown as ZCodeProtocolAgentServerContext;
  const ports = createPiCapabilityPorts(() => ctx);

  try {
    authority.clientAttachments.attachClient({
      attachmentId: `att-zip#${workspacePath}`,
      connectionGeneration: 1,
      kind: "desktop",
      profile: "desktop-continuous",
      workspaceKey: workspacePath,
    });

    const listed = await protocolGui.request({
      attachmentId: "att-zip",
      clientKind: "desktop",
      connectionGeneration: 1,
      workspace: { workspacePath, workspaceKey: workspacePath },
      operation: { kind: "listContributions", workspace: { workspacePath }, sessionId: "s-zip" },
    });
    assert.equal(listed.status, "ok");
    if (listed.status !== "ok" || listed.result.status !== "contributions") throw new Error("expected contributions");

    const procSlots = listed.result.contributions
      .filter((c) => c.pluginId === "picode-process@picode-local")
      .map((c) => c.slot);
    assert.deepEqual(procSlots, [
      "session.row.badge",
      "session.composer.toolbar",
      "session.capsule.section",
      "workspace.sidePane.tab",
    ]);
    const procSection = listed.result.contributions.find(
      (c) => c.pluginId === "picode-process@picode-local" && c.slot === "session.capsule.section",
    );
    assert.equal(procSection?.titleI18n?.["zh-CN"], "进程");
    assert.equal(listed.result.toolLabels?.process_start?.titleI18n?.["zh-CN"], "启动进程");

    const pageSlots = listed.result.contributions
      .filter((c) => c.pluginId === "page-showcase@picode-local")
      .map((c) => `${c.slot}:${c.renderer}`);
    assert.deepEqual(pageSlots, [
      "app.mainView:page",
      "workspace.sidePane.tab:page",
      "session.tool.renderer:page",
    ]);

    // 隔离 page 样包无需宿主特权也可 open + 读取资源
    const opened = await protocolPage.request({
      kind: "open",
      workspace: { workspacePath },
      pluginId: "page-showcase@picode-local",
      contributionId: "tool-page",
      connectionAttachmentId: "att-zip",
      connectionGeneration: 1,
    });
    assert.equal(opened.status, "opened");
    if (opened.status === "opened") {
      const resource = await protocolPage.request({
        kind: "read",
        instanceId: opened.instance.instanceId,
        token: opened.instance.token,
        relativePath: "ui/index.html",
      });
      assert.equal(resource.status, "resource");
    }

    // picode-process 的 piExtensions 从不可变安装视图正常解析
    const extPlan = await ports.nativePluginPiExtensions!({ cwd: workspacePath, sessionId: "s-zip" });
    assert.equal(extPlan.entries.length, 1);
    assert.equal(extPlan.entries[0]?.pluginId, "picode-process@picode-local");
    extPlan.dispose();
  } finally {
    protocolPage.dispose();
    protocolGui.dispose();
    hub.dispose();
    await authority.dispose();
  }
});

test("pi.gui.readConfig reads live User + Workspace non-sensitive config without grants", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-gui-read-config-"));
  const workspacePath = join(root, "workspace");
  const storage = join(root, "store");
  const pluginStorage = join(storage, "cli", "plugins");
  const sourcePath = join(root, "source");
  const home = join(root, "home");
  const env = {
    HOME: home,
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    ZCODE_STORAGE_DIR: storage,
  };
  t.after(async () => {
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  });

  await Promise.all([
    mkdir(join(workspacePath, ".PiCode"), { recursive: true }),
    mkdir(join(home, ".PiCode", "cli"), { recursive: true }),
    mkdir(join(sourcePath, ".picode-plugin"), { recursive: true }),
    mkdir(pluginStorage, { recursive: true }),
  ]);
  await writeFile(join(sourcePath, "ext.ts"), "export default function () {}\n");
  await writeFile(
    join(sourcePath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      name: "cfg-ext",
      version: "1.0.0",
      piExtensions: ["ext.ts"],
      userConfig: {
        enabled: { type: "boolean", default: false },
        expiryDays: { type: "number", default: 90 },
        apiKey: { type: "string", sensitive: true },
      },
    }),
  );

  const {
    installed: [record],
  } = await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
  assert.ok(record);

  await writeFile(
    join(home, ".PiCode", "cli", "config.json"),
    JSON.stringify({ plugins: { options: { [record.id]: { enabled: true, expiryDays: 45 } } } }),
  );
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [record.id]: true } } }),
  );

  const authority = new NativePluginRuntimeAuthority({ env, storageRoot: pluginStorage });
  const hub = new PluginGuiHub();
  const ctx = { deps: { env }, logger: silentLogger, pluginGuiHub: hub, nativePluginRuntime: authority } as unknown as ZCodeProtocolAgentServerContext;
  const ports = createPiCapabilityPorts(() => ctx);
  const prepare = authority.prepare.bind(authority);
  const preparing = prepare({ workspaceKey: workspacePath, workspacePath });
  const reusePreparation = t.mock.method(authority, "prepare", (input) => {
    const pending = prepare(input);
    assert.equal(pending, preparing);
    return pending;
  });
  const plan = await ports.nativePluginPiExtensions!({ cwd: workspacePath, sessionId: "s-cfg" });
  try {
    assert.equal(reusePreparation.mock.callCount(), 1);
    reusePreparation.mock.restore();
    assert.equal(plan.entries.length, 1);
    const gui = plan.entries[0]!.gui;
    assert.deepEqual(await gui.readConfig(), {
      values: { enabled: true, expiryDays: 45 },
      sources: { enabled: "user", expiryDays: "user" },
    });

    // Updating workspace config file is observed live without restarting session
    await writeFile(
      join(workspacePath, ".PiCode", "config.json"),
      JSON.stringify({
        plugins: {
          enabledPlugins: { [record.id]: true },
          options: { [record.id]: { enabled: false } },
        },
      }),
    );
    assert.deepEqual(await gui.readConfig(), {
      values: { enabled: false, expiryDays: 45 },
      sources: { enabled: "workspace", expiryDays: "user" },
    });

    // invalidateWorkspace emits workspaceInvalidated visible to pollEvents with and without sessionId
    gui.invalidateWorkspace();
    const polledNoSession = hub.readEventsSince({ workspaceKey: workspacePath, sinceSequence: 0 });
    assert.equal(polledNoSession.events.length, 1);
    assert.deepEqual(polledNoSession.events[0], {
      type: "workspaceInvalidated",
      pluginId: record.id,
      workspaceKey: workspacePath,
      revision: 1,
    });
    const polledWithSession = hub.readEventsSince({
      workspaceKey: workspacePath,
      sessionId: "s-cfg",
      sinceSequence: 0,
    });
    assert.equal(polledWithSession.events.length, 1);

    await t.test("loads healthy managed entries from partial preparation", async (subtest) => {
      subtest.mock.method(authority, "prepare", async () => "partial" as const);
      const partial = await ports.nativePluginPiExtensions!({ cwd: workspacePath, sessionId: "s-partial" });
      try {
        assert.deepEqual(partial.entries.map(({ pluginId }) => pluginId), [record.id]);
      } finally {
        partial.dispose();
      }
    });

    await t.test("skips managed entries when preparation is unavailable", async (subtest) => {
      subtest.mock.method(authority, "prepare", async () => "unavailable" as const);
      const unavailable = await ports.nativePluginPiExtensions!({ cwd: workspacePath, sessionId: "s-unavailable" });
      try {
        assert.deepEqual(unavailable.entries, []);
      } finally {
        unavailable.dispose();
      }
    });

    await t.test("rejects a replacement copy with the same install generation", async (subtest) => {
      const list = authority.listAssembledContributions.bind(authority);
      const original = authority.generationSnapshot(record.id, workspacePath);
      assert.ok(original);
      subtest.mock.method(authority, "listAssembledContributions", (workspaceKey) => {
        const assembled = list(workspaceKey);
        assert.equal(assembled[0]?.viewId, original.viewId);
        void invalidatePluginInstallView(pluginStorage, record.id);
        return assembled;
      });
      const replaced = await ports.nativePluginPiExtensions!({ cwd: workspacePath, sessionId: "s-replaced" });
      const replacementView = await getPluginInstallView({ pluginId: record.id, storageRoot: pluginStorage });
      try {
        assert.equal(replacementView.viewId, original.viewId);
        assert.notEqual(replacementView.copyId, original.copyId);
        assert.deepEqual(replaced.entries, []);
      } finally {
        replaced.dispose();
        await replacementView.release();
      }
    });

    await authority.invalidate([record.id]);
    assert.equal(await readFile(plan.entries[0]!.entryPath, "utf8"), "export default function () {}\n");
  } finally {
    plan.dispose();
    hub.dispose();
    await authority.dispose();
  }
});

test("pi.gui.completeModel shares app.models.complete workspace grant and rejects when ungranted or revoked", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-gui-complete-model-"));
  const workspacePath = join(root, "workspace");
  const storage = join(root, "store");
  const pluginStorage = join(storage, "cli", "plugins");
  const sourcePath = join(root, "source");
  const home = join(root, "home");
  const env = {
    HOME: home,
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    ZCODE_STORAGE_DIR: storage,
  };
  t.after(async () => {
    await resetPluginInstallViews();
    await rm(root, { force: true, recursive: true });
  });

  await Promise.all([
    mkdir(join(workspacePath, ".PiCode"), { recursive: true }),
    mkdir(join(home, ".PiCode", "cli"), { recursive: true }),
    mkdir(join(sourcePath, ".picode-plugin"), { recursive: true }),
    mkdir(pluginStorage, { recursive: true }),
  ]);
  await writeFile(join(sourcePath, "ext.ts"), "export default function () {}\n");
  await writeFile(
    join(sourcePath, "ui.html"),
    "<!doctype html><title>mem</title>",
  );
  await writeFile(
    join(sourcePath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      name: "mem-ext",
      version: "1.0.0",
      piExtensions: ["ext.ts"],
      contributions: {
        schemaVersion: 1,
        entries: [
          {
            actions: [],
            capabilities: ["app.models.complete"],
            id: "mem-pane",
            kind: "ui",
            page: { entry: "ui.html" },
            renderer: "page",
            scope: "workspace",
            slot: "workspace.sidePane.tab",
            version: 1,
          },
        ],
      },
    }),
  );

  const {
    installed: [record],
  } = await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
  assert.ok(record);
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [record.id]: true } } }),
  );

  const hub = new PluginGuiHub();
  const modelGate = new NativePluginModelCompletionGate({
    completePrompt: async ({ providerId, modelId }) => `ext:${providerId}/${modelId}`,
  });
  const authority = new NativePluginRuntimeAuthority({ env, storageRoot: pluginStorage });
  const ctx = {
    deps: { env },
    logger: silentLogger,
    nativePluginModelGate: modelGate,
    nativePluginRuntime: authority,
    pluginGuiHub: hub,
  } as unknown as ZCodeProtocolAgentServerContext;
  const ports = createPiCapabilityPorts(() => ctx);
  const plan = await ports.nativePluginPiExtensions!({ cwd: workspacePath, sessionId: "s-mem" });
  try {
    const gui = plan.entries[0]!.gui;

    // Denied before workspace grant
    await assert.rejects(
      gui.completeModel({ modelId: "glm-4.5-air", prompt: "extract", providerId: "glm" }),
      (err: unknown) => err instanceof NativePluginModelCompleteError && err.code === "capability_denied",
    );

    // Grant app.models.complete for this workspace
    await grantPluginCapabilities({
      storageRoot: pluginStorage,
      target: {
        officialMarketplace: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
        record,
        rootPath: record.installPath,
      },
      ui: {
        capabilities: [{ id: "app.models.complete", scope: "workspace", version: 1 }],
        expectedInstallDigest: computePluginInstallDigest(record.installPath),
        expectedInstallIdentity: resolvePluginInstallIdentity(record),
        workspaceKey: workspacePath,
      },
    });

    const completed = await gui.completeModel({
      modelId: "glm-4.5-air",
      prompt: "extract",
      providerId: "glm",
    });
    assert.deepEqual(completed, {
      modelId: "glm-4.5-air",
      providerId: "glm",
      text: "ext:glm/glm-4.5-air",
    });

    // Denied again once revoked
    await revokePluginCapabilities({
      pluginId: record.id,
      storageRoot: pluginStorage,
      uiCapabilityIds: ["app.models.complete"],
      workspaceKey: workspacePath,
    });
    await assert.rejects(
      gui.completeModel({ modelId: "glm-4.5-air", prompt: "extract", providerId: "glm" }),
      (err: unknown) => err instanceof NativePluginModelCompleteError && err.code === "capability_denied",
    );
  } finally {
    plan.dispose();
    hub.dispose();
    await authority.dispose();
  }
});

test("nativePlugin/gui executes long-running jobs with extended timeout, cancellation, and Mobile Web reconnect recovery", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "picode-gui-jobs-"));
  const workspacePath = join(root, "workspace");
  const storage = join(root, "store");
  const pluginStorage = join(storage, "cli", "plugins");
  const sourcePath = join(root, "source");
  const home = join(root, "home");
  const env = {
    HOME: home,
    PI_CODING_AGENT_DIR: join(root, "agent"),
    USERPROFILE: home,
    ZCODE_DESKTOP_HOME_DIR: home,
    ZCODE_STORAGE_DIR: storage,
  };
  t.after(async () => {
    await resetPluginInstallViews();
    await rm(root, { force: true, maxRetries: 10, recursive: true, retryDelay: 50 });
  });

  await Promise.all([
    mkdir(join(workspacePath, ".PiCode"), { recursive: true }),
    mkdir(join(home, ".PiCode", "cli"), { recursive: true }),
    mkdir(join(sourcePath, ".picode-plugin"), { recursive: true }),
    mkdir(pluginStorage, { recursive: true }),
  ]);
  await writeFile(join(sourcePath, "ui.html"), "<!doctype html><title>jobs</title>");
  await writeFile(
    join(sourcePath, "runner.mjs"),
    `
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const send = (f) => process.stdout.write(JSON.stringify(f) + "\\n");

export async function main() {
  send({ type: "ready", version: 1 });
  const timers = new Map();
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (frame.type === "shutdown") process.exit(0);
    if (frame.type === "cancel") {
      const t = timers.get(frame.id);
      if (t) clearTimeout(t);
      timers.delete(frame.id);
      continue;
    }
    if (frame.type === "call") {
      const delay = frame.input?.params?.delayMs ?? 40;
      const timer = setTimeout(() => {
        timers.delete(frame.id);
        send({ type: "result", version: 1, id: frame.id, output: { preview: "diff-ok", delay } });
      }, delay);
      timers.set(frame.id, timer);
    }
  }
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  await main();
}
`,
  );
  await writeFile(
    join(sourcePath, ".picode-plugin", "plugin.json"),
    JSON.stringify({
      name: "job-plugin",
      version: "1.0.0",
      contributions: {
        schemaVersion: 1,
        entries: [
          {
            actions: [
              { access: "read", execution: "job", id: "consolidatePreview", requires: [], title: "Consolidate" },
            ],
            capabilities: [],
            id: "mem-pane",
            kind: "ui",
            page: { entry: "ui.html" },
            renderer: "page",
            runner: "runner.mjs",
            scope: "workspace",
            slot: "workspace.sidePane.tab",
            version: 1,
          },
        ],
      },
    }),
  );

  const {
    installed: [record],
  } = await installLocalPlugin({ path: sourcePath, storageRoot: pluginStorage });
  assert.ok(record);
  await writeFile(
    join(workspacePath, ".PiCode", "config.json"),
    JSON.stringify({ plugins: { enabledPlugins: { [record.id]: true } } }),
  );

  const authority = new NativePluginRuntimeAuthority({ env, logger: silentLogger as never, storageRoot: pluginStorage });
  const hub = new PluginGuiHub();
  const protocolGui = createProtocolNativePluginGui({ getRuntime: () => authority, getHub: () => hub });

  try {
    await authority.prepare({ workspaceKey: workspacePath, workspacePath });
    authority.clientAttachments.attachClient({
      attachmentId: `mob#${workspacePath}`,
      connectionGeneration: 1,
      kind: "mobile",
      profile: "web-remote-replayable",
      workspaceKey: workspacePath,
    });
    const callMobile = (operation: Record<string, unknown>, generation = 1) =>
      protocolGui.request({
        attachmentId: "mob",
        clientKind: "mobile",
        connectionGeneration: generation,
        workspace: { workspacePath, workspaceKey: workspacePath },
        operation: { workspace: { workspacePath }, ...operation },
      });

    // 1. startJob returns running immediately and completes asynchronously
    const started = await callMobile({
      kind: "startJob",
      pluginId: record.id,
      method: "consolidatePreview",
      commandId: "cmd-job-1",
      params: { delayMs: 60 },
    });
    assert.equal(started.status, "ok");
    if (started.status !== "ok" || started.result.status !== "jobState") throw new Error("expected jobState");
    assert.equal(started.result.job.status, "running");
    const jobId = started.result.job.jobId;

    // Duplicate commandId is idempotent
    const dup = await callMobile({
      kind: "startJob",
      pluginId: record.id,
      method: "consolidatePreview",
      commandId: "cmd-job-1",
      params: { delayMs: 60 },
    });
    if (dup.status !== "ok" || dup.result.status !== "jobState") throw new Error("expected jobState");
    assert.equal(dup.result.job.jobId, jobId);

    // Simulate Mobile Web reconnect (generation=2) and poll getJob until the async runner settles
    authority.clientAttachments.attachClient({
      attachmentId: `mob#${workspacePath}`,
      connectionGeneration: 2,
      kind: "mobile",
      profile: "web-remote-replayable",
      workspaceKey: workspacePath,
    });
    const staleRead = await callMobile({ kind: "getJob", pluginId: record.id, jobId }, 1);
    assert.equal(staleRead.status, "error");
    let recovered = await callMobile({ kind: "getJob", pluginId: record.id, jobId }, 2);
    for (
      let attempt = 0;
      attempt < 60 &&
      recovered.status === "ok" &&
      recovered.result.status === "jobState" &&
      recovered.result.job.status === "running";
      attempt += 1
    ) {
      await new Promise((r) => setTimeout(r, 50));
      recovered = await callMobile({ kind: "getJob", pluginId: record.id, jobId }, 2);
    }
    assert.equal(recovered.status, "ok");
    if (recovered.status !== "ok" || recovered.result.status !== "jobState") throw new Error("expected jobState");
    assert.equal(recovered.result.job.status, "completed");
    assert.deepEqual(recovered.result.job.data, { delay: 60, preview: "diff-ok" });

    // jobUpdated event was also emitted into event ring for pollEvents
    const polled = await callMobile({ kind: "pollEvents", sinceSequence: 0 }, 2);
    assert.equal(polled.status, "ok");
    if (polled.status !== "ok" || polled.result.status !== "events") throw new Error("expected events");
    assert.ok(polled.result.events.some((e) => e.type === "jobUpdated" && e.job.jobId === jobId && e.job.status === "completed"));

    // 2. cancelJob cancels a slow running job without waiting for its timer
    const slowStarted = await callMobile(
      {
        kind: "startJob",
        pluginId: record.id,
        method: "consolidatePreview",
        commandId: "cmd-job-2",
        params: { delayMs: 5_000 },
      },
      2,
    );
    if (slowStarted.status !== "ok" || slowStarted.result.status !== "jobState") throw new Error("expected jobState");
    const cancelled = await callMobile(
      { kind: "cancelJob", pluginId: record.id, jobId: slowStarted.result.job.jobId },
      2,
    );
    if (cancelled.status !== "ok" || cancelled.result.status !== "jobState") throw new Error("expected jobState");
    assert.equal(cancelled.result.job.status, "cancelled");
  } finally {
    await authority.dispose();
    protocolGui.dispose();
    hub.dispose();
  }
});
