import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getPluginGui } from "@picode/contracts";
import { PluginGuiHub } from "./plugin-gui-hub.js";
import { createSdkSessionFactory } from "./session-factory.js";
import { createCapabilityTools } from "./host-capabilities.js";

test("package piExtensions load tools, receive isolated gui handles, and unload on reload", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-pkg-ext-"));
  t.after(() => rm(root, { force: true, recursive: true }));

  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  const pkgADir = join(root, "pkg-a");
  const pkgBDir = join(root, "pkg-b");
  await Promise.all([mkdir(cwd), mkdir(agentDir), mkdir(pkgADir), mkdir(pkgBDir)]);

  const extAPath = join(pkgADir, "ext-a.ts");
  const extBPath = join(pkgBDir, "ext-b.mjs");

  await writeFile(
    extAPath,
    `
    import { getPluginGui } from "@picode/plugin-sdk";
    export default function (pi: any) {
      const gui = getPluginGui(pi);
      if (!gui) throw new Error("missing gui handle");
      gui.publishState("panel-a", { ready: true, pluginId: gui.pluginId });
      gui.onCall("echo", async (params: any) => ({ from: gui.pluginId, params }));
      pi.registerCommand("ext-a-cmd", { description: "Ext A command", handler: async () => {} });
    }
    `,
  );
  await writeFile(
    extBPath,
    `
    export default function (pi) {
      const gui = pi.gui;
      if (!gui) throw new Error("missing pi.gui");
      gui.publishState("panel-b", { ready: true, pluginId: gui.pluginId });
      gui.onCall("who", async () => ({ pluginId: gui.pluginId }));
    }
    `,
  );

  const hub = new PluginGuiHub();
  let pluginAEnabled = true;
  let disposedCount = 0;

  const factory = createSdkSessionFactory({
    agentDir,
    isolated: true,
    capabilities: {
      listSubagents: async () => [],
      nativePluginPiExtensions: async ({ sessionId, workspaceIdentity }) => {
        const wKey = workspaceIdentity?.trim() || cwd;
        const cleanups: Array<() => void> = [];
        const entries = [];
        if (pluginAEnabled) {
          const mintedA = hub.mintSessionHandle({ pluginId: "pkg-a@local", workspaceKey: wKey, sessionId });
          cleanups.push(mintedA.dispose);
          entries.push({ pluginId: "pkg-a@local", entryPath: extAPath, gui: mintedA.handle });
        }
        const mintedB = hub.mintSessionHandle({ pluginId: "pkg-b@local", workspaceKey: wKey, sessionId });
        cleanups.push(mintedB.dispose);
        entries.push({ pluginId: "pkg-b@local", entryPath: extBPath, gui: mintedB.handle });
        return {
          entries,
          dispose: () => {
            disposedCount += 1;
            for (const fn of cleanups) fn();
          },
        };
      },
    },
  });

  // 显式测试 `createSdkSessionFactory` 的 `isolated: false` 路径或允许 `loadExtensions: true` 加载包扩展
  const sessionFactory = createSdkSessionFactory({
    agentDir,
    capabilities: {
      listSubagents: async () => [],
      nativePluginPiExtensions: async ({ sessionId, workspaceIdentity }) => {
        const wKey = workspaceIdentity?.trim() || cwd;
        const cleanups: Array<() => void> = [];
        const entries = [];
        if (pluginAEnabled) {
          const mintedA = hub.mintSessionHandle({ pluginId: "pkg-a@local", workspaceKey: wKey, sessionId });
          cleanups.push(mintedA.dispose);
          entries.push({ pluginId: "pkg-a@local", entryPath: extAPath, gui: mintedA.handle });
        }
        const mintedB = hub.mintSessionHandle({ pluginId: "pkg-b@local", workspaceKey: wKey, sessionId });
        cleanups.push(mintedB.dispose);
        entries.push({ pluginId: "pkg-b@local", entryPath: extBPath, gui: mintedB.handle });
        return {
          entries,
          dispose: () => {
            disposedCount += 1;
            for (const fn of cleanups) fn();
          },
        };
      },
    },
  });
  void factory;
  void createCapabilityTools;
  void getPluginGui;

  const session = await sessionFactory({
    sessionId: "sess-1",
    cwd,
    workspacePath: cwd,
    workspaceIdentity: cwd,
    sessionFile: join(root, "session.jsonl"),
    loadExtensions: true,
    omitHostExtensions: false,
  });

  try {
    // 1. 两个包各自获得隔离的 GUI 句柄，互不串号
    const snapA = hub.readSurfaceSnapshot({ pluginId: "pkg-a@local", surfaceId: "panel-a", workspaceKey: cwd, sessionId: "sess-1" });
    const snapB = hub.readSurfaceSnapshot({ pluginId: "pkg-b@local", surfaceId: "panel-b", workspaceKey: cwd, sessionId: "sess-1" });
    assert.deepEqual(snapA.state, { ready: true, pluginId: "pkg-a@local" });
    assert.deepEqual(snapB.state, { ready: true, pluginId: "pkg-b@local" });

    const callA = await hub.dispatchCall({
      pluginId: "pkg-a@local",
      method: "echo",
      workspaceKey: cwd,
      sessionId: "sess-1",
      params: { x: 42 },
    });
    assert.deepEqual(callA, { outcome: "ok", data: { from: "pkg-a@local", params: { x: 42 } } });

    const cross = await hub.dispatchCall({
      pluginId: "pkg-a@local",
      method: "who",
      workspaceKey: cwd,
      sessionId: "sess-1",
    });
    assert.equal(cross, undefined);

    // 2. 停用 pkg-a 后重载会话：旧句柄被 dispose，工具/命令与 handler 立刻卸载
    pluginAEnabled = false;
    await session.reloadResources?.();
    assert.ok(disposedCount >= 1);

    const afterDisableA = await hub.dispatchCall({
      pluginId: "pkg-a@local",
      method: "echo",
      workspaceKey: cwd,
      sessionId: "sess-1",
    });
    assert.equal(afterDisableA, undefined);

    const stillActiveB = await hub.dispatchCall({
      pluginId: "pkg-b@local",
      method: "who",
      workspaceKey: cwd,
      sessionId: "sess-1",
    });
    assert.deepEqual(stillActiveB, { outcome: "ok", data: { pluginId: "pkg-b@local" } });
  } finally {
    await session.dispose();
    hub.dispose();
  }
});

test("warns via console.warn instead of silently dropping broken package piExtensions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-pkg-ext-warn-"));
  t.after(() => rm(root, { force: true, recursive: true }));

  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  await Promise.all([mkdir(cwd), mkdir(agentDir)]);

  const badExtPath = join(root, "bad-ext.ts");
  await writeFile(badExtPath, `export default "not-a-function";\n`);

  const warns: unknown[][] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warns.push(args);
  };
  t.after(() => {
    console.warn = origWarn;
  });

  const hub = new PluginGuiHub();
  const factory = createSdkSessionFactory({
    agentDir,
    capabilities: {
      listSubagents: async () => [],
      nativePluginPiExtensions: async ({ sessionId, workspaceIdentity }) => {
        const wKey = workspaceIdentity?.trim() || cwd;
        const minted = hub.mintSessionHandle({ pluginId: "bad@local", workspaceKey: wKey, sessionId });
        return {
          entries: [{ pluginId: "bad@local", entryPath: badExtPath, gui: minted.handle }],
          dispose: minted.dispose,
        };
      },
    },
  });

  const session = await factory({
    sessionId: "sess-warn",
    cwd,
    workspacePath: cwd,
    workspaceIdentity: cwd,
    sessionFile: join(root, "session.jsonl"),
    loadExtensions: true,
    omitHostExtensions: false,
  });

  try {
    assert.ok(
      warns.some((args) => String(args[0]).includes("failed to load package piExtension")),
      `Expected warning log, got: ${JSON.stringify(warns)}`,
    );
  } finally {
    await session.dispose();
    hub.dispose();
  }
});
