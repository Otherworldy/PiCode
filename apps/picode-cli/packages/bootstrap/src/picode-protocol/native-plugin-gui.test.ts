import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computePluginInstallDigest,
  grantPluginCapabilities,
  installLocalPlugin,
  resetPluginInstallViews,
  resolvePluginInstallIdentity,
  revokePluginCapabilities,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@picode/contracts";
import { PluginGuiHub } from "@picode/pi-host";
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
      ["bottom-logs", "git-runner"],
    );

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
      piExtensions: ["../outside.ts", ...(symlinkCreated ? ["link.ts"] : [])],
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
  assert.equal(plan.entries.length, 0);
  plan.dispose();
  hub.dispose();
  void zcodeProtocolMethods;
});

test("installs picode-process ZIP and multi-mount renderer:page package end-to-end", async (t) => {
  const procZip = "D:/Study/Code/Github/PiCode_Plugins/picode-process/dist/picode-process-0.1.0.zip";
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
